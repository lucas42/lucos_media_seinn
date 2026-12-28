import assert from 'assert';
import { describe, it, before } from 'mocha';
import { init, getMediaHeaders, getImageHeaders } from '../src/utils/media-headers.js';

describe('media-headers: credential is only sent to private media', function () {
	before(() => init({ user: 'test', password: 'test' }, { user: 'test', password: 'images' }));

	it('adds Authorization for the private media origin', async () => {
		const headers = await getMediaHeaders('https://private.l42.eu/music/track.mp3');
		assert.ok(headers.get('Authorization').startsWith('Basic '));
	});

	for (const url of [
		'https://example.com/track.mp3',
		'https://private.l42.eu.example.com/track.mp3',
		'https://private.l42.eu@example.com/track.mp3',
		'http://private.l42.eu/track.mp3',
		'https://private.l42.eu:8443/track.mp3',
		'/track.mp3',
	]) {
		it(`sends nothing to ${url}`, async () => {
			const headers = await getMediaHeaders(url);
			assert.strictEqual(headers.get('Authorization'), null);
		});
	}
});

describe('media-headers: credential is only sent to lucos_images', function () {
	before(() => init({ user: 'test', password: 'test' }, { user: 'test', password: 'images' }));

	it('adds the images credential for the lucos_images origin', async () => {
		const headers = await getImageHeaders('https://images.l42.eu/images/abc');
		assert.strictEqual(headers.get('Authorization'), `Basic ${btoa('test:images')}`);
	});

	for (const url of [
		'https://staticmedia.l42.eu/music-pic.png',
		'https://private.l42.eu/images/abc',
		'https://images.l42.eu.example.com/images/abc',
		'https://images.l42.eu@example.com/images/abc',
		'http://images.l42.eu/images/abc',
		'https://images.l42.eu:8443/images/abc',
		'/images/abc',
		undefined,
	]) {
		it(`sends nothing to ${url}`, async () => {
			const headers = await getImageHeaders(url);
			assert.strictEqual(headers.get('Authorization'), null);
		});
	}
});
