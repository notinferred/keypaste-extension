'use strict';

// Firefox gives content scripts an element's open or closed shadow root as a property and has no dom API, so only the Firefox
// package carries this file (build.js).
const openOrClosedShadowRoot = (element) => element.openOrClosedShadowRoot;
