# TVI HbbTV Viewer

A Chrome extension for developing and testing HbbTV apps in a desktop browser. When Chrome loads a page served with an HbbTV content type, the extension opens it inside an emulated TV environment. That environment has the OIPF objects an HbbTV app expects, a virtual remote control and tools for simulating broadcast signals.

## Features

- **Automatic detection** of HbbTV apps by content type (`application/vnd.hbbtv.xhtml+xml`, `application/ce-html+xml`, `application/vnd.ohtv`, `text/X-arib-bml`) or the `atsc-http-attributes` header. Detected apps open in the tab at their own URL instead of being downloaded, with the viewer UI added around them.
- **HbbTV polyfill** injected into the app: `oipfObjectFactory`, the `application/oipfApplicationManager` object with keysets, `video/broadcast` with a channel config, and A/V control objects for MP4, MP3 and MPEG-DASH (played via [dash.js](https://github.com/Dash-Industry-Forum/dash.js)).
- **Virtual remote control** whose buttons light up according to the keyset the app has registered, plus keyboard shortcuts for every remote key.
- **Channel list** to switch the simulated broadcast channel and load that channel's app.
- **HbbTV user agent**: apps see a standard HbbTV user agent by default, which can be overridden per tab; it applies to both the HTTP requests and `navigator.userAgent`.
- **Custom broadcast video**: any MP4 or MPEG-DASH stream URL can replace the default video behind `video/broadcast`.
- **Stream events** sent to the app from a form in the viewer.
- **Real URL in the address bar**: the app is the tab's own page, so reloading and bookmarking work as with any page.
- **Enforce plugin**: a toggle in the toolbar popup adds the polyfill and viewer UI to any page, even one not served as HbbTV.
- **Tiresias** font for apps that expect the HbbTV system font, using the freely licensed Tiresias PC font.

The toolbar icon turns blue when the current tab runs an HbbTV app and stays grey otherwise.

## Installation

Requires Chrome 128 or newer, Node.js and [Yarn](https://classic.yarnpkg.com/).

```bash
yarn
yarn build
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the `build` folder.

## Usage

Open the URL of an HbbTV app. If the server sends an HbbTV content type, the app loads with the polyfill, and the remote control and bottom panel appear to the right of and below its 1280×720 area. Like on a TV, nothing of the app is shown outside that area. From the second time an app page is opened on, the polyfill is in place before the app's first script runs; on the very first visit, scripts that run while the page is still loading may miss it. If the app is served as plain HTML, open it, click the toolbar icon and switch on **Enforce plugin**.

Click into the app area to give it keyboard focus. The keyboard maps to remote control keys as follows:

| Keyboard | Remote key |
| --- | --- |
| Arrow keys | Up, down, left, right |
| Enter | OK |
| Backspace | Back |
| R, G, Y, B | Red, green, yellow, blue |
| Numpad 0–9 | 0–9 |
| J, K, L | Play, pause, stop |
| H | Rewind |
| `` ` `` on US layouts, `Ö` on German layouts | Fast forward |
| F5 | Reload the app |

The power button on the virtual remote reloads the app. To change the user agent, edit it in the bottom panel and click **save**. The app reloads with the new user agent, which applies only to that tab. Saving an empty field returns to the default, `HbbTV/1.2.1 (+DRM;Samsung;SmartTV2015;T-HKM6DEUC-1490.3;;) HbbTVEmulator`. When the tab leaves the app for a regular page, that page gets the browser's normal user agent again. The very first request of a newly opened app still carries the browser's own user agent, because the app is only recognized by its response; if a server picks its content by user agent, reload once.

To use your own broadcast video, enter an MP4 or DASH URL under **Broadcast video** in the bottom panel and click **save**. The app reloads with that video. A URL is treated as DASH if its path ends in `.mpd` or the server responds with a DASH content type (`application/dash+xml`), which is checked once when saving. The URL applies to all tabs and is remembered across browser restarts. Clear the field and save to return to the default video.

## Standalone polyfill

`build/hbbtv_polyfill.js` can be used without the extension, for example in automated tests with headless Chrome. Inject it into an HbbTV app page and it sets up the same OIPF objects and key handling. To control the channel it reports, set `window.HBBTV_POLYFILL_NS.currentChannel` before the script loads; `window.HBBTV_POLYFILL_NS.broadcastVideoUrl` likewise replaces the broadcast video. Without the extension there is no content type check, so a DASH URL is only recognized by `.mpd`, unless you also set `window.HBBTV_POLYFILL_NS.broadcastVideoIsDash = true`.

## Development

```bash
yarn build   # build the extension into build/
yarn test    # build, then run the end-to-end test
```

The end-to-end test (`test/e2e.mjs`) serves a fake HbbTV app locally and drives a real headless Chrome with the extension loaded. By default it uses `/Applications/Google Chrome.app`; set `CHROME_PATH` to use another Chrome binary.

Source layout under `src/js`:

| Path | Runs in | Purpose |
| --- | --- | --- |
| `background.js` | Service worker | Detection; injects config, polyfill, dash.js and in-page extensions into the app page when it commits; per-tab state, user agent rules |
| `content_script.js` | App page | Adds the viewer UI iframe behind the app and the Tiresias font |
| `early-polyfill.js` | App page | Registered for app pages seen before; Chrome runs it at document start, so the polyfill and default user agent are there before the app's own scripts |
| `hbbtv-polyfill/` | App page | OIPF objects, key events, video handling |
| `in-page-extensions/` | App page | Reports keysets and location to the viewer UI, receives stream and key events |
| `plugin-extensions/` | Viewer UI (`plugin.html`, transparent iframe in the app page) | Bottom panel, remote control, channel list |
| `popup.js`, `popup/` | Toolbar popup | Enforce-plugin toggle |

## Credits

This project is based on [HybridTvViewer](https://github.com/karl-rousseau/HybridTvViewer) by Karl Rousseau. It was developed further in the fork maintained by smartclip ([smartclip/HybridTvViewer](https://github.com/smartclip/HybridTvViewer)), which this repository continues. Many thanks to both for the groundwork.

The broadcast background video is from [Pexels](https://www.pexels.com/video/28561594/).

## License

MIT, see [LICENSE](LICENSE). The bundled Tiresias PC font is licensed under the GNU GPL v3, see [licenses/TiresiasPC-font](licenses/TiresiasPC-font).
