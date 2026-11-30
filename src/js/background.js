import { DEFAULT_CHANNEL, DEFAULT_USER_AGENT } from "./shared/defaults";

var knownMimeTypes = {
    'hbbtv': 'application/vnd.hbbtv.xhtml+xml',
    'cehtml': 'application/ce-html+xml',
    'ohtv': 'application/vnd.ohtv',
    'bml': 'text/X-arib-bml',
    'atsc': 'atsc-http-attributes'
    //'mheg': 'application/x-mheg-5',
    //'aitx': 'application/vnd.dvb.ait'
};

/**
 * Per-tab state lives in chrome.storage.session because the MV3 service worker is
 * terminated when idle and would lose in-memory state.
 * Fields per tab:
 *  - knownUrl: url of the hbbtv app loaded in the tab
 *  - popupState: state of the popup, popups are loaded anew everytime the popup icon is clicked
 *  - userAgent: user agent to be used in the tab
 *  - channel: channel to be used in the tab
 * Each field is stored under its own key so concurrent updates of different fields can't overwrite each other.
 */
const tabStateKey = (field, tabId) => `${field}:${tabId}`;

async function getTabState(field, tabId) {
    const key = tabStateKey(field, tabId);
    const result = await chrome.storage.session.get(key);
    return result[key];
}

async function setTabState(field, tabId, value) {
    await chrome.storage.session.set({ [tabStateKey(field, tabId)]: value });
}

async function removeTabState(field, tabId) {
    await chrome.storage.session.remove(tabStateKey(field, tabId));
}

const TAB_STATE_FIELDS = ['knownUrl', 'popupState', 'userAgent', 'channel'];

/**
 * The broadcast video replaces the built-in default in all tabs and survives browser restarts, so it lives in storage.local.
 */
const BROADCAST_VIDEO_KEY = 'broadcastVideo';
const DASH_CONTENT_TYPES = ['application/dash+xml', 'video/vnd.mpeg.dash.mpd'];
const DASH_DETECTION_TIMEOUT_MS = 5000;

/**
 * @returns {Promise<{url: string, isDash: boolean} | undefined>}
 */
async function getBroadcastVideo() {
    const result = await chrome.storage.local.get(BROADCAST_VIDEO_KEY);
    return result[BROADCAST_VIDEO_KEY];
}

/**
 * Decided once when the url is saved, so the polyfill can set up the right player synchronously.
 * A manifest url doesn't have to end in ".mpd", so the content type is checked as well; the service worker
 * can read it from any server thanks to the host permissions, without CORS.
 */
async function isDashStream(url) {
    if (/\.mpd$/i.test(new URL(url).pathname)) {
        return true;
    }
    const controller = new AbortController();
    try {
        const response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(DASH_DETECTION_TIMEOUT_MS)]) });
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        return DASH_CONTENT_TYPES.some((type) => contentType.startsWith(type));
    } catch (error) {
        console.warn("detecting the broadcast video type failed, playing it as plain video", url, error);
        return false;
    } finally {
        // only the headers are needed, don't download the video
        controller.abort();
    }
}

/**
 * Session rule ids are derived from the tab id, so each tab has at most one user agent rule.
 */
async function applyUserAgentRule(tabId, userAgent) {
    const rule = {
        id: tabId,
        priority: 1,
        action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'user-agent', operation: 'set', value: userAgent }]
        },
        // without resourceTypes a rule skips main_frame, but the app is the tab's main document
        condition: { tabIds: [tabId], resourceTypes: Object.values(chrome.declarativeNetRequest.ResourceType) }
    };
    await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [tabId],
        addRules: userAgent ? [rule] : []
    });
}

const isHttpUrl = (url) => /^https?:\/\//i.test(url || '');

async function getUserAgent(tabId) {
    return (await getTabState('userAgent', tabId)) || DEFAULT_USER_AGENT;
}

async function getPolyfillBaseConfig(tabId) {
    const [userAgent, channel, broadcastVideo] = await Promise.all([
        getUserAgent(tabId),
        getTabState('channel', tabId),
        getBroadcastVideo()
    ]);
    return {
        userAgent,
        currentChannel: channel || DEFAULT_CHANNEL,
        broadcastVideoUrl: broadcastVideo?.url,
        broadcastVideoIsDash: broadcastVideo?.isDash
    };
}

/**
 * Runs in the main world of the app page, before the polyfill and the app's own scripts.
 */
