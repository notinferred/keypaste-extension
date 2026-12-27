'use strict';

/**
 * @Object kpxcHeldKeys
 * Keeps what the person types from the page while keypaste's unlock, which they just asked for, is still to come in front: their password
 * may already be on its way. Nothing typed is read further than what kind of key it is, and none of it is kept. Loaded before the page's
 * own scripts, whose listeners would otherwise hear a key first.
 */
const kpxcHeldKeys = { held: undefined, endedByEscape: false };

// keypaste waits two minutes for the unlock, and a closed one starts first.
const LONGEST_UNLOCK_MS = 150 * 1000;

const HELD_EVENTS = [ 'keydown', 'keypress', 'keyup', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'paste' ];

// The field with the keyboard, inside whatever shadow roots of the page's, and none where a frame has it.
const focusedField = function() {
    let field = document.activeElement;
    for (let root; (root = field && openOrClosedShadowRoot(field)) && root.activeElement;) {
        field = root.activeElement;
    }

    return !field || field === document.body || field instanceof HTMLIFrameElement ? undefined : field;
};

// Takes the keyboard from a field, which finds its caret again with it. Chromium still puts what an input method ends with at a caret left behind.
const takeKeyboard = function(field) {
    field?.blur();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        window.getSelection()?.removeAllRanges();
    }
};

// Whether a key is a browser's, system's or page's shortcut and not a character: AltGr, Option on a Mac, Ctrl with Alt and Alt with the
// number pad type characters.
const isShortcut = function(e) {
    if ([ 'Control', 'Alt', 'Meta' ].includes(e.key)) {
        return true;
    }

    const isMac = navigator.platform.startsWith('Mac');
    const types = e.getModifierState('AltGraph')
        || e.altKey && (isMac ? !e.ctrlKey && !e.metaKey : e.ctrlKey || e.code.startsWith('Numpad'));
    return !types && (e.ctrlKey || e.altKey || e.metaKey);
};

/**
 * Holds the keys until asking, the person's own request for the unlock, is answered or fails, and gives its answer. They end sooner once
 * the page loses the keyboard, the person clicks in it or presses Escape, or the longest unlock has passed; whatever else the page can
 * bring about, such as keypaste's list closing, ends nothing. ended hears which act of the person's it was: click, escape or away.
 * Meanwhile no field has the keyboard, since a page cannot be kept from what an input method composes in one; back, or the field that had
 * it, gets it again.
 */
kpxcHeldKeys.during = async function(asking, { back, ended } = {}) {
    kpxcHeldKeys.end('replaced');
    listen();
    const focused = focusedField();
    const held = kpxcHeldKeys.held = { ended, back: back ?? focused };
    // The button pressed can have the keyboard, and the field still the caret.
    [ focused, held.back ].forEach(takeKeyboard);
    held.timer = setTimeout(() => kpxcHeldKeys.held === held && kpxcHeldKeys.end('late'), LONGEST_UNLOCK_MS);
    try {
        return await asking;
    } finally {
        if (kpxcHeldKeys.held === held) {
            kpxcHeldKeys.end('answered');
        }
    }
};

kpxcHeldKeys.end = function(how) {
    const { held } = kpxcHeldKeys;
    if (!held) {
        return;
    }

    kpxcHeldKeys.held = undefined;
    clearTimeout(held.timer);
    // A click gives the keyboard to what was clicked, and a field the page or the person chose meanwhile keeps it.
    if (how !== 'click' && !focusedField() && held.back?.isConnected) {
        held.back.focus({ preventScroll: true });
    }
    kpxcHeldKeys.endedByEscape = how === 'escape';
    if ([ 'click', 'escape', 'away' ].includes(how)) {
        held.ended?.(how);
    }
};

const cancelKey = function(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
};

const holdKey = function(e) {
    if (!e.isTrusted) {
        return;
    }

    if (!kpxcHeldKeys.held) {
        // The Escape that ended it is still down.
        kpxcHeldKeys.endedByEscape &&= e.key === 'Escape' && (e.type === 'keyup' || e.repeat);
        if (kpxcHeldKeys.endedByEscape) {
            cancelKey(e);
            kpxcHeldKeys.endedByEscape = e.type !== 'keyup';
        }
        return;
    }

    if (isCutOff()) {
        kpxcHeldKeys.end('cut-off');
        return;
    }

    if (e instanceof KeyboardEvent && isShortcut(e)) {
        return;
    }

    cancelKey(e);
    if (e.type === 'compositionstart') {
        // The page took the keyboard back to a field, and what is composed there cannot be cancelled.
        takeKeyboard(focusedField());
    } else if (e.type === 'keydown' && e.key === 'Escape') {
        kpxcHeldKeys.end('escape');
    }
};

// A click on keypaste's own list or bar is none in the page.
const endAtClick = function(e) {
    if (kpxcHeldKeys.held && e.isTrusted && ![ ...fieldMenus(), kpxcSaveBar ].some(({ wrapper }) => wrapper === e.target)) {
        kpxcHeldKeys.end('click');
    }
};

// Whether the keyboard is anywhere in the page, which only the topmost frame can tell; without its word the keys are given back.
const pageHasKeyboard = async function() {
    return document.hasFocus() || window.self !== window.top && await sendMessage('page_has_keyboard').catch(() => false) === true;
};

// The window hears this too when the keyboard only goes to another frame of the page, and Firefox says it is gone only afterwards.
const endOnceAway = async function(e) {
    const { held } = kpxcHeldKeys;
    if (!held || !e.isTrusted || e.target !== window) {
        return;
    }

    await new Promise(resolve => setTimeout(resolve));
    if (!await pageHasKeyboard() && kpxcHeldKeys.held === held) {
        kpxcHeldKeys.end('away');
    }
};

// Listens once however often it is called. A page that writes itself anew takes the listeners away, so each hold adds them
// again, though behind any the page has added at the window by then.
const listen = function() {
    HELD_EVENTS.forEach(type => window.addEventListener(type, holdKey, true));
    [ 'pointerdown', 'click' ].forEach(type => window.addEventListener(type, endAtClick, true));
    window.addEventListener('blur', endOnceAway, true);
};
listen();
