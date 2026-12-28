/**
 * Cache eviction for track caches.
 *
 * PUBLIC CONTRACT
 * ───────────────
 * This module exports exactly three symbols:
 *
 *   recordCacheHit(url)   — call on every cache read (updates access timestamp)
 *   recordCacheWrite(url) — call on every cache write (updates access timestamp
 *                           AND checks budget, evicting LRU entries if needed)
 *   _resetDetectionStateForTest() — test-only; do not call in production code
 *
 * Any PR that exports additional symbols or changes either function's signature
 * is an architectural change and needs separate review.
 *
 * The broadcast contract: the string 'cache-thrash' is posted on
 * BroadcastChannel('lucos_status') when degraded-cache state is detected.
 *
 * INTERNALS
 * ─────────
 * Maintains a lightweight timestamp store (in a dedicated cache entry) that
 * records { url -> lastAccessedAt } for every URL in tracks-v1.  After each
 * successful track write the total size of tracks-v1 is checked; if it
 * exceeds CACHE_BUDGET_BYTES, least-recently-used entries are removed from
 * all three caches.  Tracks with no timestamp count as the oldest.
 */

import { TRACK_CACHE, TRACK_METADATA_CACHE, IMG_CACHE } from './cache-names.js';
import { makeSlidingWindowDetector, notifyCacheDegraded } from '../utils/thrash-detection.js';

// Cache used solely for persisting the LRU timestamp map across SW restarts.
const LRU_META_CACHE        = 'lru-metadata-v1';
const LRU_META_REQUEST      = new Request('LRU_TIMESTAMPS');

// ~750 MB expressed in bytes
const CACHE_BUDGET_BYTES    = 750 * 1024 * 1024;

// ─── Timestamp store ──────────────────────────────────────────────────────────

async function readTimestamps() {
	const lruCache = await caches.open(LRU_META_CACHE);
	const response = await lruCache.match(LRU_META_REQUEST);
	if (!response) return {};
	try {
		return await response.json();
	} catch {
		return {};
	}
}

async function writeTimestamps(timestamps) {
	const lruCache = await caches.open(LRU_META_CACHE);
	const response = new Response(JSON.stringify(timestamps));
	await lruCache.put(LRU_META_REQUEST, response);
}

// Mutex to serialise concurrent recordCacheHit() / recordCacheWrite() calls.
// preloadTracks uses forEach(async …) so multiple fetchTrack calls can finish
// at around the same time and each calls recordCacheWrite().  Without the
// lock, concurrent read-modify-write cycles race: two calls read the same
// snapshot, each adds its URL, and the second write overwrites the first,
// silently losing the earlier update.  Chaining onto a shared promise ensures
// only one update runs at a time.
let timestampLock = Promise.resolve();

// URLs whose timestamp is still queued, so they mustn't be mistaken for old ones.
const pendingUrls = new Set();

// cache.keys() gives percent-encoded URLs, so track URLs from elsewhere must match that form.
const normaliseUrl = url => new Request(url).url;

/**
 * Records (or updates) the access timestamp for a given track URL.
 * Call this on every cache hit.
 *
 * Returns a promise that resolves once the update has been written.
 * Concurrent calls are serialised — no lost updates.
 */
export function recordCacheHit(url) {
	const trackUrl = normaliseUrl(url);
	pendingUrls.add(trackUrl);
	timestampLock = timestampLock
		.then(async () => {
			const timestamps = await readTimestamps();
			timestamps[trackUrl] = Date.now();
			await writeTimestamps(timestamps);
		})
		.catch(err => console.error('recordCacheHit failed:', err))
		.finally(() => pendingUrls.delete(trackUrl));
	return timestampLock;
}

// ─── Size helpers ─────────────────────────────────────────────────────────────

/**
 * Returns the total byte size of all responses currently stored in a cache,
 * along with a per-URL size map for use during eviction.
 *
 * Note: the Cache Storage API does not expose sizes directly, so we must
 * read each response body via arrayBuffer() to measure it.  This is
 * memory-intensive for a large cache — but it's unavoidable.  To keep
 * the cost contained, _evictIfOverBudget() calls this once upfront and
 * then adjusts the total cumulatively rather than re-measuring after each
 * eviction.
 *
 * @returns {{ total: number, sizes: Map<string, number> }}
 */