function setupPolyfillConfig(userAgent, currentChannel, broadcastVideoUrl, broadcastVideoIsDash) {
    // configurable: early-polyfill.js may already have set the default user agent, or run after this
    if (userAgent) {
        Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
    }
    window.HBBTV_POLYFILL_NS = window.HBBTV_POLYFILL_NS || {};
    window.HBBTV_POLYFILL_NS.configured = true;
    window.HBBTV_POLYFILL_NS.currentChannel = currentChannel;
    if (broadcastVideoUrl) {
        window.HBBTV_POLYFILL_NS.broadcastVideoUrl = broadcastVideoUrl;
        window.HBBTV_POLYFILL_NS.broadcastVideoIsDash = broadcastVideoIsDash;
    }
}

/**
 * Inject channel config, user agent, polyfill and in-page extensions into the app page, then the content script that
 * adds the viewer UI. The app stays the tab's own page, so the address bar shows its real url.
 * The scripts are injected right when the page commits, so the polyfill's globals exist before the app's scripts run.
 */
async function injectIntoAppPage(tabId, documentId, config) {
    // the exact document that committed, not whatever the tab shows once the storage reads are done
    const target = { tabId, documentIds: [documentId] };
    // sent without waiting for each other, every round trip lets the app's parser get further;
    // Chrome runs injections into a document in the order they were requested
    await Promise.all([
        chrome.scripting.executeScript({
            target,
            world: 'MAIN',
            injectImmediately: true,
            func: setupPolyfillConfig,
            args: [config.userAgent, config.currentChannel, config.broadcastVideoUrl || null, config.broadcastVideoIsDash === true],
        }),
        chrome.scripting.executeScript({
            target,
            world: 'MAIN',
            injectImmediately: true,
            files: ['hbbtv_polyfill_core.js', 'in-page-extensions.js'],
        }),
        // separate and after the polyfill, see hbbtv-polyfill/dash.js
        chrome.scripting.executeScript({
            target,
            world: 'MAIN',
            injectImmediately: true,
            files: ['dashjs.js'],
        }),
        chrome.scripting.executeScript({
            target,
            files: ['content_script.js'],
            injectImmediately: true,
        }),
    ]);
}

const originOf = (url) => (URL.canParse(url) ? new URL(url).origin : undefined);

/**
 * App pages seen before get the polyfill from a registered content script (early-polyfill.js): Chrome runs it at
 * document start, before the app's inline head scripts and also while the service worker is stopped, which the
 * injection on commit can't guarantee. Registered per app page url with any query, so other pages of the host,
 * e.g. its regular website, stay untouched. Kept across browser restarts, for the most recently detected app pages.
 */
const EARLY_POLYFILL_SCRIPT_ID = 'early-polyfill';
const MAX_EARLY_POLYFILL_PAGES = 100;
let earlyPolyfillRegistration = Promise.resolve();

function appPagePattern(url) {
    const { protocol, hostname, pathname } = new URL(url);
    // match patterns have no port, so this matches the page on any port
    return `${protocol}//${hostname}${pathname}*`;
}

function registerEarlyPolyfill(url) {
    // updates of the registration run one after another, so concurrent detections don't overwrite each other
    earlyPolyfillRegistration = earlyPolyfillRegistration.then(async () => {
        const pattern = appPagePattern(url);
        const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [EARLY_POLYFILL_SCRIPT_ID] });
        const matches = registered?.matches || [];
        if (matches.includes(pattern)) {
            return;
        }
        const script = {
            id: EARLY_POLYFILL_SCRIPT_ID,
            matches: [...matches, pattern].slice(-MAX_EARLY_POLYFILL_PAGES),
            js: ['early-polyfill.js'],
            runAt: 'document_start',
            world: 'MAIN',
            persistAcrossSessions: true,
        };
        await (registered ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]));
    }).catch((error) => console.error("registering the early polyfill failed", url, error));
}

/**
 * User agent rule changes of a tab are applied in navigation order. Each change waits for storage, and a slower
 * change for an earlier page must not apply its user agent after the tab already moved on to the next page.
 */
const tabTaskQueues = new Map();

function runInTabOrder(tabId, task) {
    const result = (tabTaskQueues.get(tabId) || Promise.resolve()).then(task);
    // the next task waits for this one whether it succeeded or not, its failure is reported by the caller of result
    const settled = result.then(() => undefined, () => undefined);
    tabTaskQueues.set(tabId, settled);
    settled.then(() => {
        if (tabTaskQueues.get(tabId) === settled) {
            tabTaskQueues.delete(tabId);
        }
    });
    return result;
}

