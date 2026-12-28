import assert from 'assert';
import { describe, it, before } from 'mocha';
import { init, getMediaHeaders } from '../src/utils/media-headers.js';

describe('media-headers: credential is only sent to private media', function () {
	before(() => init({ user: 'test', password: 'test' }));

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
