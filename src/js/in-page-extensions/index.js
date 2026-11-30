import { MessageHandler } from "../shared/message-handler";
import { VIEWER_UI_FRAME_ID } from "../shared/viewer-ui";
import { StateReporterService } from "./state-reporter";
import {StreamEventHandler} from "./streamevent-handler"
import {KeyEventHandler} from "./keyevent-handler"

// the viewer UI iframe is added by the content script once the DOM is ready, so it is looked up on every message
const viewerUi = {
    postMessage(message, targetOrigin) {
        const uiFrame = document.getElementById(VIEWER_UI_FRAME_ID);
        if (uiFrame && uiFrame.contentWindow) {
            uiFrame.contentWindow.postMessage(message, targetOrigin);
        }
    }
};

// injected like the polyfill, possibly twice (see loadPolyfill); only the first one sets up
export function loadInPageExtensions() {
    if (window.HBBTV_POLYFILL_NS.inPageExtensionsLoaded) {
        return;
    }
    window.HBBTV_POLYFILL_NS.inPageExtensionsLoaded = true;
    const messageHandler = new MessageHandler(window, viewerUi);
    const reporter = new StateReporterService(messageHandler);
    reporter.initialize();
    new StreamEventHandler(messageHandler);
    new KeyEventHandler(messageHandler);
}