/**
 * The last detected app url per tab, also kept in memory: the page commits right after detection, possibly before
 * knownUrl is written to storage. Storage still covers a service worker restart in between.
 */
const detectedAppUrls = new Map();
// the app's config, read as soon as the app is detected, so injecting on commit doesn't wait for storage
const preparedConfigs = new Map();

/**
 * Whether url is an app page in the tab: an hbbtv content type was detected for it, or the popup forces its origin.
 */
async function getAppState(tabId, url) {
    const [storedKnownUrl, popupState] = await Promise.all([
        getTabState('knownUrl', tabId),
        getTabState('popupState', tabId)
    ]);
    const knownUrl = detectedAppUrls.get(tabId) || storedKnownUrl;
    // knownUrl is set when an hbbtv content type was detected, forcePlugin by the popup for the origin it was enabled on
    const isForced = popupState?.forcePlugin === true && originOf(url) === popupState.forcedOrigin;
    return { isApp: Boolean((knownUrl && url.includes(knownUrl)) || isForced), knownUrl };
}

/**
 * Decides what a committed main frame page is: an hbbtv app, another page of the app's origin, or a regular page.
 */
async function classifyCommit(tabId, url) {
    const detectedUrl = detectedAppUrls.get(tabId);
    if (detectedUrl && url.includes(detectedUrl) && preparedConfigs.has(tabId)) {
        return { isApp: true, keepsUserAgent: true, config: await preparedConfigs.get(tabId) };
    }
    const [{ isApp, knownUrl }, config] = await Promise.all([getAppState(tabId, url), getPolyfillBaseConfig(tabId)]);
    // other pages of the app's origin, e.g. served as plain html, get no polyfill but keep the TV user agent
    const keepsUserAgent = isApp || Boolean(knownUrl && originOf(url) === originOf(knownUrl));
    return { isApp, keepsUserAgent, config };
}

chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0) {
        return;
    }
    const { tabId, url, documentId } = details;
    const commit = classifyCommit(tabId, url);
    commit.then(({ isApp, config }) => {
        if (isApp) {
            chrome.action.setIcon({ tabId, path: { 16: "icon-active-16.png", 32: "icon-active-32.png" } });
            return injectIntoAppPage(tabId, documentId, config);
        }
    }).catch((error) => console.error("injecting into app page failed", details, error));
    // queued right away, so the user agent changes keep the order of the navigations
    runInTabOrder(tabId, async () => {
        const { keepsUserAgent, config } = await commit;
        // for forced pages, which are not detected by their response, the rule is set here; regular pages lose it
        await applyUserAgentRule(tabId, keepsUserAgent ? config.userAgent : undefined);
    }).catch((error) => console.error("updating user agent failed", details, error));
});

/**
 * Detect hbbtv content-types. The content-type itself is rewritten by the static
 * declarativeNetRequest rules in rules/hbbtv-content-type.json to avoid the browser downloading the page.
 */
chrome.webRequest.onHeadersReceived.addListener((details) => {
    const url = details.url || '';
    if (url.indexOf('http') !== 0 || details.tabId < 0) {
        return;
    }
    const isHbbTvResponse = (details.responseHeaders || []).some((header) => {
        const name = header.name.toLowerCase();
        const value = (header.value || '').toLowerCase();
        if (name === knownMimeTypes.atsc) {
            return true;
        }
        return name === 'content-type' && [knownMimeTypes.hbbtv, knownMimeTypes.cehtml, knownMimeTypes.ohtv, knownMimeTypes.bml]
            .some((mimeType) => value.startsWith(mimeType.toLowerCase()));
    });
    if (!isHbbTvResponse) {
        return;
    }
    detectedAppUrls.set(details.tabId, url);
    registerEarlyPolyfill(url);
    const config = getPolyfillBaseConfig(details.tabId);
    preparedConfigs.set(details.tabId, config);
    config.catch((error) => {
        console.error("reading the app config failed", details, error);
        preparedConfigs.delete(details.tabId);
    });
    // the user agent rule is applied here already, before the app's own requests start
    runInTabOrder(details.tabId, async () => {
        await setTabState('knownUrl', details.tabId, url);
        await applyUserAgentRule(details.tabId, await getUserAgent(details.tabId));
    }).catch((error) => console.error("handling hbbtv response failed", details, error));
},
    { urls: ['<all_urls>'], types: ['main_frame'] },
    ['responseHeaders']
);

