import { getImageHeaders, isImagesUrl } from './media-headers.js';

// The ID is the SHA-256 of the file
export const ERROR_IMAGE = 'https://images.l42.eu/images/08199ffe03c6c807ee2d8daddaee28bcc9fe44bed2d1965cd75f5c43314ce79b';

const recent = new Map(); // Updates arrive often, so keep the last few results

async function fetchAsDataUrl(url) {
	const response = await fetch(url, { headers: await getImageHeaders(url) });
	if (response.status !== 200) throw new Error(`Status ${response.status} fetching image`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
	return `data:${response.headers.get('Content-Type')};base64,${btoa(binary)}`;
}

/**
 * Returns a URL which an <img> or the media controls can load without a credential
 */
export async function getDisplayUrl(url) {
	if (!isImagesUrl(url)) return url;
	if (!recent.has(url)) {
		const result = fetchAsDataUrl(url);
		recent.set(url, result);
		result.catch(() => recent.delete(url));
		if (recent.size > 3) recent.delete(recent.keys().next().value);
	}
	return recent.get(url);
}

/**
 * Returns a function which calls apply() with a displayable version of the latest URL it was given,
 * or with undefined while there isn't one. A failed URL is tried again if it's given again.
 */
export function followImage(apply, fallbackUrl) {
	let wanted, failed;
	return async function(url) {
		if (url === wanted && !failed) return;
		if (url !== wanted) apply(undefined); // Not on a retry, to avoid flicker
		wanted = url;
		failed = false;
		if (!url) return;
		let displayUrl;
		try {
			displayUrl = await getDisplayUrl(url);
		} catch (error) {
			console.warn("Failed to load image:", error.message, url);
			if (url === wanted) failed = true;
			if (fallbackUrl) displayUrl = await getDisplayUrl(fallbackUrl).catch(() => undefined);
		}
		if (url === wanted) apply(displayUrl);
	};
}
