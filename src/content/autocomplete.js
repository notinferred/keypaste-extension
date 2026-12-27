'use strict';

// How far the list keeps inside the viewport's edges.
const VIEWPORT_MARGIN = 8;

function cancelEvent(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
}

// Words only the person may read, such as a username or that there is none, drawn by the stylesheet from an attribute: a page's own search finds the text of a
// closed shadow root.
const createPrivateText = (className, text) => kpxcUI.createElement('span', `kpxcAutocomplete-private ${className}`, { 'data-text': text });

// Keeps an Enter the list answered from the page while it is still held down, since its repeats would send the form just filled.
const keepHeldEnter = function() {
    const held = new AbortController();
    const { signal } = held;
    window.addEventListener('keydown', e => {
        // The fill sends the page key events of its own.
        if (!e.isTrusted) {
            return;
        }

        if (e.key === 'Enter' && e.repeat) {
            cancelEvent(e);
        } else {
            held.abort();
        }
    }, { capture: true, signal });
    window.addEventListener('keyup', e => e.isTrusted && e.key === 'Enter' && held.abort(), { capture: true, signal });
};

/**
 * keypaste's list of a field's logins: drawn in a closed shadow root in the browser's top layer, answering only trusted
 * events, and refusing a pick while the page has covered, faded or just slipped it under the pointer.
 */
class Autocomplete {
    constructor() {
        this.elements = [];
        // What the arrow keys go through, each { element, row }, and the one chosen, none at -1.
        this.choices = [];
        this.index = -1;
        this.minWidth = 260;
        this.label = tr('autocompleteListLabel');
        this.input = undefined;
        this.wrapper = undefined;
        this.shadowRoot = undefined;
        this.container = undefined;
        this.sight = undefined;
        // The fields this list answers keys in, each listened to once.
        this.keyedInputs = new WeakSet();
    }

    clear() {
        this.elements = [];
    }

    // Does what a chosen row says, once a genuine click or Enter chose it.
    async act(row) {}

    // The rows to draw, each { kind, ... }: a title and a warning head the list, choices, notes and states fill it, and a footer ends it.
    // A row with an act can be chosen; the first that is ready is chosen as the list opens, so Enter takes it.
    rows() {
        return [];
    }

    ensureContainer(field) {
        if (this.wrapper) {
            // A page that replaced its body took the host with it, and one that moved it elsewhere could clip the list there.
            kpxcUI.bringHome(this.wrapper, kpxcUI.homeOf(field));
            return;
        }

        const styleSheet = createStylesheet('css/autocomplete.css');
        const colorStyleSheet = createStylesheet('css/on-page.css');
        this.wrapper = kpxcUI.createElement('div');
        this.wrapper.style.all = 'unset';
        this.wrapper.style.display = 'none';
        // The list measures nothing until both stylesheets arrive, the colors carrying its fonts and spacing, so it is shown and placed then.
        const loaded = sheet => new Promise(resolve => sheet.addEventListener('load', resolve, { once: true }));
        Promise.all([ loaded(styleSheet), loaded(colorStyleSheet) ]).then(() => {
            this.wrapper.style.display = 'block';
            this.updatePosition();
        });
        this.container = kpxcUI.createElement('div', 'kpxcAutocomplete-container', {
            id: 'kpxcAutocomplete-container',
            popover: 'manual',
        });
        this.container.style.margin = 0;

        this.shadowRoot = this.wrapper.attachShadow({ mode: 'closed' });
        this.shadowRoot.append(colorStyleSheet);
        this.shadowRoot.append(styleSheet);

        this.header = kpxcUI.createElement('div', 'kpxcAutocomplete-site');
        this.list = kpxcUI.createElement('div', 'kpxcAutocomplete-items', {
            id: 'kpxcAutocomplete-list',
            role: 'listbox',
            'aria-label': this.label
        });
        this.footer = kpxcUI.createElement('div', 'kpxcAutocomplete-footer');
        // Focus stays in the page's field, so the chosen login is announced through this line
        this.announcer = kpxcUI.createElement('div', 'kpxcAutocomplete-announcer', { role: 'status' });

        this.container.append(this.header, this.list, this.footer, this.announcer);
        this.shadowRoot.append(this.container);
        kpxcUI.homeOf(field).append(this.wrapper);
        kpxcUI.observeWrapper(this.wrapper);
        this.sight = new Sight(this.container, this.wrapper, {
            place: () => this.updatePosition(),
            home: () => kpxcUI.homeOf(this.input),
            scrolled: () => this.list.scrollTop,
        });
    }

