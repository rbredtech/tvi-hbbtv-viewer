// This one needs to be loaded via webpack html-loader
import bottomUIHtmlTemplate from "./bottom-ui-template.html";

export class BottomUi {

    constructor(messageHandler) {
        this.bottomUiDiv;
        this.messageHandler = messageHandler;
    }

    initialize() {
        // add container
        const body = document.getElementsByTagName("body")[0];
        body.insertAdjacentHTML("beforeend", bottomUIHtmlTemplate); // insert template into page
        const submitStreamEventButton = document.getElementById("input-streamevent-submit");
        if (submitStreamEventButton) {
            submitStreamEventButton.addEventListener("click", () => {
                this.submitStreamEvent();
            })
        }
        const saveUAButton = document.getElementById("input-useragent-save");
        if (saveUAButton) {
            saveUAButton.addEventListener("click", () => {
                this.saveUA();
            })
        }
        const saveBroadcastVideoButton = document.getElementById("input-broadcastvideo-save");
        if (saveBroadcastVideoButton) {
            saveBroadcastVideoButton.addEventListener("click", () => {
                this.saveBroadcastVideo();
            })
        }
        // the save buttons stay disabled until the current values are shown, saving an unfilled field would reset it
        const saveButtons = [saveUAButton, saveBroadcastVideoButton].filter(Boolean);
        saveButtons.forEach((button) => { button.disabled = true; });
        // get config and set user agent and broadcast video in ui
        this._sendMessageToBackgroundScript({type: "getPolyfillBaseConfig"}, (data) => {
            if (!data || data.type === "error") {
                console.error("loading the viewer config failed", chrome.runtime.lastError || data);
                return;
            }
            const userAgent = data.userAgent || navigator.userAgent;
            document.getElementById("input-useragent").value = userAgent;
            document.getElementById("input-broadcastvideo").value = data.broadcastVideoUrl || "";
            saveButtons.forEach((button) => { button.disabled = false; });
        });

    }

    saveBroadcastVideo() {
        const input = document.getElementById("input-broadcastvideo");
        input.setCustomValidity("");
        // on success the tab reloads, so only an error needs handling here
        this._sendMessageToBackgroundScript({ type: "broadcastVideoUrl", data: { url: input.value } }, (response) => {
            if (response && response.type === "error") {
                input.setCustomValidity("Enter an http(s) url, or leave the field empty for the default video.");
                input.reportValidity();
            }
        });
    }

    saveUA() {
        const ua = document.getElementById("input-useragent").value;
        new Promise((res, rej) => {
            this._sendMessageToBackgroundScript({ type: "userAgent", data: { userAgent: ua } });
        })
    }

    submitStreamEvent() {
        const data = document.getElementById("input-streamevent-data").value;
        const name = document.getElementById("input-streamevent-name").value;
        const text = document.getElementById("input-streamevent-text").value;

        this.messageHandler.sendMessage({ topic: "streamevent", data: { name, data, text } })
    }


    /**
    * Send message down the message bus. 
    * @param {*} messageObj 
    * @param {*} responseCallback 
    */
    _sendMessageToBackgroundScript(messageObj, responseCallback) {
        chrome.runtime.sendMessage(messageObj, (response) => {
            responseCallback && responseCallback(response);
        });
    }

}


