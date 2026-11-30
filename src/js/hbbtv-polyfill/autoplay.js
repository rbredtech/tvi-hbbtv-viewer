/**
 * A TV plays media without any user interaction, but Chrome only allows that for muted media until the user has
 * interacted with the page. Media that is blocked plays muted instead and gets its sound back with the first
 * interaction - a key or click in the app, or on the remote control, whose activation Chrome extends to the app page.
 */
const mutedForAutoplay = new Set();
let listeningForActivation = false;

function unmuteIfActivated() {
    if (!navigator.userActivation.hasBeenActive) {
        return;
    }
    for (const media of mutedForAutoplay) {
        media.muted = false;
    }
    mutedForAutoplay.clear();
}

function unmuteOnUserActivation(media) {
    mutedForAutoplay.add(media);
    if (!listeningForActivation) {
        listeningForActivation = true;
        // capture phase, so the polyfill's own key handling can't stop the event before it gets here
        window.addEventListener("keydown", unmuteIfActivated, true);
        window.addEventListener("pointerdown", unmuteIfActivated, true);
    }
}

/**
 * Like media.play(), but falls back to muted playback where the browser's autoplay policy blocks it.
 * @returns {Promise<void>} rejects like media.play() for any other reason
 */
export function playMedia(media) {
    return media.play().catch((error) => {
        if (error.name !== "NotAllowedError") {
            throw error;
        }
        console.info("hbbtv-polyfill: playing muted until the first user interaction (browser autoplay policy)", media.currentSrc || media.src);
        media.muted = true;
        unmuteOnUserActivation(media);
        return media.play();
    });
}
