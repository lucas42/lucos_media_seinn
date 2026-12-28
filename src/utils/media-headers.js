// The only origins the credentials may be sent to
const PRIVATE_MEDIA_ORIGIN = 'https://private.l42.eu';
const IMAGES_ORIGIN = 'https://images.l42.eu';

const trackAuth = Promise.withResolvers();
const imageAuth = Promise.withResolvers();

function basicAuthHeaders(creds) {
	const headers = new Headers();
	// A client-variables.json cached before a credential was added won't have it
	if (creds) headers.set('Authorization', `Basic ${btoa(`${creds.user}:${creds.password}`)}`);
	return headers;
}

export function init(trackCreds, imageCreds) {
	trackAuth.resolve(basicAuthHeaders(trackCreds));
	imageAuth.resolve(basicAuthHeaders(imageCreds));
}

function hasOrigin(url, origin) {
	return URL.canParse(url) && new URL(url).origin === origin;
}

export function isImagesUrl(url) {
	return hasOrigin(url, IMAGES_ORIGIN);
}

export async function getMediaHeaders(url) {
	if (!hasOrigin(url, PRIVATE_MEDIA_ORIGIN)) return new Headers();
	return trackAuth.promise;
}

export async function getImageHeaders(url) {
	if (!isImagesUrl(url)) return new Headers();
	return imageAuth.promise;
}
