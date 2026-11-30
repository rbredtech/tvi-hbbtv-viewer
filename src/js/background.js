var knownMimeTypes = {
    'hbbtv': 'application/vnd.hbbtv.xhtml+xml',
    'cehtml': 'application/ce-html+xml',
    'ohtv': 'application/vnd.ohtv',
    'bml': 'text/X-arib-bml',
    'atsc': 'atsc-http-attributes'
    //'mheg': 'application/x-mheg-5',
    //'aitx': 'application/vnd.dvb.ait'
};

const defaultChannel = {
    "channelType": 0,
    "ccid": "ccid://1.0",
    "nid": 12289,
    "dsd": "",
    "onid": 8468,
    "tsid": 259,
    "sid": 769,
    "name": "Das Erste HD",
    "longName": "Das Erste HD",
    "description": "OIPF (SD&S) - TCServiceData doesn’t support yet!",
    "authorised": true,
    "genre": null,
    "hidden": false,
    "idType": 12,
    "channelMaxBitRate": 0,
    "manualBlock": false,
    "majorChannel": 1,
    "ipBroadcastID": "rtp://1.2.3.4/",
    "locked": false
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

/**
 * A TV always sends an HbbTV user agent, and apps rely on it, e.g. to detect the device. Used for app pages
 * whenever no user agent was saved in the bottom panel.
 */
const DEFAULT_USER_AGENT = 'HbbTV/1.2.1 (+DRM;Samsung;SmartTV2015;T-HKM6DEUC-1490.3;;) HbbTVEmulator';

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
        currentChannel: channel || defaultChannel,
        broadcastVideoUrl: broadcastVideo?.url,
        broadcastVideoIsDash: broadcastVideo?.isDash
    };
}

/**
 * Runs in the main world of the app page, before the polyfill and the app's own scripts.
 */
function setupPolyfillConfig(userAgent, currentChannel, broadcastVideoUrl, broadcastVideoIsDash) {
    if (userAgent) {
        Object.defineProperty(navigator, 'userAgent', { value: userAgent });
    }
    window.HBBTV_POLYFILL_NS = window.HBBTV_POLYFILL_NS || {};
    window.HBBTV_POLYFILL_NS.currentChannel = currentChannel;
    if (broadcastVideoUrl) {
        window.HBBTV_POLYFILL_NS.broadcastVideoUrl = broadcastVideoUrl;
        window.HBBTV_POLYFILL_NS.broadcastVideoIsDash = broadcastVideoIsDash;
    }
}

/**
 * Inject channel config and user agent from plugin settings into the app page, then the content script that loads
 * the polyfill and adds the viewer UI. The app stays the tab's own page, so the address bar shows its real url.
 * The config is injected via the scripting API because MV3 blocks inline scripts added by content scripts.
 */
async function injectIntoAppPage(tabId, documentId) {
    const config = await getPolyfillBaseConfig(tabId);
    // the exact document that committed, not whatever the tab shows once the storage reads are done
    const target = { tabId, documentIds: [documentId] };
    await chrome.scripting.executeScript({
        target,
        world: 'MAIN',
        injectImmediately: true,
        func: setupPolyfillConfig,
        args: [config.userAgent, config.currentChannel, config.broadcastVideoUrl || null, config.broadcastVideoIsDash === true],
    });
    await chrome.scripting.executeScript({
        target,
        files: ['content_script.js'],
        injectImmediately: true,
    });
}

const originOf = (url) => (URL.canParse(url) ? new URL(url).origin : undefined);

/**
 * Navigation events of a tab are handled one after another. The handlers wait for storage, and a slower handler
 * for an earlier page must not apply its user agent after the tab already moved on to the next page.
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
 * If url and tab indicate an hbbtv app, inject the polyfill and viewer UI into the tab's page.
 */
async function handleMainFrameCommit({ tabId, url, documentId }) {
    const [knownUrl, popupState] = await Promise.all([
        getTabState('knownUrl', tabId),
        getTabState('popupState', tabId)
    ]);
    // knownUrl is set when an hbbtv content type was detected, forcePlugin by the popup for the origin it was enabled on
    const isForced = popupState?.forcePlugin === true && originOf(url) === popupState.forcedOrigin;
    if ((knownUrl && url.includes(knownUrl)) || isForced) {
        // for forced pages, which are not detected by their response
        await applyUserAgentRule(tabId, await getUserAgent(tabId));
        chrome.action.setIcon({ tabId, path: { 16: "icon-active-16.png", 32: "icon-active-32.png" } });
        await injectIntoAppPage(tabId, documentId);
    } else if (knownUrl && originOf(url) === originOf(knownUrl)) {
        // another page of the app, e.g. one served as plain html: no polyfill, but its requests keep the TV user agent
        await applyUserAgentRule(tabId, await getUserAgent(tabId));
    } else {
        // the tab left the app, regular pages must not get the TV user agent
        await applyUserAgentRule(tabId, undefined);
    }
}

chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0) {
        return;
    }
    runInTabOrder(details.tabId, () => handleMainFrameCommit(details))
        .catch((error) => console.error("handling navigation failed", details, error));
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
    Promise.all([
        ...TAB_STATE_FIELDS.map((field) => removeTabState(field, tabId)),
        applyUserAgentRule(tabId, undefined)
    ]).catch((error) => console.error("cleaning up tab state failed", tabId, error));
});

/**
 * Handle a message from the viewer UI (plugin.html, framed in the app page) or the popup.
 * {msg: {tabId, type/topic, message}} - payload of the message, the tab of the requesting popup.
 * @returns the response to send back
 */
async function handleMessage(msg, sender) {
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