chrome.tabs.onRemoved.addListener((tabId) => {
    detectedAppUrls.delete(tabId);
    preparedConfigs.delete(tabId);
    Promise.all([
        ...TAB_STATE_FIELDS.map((field) => removeTabState(field, tabId)),
        applyUserAgentRule(tabId, undefined)
    ]).catch((error) => console.error("cleaning up tab state failed", tabId, error));
});

// the viewer UI acts on the tab it is shown in, which has to be an app page
const VIEWER_UI_MESSAGES = new Set(["getPolyfillBaseConfig", "userAgent", "broadcastVideoUrl", "channelChange"]);
// the popup names the tab to act on, so these are only accepted from the popup itself
const POPUP_MESSAGES = new Set(["setPopupState", "getPopupState"]);
const POPUP_URL = chrome.runtime.getURL('popup.html');

/**
 * Handle a message from the viewer UI (plugin.html, framed in the app page) or the popup.
 * {msg: {tabId, type/topic, message}} - payload of the message, the tab of the requesting popup.
 * @returns the response to send back
 */
async function handleMessage(msg, sender) {
    if (VIEWER_UI_MESSAGES.has(msg.type) && !(sender.tab && (await getAppState(sender.tab.id, sender.tab.url)).isApp)) {
        console.warn("ignoring viewer UI message from a tab without an app", msg.type, sender.tab?.url);
        return { type: "error" };
    }
    if (POPUP_MESSAGES.has(msg.type) && !(sender.url || '').startsWith(POPUP_URL)) {
        console.warn("ignoring popup message from outside the popup", msg.type, sender.url);
        return { type: "error" };
    }
    // messages from the viewer UI
    if (msg.type === "getPolyfillBaseConfig") {
        return getPolyfillBaseConfig(sender.tab.id);
    }
    if (msg.type === "userAgent") {
        // storing userAgent and reload the app; an empty user agent restores the default
        const userAgent = (msg.data?.userAgent || '').trim();
        if (userAgent) {
            await setTabState('userAgent', sender.tab.id, userAgent);
        } else {
            await removeTabState('userAgent', sender.tab.id);
        }
        await applyUserAgentRule(sender.tab.id, await getUserAgent(sender.tab.id));
        await chrome.tabs.reload(sender.tab.id);
        return {};
    }
    if (msg.type === "broadcastVideoUrl") {
        // an empty url restores the built-in default video
        const url = (msg.data?.url || '').trim();
        if (url && !(isHttpUrl(url) && URL.canParse(url))) {
            return { type: "error" };
        }
        if (url) {
            await chrome.storage.local.set({ [BROADCAST_VIDEO_KEY]: { url, isDash: await isDashStream(url) } });
        } else {
            await chrome.storage.local.remove(BROADCAST_VIDEO_KEY);
        }
        await chrome.tabs.reload(sender.tab.id);
        return {};
    }
    if (msg.type === "channelChange") {
        // storing channel
        await setTabState('channel', sender.tab.id, msg.data.channel);
        await chrome.tabs.update(sender.tab.id, { url: msg.data.appUrl });
        return {};
    }
    // messages from popup service
    // messages from popup won't contain sender.tab.id - popup will set msg.tabId
    if (msg.type === "setPopupState") {
        // the popup state changed - store it and reload the tab, which injects the plugin (or not) on commit.
        // Forcing applies to the origin it was switched on for, not to every site the tab visits later.
        const tab = await chrome.tabs.get(msg.tabId);
        const popupState = { ...(await getTabState('popupState', msg.tabId)), ...msg.message, forcedOrigin: originOf(tab.url) };
        await setTabState('popupState', msg.tabId, popupState);
        if (msg.message.forcePlugin === false) {
            detectedAppUrls.delete(msg.tabId);
            preparedConfigs.delete(msg.tabId);
            await removeTabState('knownUrl', msg.tabId);
        }
        if (typeof msg.message.forcePlugin === 'boolean') {
            await chrome.tabs.reload(msg.tabId);
        }
        return {};
    }
    if (msg.type === "getPopupState") {
        // get the tabs popup state; the toggle shows as on only where forcing applies
        const popupState = (await getTabState('popupState', msg.tabId)) || {};
        const tab = await chrome.tabs.get(msg.tabId);
        return { ...popupState, forcePlugin: popupState.forcePlugin === true && originOf(tab.url) === popupState.forcedOrigin };
    }
    // unknown type
    return { type: "error" };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    handleMessage(msg, sender).then(sendResponse, (error) => {
        console.error("handling message failed", msg, error);
        sendResponse({ type: "error" });
    });
    // keep the message channel open for the asynchronous response
    return true;
});
