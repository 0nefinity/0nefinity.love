// Publish status must be looked up under the key the server stored it under (the resolved file,
// e.g. "unfoldingPi.html"), never under location.pathname ("/unfoldingPi"). The wiring is tested by
// behaviour: firePublish/pollPublish/checkPublishError run against fakes. Run: node tests/editor-publish-key/run.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '../../tools/editor.js'), 'utf8');
const grab = (name) => {
  const m = src.match(new RegExp('(async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n'));
  assert(m, name + '() missing in tools/editor.js');
  return m[0];
};

const publishEntry = new Function(grab('publishEntry') + '; return publishEntry;')();
const err = { state: 'error', error: 'live_ahead', final: true };
assert.deepStrictEqual(publishEntry({ publishes: { 'unfoldingPi.html': err } }, 'unfoldingPi.html'), err);
assert.strictEqual(publishEntry({ publishes: { 'unfoldingPi.html': err } }, '/unfoldingPi'), null);
assert.strictEqual(publishEntry({ publishes: {} }, 'unfoldingPi.html'), null);
assert.deepStrictEqual(publishEntry({ publish: err }, 'x.html'), err);

// Harness: real firePublish/pollPublish/checkPublishError, fake environment. Timers are queued and run by hand.
function harness(status, opts = {}) {
  const out = [];
  const timers = [];
  const env = {
    CFG: { draft: false }, pagePath: '/unfoldingPi', pubTimer: 1, pubPoll: 0, pubRetrying: false, pubRetryN: 0,
    pubWithDeps: false, st: {}, source: { file: 'unfoldingPi.html' },
    hideToast() {}, syncPause() {}, render() {}, refreshDraft() {}, flushed: async () => true,
    showToast: (m) => out.push('toast:' + m),
    api: async () => ({ ok: true, queued: true, file: 'unfoldingPi.html' }),
    request: async () => status,
    setTimeout: (f) => { timers.push(f); return timers.length; },
    clearTimeout() {},
    startPublish() {},
    console: { error() {} },
    Date,
  };
  Object.assign(env, opts);
  const names = Object.keys(env);
  const body = 'let {' + names.join(',') + '} = env;\n' +
    ['publishEntry', 'publishFailed', 'publishFinal', 'pollPublish', 'firePublish', 'checkPublishError'].map(grab).join('\n') +
    '\nconst realFailed = publishFailed, realFinal = publishFinal;' +
    '\npublishFailed = (m, d) => { out.push("failed:" + m + (d ? "|deps:" + d.join(",") : "")); return realFailed(m, d); };' +
    '\npublishFinal = (m) => { out.push("final:" + m); return realFinal(m); };' +
    '\nreturn { firePublish, checkPublishError, get pubTimer() { return pubTimer; } };';
  const api = new Function('env', 'out', body)(env, out);
  return { api, out, timers };
}
const drain = async (h, n = 3) => { for (let i = 0; i < n && h.timers.length; i++) await h.timers.shift()(); };

(async () => {
  // 1. wiring: the POST answers file=unfoldingPi.html, status has the error ONLY under that key,
  //    location path is /unfoldingPi. Using pagePath instead of the server file (old bug) never finds it.
  {
    const h = harness({ publish: { state: 'done', file: 'other.html' },
      publishes: { 'unfoldingPi.html': err, 'other.html': { state: 'done' } } });
    await h.api.firePublish(false);
    await drain(h);
    assert.deepStrictEqual(h.out, ['final:live_ahead', 'toast:nicht veröffentlicht: auf live wurde direkt geändert (live_ahead), bitte erst abgleichen']);
  }
  // 1b. non-final error carries deps through
  {
    const h = harness({ publishes: { 'unfoldingPi.html': { state: 'error', error: 'deps', deps: ['a.js'] } } });
    await h.api.firePublish(false);
    await drain(h, 1);
    assert.strictEqual(h.out[0], 'failed:deps|deps:a.js');
  }
  // 2. fail loud: no entry for our file (e.g. server restart lost its jobs) -> publishFailed and a new retry timer
  {
    const h = harness({ publishes: { 'other.html': { state: 'done' } } });
    await h.api.firePublish(false);
    await drain(h, 1);
    assert.deepStrictEqual(h.out, ['failed:Status der Seite fehlt']);
    assert.strictEqual(h.timers.length, 1, 'a retry timer must be armed after a missing status');
  }
  // 3. checkPublishError reads the status of its own file, not the global r.publish
  {
    const now = Date.now() / 1000;
    const mine = { state: 'error', error: 'boom', file: 'unfoldingPi.html', at: now };
    const h = harness({ publish: { state: 'done', file: 'other.html' }, publishes: { 'unfoldingPi.html': mine, 'other.html': { state: 'done', file: 'other.html', at: now } } });
    await h.api.checkPublishError();
    assert.deepStrictEqual(h.out, ['failed:boom'], 'own failed publish must show after another page published');
    // another page's error must not start anything here
    const h2 = harness({ publish: { state: 'error', error: 'x', file: 'other.html', at: now },
      publishes: { 'other.html': { state: 'error', error: 'x', file: 'other.html', at: now }, 'unfoldingPi.html': { state: 'done' } } });
    await h2.api.checkPublishError();
    assert.deepStrictEqual(h2.out, []);
    // final error: no pointless retry, publishFinal
    const h3 = harness({ publishes: { 'unfoldingPi.html': { state: 'error', error: 'live_ahead', final: true, file: 'unfoldingPi.html', at: now } } });
    await h3.api.checkPublishError();
    assert.strictEqual(h3.out[0], 'final:live_ahead');
    assert(!h3.out.some((x) => x.startsWith('failed:')));
    assert.strictEqual(h3.timers.length, 0);
  }
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
