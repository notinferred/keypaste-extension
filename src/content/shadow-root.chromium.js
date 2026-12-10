'use strict';

// Chromium gives content scripts an element's open or closed shadow root through its dom API, which Firefox does not have, so only
// the Chromium package carries this file (build.js).
const openOrClosedShadowRoot = (element) => browser.dom.openOrClosedShadowRoot(element);
