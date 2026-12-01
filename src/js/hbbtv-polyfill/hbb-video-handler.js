import { OipfVideoBroadcastMapper } from "./video-broadcast-embedded-object";
import { OipfAVControlMapper } from "./a-v-control-embedded-object";

// append play method to <object> tag
HTMLObjectElement.prototype.play = () => { };

export class VideoHandler {
    constructor() {
        this.videoBroadcastEmbeddedObject = undefined;
    }

    checkNodeTypeAndInjectVideoMethods(node) {
        let mimeType = node.type;
        if (!node.type){
            return;  
        } 
        mimeType = mimeType.toLowerCase(); // ensure lower case string comparison

        if (mimeType.lastIndexOf('video/broadcast', 0) === 0) {
            console.log('hbbtv-polyfill: BROADCAST VIDEO PLAYER ...');
            this.videoBroadcastEmbeddedObject = new OipfVideoBroadcastMapper(node);
        }
        if (mimeType.lastIndexOf('video/mpeg4', 0) === 0 ||
            mimeType.lastIndexOf('video/mp4', 0) === 0 ||  // h.264 video
            mimeType.lastIndexOf('audio/mp4', 0) === 0 ||  // aac audio
            mimeType.lastIndexOf('audio/mpeg', 0) === 0) { // mp3 audio
            console.log('hbbtv-polyfill: BROADBAND VIDEO PLAYER ...');
            new OipfAVControlMapper(node);
        }
        // setup mpeg dash player
        if(mimeType.lastIndexOf('application/dash+xml', 0) === 0){
            console.log('hbbtv-polyfill: DASH VIDEO PLAYER ...');
            new OipfAVControlMapper(node, true);
        }
    }
}
