// Publish status must be looked up under the key the server stored it under (the resolved file,
// e.g. "unfoldingPi.html"), never under location.pathname ("/unfoldingPi"). Run: node tests/editor-publish-key/run.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '../../tools/editor.js'), 'utf8');
const m = src.match(/function publishEntry\([^)]*\) \{[\s\S]*?\n  \}\n/);
assert(m, 'publishEntry() missing in tools/editor.js');
const publishEntry = new Function(m[0] + '; return publishEntry;')();

// server shape: POST publish answers {file: rel}, GET status {publishes: {rel: job}}
const err = { state: 'error', error: 'live_ahead', final: true };
assert.deepStrictEqual(publishEntry({ publishes: { 'unfoldingPi.html': err } }, 'unfoldingPi.html'), err);
// wrong key (old behaviour: pathname) must not read as success
assert.strictEqual(publishEntry({ publishes: { 'unfoldingPi.html': err } }, '/unfoldingPi'), null);
assert.strictEqual(publishEntry({ publishes: {} }, 'unfoldingPi.html'), null);
// old servers send only r.publish
assert.deepStrictEqual(publishEntry({ publish: err }, 'x.html'), err);
// the page source must pass the server's file to pollPublish
assert(/pollPublish\(0,\s*pubFile/.test(src), 'firePublish must hand the server file key to pollPublish');
assert(!/publishes\[CFG\.draft \? '\*' : pagePath\]/.test(src), 'status lookup by location.pathname is back');
console.log('ok');
