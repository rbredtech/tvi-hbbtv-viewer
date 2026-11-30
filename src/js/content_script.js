import { VIEWER_UI_FRAME_ID } from "./shared/viewer-ui";

// the viewer UI page holds the remote control (right of the 1280x720 app area) and the bottom panel (below it)
const VIEWER_UI_WIDTH = "1460px";
const VIEWER_UI_HEIGHT = "900px";

// inject a css or js file into dom via tags
function loadJsCssFile(filename, filetype) {
    let fileref;
    if (filetype === "js") {
        fileref = document.createElement('script');
        fileref.setAttribute("type", "text/javascript");
        const name = chrome.runtime.getURL(filename);
        fileref.setAttribute("src", name);
    }
    else if (filetype === "css") {
        fileref = document.createElement("link");
        fileref.setAttribute("rel", "stylesheet");
        fileref.setAttribute("type", "text/css");
        const name = chrome.runtime.getURL(filename);
        fileref.setAttribute("href", name);
    }
    if (fileref) {
        document.getElementsByTagName("head")[0].appendChild(fileref);
    }
}

// channel config and user agent have already been set up in the page by the background script
function loadPolyfill() {
    // inject hbbtv polyfill
    var s = document.createElement('script');
    s.src = chrome.runtime.getURL('hbbtv_polyfill.js');
    // after polyfill has been loaded, load the rest of the hbbtv plugin.
    s.onload = function () {
        // inject extension functionality - e.g. gluecode between extension parent view and iframe
        loadJsCssFile("in-page-extensions.js", "js");
    };
    (document.head || document.documentElement).appendChild(s);

    // inject hbbtv font
    // Note: Tiresias Screenfont as defined for HbbTv is not license free --> we use the "similar" GNU License released Tiresias PC font
    const fontlocation = chrome.runtime.getURL("TiresiasPCfont.ttf");
    let font1 = new FontFace("Tiresias", "url(" + fontlocation + ")"); // selected by font-family:"Tiresias"
    let font2 = new FontFace("Tiresias Signfont", "url(" + fontlocation + ")");
    let font3 = new FontFace("Tiresias Screenfont", "url(" + fontlocation + ")");
    let font4 = new FontFace("TiresiasScreenfont", "url(" + fontlocation + ")");
    document.fonts.add(font1);
    document.fonts.add(font2);
    document.fonts.add(font3);
    document.fonts.add(font4);
    if (document && document.body) {
        if (window == window.top) {
            document.body.style["font-family"] = "Tiresias";
        }
    } else {
        document.addEventListener("DOMContentLoaded", () => {
            document.body.style["font-family"] = "Tiresias";
        });
    }
}

/**
 * The viewer UI is an extension page in a transparent iframe behind the app, so its styles and key handling stay
 * separate from the app's. It is appended to <html> rather than <body>, so apps that replace their body don't remove it.
 */
function addViewerUi() {
    if (document.getElementById(VIEWER_UI_FRAME_ID)) {
        return;
    }
    const uiFrame = document.createElement("iframe");
    uiFrame.id = VIEWER_UI_FRAME_ID;
    uiFrame.src = chrome.runtime.getURL("plugin.html");
    const style = {
        position: "absolute",
        top: "0px",
        left: "0px",
        width: VIEWER_UI_WIDTH,
        height: VIEWER_UI_HEIGHT,
        margin: "0px",
        padding: "0px",
        border: "none",
        display: "block",
        visibility: "visible",
        background: "transparent",
        // a color scheme different from the UI page's would make the iframe paint an opaque background
        "color-scheme": "normal",
        "z-index": "-1",
    };
    // important, so app styles for iframes can't hide or move the UI
    for (const [property, value] of Object.entries(style)) {
        uiFrame.style.setProperty(property, value, "important");
    }
    document.documentElement.appendChild(uiFrame);
    // like a TV screen, show nothing of the app outside its 1280x720 body (set by the polyfill), so content placed
    // off-screen doesn't cover the UI; clip-path also clips fixed-position elements, unlike overflow
    if (document.body) {
        document.body.style.setProperty("clip-path", "inset(0px)");
    }

    window.addEventListener("message", (event) => {
        if (event.source !== uiFrame.contentWindow) {
            return;
        }
        const topic = event.data?.topic;
        if (topic === "uiOverlay") {
            // the channel list overlaps the app area, so the UI has to be in front of the app while it is open
            uiFrame.style.setProperty("z-index", event.data.data?.visible ? "2147483647" : "-1", "important");
        } else if (topic === "reloadApp") {
            window.location.reload();
        }
    });
}

loadPolyfill();
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addViewerUi);
} else {
    addViewerUi();
}
