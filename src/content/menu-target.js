'use strict';

/**
 * @Object kpxcMenuTarget
 * The field the person opened the browser's menu on, since the menu does not say which one a choice in it was for. Loaded before the page's
 * own scripts, whose listener could otherwise come first and keep the press from keypaste.
 */
const kpxcMenuTarget = {};

// A field whose menu was dismissed is forgotten with the next press, since the browser can open a menu without telling the page.
window.addEventListener('pointerdown', e => {
    if (e.isTrusted) {
        kpxcMenuTarget.element = undefined;
    }
}, true);

window.addEventListener('contextmenu', e => {
    if (!e.isTrusted) {
        return;
    }

    let target = e.composedPath()[0];
    // A closed shadow root of the page's shows only its host.
    for (let root; (root = target instanceof Element && openOrClosedShadowRoot(target));) {
        const inner = root.elementFromPoint(e.clientX, e.clientY);
        if (!inner || inner === target) {
            break;
        }
        target = inner;
    }
    kpxcMenuTarget.element = target;
}, true);

// Gives the field once, for the one choice that can follow a press, or undefined when no press was seen or the page has taken the field away.
kpxcMenuTarget.take = function() {
    const { element } = kpxcMenuTarget;
    kpxcMenuTarget.element = undefined;
    return element?.isConnected ? element : undefined;
};