async function getCacheSizeWithMap(cacheName) {
	const cache = await caches.open(cacheName);
	const requests = await cache.keys();
	let total = 0;
	const sizes = new Map();
	for (const request of requests) {
		const response = await cache.match(request);
		if (response) {
			try {
				const buffer = await response.arrayBuffer();
				sizes.set(request.url, buffer.byteLength);
				total += buffer.byteLength;
			} catch (err) {
				// A single unreadable entry must not abort the entire eviction pass.
				// The most likely cause is a transient storage-layer error (observed
				// in production on 2026-05-22 under extreme cache pressure — see
				// lucos_media_seinn#469).  Skip the entry and log so that it's
				// observable in a live SW console if it recurs.
				console.warn(`getCacheSizeWithMap: skipping unreadable entry ${request.url} — ${err.message}`);
			}
		}
	}
	return { total, sizes };
}

// ─── Thrash detection ─────────────────────────────────────────────────────────

// Thresholds for the two eviction-based degradation detectors.
// Normal steady-state cadence is ~1 successful eviction per track play; 20 in
// 60 s is only reachable when the cache is perpetually over-budget.  Failed
// eviction passes are effectively zero in steady state, so the threshold is
// intentionally low — it exists only to absorb a single transient error.
const THRASH_WINDOW_MS           = 60 * 1000;  // sliding window for successful evictions
const THRASH_THRESHOLD           = 20;          // successful evictions within the window
const EVICTION_FAILURE_WINDOW_MS = 60 * 1000;  // sliding window for failed evictions
const EVICTION_FAILURE_THRESHOLD = 2;           // failures within the window

// Detector for runaway successful evictions (the 2026-05-19 thrash pattern).
const thrashDetector = makeSlidingWindowDetector({
	windowMs:  THRASH_WINDOW_MS,
	threshold: THRASH_THRESHOLD,
	label:     'Cache thrash detected',
	unit:      'evictions',
});

// Detector for failed eviction passes (the 2026-05-22 failure pattern).
const failureDetector = makeSlidingWindowDetector({
	windowMs:  EVICTION_FAILURE_WINDOW_MS,
	threshold: EVICTION_FAILURE_THRESHOLD,
	label:     'Cache eviction failure detected',
	unit:      'failures',
});

function recordEviction()        { thrashDetector.record(); }
function recordEvictionFailure() { failureDetector.record(); }

// ─── Eviction ─────────────────────────────────────────────────────────────────

// Mutex to serialise concurrent recordCacheWrite() calls on the eviction path.
// preloadTracks uses forEach(async …), so multiple fetchTrack calls can finish
// at around the same time and each calls recordCacheWrite().  Without the lock,
// each call independently reads the cache size, each independently decides
// eviction is needed, and the combined effect is over-eviction.  Chaining onto
// a shared promise ensures only one eviction pass runs at a time.
let evictionLock = Promise.resolve();

/**
 * Reads the track metadata cache once, for use throughout an eviction pass.
 *
 * Returns the metadata entries for each track URL, and the number of entries
 * which refer to each image.
 */
async function readTrackDetails() {
	const metaCache = await caches.open(TRACK_METADATA_CACHE);
	const byUrl = new Map();
	const imageUses = new Map();
	for (const key of await metaCache.keys()) {
		const response = await metaCache.match(key);
		if (!response) continue;
		try {
			const data = await response.json();
			const img = data.metadata?.img;
			const url = normaliseUrl(data.url);
			if (!byUrl.has(url)) byUrl.set(url, []);
			byUrl.get(url).push({ key, img });
			if (img) imageUses.set(img, (imageUses.get(img) ?? 0) + 1);
		} catch {
			// ignore malformed entries
		}
	}
	return { byUrl, imageUses };
}

/**
 * Removes a single track URL from all three caches (tracks-v1,
 * track-metadata-v1, images-v1).
 *
 * Image removal is conditional: the image is only deleted if no other cached
 * track references the same image URL, keeping the remaining offline
 * collection consistent.
 */
async function evictTrack(trackUrl, { byUrl, imageUses }) {
	const trackCache = await caches.open(TRACK_CACHE);
	await trackCache.delete(new Request(trackUrl));

	const metaCache = await caches.open(TRACK_METADATA_CACHE);
	for (const { key, img } of byUrl.get(trackUrl) ?? []) {
		await metaCache.delete(key);
		if (!img) continue;
		imageUses.set(img, imageUses.get(img) - 1);
		if (imageUses.get(img) === 0) {
			const imgCache = await caches.open(IMG_CACHE);
			await imgCache.delete(new Request(img));
		}
	}

	console.log(`Cache eviction: removed ${trackUrl}`);
}

