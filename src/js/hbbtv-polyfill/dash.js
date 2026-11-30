/**
 * dash.js is used as the global window.dashjs. It makes up most of the polyfill's size, so the extension injects it as
 * a separate file right after the polyfill: the polyfill's globals are then ready before the app's first scripts run,
 * also when the file isn't in Chrome's code cache yet. The standalone build includes it (see standalone.js).
 */
export function createDashPlayer() {
    if (!window.dashjs) {
        throw new Error("hbbtv-polyfill: dash.js is not loaded");
    }
    return window.dashjs.MediaPlayer().create();
}
