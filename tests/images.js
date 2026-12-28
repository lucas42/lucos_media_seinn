import assert from 'assert';
import { describe, it, before, beforeEach, afterEach } from 'mocha';
import { init } from '../src/utils/media-headers.js';
import { getDisplayUrl, ERROR_IMAGE } from '../src/utils/images.js';
import { saveImage } from '../src/service-worker/save-image.js';

const image = name => `https://images.l42.eu/images/${name}`;
const dataUrl = 'data:image/png;base64,aW1n';

let requests, saved, statuses;
let originals;

describe('images', function () {
	before(() => init({ user: 'test', password: 'test' }, { user: 'test', password: 'images' }));

	beforeEach(() => {
		originals = { fetch: globalThis.fetch, caches: globalThis.caches, Request: globalThis.Request };
		requests = [];
		saved = [];
		statuses = {};
		// Other test files replace these globals, so set all that's needed
		globalThis.Request = class { constructor(url) { this.url = url; } };
		globalThis.caches = { open: async () => ({ match: async () => undefined, put: async request => saved.push(request.url) }) };
		globalThis.fetch = async (request, { headers }) => {
			const url = request.url ?? request;
			requests.push({ url, authorization: headers.get('Authorization') });
			return {
				status: statuses[url] ?? 200,
				headers: new Headers({ 'Content-Type': 'image/png' }),
				arrayBuffer: async () => new TextEncoder().encode('img').buffer,
			};
		};
	});
	afterEach(() => Object.assign(globalThis, originals));

	it('gives a lucos_images picture as a data: URL, fetching it once', async () => {
		assert.strictEqual(await getDisplayUrl(image('display')), dataUrl);
		assert.strictEqual(await getDisplayUrl(image('display')), dataUrl);
		assert.strictEqual(requests.length, 1);
		assert.ok(requests[0].authorization);
	});

	it('fetches other origins the same way, without a credential', async () => {
		assert.strictEqual(await getDisplayUrl('https://images.l42.eu.example.com/images/a'), dataUrl);
		assert.strictEqual(requests[0].authorization, null);
	});

	it('gives the error image when a request fails, and tries again next time', async () => {
		statuses[image('flaky')] = 500;
		await getDisplayUrl(image('flaky'));
		delete statuses[image('flaky')];
		await getDisplayUrl(image('flaky'));
		assert.deepStrictEqual(requests.map(request => request.url), [image('flaky'), ERROR_IMAGE, image('flaky')]);
	});

	it('saves a successful image', async () => {
		await saveImage(image('good'));
		assert.deepStrictEqual(saved, [image('good')]);
		assert.ok(requests[0].authorization);
	});

	it('replaces a saved 401 with the real image', async () => {
		const entries = new Map([[image('stale'), { ok: false, status: 401 }]]);
		globalThis.caches = { open: async () => ({ match: async request => entries.get(request.url), put: async (request, response) => entries.set(request.url, response) }) };
		await saveImage(image('stale'));
		assert.strictEqual(entries.get(image('stale')).status, 200);
	});

	it("doesn't fetch an image again if it was saved properly", async () => {
		globalThis.caches = { open: async () => ({ match: async () => ({ ok: true, status: 200 }) }) };
		await saveImage(image('saved'));
		assert.strictEqual(requests.length, 0);
	});

	for (const status of [401, 404, 500]) {
		it(`doesn't save a ${status} response`, async () => {
			statuses[image('bad')] = status;
			await saveImage(image('bad'));
			assert.deepStrictEqual(saved, []);
		});
	}
});