/**
 * Inner implementation of the eviction pass — called exclusively through
 * recordCacheWrite() which serialises concurrent calls via evictionLock.
 *
 * Checks whether the total size of tracks-v1 exceeds CACHE_BUDGET_BYTES.
 * If it does, removes LRU entries one at a time until we're back under budget.
 *
 * Cache size is measured once upfront (unavoidably via arrayBuffer() reads —
 * the Cache Storage API exposes no cheaper size API).  After each eviction the
 * running total is decremented by the evicted entry's known size rather than
 * re-reading the whole cache, keeping the memory cost bounded to a single pass.
 *
 * As a side effect, any orphaned timestamp entries (URLs that are in the store
 * but not present in tracks-v1) are pruned to prevent the store growing without
 * bound from failed or erroring track fetches.
 */
async function _evictIfOverBudget() {
	const evictionPassStart = Date.now();
	const { total, sizes } = await getCacheSizeWithMap(TRACK_CACHE);
	let totalSize = total;

	const timestamps = await readTimestamps();

	// Prune orphaned entries: remove timestamps for URLs that are no longer in
	// tracks-v1 (e.g. tracks that were fetched but failed to cache, or that were
	// evicted without the timestamp being cleaned up).
	let pruned = false;
	for (const url of Object.keys(timestamps)) {
		if (!sizes.has(url)) {
			delete timestamps[url];
			pruned = true;
		}
	}
	if (pruned) await writeTimestamps(timestamps);

	if (totalSize <= CACHE_BUDGET_BYTES) return;

	// Oldest first.  Tracks with no timestamp predate them, so are the oldest of all.
	const sorted = [...sizes.keys()]
		.sort((a, b) => (timestamps[a] ?? 0) - (timestamps[b] ?? 0));
	const details = await readTrackDetails();

	for (const url of sorted) {
		if (totalSize <= CACHE_BUDGET_BYTES) break;
		if (pendingUrls.has(url)) continue;
		const lastAccessedAt = timestamps[url];
		// Diagnostic: a timestamp newer than the start of this pass means the LRU
		// ordering may be stale (e.g. from a prior lost-update race).  Log so that
		// this is observable in CI / manual testing without a long-lived session.
		if (lastAccessedAt > evictionPassStart) {
			console.warn(`Cache eviction: evicting ${url} with lastAccessedAt=${lastAccessedAt} newer than pass start=${evictionPassStart} — possible LRU timestamp inconsistency`);
		}
		await evictTrack(url, details);
		// Clearing out tracks with no timestamp is a one-off, not a sign of thrashing
		if (lastAccessedAt !== undefined) {
			recordEviction();
			delete timestamps[url];
		}
		totalSize -= sizes.get(url);
	}
	await writeTimestamps(timestamps);
}

/**
 * Records (or updates) the access timestamp for a given track URL, then
 * checks whether the cache is over budget and evicts LRU entries if needed.
 * Call this on every successful cache write.
 *
 * Callers do not need to call recordCacheHit separately — it is called
 * internally.  Concurrent calls are serialised on both the timestamp and
 * eviction paths to prevent lost updates and over-eviction.
 */
export function recordCacheWrite(trackUrl) {
	const afterHit = recordCacheHit(trackUrl);   // returns updated timestampLock
	// Chain eviction onto the eviction lock AND onto the timestamp write for this
	// call, so _evictIfOverBudget() cannot start reading timestamps until after
	// the recordCacheHit write for this URL has landed.
	evictionLock = evictionLock
		.then(() => afterHit)                    // wait for timestamp write to complete
		.then(() => {
			// Run the eviction pass under timestampLock so concurrent
			// recordCacheHit() calls queue behind it rather than interleaving.
			// _evictIfOverBudget() does multiple read-modify-writes of the
			// timestamp store (orphan prune + per-eviction delete); without
			// holding this lock, a concurrent recordCacheHit() can write a new
			// entry between those reads and writes, and the subsequent
			// writeTimestamps() from evictTrack() silently overwrites it with the
			// stale local snapshot — the lost-update that caused the 0.24% LRU
			// desync observed in production on 2026-05-22.
			timestampLock = timestampLock
				.then(() => _evictIfOverBudget())
				.catch(err => {
					console.error('Cache eviction failed:', err);
					recordEvictionFailure();
				});
			return timestampLock;
		});
	return evictionLock;
}

/**
 * Resets all detection state.  Exported for test isolation only — do not call
 * in production code.  Module-level singleton state persists across tests in
 * the same ESM process; this function lets beforeEach() restore a clean slate.
 */
export function _resetDetectionStateForTest() {
	thrashDetector.reset();
	failureDetector.reset();
	evictionLock = Promise.resolve();
	timestampLock = Promise.resolve();
	pendingUrls.clear();
}
