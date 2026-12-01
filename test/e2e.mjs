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
<script type="text/javascript">//<![CDATA[
window.seenInHead = { oipf: typeof window.oipfObjectFactory, hbbtvUa: /HbbTV/.test(navigator.userAgent) };
window.redKeys = 0;
document.addEventListener('keydown', function (event) { if (event.keyCode === 403) { window.redKeys++; window.redKeyTarget = event.target.localName; } });
//]]></script>
<script type="text/javascript" src="/app.js"></script>
</head>
<body>
<object id="appmgr" type="application/oipfApplicationManager"></object>
<object id="video" type="video/broadcast"></object>
<script type="text/javascript">//<![CDATA[
window.seenInBody = { inline: { appMgr: typeof document.getElementById('appmgr').getOwnerApplication, video: typeof document.getElementById('video').setFullScreen } };
//]]></script>
<script type="text/javascript" src="/body.js"></script>
<div id="out">app body</div>
</body></html>`;

const requests = [];
// set once the extension is loaded, for the page that tries to frame the viewer UI
let extensionOrigin = '';
const server = http.createServer((req, res) => {
    // the browser's own favicon request can arrive late, after the next check started; it is not an app request
    if (req.url !== '/favicon.ico') {
        requests.push({ url: req.url, ua: req.headers['user-agent'], dest: req.headers['sec-fetch-dest'], site: req.headers['sec-fetch-site'] });
    }
    if (req.url.startsWith('/app.xhtml') || req.url.startsWith('/app2.xhtml')) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.hbbtv.xhtml+xml; charset=utf-8' });
        res.end(appXhtml);
    } else if (req.url.startsWith('/app.js')) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        // what the app's first script sees while the page is still being parsed
        res.end('window.appScriptRan = true; window.seenWhileParsing = { oipf: typeof window.oipfObjectFactory, channel: window.HBBTV_POLYFILL_NS && window.HBBTV_POLYFILL_NS.currentChannel.name };');
    } else if (req.url.startsWith('/body.js')) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        // apps start from a script after their <object> elements, before DOMContentLoaded
        res.end(`window.seenInBody.external = { appMgr: typeof document.getElementById('appmgr').getOwnerApplication, video: typeof document.getElementById('video').setFullScreen };`);
    } else if (req.url.startsWith('/plain.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>plain</body></html>');
    } else if (req.url.startsWith('/frame-ui.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body><iframe src="${extensionOrigin}/plugin.html"></iframe></body></html>`);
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
// same server, different origin
const otherOrigin = `http://localhost:${server.address().port}`;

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
// the viewer UI is an extension page framed inside the app page
const isUiFrame = (t) => t.type === 'iframe' && t.url.startsWith('chrome-extension://') && t.url.endsWith('/plugin.html');
const tabById = (list, targetId) => list.find((t) => t.id === targetId);
const uiFrameOf = (list, tabTargetId) => list.find((t) => isUiFrame(t) && t.parentId === tabTargetId);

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

// for actions that reload the tab: the evaluation may never answer, so don't wait for it
async function fireIn(target, expression, settleMs) {
    const session = connect(target.webSocketDebuggerUrl);
    session.eval(expression);
    await sleep(settleMs);
    session.close();
}

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });
const objectsPolyfilled = (seen) => ['inline', 'external'].every((script) => seen?.[script]?.appMgr === 'function' && seen?.[script]?.video === 'function');

