import assert from 'assert';
import { describe, it, before, beforeEach, afterEach } from 'mocha';
import { init } from '../src/utils/media-headers.js';
import { getDisplayUrl, followImage } from '../src/utils/images.js';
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

	it('leaves other URLs alone, without fetching them', async () => {
		const url = 'https://images.l42.eu.example.com/images/a';
		assert.strictEqual(await getDisplayUrl(url), url);
		assert.strictEqual(requests.length, 0);
	});

	it('applies the fallback image when a request fails', async () => {
		statuses[image('broken')] = 401;
		const applied = [];
		await followImage(url => applied.push(url), 'https://example.com/error.png')(image('broken'));
		assert.deepStrictEqual(applied, [undefined, 'https://example.com/error.png']);
	});

	it('drops a result which arrives after the image has changed', async () => {
		const applied = [];
		const follow = followImage(url => applied.push(url));
		const slow = follow(image('slow'));
		await follow('https://example.com/next.png');
		await slow;
		assert.strictEqual(applied.at(-1), 'https://example.com/next.png');
	});

	it('tries a failed image again when it is next given', async () => {
		statuses[image('flaky')] = 500;
		const applied = [];
		const follow = followImage(url => applied.push(url), 'https://example.com/error.png');
		await follow(image('flaky'));
		delete statuses[image('flaky')];
		await follow(image('flaky'));
		await follow(image('flaky'));
		assert.deepStrictEqual(applied, [undefined, 'https://example.com/error.png', dataUrl]);
		assert.strictEqual(requests.length, 2);
	});

	it('saves a successful image', async () => {
		await saveImage(image('good'));
		assert.deepStrictEqual(saved, [image('good')]);
		assert.ok(requests[0].authorization);
	});

	for (const status of [401, 404, 500]) {
		it(`doesn't save a ${status} response`, async () => {
			statuses[image('bad')] = status;
			await saveImage(image('bad'));
			assert.deepStrictEqual(saved, []);
		});
	}
});