    /**
     * Puts the open list back on top of the page's own top-layer content, which a page opens after it to draw over it, and starts its
     * settling again, so a pick counts only once the list has been seen on top for LIST_SETTLE_MS.
     */
    raise() {
        if (!this.isOpen() || !kpxcFields.popoverSupported || !this.container.matches(':popover-open')) {
            return;
        }

        this.container.hidePopover();
        kpxcUI.bringHome(this.wrapper, kpxcUI.homeOf(this.input));
        this.container.showPopover();
        this.sight.check({ restart: true });
    }

    async showList(inputField) {
        fieldMenus().forEach(menu => menu.closeList());
        this.ensureContainer(inputField);
        this.input = inputField;

        if (!this.keyedInputs.has(this.input)) {
            this.input.addEventListener('keydown', e => this.keyDown(e));
            this.keyedInputs.add(this.input);
        }

        this.container.classList.toggle('kp-on-dark', kpxcUI.isOnDarkBackground(inputField));
        this.draw();
        this.container.classList.add('kpxcAutocomplete-container--visible');
        if (kpxcFields.popoverSupported) {
            this.container.showPopover();
        }
        this.updatePosition();
        this.sight.start();
        inputField.focus({ preventScroll: true });
    }

    draw() {
        for (const part of [ this.header, this.list, this.footer ]) {
            part.replaceChildren();
        }

        this.index = -1;
        this.choices = [];
        for (const row of this.rows()) {
            const place = [ 'title', 'warning' ].includes(row.kind) ? this.header : row.kind === 'footer' ? this.footer : this.list;
            place.append(this.drawRow(row));
        }

        if (this.choices[0]?.row.ready) {
            this.choose(0);
        }

        // What the open list now says must itself be seen before an act on it counts.
        this.sight.check({ restart: true });
    }

    drawRow(row) {
        if (row.kind === 'title') {
            const title = kpxcUI.createElement('div', 'kpxcAutocomplete-title', { role: 'heading', 'aria-level': '2' });
            title.append(createSymbol(), kpxcUI.createElement('span', 'kpxcAutocomplete-title__text', {}, row.text));
            if (row.count) {
                title.append(createPrivateText('kpxcAutocomplete-title__count', String(row.count)));
            }
            return title;
        }

        if (row.kind === 'warning') {
            const warning = kpxcUI.createElement('div', 'kpxcAutocomplete-warning', { role: 'alert' });
            warning.append(createIcon('alert-triangle'), kpxcUI.createElement('span', '', {}, row.text));
            return warning;
        }

        if (row.kind === 'note') {
            return kpxcUI.createElement('div', 'kpxcAutocomplete-private kpxcAutocomplete-note', { role: 'note', 'aria-label': row.text, 'data-text': row.text });
        }

        if (row.kind === 'choice') {
            return this.drawChoice(row);
        }

        if (row.kind === 'notice') {
            return this.drawNotice(row);
        }

        return row.kind === 'footer' ? this.drawFooter(row) : this.drawStatus(row);
    }

    // One line: an icon, its words, what tells it from another of the same words, and what Enter does while it is the one chosen.
    drawChoice(row) {
        const choice = kpxcUI.createElement('div', 'kpxcAutocomplete-item', {
            role: 'option',
            'aria-selected': 'false',
            'aria-label': row.label ?? row.text,
        });
        choice.append(createIcon(row.icon), createPrivateText('kpxcAutocomplete-item__label', row.text));
        for (const detail of [ row.detail, row.vault ].filter(Boolean)) {
            choice.append(createPrivateText('kpxcAutocomplete-item__detail', detail));
        }

        if (row.ready) {
            const hint = kpxcUI.createElement('span', 'kpxcAutocomplete-item__hint', {}, row.hint ?? '');
            hint.append(createIcon('return'));
            choice.append(hint);
        }

        return this.answering(choice, choice, row);
    }