try {
    await loadExtensionViaPipe();
    port = await devtoolsPort();

    let list = await targets();
    for (let i = 0; i < 30 && !list.some(isExtensionWorker); i++) {
        await sleep(200);
        list = await targets();
    }
    check('service worker registered', list.some(isExtensionWorker), list.map((t) => `${t.type} ${t.url}`));
    // URL.origin is "null" for chrome-extension: urls
    extensionOrigin = `chrome-extension://${new URL(list.find(isExtensionWorker).url).host}`;
    await sleep(EXTENSION_WARMUP_MS);

    const browserWs = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    const browser = connect(browserWs);

    const appUrl = `${base}/app.xhtml?a=1&b=two#frag`;
    const appTab = (await browser.send('Target.createTarget', { url: appUrl })).result.targetId;
    await sleep(4000);
    const appPage = () => targets().then((l) => tabById(l, appTab));
    const appUi = () => targets().then((l) => uiFrameOf(l, appTab));

    list = await targets();
    check('hbbtv app opens in the tab at its own url', tabById(list, appTab)?.url === appUrl, list.map((t) => `${t.type} ${t.url}`));

    {
        await sleep(500);
        const state = await evalIn(await appPage(), `({
            contentType: document.contentType,
            oipfObjectFactory: typeof window.oipfObjectFactory,
            ns: typeof window.HBBTV_POLYFILL_NS,
            appMgrOwnerApp: typeof document.getElementById('appmgr').getOwnerApplication,
            videoBroadcast: typeof document.getElementById('video').getChannelConfig
        })`);
        check('app rendered as xhtml (content-type rewritten)', state?.contentType === 'application/xhtml+xml', state?.contentType);
        check('hbbtv polyfill active in the app page', state?.oipfObjectFactory === 'object' && state?.ns === 'object' && state?.appMgrOwnerApp === 'function', state);
        check('video/broadcast object polyfilled', state?.videoBroadcast === 'function', state?.videoBroadcast);
    }

    // Chrome blocks unmuted autoplay until the user interacted with the page (DevTools evaluations don't count),
    // so media starts muted and gets its sound with the first real key press
    {
        const mutedState = `({
            broadcast: document.querySelector('#video video')?.muted,
            avControl: document.querySelector('#autoplay-test video')?.muted,
            activated: navigator.userActivation.hasBeenActive
        })`;
        const before = await evalIn(await appPage(), `(async () => {
            const avObject = document.createElement('object');
            avObject.id = 'autoplay-test';
            avObject.type = 'video/mp4';
            avObject.data = '${base}/autoplay-test.mp4';
            document.body.appendChild(avObject);
            await new Promise((resolve) => setTimeout(resolve, 100));
            avObject.play(1);
            await new Promise((resolve) => setTimeout(resolve, 300));
            return ${mutedState};
        })()`);
        check('blocked autoplay falls back to muted playback (broadcast video and app-started video)',
            before?.activated === false && before?.broadcast === true && before?.avControl === true, before);
        const page = connect((await appPage()).webSocketDebuggerUrl);
        for (const type of ['keyDown', 'keyUp']) {
            await page.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
        }
        const after = await page.eval(mutedState);
        page.close();
        check('first user key press unmutes the media', after?.activated === true && after?.broadcast === false && after?.avControl === false, after);
    }

    {
        const uiFrameElement = await evalIn(await appPage(), `(() => {
            const frame = document.getElementById('tvi-hbbtv-viewer-ui');
            return frame && { inHtml: frame.parentNode === document.documentElement, zIndex: getComputedStyle(frame).zIndex, src: frame.src,
                bodyClip: getComputedStyle(document.body).clipPath };
        })()`);
        check('viewer UI iframe added to <html> behind the app, app clipped to its 1280x720 body',
            uiFrameElement?.inHtml && uiFrameElement.zIndex === '-1' && uiFrameElement.src.endsWith('/plugin.html') && uiFrameElement.bodyClip === 'inset(0px)', uiFrameElement);
        const ui = await evalIn(await appUi(), `({
            bottomUi: !!document.getElementById('hbbtv-extension-bottom-ui'),
            remote: !!document.getElementById('power-button'),
            channels: document.querySelectorAll('.channel-list-item').length,
            background: getComputedStyle(document.body).backgroundColor
        })`);
        check('viewer UI rendered with a transparent background (bottom ui, remote, channel list)',
            ui?.bottomUi && ui?.remote && ui?.channels > 0 && ui?.background === 'rgba(0, 0, 0, 0)', ui);
    }

    // remote control: the app registers the navigation keyset, the OK button lights up and its click reaches the app as a key event
    {
        await evalIn(await appPage(), `(() => {
            window.receivedKeys = [];
            document.addEventListener('keydown', (event) => window.receivedKeys.push(event.keyCode));
            document.getElementById('appmgr').getOwnerApplication(document).privateData.keyset.setValue(0x10);
        })()`);
        await sleep(500);
        const okButton = await evalIn(await appUi(), `(() => {
            const button = document.querySelector('#remote .navigation.ok');
            const enabled = button && !button.classList.contains('inactive');
            button && button.click();
            return enabled;
        })()`);
        await sleep(300);
        const receivedKeys = await evalIn(await appPage(), 'window.receivedKeys');
        check('remote control button enabled by the app keyset sends its key to the app', okButton === true && receivedKeys?.includes(13), { okButton, receivedKeys });
    }

    // a mouse click on the remote focuses the viewer UI iframe; its key must still reach the element the app focused
    {
        const page = connect((await appPage()).webSocketDebuggerUrl);
        // the default headless window is smaller than app and remote
        await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
        const focusedBefore = await page.eval(`(() => {
            const button = document.createElementNS('http://www.w3.org/1999/xhtml', 'button');
            button.id = 'focused-button';
            button.setAttribute('style', 'position: absolute; top: 0; left: 0;');
            button.addEventListener('keydown', (event) => { window.focusedButtonKeys = (window.focusedButtonKeys || []).concat(event.keyCode); });
            document.body.appendChild(button);
            window.scrollTo(0, 0);
            button.focus({ preventScroll: true });
            return document.activeElement.id;
        })()`);
        const frameRect = await page.eval(`JSON.parse(JSON.stringify(document.getElementById('tvi-hbbtv-viewer-ui').getBoundingClientRect()))`);
        const okRect = await evalIn(await appUi(), `JSON.parse(JSON.stringify(document.querySelector('#remote .navigation.ok').getBoundingClientRect()))`);
        const x = frameRect.left + okRect.left + okRect.width / 2, y = frameRect.top + okRect.top + okRect.height / 2;
        for (const type of ['mousePressed', 'mouseReleased']) {
            await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        }
        await sleep(300);
        const after = await page.eval(`({ keys: window.focusedButtonKeys, active: document.activeElement && document.activeElement.id })`);
        page.close();
        check('remote control click keeps the app focus, its key reaches the focused element', focusedBefore === 'focused-button' && after?.keys?.includes(13) && after?.active === 'focused-button', { focusedBefore, after });
    }

    // the channel list overlaps the app area, so the UI iframe moves in front of the app while it is open
    {
        const zIndex = async () => evalIn(await appPage(), `getComputedStyle(document.getElementById('tvi-hbbtv-viewer-ui')).zIndex`);
        await evalIn(await appUi(), `document.getElementById('channel-list-button').click()`);
        await sleep(300);
        const open = await zIndex();
        await evalIn(await appUi(), `document.getElementById('channel-list-button').click()`);
        await sleep(300);
        const closed = await zIndex();
        check('channel list brings the viewer UI in front of the app and back', open === '2147483647' && closed === '-1', { open, closed });
    }

    {
        // a DASH manifest must be loaded by dash.js (fetch, dest "empty"), never by the video element itself (dest "video"),
        // also when the app changes the data url of an existing DASH object
        const before = requests.length;
        await evalIn(await appPage(), `(async () => {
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

    // without a saved user agent, app pages get a standard HbbTV user agent, in the page and in request headers
    const defaultUa = 'HbbTV/1.2.1 (+DRM;Samsung;SmartTV2015;T-HKM6DEUC-1490.3;;) HbbTVEmulator';
    {
        const pageUa = await evalIn(await appPage(), 'navigator.userAgent');
        const panelUa = await evalIn(await appUi(), `document.getElementById('input-useragent').value`);
        const page = connect((await appPage()).webSocketDebuggerUrl);
        const before = requests.length;
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const reloadRequests = requests.slice(before);
        check('default HbbTV user agent in the app page, the panel and all request headers (also the main document)',
            pageUa === defaultUa && panelUa === defaultUa && reloadRequests.some((r) => r.url.startsWith('/app.xhtml')) && reloadRequests.every((r) => r.ua === defaultUa),
            { pageUa, panelUa, reloadRequests });
        // only while the service worker runs: after Chrome stopped it, waking it up can take longer than the app's first script
        const seenWhileParsing = await evalIn(await appPage(), 'window.seenWhileParsing');
        check('polyfill and config available to the app\'s scripts while the page is parsed',
            seenWhileParsing?.oipf === 'object' && seenWhileParsing?.channel === 'FS 1', seenWhileParsing);

        // after the first visit, the app page is registered for the early polyfill, which runs before inline head scripts
        const registered = await evalIn((await targets()).find(isExtensionWorker), 'chrome.scripting.getRegisteredContentScripts()');
        const seenInHead = await evalIn(await appPage(), 'window.seenInHead');
        check('app page registered for the early polyfill, inline head scripts see polyfill and user agent',
            registered?.[0]?.matches?.includes('http://127.0.0.1/app.xhtml*') && seenInHead?.oipf === 'object' && seenInHead?.hbbtvUa === true,
            { matches: registered?.[0]?.matches, seenInHead });

        // early polyfill and injection on commit both ran, the polyfill must still be set up only once
        const page2 = connect((await appPage()).webSocketDebuggerUrl);
        for (const type of ['keyDown', 'keyUp']) {
            await page2.send('Input.dispatchKeyEvent', { type, key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 });
        }
        const redKeys = await page2.eval('window.redKeys');
        const redKeyTarget = await page2.eval('window.redKeyTarget');
        page2.close();
        check('polyfill set up once despite early and commit injection (one key press, one key event)', redKeys === 1, redKeys);
        // apps read attributes of the event target, as on a TV it is the focused element, not the document
        check('key events from the polyfill target the focused element', redKeyTarget === 'body', redKeyTarget);
    }

    // user agent override, sent from the viewer UI like its "save" button does
    const testUa = 'HbbTV/1.5.1 (+DRM; TVI; E2E; 1.0; 1.0;) CE-HTML/1.0';
    {
        const before = requests.length;
        await fireIn(await appUi(), `chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: ${JSON.stringify(testUa)} } })`, 4000);
        const after = requests.slice(before);
        check('user agent header overridden for app requests', after.length > 0 && after.every((r) => r.ua === testUa), after);
        const page = await appPage();
        const ua = await evalIn(page, 'navigator.userAgent');
        check('navigator.userAgent overridden in the app page', ua === testUa && page?.url === appUrl, { ua, url: page?.url });
    }

    // non-hbbtv pages must be left alone
    const beforePlain = requests.length;
    const plainTarget = (await browser.send('Target.createTarget', { url: `${base}/plain.html` })).result.targetId;
    await sleep(2000);
    {
        list = await targets();
        const plainTab = tabById(list, plainTarget);
        const touched = plainTab && await evalIn(plainTab, `({ oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui') })`);
        check('plain html page left alone (no polyfill, no viewer UI)', plainTab?.url === `${base}/plain.html` && touched?.oipf === 'undefined' && touched?.ui === false, { url: plainTab?.url, touched });
        check('plain page keeps default user agent', requests.slice(beforePlain).every((r) => !r.ua.includes('HbbTV')), requests.slice(beforePlain));
    }

    // the viewer UI is only reachable through its per-session url, regular pages can't frame it by the extension's url
    {
        const framingTab = (await browser.send('Target.createTarget', { url: `${base}/frame-ui.html` })).result.targetId;
        await sleep(1500);
        const frames = (await targets()).filter((t) => t.parentId === framingTab).map((t) => t.url);
        check('regular pages cannot frame the viewer UI', frames.length > 0 && !frames.some((url) => url.endsWith('/plugin.html')), frames);
        await browser.send('Target.closeTarget', { targetId: framingTab });
    }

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

    // stop the service worker, then reload the app tab: state must come back from storage.session
    {
        const page = connect((await appPage()).webSocketDebuggerUrl);
        await page.send('ServiceWorker.enable');
        await page.send('ServiceWorker.stopAllWorkers');
        await sleep(1000);
        const workerStopped = !(await targets()).some(isExtensionWorker);
        const before = requests.length;
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const state = await evalIn(await appPage(), `({ ua: navigator.userAgent, oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui'),
            seenInHead: window.seenInHead })`);
        check('after service worker stop: app reloaded with polyfill, viewer UI and user agent',
            workerStopped && state?.oipf === 'object' && state?.ui && state?.ua === testUa && requests.slice(before).every((r) => r.ua === testUa),
            { workerStopped, state, requests: requests.slice(before) });
        check('after service worker stop: inline head scripts still see the polyfill (early polyfill)', state?.seenInHead?.oipf === 'object', state?.seenInHead);
        const seenInBody = await evalIn(await appPage(), 'window.seenInBody');
        // on a first visit the polyfill is injected on commit, which can be later than these scripts
        check('early polyfill: <object> elements polyfilled for scripts after them, while the page is parsed', objectsPolyfilled(seenInBody), seenInBody);
    }

    // simulated browser restart: session state wiped, a reload detects the app again from its content type
    {
        await evalIn((await targets()).find(isExtensionWorker), 'chrome.storage.session.clear()');
        const page = connect((await appPage()).webSocketDebuggerUrl);
        await page.send('Page.reload');
        await sleep(3000);
        page.close();
        const reloaded = await appPage();
        const oipf = await evalIn(reloaded, 'typeof window.oipfObjectFactory');
        check('reload with empty session state: app and polyfill restored', reloaded?.url === appUrl && oipf === 'object', { url: reloaded?.url, oipf });
    }

    // popup "enforce plugin" toggle on a non-hbbtv page, then switch it off again
    {
        // the popup is opened as a tab here; the service worker only accepts popup messages from the popup page
        const popupTab = (await browser.send('Target.createTarget', { url: `${extensionOrigin}/popup.html` })).result.targetId;
        await sleep(1000);
        const popup = connect(tabById(await targets(), popupTab).webSocketDebuggerUrl);
        const plainTabId = await popup.eval(`chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.url === ${JSON.stringify(`${base}/plain.html`)}).id)`);
        await popup.eval(`chrome.runtime.sendMessage({ type: 'setPopupState', tabId: ${plainTabId}, message: { forcePlugin: true } })`);
        await sleep(2500);
        list = await targets();
        const forced = tabById(list, plainTarget);
        const forcedState = forced && await evalIn(forced, `({ oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui') })`);
        const popupState = await popup.eval(`chrome.runtime.sendMessage({ type: 'getPopupState', tabId: ${plainTabId} })`);
        check('popup force plugin: page keeps its url and gets polyfill and viewer UI',
            forced?.url === `${base}/plain.html` && forcedState?.oipf === 'object' && forcedState?.ui && uiFrameOf(list, plainTarget) && popupState?.forcePlugin === true,
            { url: forced?.url, forcedState, popupState });

        // forcing applies to the origin it was switched on for, not to other sites the tab visits later
        const elsewhereUrl = `${otherOrigin}/plain.html?other=origin`;
        await evalIn(forced, `setTimeout(() => { location.href = ${JSON.stringify(elsewhereUrl)}; }, 0)`);
        await sleep(2000);
        const elsewhere = tabById(await targets(), plainTarget);
        const elsewhereState = elsewhere && await evalIn(elsewhere, `({ oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui'), ua: navigator.userAgent })`);
        const elsewherePopup = await popup.eval(`chrome.runtime.sendMessage({ type: 'getPopupState', tabId: ${plainTabId} })`);
        check('popup force plugin applies only to the origin it was switched on for',
            elsewhere?.url === elsewhereUrl && elsewhereState?.oipf === 'undefined' && elsewhereState?.ui === false && !elsewhereState?.ua.includes('HbbTV') && elsewherePopup?.forcePlugin === false,
            { url: elsewhere?.url, elsewhereState, elsewherePopup });
        await evalIn(elsewhere, `setTimeout(() => { location.href = ${JSON.stringify(`${base}/plain.html`)}; }, 0)`);
        await sleep(2000);

        await popup.eval(`chrome.runtime.sendMessage({ type: 'setPopupState', tabId: ${plainTabId}, message: { forcePlugin: false } })`);
        await sleep(2000);

        // messages are only accepted where they belong: a framed UI in a regular tab can't change settings or other tabs
        const uiMessageFromOtherTab = await popup.eval(`chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: 'x' } })`);
        const popupMessageFromUi = await evalIn(await appUi(), `chrome.runtime.sendMessage({ type: 'getPopupState', tabId: ${plainTabId} })`);
        check('viewer UI messages only accepted from app tabs, popup messages only from the popup',
            uiMessageFromOtherTab?.type === 'error' && popupMessageFromUi?.type === 'error', { uiMessageFromOtherTab, popupMessageFromUi });
        popup.close();
        await browser.send('Target.closeTarget', { targetId: popupTab });
        const restored = tabById(await targets(), plainTarget);
        const restoredState = restored && await evalIn(restored, `({ oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui') })`);
        check('popup force plugin off: page reloaded without polyfill and viewer UI',
            restored?.url === `${base}/plain.html` && restoredState?.oipf === 'undefined' && restoredState?.ui === false, { url: restored?.url, restoredState });
    }

    // navigation inside the app: the tab shows the new page with polyfill and UI, reload and user agent change stay on it
    {
        // the "id" parameter names the current channel, which the channel list highlights from the location the app reports
        const page2Url = `${base}/app2.xhtml?page=2&id=3`;
        await evalIn(await appPage(), `setTimeout(() => { location.href = ${JSON.stringify(page2Url)}; }, 0)`);
        await sleep(3000);
        const page = await appPage();
        const state = await evalIn(page, `({ oipf: typeof window.oipfObjectFactory, ui: !!document.getElementById('tvi-hbbtv-viewer-ui') })`);
        const activeChannel = await evalIn(await appUi(), `document.querySelector('.channel-list-item.active')?.id`);
        check('navigation inside the app: tab shows the new url with polyfill and viewer UI',
            page?.url === page2Url && state?.oipf === 'object' && state?.ui, { url: page?.url, state });
        check('app location reaches the viewer UI: channel list highlights the channel from the url', activeChannel === '3', activeChannel);

        const before = requests.length;
        await fireIn(await appUi(), `document.getElementById('power-button').click()`, 3000);
        const reloadRequests = requests.slice(before).filter((r) => r.url.startsWith('/app2.xhtml'));
        check('power button reloads the app', reloadRequests.length > 0 && (await appPage())?.url === page2Url, { reloadRequests, url: (await appPage())?.url });

        await fireIn(await appUi(), `chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: ${JSON.stringify(testUa)} } })`, 3000);
        const afterUa = await appPage();
        const oipf = await evalIn(afterUa, 'typeof window.oipfObjectFactory');
        check('user agent change reloads the current app page', afterUa?.url === page2Url && oipf === 'object', { url: afterUa?.url, oipf });
    }

    // broadcast video url from the bottom panel: saved with its button, reloads the app, applies to all tabs, empty restores the default
    {
        const broadcastVideoSrc = async (page) => page && evalIn(page, `document.querySelector('#video video')?.src`);
        const saveInPanel = async (url) => fireIn(await appUi(), `document.getElementById('input-broadcastvideo').value = ${JSON.stringify(url)};
            document.getElementById('input-broadcastvideo-save').click();`, 3000);

        const mp4Url = `${base}/broadcast.mp4`;
        await saveInPanel(mp4Url);
        const srcAfterSave = await broadcastVideoSrc(await appPage());
        const panelValue = await evalIn(await appUi(), `document.getElementById('input-broadcastvideo').value`);
        check('broadcast video url saved in panel replaces the video after reload', srcAfterSave === mp4Url && panelValue === mp4Url, { srcAfterSave, panelValue });

        const otherTab = (await browser.send('Target.createTarget', { url: `${base}/app.xhtml?other=tab` })).result.targetId;
        await sleep(3000);
        const otherSrc = await broadcastVideoSrc(tabById(await targets(), otherTab));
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
        const videoApiSrc = await broadcastVideoSrc(await appPage());
        check('broadcast video url with a video content type is played natively', videoApiSrc === videoApiUrl, videoApiSrc);

        const rejected = await evalIn(await appUi(), `chrome.runtime.sendMessage({ type: 'broadcastVideoUrl', data: { url: 'javascript:alert(1)' } })`);
        const stored = await evalIn((await targets()).find(isExtensionWorker), `chrome.storage.local.get('broadcastVideo')`);
        check('invalid broadcast video url rejected',
            rejected?.type === 'error' && stored?.broadcastVideo?.url === videoApiUrl && stored?.broadcastVideo?.isDash === false, { rejected, stored });

        await saveInPanel('');
        const defaultSrc = await broadcastVideoSrc(await appPage());
        const storedAfterClear = await evalIn((await targets()).find(isExtensionWorker), `chrome.storage.local.get(null)`);
        check('empty broadcast video url restores the default video',
            defaultSrc?.startsWith('https://videos.pexels.com/') && !('broadcastVideo' in (storedAfterClear || {})), { defaultSrc, storedAfterClear });
    }

    // saving an empty user agent restores the default; leaving the app removes the TV user agent from the tab
    {
        await fireIn(await appUi(), `chrome.runtime.sendMessage({ type: 'userAgent', data: { userAgent: '' } })`, 3000);
        const restoredUa = await evalIn(await appPage(), 'navigator.userAgent');
        check('empty user agent restores the default', restoredUa === defaultUa, restoredUa);

        // another page on the app's host, served as plain html: no polyfill, but its requests keep the TV user agent
        await evalIn(await appPage(), `setTimeout(() => { location.href = ${JSON.stringify(`${base}/plain.html?same=host`)}; }, 0)`);
        await sleep(2000);
        const beforeSameHost = requests.length;
        await evalIn(await appPage(), `fetch('/plain.html?fetch=same-host')`);
        const sameHostRequests = requests.slice(beforeSameHost);
        check('other pages of the app host keep the TV user agent',
            sameHostRequests.length > 0 && sameHostRequests.every((r) => r.ua === defaultUa), sameHostRequests);

        const leftUrl = `${otherOrigin}/plain.html?left=app`;
        await evalIn(await appPage(), `setTimeout(() => { location.href = ${JSON.stringify(leftUrl)}; }, 0)`);
        await sleep(2000);
        const before = requests.length;
        const left = await appPage();
        const leftUa = await evalIn(left, `fetch('/plain.html?after=leaving').then(() => navigator.userAgent)`);
        const afterLeaving = requests.slice(before);
        const rules = await evalIn((await targets()).find(isExtensionWorker), 'chrome.declarativeNetRequest.getSessionRules()');
        check('leaving the app for a regular page drops the TV user agent in that tab',
            left?.url === leftUrl && !leftUa?.includes('HbbTV') && afterLeaving.length > 0 && afterLeaving.every((r) => !r.ua.includes('HbbTV')) && rules?.length === 0,
            { url: left?.url, leftUa, afterLeaving, rules });
    }

    // closing a tab cleans up its state and user agent rule
    {
        await browser.send('Target.closeTarget', { targetId: appTab });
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
