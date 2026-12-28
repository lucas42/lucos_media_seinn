import { getImageHeaders } from './media-headers.js';

// The ID is the SHA-256 of the file
export const ERROR_IMAGE = 'https://images.l42.eu/images/08199ffe03c6c807ee2d8daddaee28bcc9fe44bed2d1965cd75f5c43314ce79b';

const recent = new Map(); // Promises of the last few results, as updates arrive often

async function fetchAsDataUrl(url) {
	const response = await fetch(url, { headers: await getImageHeaders(url) });
	if (response.status !== 200) throw new Error(`Status ${response.status} fetching image`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
	return `data:${response.headers.get('Content-Type')};base64,${btoa(binary)}`;
}

function fetchRecent(url) {
	if (!recent.has(url)) {
		const result = fetchAsDataUrl(url);
		recent.set(url, result);
		result.catch(() => recent.delete(url));
		if (recent.size > 3) recent.delete(recent.keys().next().value);
	}
	return recent.get(url);
}

/**
 * Returns a promise of a data: URL, which an <img> or the media controls can load without a credential.
 * It's of ERROR_IMAGE if the image can't be loaded.
 */
export function getDisplayUrl(url) {
	return fetchRecent(url).catch(() => fetchRecent(ERROR_IMAGE));
}
