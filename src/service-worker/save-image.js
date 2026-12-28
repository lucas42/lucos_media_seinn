import { getImageHeaders } from '../utils/media-headers.js';
import { IMG_CACHE } from './cache-names.js';

const fetchingImages = new Set();

/**
 * Saves an image for offline use, unless it's already saved.
 * Old service workers saved failed responses, so those get replaced.
 */
export async function saveImage(url) {
	if (fetchingImages.has(url)) return;
	fetchingImages.add(url);
	try {
		const cache = await caches.open(IMG_CACHE);
		const request = new Request(url);
		if ((await cache.match(request))?.ok) return;
		const response = await fetch(request, { headers: await getImageHeaders(url) });
		if (response.status !== 200) throw new Error(`Status ${response.status}`);
		await cache.put(request, response);
	} catch (error) {
		console.error("Failed to save image:", error.message, url);
	} finally {
		fetchingImages.delete(url);
	}
}
