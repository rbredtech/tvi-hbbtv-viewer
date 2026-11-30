var knownMimeTypes = {
    'hbbtv': 'application/vnd.hbbtv.xhtml+xml',
    'cehtml': 'application/ce-html+xml',
    'ohtv': 'application/vnd.ohtv',
    'bml': 'text/X-arib-bml',
    'atsc': 'atsc-http-attributes'
    //'mheg': 'application/x-mheg-5',
    //'aitx': 'application/vnd.dvb.ait'
};

const PLUGIN_PAGE_URL = chrome.runtime.getURL('plugin.html');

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
        condition: { tabIds: [tabId] }
    };
    await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [tabId],
        addRules: userAgent ? [rule] : []
    });
}

const isHttpUrl = (url) => /^https?:\/\//i.test(url || '');

/**
 * The app url is appended unencoded after "?", so the address bar shows it readably
 * and the plugin page can be reloaded or bookmarked without relying on session state.
 */
async function navigateToPluginPage(tabId, appUrl) {
    const url = `${PLUGIN_PAGE_URL}?${appUrl}`;
    const withoutFragment = (u) => u.split('#')[0];
    const tab = await chrome.tabs.get(tabId);
    // a navigation that changes only the fragment stays in the same document, so the app would not reload
    if (withoutFragment(tab.url || '') === withoutFragment(url)) {
        if (tab.url !== url) {
            await chrome.tabs.update(tabId, { url });
        }
        await chrome.tabs.reload(tabId);
    } else {
        await chrome.tabs.update(tabId, { url });
    }
}

function getAppUrlFromTabUrl(tabUrl) {
    const pluginPagePrefix = `${PLUGIN_PAGE_URL}?`;
    return tabUrl.startsWith(pluginPagePrefix) ? tabUrl.slice(pluginPagePrefix.length) : tabUrl;
}

async function getPolyfillBaseConfig(tabId) {
    const [userAgent, channel, broadcastVideo] = await Promise.all([
        getTabState('userAgent', tabId),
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
 * Runs in the main world of the app iframe, before the polyfill and the app's own scripts.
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
 * Inject channel config and user agent from plugin settings into the app iframe, then the content script loading the polyfill.
 * The config is injected via the scripting API because MV3 blocks inline scripts added by content scripts.
 */
async function injectIntoAppFrame(tabId, frameId) {
    const config = await getPolyfillBaseConfig(tabId);
    const target = { tabId, frameIds: [frameId] };
    await chrome.scripting.executeScript({
        target,
        world: 'MAIN',
        injectImmediately: true,
        func: setupPolyfillConfig,
        args: [config.userAgent || null, config.currentChannel, config.broadcastVideoUrl || null, config.broadcastVideoIsDash === true],
    });
    await chrome.scripting.executeScript({
        target,
        files: ['content_script_iframe.js'],
        injectImmediately: true,
    });
}

/**
 * If url and tab indicate an hbbtv app inject content_script_iframe into the app iframe.
 */
chrome.webNavigation.onCommitted.addListener(async (details) => {
    const [knownUrl, popupState] = await Promise.all([
        getTabState('knownUrl', details.tabId),
        getTabState('popupState', details.tabId)
    ]);
    if ((knownUrl && details.url.includes(knownUrl))
        // Plugin has been enabled via popup -- make sure frameId === 0 as polyfill is sometimes loaded mutliple times for urls
        // that shouldn't trigger onDOMContentLoaded.
        || popupState && popupState.forcePlugin === true && details.frameId === 0
    ) {
        // inject content_script_iframe into iframe
        if (details.parentFrameId === 0) { // inject into first level child frames
            console.log("exec content script in iframe", details);
            injectIntoAppFrame(details.tabId, details.frameId)
                .catch((error) => console.error("injecting into iframe failed", details, error));
        }
        chrome.action.setIcon({ tabId: details.tabId, path: { 16: "icon-active-16.png", 32: "icon-active-32.png" } });
    }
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
    setTabState('knownUrl', details.tabId, url).then(() => {
        // reload the tab with the plugin.html
        if (details.parentFrameId === -1) {
            return navigateToPluginPage(details.tabId, url);
        }
    }).catch((error) => console.error("handling hbbtv response failed", details, error));
},
    { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] },
    ['responseHeaders']
);

chrome.tabs.onRemoved.addListener((tabId) => {
    Promise.all([
        ...TAB_STATE_FIELDS.map((field) => removeTabState(field, tabId)),
        applyUserAgentRule(tabId, undefined)
    ]).catch((error) => console.error("cleaning up tab state failed", tabId, error));
});

/**
 * Handle a message from the plugin page or the popup.
 * {msg: {tabId, type/topic, message}} - payload of the message, the tab of the requesting popup.
 * @returns the response to send back
 */
async function handleMessage(msg, sender) {
    // messages from content scripts
    if (msg.type === "getPolyfillBaseConfig") {
        return getPolyfillBaseConfig(sender.tab.id);
    }
    if (msg.type === "setLocation") {
        // the plugin page registers the app url it is about to load in its iframe
        if (!isHttpUrl(msg.url)) {
            return { type: "error" };
        }
        await setTabState('knownUrl', sender.tab.id, msg.url);
        return {};
    }
    if (msg.type === "userAgent") {
        // storing userAgent and reload the app page currently shown, which the plugin page keeps in its url
        await setTabState('userAgent', sender.tab.id, msg.data.userAgent);
        await applyUserAgentRule(sender.tab.id, msg.data.userAgent);
        await navigateToPluginPage(sender.tab.id, getAppUrlFromTabUrl(sender.tab.url));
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
        await navigateToPluginPage(sender.tab.id, getAppUrlFromTabUrl(sender.tab.url));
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
        // the popup state changed - store it and reload the tab
        const popupState = { ...(await getTabState('popupState', msg.tabId)), ...msg.message };
        await setTabState('popupState', msg.tabId, popupState);
        if (msg.message.forcePlugin === true) {
            const tab = await chrome.tabs.get(msg.tabId);
            const appUrl = getAppUrlFromTabUrl(tab.url);
            await setTabState('knownUrl', tab.id, appUrl);
            await navigateToPluginPage(tab.id, appUrl);
        }
        // restore url
        else if (msg.message.forcePlugin === false) {
            const url = await getTabState('knownUrl', msg.tabId);
            await removeTabState('knownUrl', msg.tabId);
            await chrome.tabs.update(msg.tabId, { url });
        }
        return {};
    }
    if (msg.type === "getPopupState") {
        // get the tabs popup state
        return (await getTabState('popupState', msg.tabId)) || {};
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
