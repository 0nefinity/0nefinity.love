const cp = require('child_process');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const WIN_CHROME = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
// Selbstenthalten (tower skript kopiert nur diese eine Datei); startet das Windows-Chrome (echte RTX 3070) wie tests/lib/browser.js
async function launch() {
    const port = 9400 + Math.floor(Math.random() * 500);
    const prof = 'C:\\Windows\\Temp\\wc-prof-tp-' + process.pid + '-' + port;
    const proc = cp.spawn(WIN_CHROME, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', '--enable-unsafe-webgpu', ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(' ') : []), 'about:blank'], { stdio: 'ignore' });
    let browser = null, lastErr;
    for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP('http://127.0.0.1:' + port); } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 500)); } }
    if (!browser) { proc.kill(); throw new Error('Windows-Chrome nicht erreichbar: ' + (lastErr && lastErr.message)); }
    const close = browser.close.bind(browser);
    browser.close = async () => { await close().catch(() => {}); proc.kill(); };
    return browser;
}
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9140';
(async () => {
    const browser = await launch();
    const p = await (await browser.newContext()).newPage();
    await p.goto(base + '/tests/tensor-probe/page.html');
    const r = await p.evaluate(async () => {
        let a = null;
        for (let i = 0; i < 5 && !a; i++) { a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!a) await new Promise(r => setTimeout(r, 500)); }
        if (!a) return { none: true };
        const cfg = a.subgroupMatrixConfigs ? [...a.subgroupMatrixConfigs].map(c => `${c.componentType}:${c.resultComponentType} M${c.M} N${c.N} K${c.K}`) : null;
        let compile = null;
        try { const d = await a.requestDevice({ requiredFeatures: ['subgroups', 'shader-f16'] }); const m = d.createShaderModule({ code: 'enable f16; enable subgroups; enable chromium_experimental_subgroup_matrix;\n@compute @workgroup_size(32) fn main() {}' }); const ci = await m.getCompilationInfo(); compile = ci.messages.map(x => x.type + ': ' + x.message); } catch (e) { compile = 'ERR ' + e.message; }
        let reqMat = null;
        try { await a.requestDevice({ requiredFeatures: ['chromium-experimental-subgroup-matrix'] }); reqMat = 'ok'; } catch (e) { reqMat = 'ERR ' + e.message; }
        return { compile, reqMat, info: { v: a.info.vendor, arch: a.info.architecture, d: a.info.description, sgMin: a.info.subgroupMinSize, sgMax: a.info.subgroupMaxSize }, features: [...a.features].sort(), cfg };
    });
    console.log('Browser', await browser.version());
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
})();
