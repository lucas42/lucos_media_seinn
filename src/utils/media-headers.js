// The only origins the credentials may be sent to
const PRIVATE_MEDIA_ORIGIN = 'https://private.l42.eu';
const IMAGES_ORIGIN = 'https://images.l42.eu';

const trackAuth = Promise.withResolvers();
const imageAuth = Promise.withResolvers();
let trackHeaders, imageHeaders; // The latest, as init() runs again if the credentials may have changed

function basicAuthHeaders(creds) {
	const headers = new Headers();
	headers.set('Authorization', `Basic ${btoa(`${creds.user}:${creds.password}`)}`);
	return headers;
}

export function init(trackCreds, imageCreds) {
	trackHeaders = basicAuthHeaders(trackCreds);
	trackAuth.resolve();
	imageHeaders = basicAuthHeaders(imageCreds);
	imageAuth.resolve();
}

function hasOrigin(url, origin) {
	return URL.canParse(url) && new URL(url).origin === origin;
}

export async function getMediaHeaders(url) {
	if (!hasOrigin(url, PRIVATE_MEDIA_ORIGIN)) return new Headers();
	await trackAuth.promise;
	return trackHeaders;
}

export async function getImageHeaders(url) {
	if (!hasOrigin(url, IMAGES_ORIGIN)) return new Headers();
	await imageAuth.promise;
	return imageHeaders;
}
