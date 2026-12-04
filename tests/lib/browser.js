// Browser fuer die Tests starten. Standard: playwright-Chromium (CHROME_PATH optional).
// WIN_CHROME=1 (nur auf dem Blade, per `tower skript`): das Windows-Chrome der Maschine, ueber CDP aus WSL gestartet.
// Nur das hat auf dem Blade einen echten WebGPU-Adapter (RTX 3070, D3D12). Das Linux-Chromium in WSL liefert ohne
// Flag keinen Adapter und mit --enable-unsafe-webgpu nur SwiftShader (CPU, Messwerte wertlos).
const cp = require('child_process');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const WIN_CHROME = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';

async function launchWin(extraArgs = []) {
    const port = 9400 + Math.floor(Math.random() * 500);
    const prof = 'C:\\Windows\\Temp\\wc-prof-g01-' + process.pid + '-' + port;
    const proc = cp.spawn(WIN_CHROME, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', '--enable-unsafe-webgpu', ...extraArgs, 'about:blank'], { stdio: 'ignore' });
    let browser = null, lastErr;
    for (let i = 0; i < 60 && !browser; i++) {
        try { browser = await chromium.connectOverCDP('http://127.0.0.1:' + port); } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 500)); }
    }
    if (!browser) { proc.kill(); throw new Error('Windows-Chrome nicht erreichbar: ' + (lastErr && lastErr.message)); }
    const close = browser.close.bind(browser);
    browser.close = async () => { await close().catch(() => {}); proc.kill(); };
    return browser;
}

async function launch(extraArgs = []) {
    if (process.env.CHROME_ARGS) extraArgs = [...extraArgs, ...process.env.CHROME_ARGS.split(' ')];
    if (process.env.WIN_CHROME === '1') return launchWin(extraArgs);
    const opts = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
    if (extraArgs.length) opts.args = extraArgs;
    return chromium.launch(opts);
}

module.exports = { launch };