    // What the list says instead of logins, with the one button that leads on.
    drawStatus(row) {
        const status = kpxcUI.createElement('div', 'kpxcAutocomplete-status');
        const icon = createIcon(row.icon);
        icon.classList.toggle('kpxcAutocomplete-status__warn', row.icon === 'alert-triangle');
        status.append(icon, row.vault || row.isPrivate ? createPrivateText('kpxcAutocomplete-status__label', row.text) : kpxcUI.createElement('span', 'kpxcAutocomplete-status__label', {}, row.text));
        if (row.button) {
            const button = kpxcUI.createElement('button', 'kpxcAutocomplete-button', { type: 'button' }, row.button);
            status.append(this.answering(button, button, row));
        }

        status.addEventListener('mousedown', e => e.stopPropagation());
        return status;
    }

    // What went wrong with a fill, with the ways on.
    drawNotice(row) {
        const notice = kpxcUI.createElement('div', 'kpxcAutocomplete-notice', { role: 'alert' });
        const words = kpxcUI.createElement('div', 'kpxcAutocomplete-notice__words');
        words.append(kpxcUI.createElement('div', 'kpxcAutocomplete-notice__title', {}, row.title), kpxcUI.createElement('div', '', {}, row.text));
        const buttons = kpxcUI.createElement('div', 'kpxcAutocomplete-notice__buttons');
        for (const { text, act, primary } of row.buttons) {
            const button = kpxcUI.createElement('button', `kpxcAutocomplete-button${primary ? ' kpxcAutocomplete-button--primary' : ''}`, { type: 'button' }, text);
            // The page's field keeps the keyboard, which the button would give back.
            button.addEventListener('mousedown', e => e.preventDefault());
            buttons.append(this.answering(button, button, { kind: 'button', text, act }));
        }
        words.append(buttons);
        const icon = createIcon(row.icon);
        icon.classList.toggle('kpxcAutocomplete-status__warn', row.icon === 'alert-triangle');
        notice.append(icon, words);
        return notice;
    }

    drawFooter(row) {
        const footer = kpxcUI.createElement('div', 'kpxcAutocomplete-foot');
        footer.append(createPrivateText('kpxcAutocomplete-foot__vault', row.vaultName));
        return footer;
    }

    // Makes an element of the list one the arrow keys reach and a click or Enter answers.
    answering(element, clicked, row) {
        const choice = { element, row };
        this.choices.push(choice);
        clicked.addEventListener('click', e => this.respond(e, choice));
        element.addEventListener('mousemove', e => {
            if (e.movementX !== 0 || e.movementY !== 0) {
                this.choose(this.choices.indexOf(choice));
            }
        });
        element.addEventListener('mousedown', e => e.stopPropagation());
        element.addEventListener('mouseup', e => e.stopPropagation());
        return element;
    }

    async respond(e, { element, row }) {
        // Enter on a button that has the focus comes as a click, and what the button does may give the field the focus while the key is down.
        if (e.isTrusted && e.type === 'click' && e.detail === 0) {
            keepHeldEnter();
        }

        if (!this.isGenuine(e, element)) {
            return;
        }

        e.stopPropagation();
        await this.act(row);
    }

    // Whether a person's act on one of the open list's choices may count.
    isGenuine(e, element) {
        const rect = this.container.getBoundingClientRect();
        return Boolean(this.input) && rect.width >= 40 && rect.height >= 20 && this.sight.counts(e, element);
    }

    choose(index) {
        for (const [ i, { element } ] of this.choices.entries()) {
            element.classList.toggle('kpxcAutocomplete--chosen', i === index);
            if (element.getAttribute('role') === 'option') {
                element.setAttribute('aria-selected', String(i === index));
            }
        }

        this.index = index;
        const chosen = this.choices[index]?.element;
        chosen?.scrollIntoView({ block: 'nearest' });
        const row = this.choices[index]?.row;
        this.announcer.replaceChildren();
        if (row) {
            // Named and not written, so that it is said and yet never found by the page's search.
            this.announcer.append(kpxcUI.createElement('span', '', { role: 'img', 'aria-label': row.label ?? [ row.text, row.button ].filter(Boolean).join(', ') }));
        }
    }

    // With byPerson, a click elsewhere, Escape or another list, a list still being asked for is called off too.
    closeList({ byPerson = true } = {}) {
        this.input = undefined;
        if (byPerson) {
            this.opening = undefined;
        }
        this.unlockAsked = false;
        this.sight?.stop();
        if (!this.shadowRoot) {
            return;
        }

        this.container.classList.remove('kpxcAutocomplete-container--visible');
        this.announcer.replaceChildren();
        if (kpxcFields.popoverSupported && this.container.matches(':popover-open')) {
            this.container.hidePopover();
        }
    }

