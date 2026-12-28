import { init as initManager } from '../utils/manager.js';
import { init as initHeaders } from '../utils/media-headers.js';

(async function _init() {
	const request = new Request("/client-variables.json");
	let response = await caches.match(request);
	let variables = response && await response.json();
	// Straight after a deploy, the cached copy may be an old one without imageCreds
	if (!variables?.imageCreds) {
		console.warn("Up to date client-variables.json not found in cache; falling back to network");
		try {
			response = await fetch(request);
			if (!response.ok) throw new Error(`Status ${response.status}`);
			variables = await response.json();
		} catch (error) {
			if (!variables) throw error;
			console.warn("Using cached client-variables.json:", error.message);
		}
	}
	const { mediaManager, apiKey, mediaCreds, imageCreds } = variables;
	initManager(mediaManager, apiKey);
	initHeaders(mediaCreds, imageCreds);
})();
