import { VIEWER_UI_FRAME_ID } from "../shared/viewer-ui";

export class KeyEventHandler {
    constructor(messageHandler) {
        this.messageHandler = messageHandler;
        // a click on the remote control focuses the viewer UI iframe, remember the app's element that lost the focus
        this.appFocus = null;
        // relatedTarget doesn't name the iframe, so look where the focus went once it moved
        document.addEventListener("focusout", (event) => {
            const element = event.target;
            setTimeout(() => {
                const focused = document.activeElement;
                this.appFocus = focused && focused.id === VIEWER_UI_FRAME_ID ? element : null;
            });
        }, true);
        this.messageHandler.subscribe("doKeyPress", this.onKeyEvent.bind(this));
    }

    onKeyEvent(data) { // {keyCode}
        // on a TV the remote control doesn't take the focus, its keys go to the element the app focused
        const viewerUi = document.getElementById(VIEWER_UI_FRAME_ID);
        if (viewerUi && document.activeElement === viewerUi) {
            if (this.appFocus && this.appFocus.isConnected) {
                this.appFocus.focus({ preventScroll: true });
            } else {
                viewerUi.blur();
            }
        }
        let keyboardEvent = new KeyboardEvent('keydown', { bubbles: true, keyCode: data.keyCode });
        window.document.dispatchEvent(keyboardEvent);
    }
}
