// compiled and loaded into plugin.html, which the content script frames inside the app page
import "../../css/hbb-extension-content-ui.scss";

import { BottomUi } from "./bottom-ui";
import { RemoteControl } from "./remote-control";
import { ChannelList } from "./channel-list";
import { MessageHandler } from "../shared/message-handler";


const messageHandler = new MessageHandler(window, window.parent);

const bottomUi = new BottomUi(messageHandler);
bottomUi.initialize();

const remoteControl = new RemoteControl(document.body, messageHandler);
remoteControl.initialize();

const channelList = new ChannelList(document.body, messageHandler);
channelList.initialize();

// the app is loaded before this UI, so ask it to report its state again
messageHandler.sendMessage({ topic: "uiReady" });
