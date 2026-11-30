# TVI HbbTV Viewer

A Chrome extension for developing and testing HbbTV apps in a desktop browser. When Chrome loads a page served with an HbbTV content type, the extension opens it inside an emulated TV environment. That environment has the OIPF objects an HbbTV app expects, a virtual remote control and tools for simulating broadcast signals.

## Features

- **Automatic detection** of HbbTV apps by content type (`application/vnd.hbbtv.xhtml+xml`, `application/ce-html+xml`, `application/vnd.ohtv`, `text/X-arib-bml`) or the `atsc-http-attributes` header. Detected apps open in the viewer instead of being downloaded.
- **HbbTV polyfill** injected into the app: `oipfObjectFactory`, the `application/oipfApplicationManager` object with keysets, `video/broadcast` with a channel config, and A/V control objects for MP4, MP3 and MPEG-DASH (played via [dash.js](https://github.com/Dash-Industry-Forum/dash.js)).
- **Virtual remote control** whose buttons light up according to the keyset the app has registered, plus keyboard shortcuts for every remote key.
- **Channel list** to switch the simulated broadcast channel and load that channel's app.
- **User agent override** per tab, applied to both the HTTP requests and `navigator.userAgent`.
- **Custom broadcast video**: any MP4 or MPEG-DASH stream URL can replace the default video behind `video/broadcast`.
- **Stream events** sent to the app from a form in the viewer.
- **Address bar follows the app**, so reloading or bookmarking returns to the page the app currently shows.
- **Enforce plugin**: a toggle in the toolbar popup opens any page in the viewer, even one not served as HbbTV.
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

Open the URL of an HbbTV app. If the server sends an HbbTV content type, the tab switches to the viewer, and the address bar shows `chrome-extension://…/plugin.html?<app url>`. If the app is served as plain HTML, open it, click the toolbar icon and switch on **Enforce plugin**.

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

The power button on the virtual remote reloads the viewer. To change the user agent, edit it in the bottom panel and click **save**. The app reloads with the new user agent, which applies only to that tab.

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
| `background.js` | Service worker | Detection, redirect to the viewer, per-tab state, user agent rules |
| `content_script.js` | Viewer page (`plugin.html`) | Loads the app in an iframe and keeps the address bar in sync |
| `content_script_iframe.js` | App iframe | Injects the polyfill and in-page extensions |
| `hbbtv-polyfill/` | App iframe | OIPF objects, key events, video handling |
| `in-page-extensions/` | App iframe | Reports keysets and location to the viewer, receives stream and key events |
| `plugin-extensions/` | Viewer page | Bottom panel, remote control, channel list |
| `popup.js`, `popup/` | Toolbar popup | Enforce-plugin toggle |

## Credits

This project is based on [HybridTvViewer](https://github.com/karl-rousseau/HybridTvViewer) by Karl Rousseau. It was developed further in the fork maintained by smartclip ([smartclip/HybridTvViewer](https://github.com/smartclip/HybridTvViewer)), which this repository continues. Many thanks to both for the groundwork.

The broadcast background video is from [Pexels](https://www.pexels.com/video/6973424/).

## License

MIT, see [LICENSE](LICENSE). The bundled Tiresias PC font is licensed under the GNU GPL v3, see [licenses/TiresiasPC-font](licenses/TiresiasPC-font).