    isOpen() {
        return this.input !== undefined;
    }

    /**
     * Keys while the list is open, focus staying in the page's field: ArrowDown and ArrowUp go through all it offers, Enter takes the
     * one chosen, Escape closes.
     */
    async keyDown(e) {
        if (!e.isTrusted || !this.isOpen()) {
            return;
        }

        const { length } = this.choices;
        if (e.key === 'ArrowDown' && length > 0) {
            cancelEvent(e);
            this.choose((this.index + 1) % length);
        } else if (e.key === 'ArrowUp' && length > 0) {
            cancelEvent(e);
            this.choose((this.index > 0 ? this.index : length) - 1);
        } else if (e.key === 'Enter' && this.choices[this.index]) {
            cancelEvent(e);
            if (!e.repeat) {
                keepHeldEnter();
                await this.respond(e, this.choices[this.index]);
            }
        } else if (e.key === 'Escape') {
            // The key closes the list and not also the page's dialog around it.
            e.preventDefault();
            this.closeList();
        } else if (e.key === 'Tab') {
            this.closeList();
        }
    }

    // The least and most the open list may be wide beside a field.
    widthsFor(rect) {
        return { least: Math.max(rect.width, this.minWidth), most: Math.max(rect.width, 420) };
    }

    updatePosition() {
        if (!this.container || !this.input) {
            return;
        }

        // The list is drawn at its own size whatever the page's zoom, so it is placed in the viewport's own pixels.
        const rect = this.input.getBoundingClientRect();
        const { least, most } = this.widthsFor(rect);
        setStyles(this.container, { minWidth: `min(${Pixels(least)}, calc(100vw - ${Pixels(2 * VIEWPORT_MARGIN)}))` });
        setStyles(this.list, { maxWidth: Pixels(most) });

        const menuRect = this.container.getBoundingClientRect();
        const viewport = window.self.visualViewport;
        // Below the field when it fits there, or when there is more room below than above.
        const below = rect.bottom + menuRect.height <= viewport.height || rect.top < viewport.height - rect.bottom;
        const beside = below ? rect.bottom + 4 : rect.top - menuRect.height - 4;
        // Whole inside the window wherever the page puts the field, so its site and warning can always be read.
        const top = Math.max(VIEWPORT_MARGIN, Math.min(beside, viewport.height - menuRect.height - VIEWPORT_MARGIN));
        const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, viewport.width - menuRect.width - VIEWPORT_MARGIN));

        // In the top layer the list is placed against the viewport, beside the field; without one, against the page.
        const scrolled = kpxcFields.popoverSupported ? { top: 0, left: 0 } : { top: kpxcUI.getScrollTop(), left: kpxcUI.getScrollLeft() };
        setStyles(this.container, { top: Pixels(top + scrolled.top), left: Pixels(left + scrolled.left) });
    }
}

// Sets only the styles that changed, since writing one, the same or not, is a change a Sight hears.
const setStyles = function(element, styles) {
    for (const [ name, value ] of Object.entries(styles)) {
        if (element.dataset[name] !== value) {
            element.dataset[name] = value;
            element.style[name] = value;
        }
    }
};

// Global handlers
const handleOutsideClick = function(e, autocompleteMenu) {
    if (e.target !== autocompleteMenu.input
        && e.target !== autocompleteMenu.wrapper
        && !e.target.classList?.contains('kpxc-username-icon')) {
        autocompleteMenu.closeList();
    }
};

// keypaste's list of logins, its password popup and its list of codes, one open at a time.
const fieldMenus = () => [ kpxcUserAutocomplete, kpxcPasswordOffer, kpxcCodeAutocomplete ];

