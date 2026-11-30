// defaults for app pages without per-tab settings, used by the service worker and by early-polyfill.js

/**
 * A TV always sends an HbbTV user agent, and apps rely on it, e.g. to detect the device. Used for app pages
 * whenever no user agent was saved in the bottom panel.
 */
export const DEFAULT_USER_AGENT = 'HbbTV/1.2.1 (+DRM;Samsung;SmartTV2015;T-HKM6DEUC-1490.3;;) HbbTVEmulator';

export const DEFAULT_CHANNEL = {
    "channelType": 0,
    "ccid": "ccid://1.0",
    "nid": 12289,
    "dsd": "",
    "onid": 8468,
    "tsid": 259,
    "sid": 769,
    "name": "FS 1",
    "longName": "Fernsehprogramm 1",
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
