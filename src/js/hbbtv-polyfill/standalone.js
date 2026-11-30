// standalone polyfill (build/hbbtv_polyfill.js): includes dash.js, which the extension injects as a separate file
import * as dashjs from "dashjs";
import { loadPolyfill } from "./index.js";

loadPolyfill();

// the polyfill only needs dash.js once a DASH player is created, after this module has run
window.dashjs = window.dashjs || dashjs;
