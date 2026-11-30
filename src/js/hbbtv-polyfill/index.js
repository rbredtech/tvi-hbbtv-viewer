import { keyEventInit } from "./keyevent-init.js";
import { hbbtvFn, mixinOipfObjects } from "./hbbtv.js";
import { VideoHandler } from "./hbb-video-handler.js";

/**
 * Globals an app may use while the page is still being parsed, e.g. oipfObjectFactory or the key constants.
 * Set up right away, the extension injects the polyfill when the page commits, before the app's scripts run.
 */
function initGlobals() {
    console.log("hbbtv-polyfill: load");
    // global helper namespace to simplify testing
    window.HBBTV_POLYFILL_NS = window.HBBTV_POLYFILL_NS || {
    };
    window.HBBTV_POLYFILL_NS = {
        ...window.HBBTV_POLYFILL_NS, ...{
            keysetSetValueCount: 0,
            streamEventListeners: [],
        }
    };
    window.HBBTV_POLYFILL_NS.currentChannel = window.HBBTV_POLYFILL_NS.currentChannel || {
        'TYPE_TV': 12,
        'channelType': 12,
        'sid': 1,
        'onid': 1,
        'tsid': 1,
        'name': 'test',
        'ccid': 'ccid:dvbt.0',
        'dsd': ''
    };

    keyEventInit();
    hbbtvFn();
}

// everything that works on the document's elements
function initDom() {
    // set body position
    document.body.style.position = "absolute";
    document.body.style.width = "1280px";
    document.body.style.height = "720px";

    mixinOipfObjects();
    new VideoHandler().initialize();

    console.log("hbbtv-polyfill: loaded");
}

/**
 * The extension can inject the polyfill twice into an app page: at document start for app pages it has seen before
 * (early-polyfill.js), and again when the page commits. Only the first one sets it up.
 */
export function loadPolyfill() {
    if (window.HBBTV_POLYFILL_NS && window.HBBTV_POLYFILL_NS.polyfillLoaded) {
        return;
    }
    initGlobals();
    window.HBBTV_POLYFILL_NS.polyfillLoaded = true;
    if (!document.body) {
        document.addEventListener("DOMContentLoaded", initDom);
    } else {
        initDom();
    }
}
