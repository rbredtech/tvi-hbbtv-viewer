// End-to-end test of the built extension in a real, headless Chrome.
// Usage: yarn test   (builds first; Chrome binary can be overridden with CHROME_PATH)
// Serves a fake HbbTV app locally and drives Chrome via the DevTools protocol, no extra dependencies.
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const buildDir = path.join(repoRoot, 'build');
const chromeBin = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// the extension's service worker needs a moment after install before it receives webRequest events
const EXTENSION_WARMUP_MS = 1500;

if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    console.error(`no build found in ${buildDir}, run "yarn build" first`);
    process.exit(1);
}
if (!fs.existsSync(chromeBin)) {
    console.error(`Chrome not found at ${chromeBin}, set CHROME_PATH`);
    process.exit(1);
}

const appXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//HbbTV//1.1.1//EN" "http://www.hbbtv.org/dtd/HbbTV-1.1.1.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>hbbtv test app</title>
<script type="text/javascript" src="/app.js"></script>
</head>
<body>
<object id="appmgr" type="application/oipfApplicationManager"></object>
<object id="video" type="video/broadcast"></object>
<div id="out">app body</div>
</body></html>`;

const requests = [];
const server = http.createServer((req, res) => {
    requests.push({ url: req.url, ua: req.headers['user-agent'], dest: req.headers['sec-fetch-dest'], site: req.headers['sec-fetch-site'] });
    if (req.url.startsWith('/app.xhtml') || req.url.startsWith('/app2.xhtml')) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.hbbtv.xhtml+xml; charset=utf-8' });
        res.end(appXhtml);
    } else if (req.url.startsWith('/app.js')) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        res.end('window.appScriptRan = true;');
    } else if (req.url.startsWith('/plain.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>plain</body></html>');
    } else if (req.url.startsWith('/api/manifest')) {
        // DASH manifest without ".mpd" in its url, only recognizable by content type
        res.writeHead(200, { 'Content-Type': 'application/dash+xml' });
        res.end('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"/>');
    } else if (req.url.startsWith('/api/video')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end();
    } else {
        res.writeHead(404);
        res.end();
    }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Branded Chrome >= 137 ignores --load-extension, so the extension is loaded via CDP over a pipe (fd 3 in, fd 4 out).
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tvi-hbbtv-viewer-e2e-'));
const chrome = spawn(chromeBin, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let chromeStderr = '';
chrome.stderr.on('data', (data) => { chromeStderr += data; });

async function loadExtensionViaPipe() {
    const response = await new Promise((resolve) => {
        let buffer = '';
        chrome.stdio[4].on('data', (data) => {
            buffer += data;
            const messages = buffer.split('\0');
            buffer = messages.pop();
            for (const message of messages) {
                const parsed = JSON.parse(message);
                if (parsed.id === 1) {
                    resolve(parsed);
                }
            }
        });
        chrome.stdio[3].write(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: buildDir } }) + '\0');
    });
    if (response.error) {
        throw new Error(`loading extension failed: ${JSON.stringify(response.error)}`);
    }
}

async function devtoolsPort() {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 50; i++) {
        if (fs.existsSync(portFile)) {
            return fs.readFileSync(portFile, 'utf8').split('\n')[0];
        }
        await sleep(200);
    }
    throw new Error('devtools port not available\n' + chromeStderr);
}

let port;
const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const isExtensionWorker = (t) => t.type === 'service_worker' && t.url.endsWith('/background.bundle.js');
const isPluginPage = (t) => t.type === 'page' && t.url.includes('/plugin.html?');
const findAppFrame = (list) => list.find((t) => t.type === 'iframe' && t.url.startsWith(`${base}/app.xhtml`));

function connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let lastId = 0;
    const pending = new Map();
    ws.onmessage = (message) => {
        const parsed = JSON.parse(message.data);
        if (parsed.id && pending.has(parsed.id)) {
            pending.get(parsed.id)(parsed);
            pending.delete(parsed.id);
        }
    };
    const ready = new Promise((resolve) => { ws.onopen = resolve; });
    return {
        async send(method, params = {}) {
            await ready;
            const id = ++lastId;
            ws.send(JSON.stringify({ id, method, params }));
            return new Promise((resolve) => pending.set(id, resolve));
        },
        async eval(expression) {
            const response = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            return response.result?.exceptionDetails
                ? { error: response.result.exceptionDetails.exception?.description }
                : response.result?.result?.value;
        },
        close() { ws.close(); }
    };
}

async function evalIn(target, expression) {
    const session = connect(target.webSocketDebuggerUrl);
    try {
        return await session.eval(expression);
    } finally {
        session.close();
    }
}

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

try {
    await loadExtensionViaPipe();
    port = await devtoolsPort();

    let list = await targets();
    for (let i = 0; i < 30 && !list.some(isExtensionWorker); i++) {
        await sleep(200);
        list = await targets();
    }
    check('service worker registered', list.some(isExtensionWorker), list.map((t) => `${t.type} ${t.url}`));
    await sleep(EXTENSION_WARMUP_MS);

    const browserWs = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    const browser = connect(browserWs);

    // query string with "&" and a fragment: both must survive the round trip through the plugin page url
    const appUrl = `${base}/app.xhtml?a=1&b=two#frag`;
    await browser.send('Target.createTarget', { url: appUrl });
    await sleep(4000);

    list = await targets();
    const pluginPage = list.find(isPluginPage);
    check('hbbtv content-type redirected tab to plugin.html', pluginPage, list.map((t) => `${t.type} ${t.url}`));
    const pageTitle = pluginPage && await evalIn(pluginPage, 'document.title');
    check('address bar and title show the app url', pluginPage?.url.endsWith(`/plugin.html?${appUrl}`) && pageTitle === appUrl, { url: pluginPage?.url, pageTitle });

    const frame = findAppFrame(list);
    check('app loaded in iframe', frame?.url === appUrl, frame?.url);

    if (pluginPage) {
        const ui = await evalIn(pluginPage, `({
            bottomUi: !!document.getElementById('hbbtv-extension-bottom-ui'),
            remote: !!document.getElementById('power-button'),
            channels: document.querySelectorAll('.channel-list-item').length,
            location: document.getElementById('text-location')?.textContent
        })`);
        check('plugin page UI rendered (bottom ui, remote, channel list)', ui?.bottomUi && ui?.remote && ui?.channels > 0, ui);
        check('in-page extension reports iframe location to plugin page', ui?.location?.includes('/app.xhtml'), ui?.location);
    }

    if (frame) {
        await sleep(500);
        const state = await evalIn(frame, `({
            contentType: document.contentType,
            oipfObjectFactory: typeof window.oipfObjectFactory,
            ns: typeof window.HBBTV_POLYFILL_NS,
            appMgrOwnerApp: typeof document.getElementById('appmgr').getOwnerApplication,
            videoBroadcast: typeof document.getElementById('video').getChannelConfig
        })`);
        check('iframe rendered as xhtml (content-type rewritten)', state?.contentType === 'application/xhtml+xml', state?.contentType);
        check('hbbtv polyfill active in iframe', state?.oipfObjectFactory === 'object' && state?.ns === 'object' && state?.appMgrOwnerApp === 'function', state);
        check('video/broadcast object polyfilled', state?.videoBroadcast === 'function', state?.videoBroadcast);

        // a DASH manifest must be loaded by dash.js (fetch, dest "empty"), never by the video element itself (dest "video"),
        // also when the app changes the data url of an existing DASH object
        const before = requests.length;
        await evalIn(frame, `(async () => {
            const dashObject = document.createElement('object');
            dashObject.type = 'application/dash+xml';
            dashObject.data = '${base}/first.mpd';
            document.body.appendChild(dashObject);
            await new Promise((resolve) => setTimeout(resolve, 500));
            dashObject.data = '${base}/second.mpd';
            await new Promise((resolve) => setTimeout(resolve, 1000));
        })()`);
        const manifestRequests = requests.slice(before).filter((r) => r.url.endsWith('.mpd'));
        check('DASH manifest loaded by dash.js, also after data url change',
            ['/first.mpd', '/second.mpd'].every((url) => manifestRequests.some((r) => r.url === url && r.dest === 'empty'))
            && !manifestRequests.some((r) => r.dest === 'video'), manifestRequests);
        // dash.js retries the missing manifests, wait until it gave up so the retries don't leak into the user agent check
        for (let quietFor = 0, count = requests.length; quietFor < 1500 && count < before + 50;) {
            await sleep(250);
            quietFor = requests.length === count ? quietFor + 250 : 0;
            count = requests.length;
        }
    }

    // user agent override, sent from the plugin page like the bottom UI "save" button does
    const testUa = 'HbbTV/1.5.1 (+DRM; TVI; E2E; 1.0; 1.0;) CE-HTML/1.0';
    {
        const pluginTab = (await targets()).find(isPluginPage);
        const page = connect(pluginTab.webSocketDebuggerUrl);
        const before = requests.length;
        // the tab reloads, so the response to this message never arrives
        page.eval(`chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: ${JSON.stringify(testUa)} } })`);
        await sleep(4000);
        page.close();
        const after = requests.slice(before);
        check('user agent header overridden for app requests', after.length > 0 && after.every((r) => r.ua === testUa), after);
        const reloadedFrame = findAppFrame(await targets());
        const ua = reloadedFrame && await evalIn(reloadedFrame, 'navigator.userAgent');
        check('navigator.userAgent overridden in iframe', ua === testUa, ua);
    }

    // non-hbbtv pages must be left alone
    const beforePlain = requests.length;
    const plainTarget = (await browser.send('Target.createTarget', { url: `${base}/plain.html` })).result.targetId;
    await sleep(2000);
    const plainTab = (await targets()).find((t) => t.id === plainTarget);
    check('plain html page not redirected', plainTab?.url === `${base}/plain.html`, plainTab?.url);
    check('plain page keeps default user agent', requests.slice(beforePlain).every((r) => !r.ua.includes('HbbTV')), requests.slice(beforePlain));

    {
        const worker = (await targets()).find(isExtensionWorker);
        const iconResult = await evalIn(worker, `chrome.tabs.query({}).then((tabs) => Promise.all([
            chrome.action.setIcon({ tabId: tabs[0].id, path: { 16: 'icon-active-16.png', 32: 'icon-active-32.png' } }),
            chrome.action.setIcon({ tabId: tabs[0].id, path: { 16: 'icon-inactive-16.png', 32: 'icon-inactive-32.png' } })
        ])).then(() => 'ok', (e) => String(e))`);
        check('toolbar icons load (active + inactive)', iconResult === 'ok', iconResult);
        const stored = await evalIn(worker, 'chrome.storage.session.get(null)');
        const rules = await evalIn(worker, 'chrome.declarativeNetRequest.getSessionRules()');
        check('per-tab state stored in storage.session', stored && Object.keys(stored).some((k) => k.startsWith('knownUrl:')), stored);
        check('per-tab user agent session rule present', Array.isArray(rules) && rules.length === 1, rules);
    }

    // stop the service worker, then reload the plugin tab: state must come back from storage.session
    {
        const pluginTab = (await targets()).find(isPluginPage);
        const page = connect(pluginTab.webSocketDebuggerUrl);
        await page.send('ServiceWorker.enable');
        await page.send('ServiceWorker.stopAllWorkers');
        await sleep(1000);
        const workerStopped = !(await targets()).some(isExtensionWorker);
        const before = requests.length;
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const reloadedFrame = findAppFrame(await targets());
        const state = reloadedFrame && await evalIn(reloadedFrame, '({ ua: navigator.userAgent, oipf: typeof window.oipfObjectFactory })');
        check('after service worker stop: app reloaded with polyfill and user agent',
            workerStopped && state?.oipf === 'object' && state?.ua === testUa && requests.slice(before).every((r) => r.ua === testUa),
            { workerStopped, state, requests: requests.slice(before) });
    }

    // simulated browser restart: session state wiped, a reload must restore the app from the url alone
    {
        list = await targets();
        await evalIn(list.find(isExtensionWorker), 'chrome.storage.session.clear()');
        const page = connect(list.find(isPluginPage).webSocketDebuggerUrl);
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const reloadedFrame = findAppFrame(await targets());
        const oipf = reloadedFrame && await evalIn(reloadedFrame, 'typeof window.oipfObjectFactory');
        check('reload with empty session state: app and polyfill restored from url', reloadedFrame?.url === appUrl && oipf === 'object', { frame: reloadedFrame?.url, oipf });
    }

    // popup "enforce plugin" toggle on a non-hbbtv page, then switch it off again
    {
        const pluginTab = (await targets()).find(isPluginPage);
        const page = connect(pluginTab.webSocketDebuggerUrl);
        const plainTabId = await page.eval(`chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.url === ${JSON.stringify(`${base}/plain.html`)}).id)`);
        await page.eval(`chrome.runtime.sendMessage({ type: 'setPopupState', tabId: ${plainTabId}, message: { forcePlugin: true } })`);
        await sleep(2500);
        list = await targets();
        const forced = list.find((t) => t.id === plainTarget);
        const forcedFrame = list.find((t) => t.type === 'iframe' && t.url === `${base}/plain.html`);
        const oipf = forcedFrame && await evalIn(forcedFrame, 'typeof window.oipfObjectFactory');
        const popupState = await page.eval(`chrome.runtime.sendMessage({ type: 'getPopupState', tabId: ${plainTabId} })`);
        check('popup force plugin: tab shows plugin.html with polyfilled iframe',
            forced?.url.endsWith(`/plugin.html?${base}/plain.html`) && oipf === 'object' && popupState?.forcePlugin === true,
            { url: forced?.url, oipf, popupState });
        await page.eval(`chrome.runtime.sendMessage({ type: 'setPopupState', tabId: ${plainTabId}, message: { forcePlugin: false } })`);
        await sleep(2000);
        page.close();
        const restored = (await targets()).find((t) => t.id === plainTarget);
        check('popup force plugin off: original url restored', restored?.url === `${base}/plain.html`, restored?.url);
    }

    // navigation inside the app iframe: the address bar follows it, a reload or user agent change stays on the current page
    {
        const page2Url = `${base}/app2.xhtml?page=2`;
        const findPage2Frame = (targetList) => targetList.find((t) => t.type === 'iframe' && t.url.startsWith(page2Url));
        const pluginPageState = async () => {
            const pluginTab = (await targets()).find(isPluginPage);
            return { url: pluginTab?.url, title: pluginTab && await evalIn(pluginTab, 'document.title') };
        };

        await evalIn(findAppFrame(await targets()), `setTimeout(() => { location.href = ${JSON.stringify(page2Url)}; }, 0)`);
        await sleep(2000);
        const afterNavigation = await pluginPageState();
        check('address bar follows navigation inside the app iframe',
            afterNavigation.url?.endsWith(`/plugin.html?${page2Url}`) && afterNavigation.title === page2Url, afterNavigation);

        const routeUrl = `${page2Url}#route`;
        await evalIn(findPage2Frame(await targets()), `location.hash = 'route'`);
        await sleep(500);
        const afterHashChange = await pluginPageState();
        check('address bar follows hash changes inside the app iframe',
            afterHashChange.url?.endsWith(`/plugin.html?${routeUrl}`) && afterHashChange.title === routeUrl, afterHashChange);

        const page = connect((await targets()).find(isPluginPage).webSocketDebuggerUrl);
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const reloadedFrame = findPage2Frame(await targets());
        const oipf = reloadedFrame && await evalIn(reloadedFrame, 'typeof window.oipfObjectFactory');
        check('reload returns to the page shown in the app iframe', reloadedFrame?.url === routeUrl && oipf === 'object', { frame: reloadedFrame?.url, oipf });

        const uaPage = connect((await targets()).find(isPluginPage).webSocketDebuggerUrl);
        // the tab reloads, so the response to this message never arrives
        uaPage.eval(`chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: ${JSON.stringify(testUa)} } })`);
        await sleep(3000);
        uaPage.close();
        const frameAfterUa = findPage2Frame(await targets());
        check('user agent change reloads the page shown in the app iframe', frameAfterUa?.url === routeUrl, frameAfterUa?.url);
    }

    // broadcast video url from the bottom panel: saved with its button, reloads the app, applies to all tabs, empty restores the default
    {
        const findViewerAppFrame = (targetList) => targetList.find((t) => t.type === 'iframe' && t.url.startsWith(`${base}/app`));
        const broadcastVideoSrc = async (frame) => frame && evalIn(frame, `document.querySelector('#video video')?.src`);
        const saveInPanel = async (url) => {
            const page = connect((await targets()).find(isPluginPage).webSocketDebuggerUrl);
            // the tab reloads, so the click's evaluation may never answer
            page.eval(`document.getElementById('input-broadcastvideo').value = ${JSON.stringify(url)};
                document.getElementById('input-broadcastvideo-save').click();`);
            await sleep(3000);
            page.close();
        };

        const mp4Url = `${base}/broadcast.mp4`;
        await saveInPanel(mp4Url);
        let list = await targets();
        const srcAfterSave = await broadcastVideoSrc(findViewerAppFrame(list));
        const panelValue = await evalIn(list.find(isPluginPage), `document.getElementById('input-broadcastvideo').value`);
        check('broadcast video url saved in panel replaces the video after reload', srcAfterSave === mp4Url && panelValue === mp4Url, { srcAfterSave, panelValue });

        const otherTab = (await browser.send('Target.createTarget', { url: `${base}/app.xhtml?other=tab` })).result.targetId;
        await sleep(3000);
        const otherFrame = (await targets()).find((t) => t.type === 'iframe' && t.url === `${base}/app.xhtml?other=tab`);
        const otherSrc = await broadcastVideoSrc(otherFrame);
        check('broadcast video url applies to other tabs', otherSrc === mp4Url, otherSrc);
        await browser.send('Target.closeTarget', { targetId: otherTab });

        // dash.js loads the manifest from the app page (same-origin fetch); the video element would load it with dest "video".
        // The service worker's content type check is a fetch too, but not a same-origin one.
        const playedThroughDashJs = (manifestRequests) => manifestRequests.some((r) => r.dest === 'empty' && r.site === 'same-origin')
            && !manifestRequests.some((r) => r.dest === 'video');

        let before = requests.length;
        await saveInPanel(`${base}/broadcast.mpd?token=1`);
        const mpdRequests = requests.slice(before).filter((r) => r.url.startsWith('/broadcast.mpd'));
        check('DASH broadcast video url (.mpd) is played through dash.js', playedThroughDashJs(mpdRequests), mpdRequests);

        before = requests.length;
        await saveInPanel(`${base}/api/manifest?id=1`);
        const manifestRequests = requests.slice(before).filter((r) => r.url.startsWith('/api/manifest'));
        check('DASH broadcast video url recognized by content type is played through dash.js', playedThroughDashJs(manifestRequests), manifestRequests);

        const videoApiUrl = `${base}/api/video?id=1`;
        await saveInPanel(videoApiUrl);
        const videoApiSrc = await broadcastVideoSrc(findViewerAppFrame(await targets()));
        check('broadcast video url with a video content type is played natively', videoApiSrc === videoApiUrl, videoApiSrc);

        const page = connect((await targets()).find(isPluginPage).webSocketDebuggerUrl);
        const rejected = await page.eval(`chrome.runtime.sendMessage({ type: 'broadcastVideoUrl', data: { url: 'javascript:alert(1)' } })`);
        page.close();
        const worker = (await targets()).find(isExtensionWorker);
        const stored = await evalIn(worker, `chrome.storage.local.get('broadcastVideo')`);
        check('invalid broadcast video url rejected',
            rejected?.type === 'error' && stored?.broadcastVideo?.url === videoApiUrl && stored?.broadcastVideo?.isDash === false, { rejected, stored });

        await saveInPanel('');
        const defaultSrc = await broadcastVideoSrc(findViewerAppFrame(await targets()));
        const storedAfterClear = await evalIn((await targets()).find(isExtensionWorker), `chrome.storage.local.get(null)`);
        check('empty broadcast video url restores the default video',
            defaultSrc?.startsWith('https://videos.pexels.com/') && !('broadcastVideo' in (storedAfterClear || {})), { defaultSrc, storedAfterClear });
    }

    // closing a tab cleans up its state and user agent rule
    {
        const pluginTab = (await targets()).find(isPluginPage);
        await browser.send('Target.closeTarget', { targetId: pluginTab.id });
        await sleep(1000);
        const worker = (await targets()).find(isExtensionWorker);
        const rules = await evalIn(worker, 'chrome.declarativeNetRequest.getSessionRules()');
        const stored = await evalIn(worker, 'chrome.storage.session.get(null)');
        check('closed tab: session rule and user agent state removed',
            rules?.length === 0 && !Object.keys(stored || {}).some((k) => k.startsWith('userAgent:')), { rules, stored });
    }
    browser.close();
} catch (error) {
    check('test run', false, String(error.stack || error));
} finally {
    chrome.kill();
    server.close();
    // Chrome may still hold files in the profile for a moment after being killed
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '\n      ' + JSON.stringify(r.detail)}`);
}
console.log(failed.length ? `${failed.length} failed` : 'all passed');
process.exit(failed.length ? 1 : 0);
