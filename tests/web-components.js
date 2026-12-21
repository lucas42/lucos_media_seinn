import { JSDOM } from 'jsdom';
import assert from 'assert';
import { describe, it } from 'mocha';
import fs from "fs";
import path from "path";
import { pathToFileURL, fileURLToPath } from "url";

// Required for __dirname in ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Only works in Node >= v14.6.0 with --expose-gc
if (typeof global.gc !== 'function') {
	throw new Error('Run the test with --expose-gc flag: node --expose-gc ./node_modules/mocha/bin/mocha');
}

// Load tag names from file names in ../src/client/components
const componentsDir = path.join(__dirname, "../src/client/components");

// Custom element names must be lowercase, start with a letter, contain at
// least one hyphen, and use only letters, digits, and hyphens.  Validating
// here ensures only legitimate component names flow to document.createElement
// further down — any non-component file accidentally placed in the directory
// will be skipped rather than passed as an unvalidated string to a DOM API.
const componentTags = fs.readdirSync(componentsDir)
	.filter(f => f.endsWith(".js"))
	.map(f => f.replace(/\.js$/, ""))
	.filter(tag => /^[a-z][a-z0-9-]*-[a-z0-9][a-z0-9-]*$/.test(tag));

// Shared JSDOM instance for component registration
const bootstrapDOM = new JSDOM(``, {
	url: "http://localhost/",
	runScripts: "dangerously",
	resources: "usable",
});

// Inject DOM globals into Node.js (HTMLElement, HTMLFormElement, etc.)
global.window = bootstrapDOM.window;
global.document = bootstrapDOM.window.document;
global.HTMLElement = bootstrapDOM.window.HTMLElement;
global.HTMLFormElement = bootstrapDOM.window.HTMLFormElement;
global.customElements = bootstrapDOM.window.customElements;
global.Node = bootstrapDOM.window.Node;
global.Event = bootstrapDOM.window.Event;

/**
 * Hacky workaround for components which call `querySelector`
 * JSDom's implementation of `querySelector` persists various references under the hood, so replace it with a no-op function
 **/
global.window.Element.prototype.querySelector = () => null;
global.window.Document.prototype.querySelector = () => null;

// Stub AudioContext to prevent ReferenceError
global.AudioContext = class {
	constructor() {
		this.sampleRate = 44100;
	}
	close() {}
	resume() {}
	createGain() {
		return { 
			gain: { value: 1 },
			connect: destination => {return null},
		};
	}
};

/**
 * Regression test: custom element constructors must NOT call setAttribute,
 * appendChild, or any other DOM-mutating method.  The Custom Elements V1 spec
 * only permits these in connectedCallback (or later lifecycle methods).
 * document.createElement enforces this restriction and throws
 * "The result must not have attributes" if violated; `new Constructor()`
 * bypasses it, so only this test catches the bug.
 */
describe("Web Component createElement safety", function () {
	for (const tag of componentTags) {
		it(`<${tag}> can be created via document.createElement without throwing`, async function () {
			const modulePath = path.resolve(componentsDir, `${tag}.js`);
			await import(pathToFileURL(modulePath).href);
			// This is the call that throws if the constructor sets attributes.
			assert.doesNotThrow(() => document.createElement(tag));
		});
	}
});

/**
 * jsdom >= 30.1 caches selector-matching state (e.g. for `:focus` rules in shadow styles) and only
 * clears it on a focus change, so removed elements stay reachable.  Cycling focus on a throwaway input
 * makes jsdom drop that state.  Real browsers don't need this.
 */
function releaseJsdomSelectorCache() {
	const input = document.createElement("input");
	document.body.appendChild(input);
	input.focus();
	input.blur();
	input.remove();
}

describe("Web Component Garbage Collection Test", function () {
	const gcLimitInSeconds = 3;
	this.timeout((1 + gcLimitInSeconds)*1000); // Allow enough time for module import and Garbage Collection

	// jsdom >= 30.1 also retains the first element attached to the document, so attach a throwaway one first
	before(async () => {
		const tag = componentTags[0];
		await import(pathToFileURL(path.resolve(componentsDir, `${tag}.js`)).href);
		const element = new (customElements.get(tag))();
		document.body.appendChild(element);
		document.body.removeChild(element);
		releaseJsdomSelectorCache();
	});

	for (const tag of componentTags) {
		it(`Should allow <${tag}> to be garbage collected`, done => {
			let timeoutId, intervalId;
			(async () => {
				let resolveDone;
				const waitUntilDone = new Promise(r => resolveDone = r); // Use of a promise here, rather than relying on timeouts keeps node in an idle state, so garbage collection has a better chance to run

				const modulePath = path.resolve(componentsDir, `${tag}.js`);
				await import(pathToFileURL(modulePath).href);

				const registry = new FinalizationRegistry(() => {
						clearTimeout(timeoutId);
						clearInterval(intervalId);
						resolveDone();
						done();
				});
				const constructor = customElements.get(tag);
				if (!constructor) throw new Error(`Can't get constructor for element <${tag}>`);
				let element = new constructor();
				document.body.appendChild(element);
				document.body.removeChild(element);
				releaseJsdomSelectorCache();

				registry.register(element, tag);
	
				timeoutId = setTimeout(() => {
						clearInterval(intervalId);
						done(new Error(`<${tag}> element was not garbage collected in ${gcLimitInSeconds} seconds`));
				}, gcLimitInSeconds*1000);

				// Remove reference
				element = null;

				// A single pass doesn't guarantee collection, so keep asking until the deadline.
				intervalId = setInterval(() => global.gc(), 100);
				await waitUntilDone;
			})().catch(error => {
				if (timeoutId) clearTimeout(timeoutId);
				clearInterval(intervalId);
				done(error);
			});
		});
	};
});