// The page's popovers, dialogs and fullscreen elements enter the top layer above whatever is already there, keypaste's key icons
// list and bar among them; Firefox cannot tell that they cover those, so each one the page opens puts keypaste's back on top.
const raiseKeypaste = function() {
    kpxcUsernameIcons.icons.forEach(icon => icon.raise());
    fieldMenus().forEach(menu => menu.raise());
    kpxcSaveBar.raise();
};
document.addEventListener('toggle', e => e.newState === 'open' && raiseKeypaste(), true);
document.addEventListener('fullscreenchange', raiseKeypaste, true);
// A dialog that opens as a modal takes keypaste's elements for it in and gives them back as it closes, and a sign-in in it, unseen until
// then, gets its icon.
new MutationObserver(records => {
    const dialogs = records.map(record => record.target).filter(target => target instanceof HTMLDialogElement);
    if (dialogs.length === 0) {
        return;
    }

    dialogs.forEach(kpxcUI.noteDialog);
    fieldMenus().filter(menu => menu.isOpen() && dialogs.some(dialog => !dialog.open && dialog.contains(menu.wrapper))).forEach(menu => menu.closeList());
    raiseKeypaste();
    if (kpxc.settings.useObserver) {
        for (const dialog of new Set(dialogs)) {
            dialog.open ? kpxcObserverHelper.handleObserverAdd(dialog) : kpxcObserverHelper.handleObserverRemove(dialog);
        }
    }
}).observe(document.documentElement, { attributes: true, attributeFilter: [ 'open' ], subtree: true });

// Detect click outside autocomplete
document.addEventListener('click', function(e) {
    if (!e.isTrusted) {
        return;
    }

    if (kpxcIcons.asked?.field !== e.composedPath()[0]) {
        kpxcIcons.asked = undefined;
    }
    for (const menu of fieldMenus()) {
        handleOutsideClick(e, menu);
    }
});

/**
 * A person's click in a field keypaste drew its key icon in opens what the icon offers: only a trusted pointer click on the field
 * where it is the topmost thing, never focus, autofocus or a page script's event. Unlike the icon it never continues a fill, since
 * a page can make a field look like anything; the list opens and the person picks.
 */
document.addEventListener('click', function(e) {
    if (!e.isTrusted || !(e instanceof MouseEvent) || e.detail === 0) {
        return;
    }

    const field = e.composedPath()[0];
    if (!(field instanceof HTMLInputElement) || kpxcIcons.iconTypeOf(field) === undefined || kpxcIcons.isOpenFor(field)) {
        return;
    }

    if (isCutOff() || field.getRootNode().elementFromPoint?.(e.clientX, e.clientY) !== field || !kpxcFields.isVisible(field)) {
        return;
    }

    kpxcIcons.activate(field);
}, true);

/**
 * A person who types in the page goes on without keypaste's list, which would lie over the field they go to next: it closes, or never opens
 * where keypaste is still being asked. Only the browser's own events count, so a fill, whose events are a script's, is no typing.
 */
document.addEventListener('input', function(e) {
    if (!e.isTrusted || kpxcUI.isOwn(e.target)) {
        return;
    }

    kpxcIcons.typedPast = kpxcIcons.asked ?? kpxcIcons.typedPast;
    kpxcIcons.asked = undefined;
    fieldMenus().forEach(menu => menu.closeList());
}, true);

// What says that the page or the browser offers suggestions of its own in a box, which ArrowDown goes through.
const OWN_SUGGESTIONS = '[role~=combobox i], [list], [aria-autocomplete]:not([aria-autocomplete=none i]), [aria-controls], [aria-haspopup=listbox i], [aria-expanded=true i]';

// ArrowDown opens again what the person typed past in a one-line box, unless the box has suggestions of its own; anywhere else it is the page's.
document.addEventListener('keydown', function(e) {
    const { field, ...offer } = kpxcIcons.typedPast ?? {};
    if (!e.isTrusted || e.key !== 'ArrowDown' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !field || e.composedPath()[0] !== field) {
        return;
    }

    if (!(field instanceof HTMLInputElement) || field.matches(OWN_SUGGESTIONS) || isCutOff() || !kpxcFields.isVisible(field)) {
        return;
    }

    cancelEvent(e);
    kpxcIcons.activate(field, offer);
}, true);

// The bar and the notification make way for the fields of a page the person is filling in. A press on either focuses its button, and one
// that moved then would lose the click.
for (const event of [ 'focusin', 'input' ]) {
    document.addEventListener(event, e => {
        if (e.isTrusted && !kpxcUI.isOwn(e.target)) {
            kpxcSaveBar.makeWay();
            kpxcUI.makeNotificationWay();
        }
    }, true);
}

window.addEventListener('resize', () => fieldMenus().forEach(menu => menu.updatePosition()));
window.addEventListener('scroll', () => fieldMenus().forEach(menu => menu.updatePosition()), true);
