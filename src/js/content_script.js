
if (document && document.body) {
    initialize();
} else {
    document.addEventListener("DOMContentLoaded", () => {
        initialize();
    });
}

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

/**
 * Send message down the message bus. 
 * @param {*} messageObj 
 * @param {*} responseCallback 
 */
function sendMessage(messageObj, responseCallback) {
    chrome.runtime.sendMessage(messageObj, (response) => {
        responseCallback(response);
    });
}

function isHttpUrl(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url);
}

/**
 * The app url is everything after the first "?" of the plugin page url.
 * It is not encoded, so it stays readable in the address bar.
 */
function getAppUrlFromLocation() {
    const href = window.location.href;
    const separatorIndex = href.indexOf("?");
    if (separatorIndex < 0) {
        return undefined;
    }
    const appUrl = href.slice(separatorIndex + 1);
    return isHttpUrl(appUrl) ? appUrl : undefined;
}

/**
 * Keep address bar and title on the page the app iframe currently shows, so a reload or bookmark returns there.
 */
function followIframeLocation(iframe) {
    window.addEventListener("message", (event) => {
        if (event.source !== iframe.contentWindow || event.data?.topic !== "iframeLocation") {
            return;
        }
        const href = event.data.data?.href;
        if (!isHttpUrl(href)) {
            return;
        }
        history.replaceState(null, "", `${window.location.origin}${window.location.pathname}?${href}`);
        document.title = href;
    });
}

function initialize() {
    const appUrl = getAppUrlFromLocation();
    if (!appUrl) {
        console.error("plugin page opened without an http(s) app url", window.location.href);
        return;
    }
    document.title = appUrl;
    new Promise((res, rej) => {
        // register the app url for this tab before loading it, so the background injects the polyfill into the iframe
        sendMessage({ type: "setLocation", url: appUrl }, res);
    }).then(() => {
        const overlay = document.getElementById("div-iframe-overlay");
        var iframe = document.createElement('iframe');
        iframe.id = "iframe-plugin"
        iframe.src = appUrl;
        iframe.allow = "autoplay";
        followIframeLocation(iframe);

        document.body.addEventListener("click", (e) => {
            iframe.classList.remove("focused");
        }, false);

        document.body.appendChild(iframe);

        overlay.addEventListener("click", (e) => {
            e.stopImmediatePropagation();
            iframe.classList.add("focused");
            // set keyboard focus on iframe even if it is not clickable through overlay div
            iframe.focus();
        }, true);

        loadJsCssFile("plugin-extensions.js", "js");
    })
}
