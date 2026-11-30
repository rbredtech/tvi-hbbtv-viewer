import { DEFAULT_CHANNEL, DEFAULT_USER_AGENT } from "./shared/defaults";
import { loadPolyfill } from "./hbbtv-polyfill/index";
import { loadInPageExtensions } from "./in-page-extensions/index";

/**
 * Registered by the service worker for app pages it has detected before. Chrome runs it at document start in the
 * MAIN world, before the app's own scripts and without waiting for the service worker. The per-tab settings (user
 * agent, channel, broadcast video) follow when the service worker injects them on commit.
 */
// the extension rewrites the content type of HbbTV pages to this, a registered url serving a regular page is left alone
if (document.contentType === "application/xhtml+xml") {
    window.HBBTV_POLYFILL_NS = window.HBBTV_POLYFILL_NS || {};
    // the per-tab config can arrive first, then it must not be overwritten with the defaults
    if (!window.HBBTV_POLYFILL_NS.configured) {
        Object.defineProperty(navigator, "userAgent", { value: DEFAULT_USER_AGENT, configurable: true });
        window.HBBTV_POLYFILL_NS.currentChannel = DEFAULT_CHANNEL;
    }
    loadPolyfill();
    loadInPageExtensions();
}
