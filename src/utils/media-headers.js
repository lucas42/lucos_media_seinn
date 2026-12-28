// The only origin the credential may be sent to
const PRIVATE_MEDIA_ORIGIN = 'https://private.l42.eu';
const { promise, resolve } = Promise.withResolvers();
export function init(mediaCreds) {
	const mediaHeaders = new Headers();
	mediaHeaders.set('Authorization', `Basic ${btoa(`${mediaCreds.user}:${mediaCreds.password}`)}`);
	resolve(mediaHeaders);
}

export async function getMediaHeaders(url) {
	if (!URL.canParse(url) || new URL(url).origin !== PRIVATE_MEDIA_ORIGIN) return new Headers();
	return promise;
}
