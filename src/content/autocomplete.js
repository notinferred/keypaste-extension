'use strict';

const MAX_AUTOCOMPLETE_NAME_LEN = 50;

// How far the list keeps inside the viewport's edges.
const VIEWPORT_MARGIN = 8;

function cancelEvent(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
}

/**
 * keypaste's list of a field's logins: drawn in a closed shadow root in the browser's top layer, answering only trusted
 * events, and refusing a pick while the page has covered, faded or just slipped it under the pointer.
 */
class Autocomplete {
    constructor() {
        this.elements = [];
        this.index = -1;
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

    async itemClick(e, item) {}

    async itemEnter(item) {}

    // The rows to draw, each { kind, ... }: what a pick does, the site and a warning head the list, logins, notes and states fill it,
    // actions end it.
    rows() {
        return [];
    }

    ensureContainer() {
        if (this.wrapper) {
            // A page that replaced its body took the host with it, and one that moved it elsewhere could clip the list there.
            if (this.wrapper.parentElement !== document.body) {
                document.body.append(this.wrapper);
            }
            return;
        }

        const styleSheet = createStylesheet('css/autocomplete.css');
        const colorStyleSheet = createStylesheet('css/colors.css');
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
            'aria-label': tr('autocompleteListLabel')
        });
        this.footer = kpxcUI.createElement('div', 'kpxcAutocomplete-footer');
        // Focus stays in the page's field, so the chosen login is announced through this line
        this.announcer = kpxcUI.createElement('div', 'kpxcAutocomplete-announcer', { role: 'status' });

        this.container.append(this.header, this.list, this.footer, this.announcer);
        this.shadowRoot.append(this.container);
        document.body.append(this.wrapper);
        kpxcUI.observeWrapper(this.wrapper);
        this.sight = new Sight(this.container, this.wrapper, { place: () => this.updatePosition() });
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
        this.container.showPopover();
        this.sight.check({ restart: true });
    }

    async showList(inputField) {
        fieldMenus().forEach(menu => menu.closeList());
        this.ensureContainer();
        this.input = inputField;

        if (!this.keyedInputs.has(this.input)) {
            this.input.addEventListener('keydown', e => this.keyDown(e));
            this.keyedInputs.add(this.input);
        }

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
        for (const row of this.rows()) {
            const place = [ 'heading', 'site', 'warning' ].includes(row.kind) ? this.header : row.kind === 'action' ? this.footer : this.list;
            place.append(this.drawRow(row));
        }

        if (this.getAllItems().length > 0) {
            this.index = 0;
            this.selectItem();
        }

        // What the open list now says must itself be seen before an act on it counts.
        this.sight.check({ restart: true });
    }

    drawRow(row) {
        if (row.kind === 'heading') {
            const heading = kpxcUI.createElement('div', 'kpxcAutocomplete-heading', { role: 'heading', 'aria-level': '2' }, row.text);
            heading.prepend(kpxcUI.createIcon(row.icon));
            return heading;
        }

        if (row.kind === 'site') {
            const site = kpxcUI.createElement('div', 'kpxcAutocomplete-site__name', {}, row.text);
            site.prepend(kpxcUI.createIcon('globe'));
            return site;
        }

        if (row.kind === 'warning') {
            const warning = kpxcUI.createElement('div', 'kpxcAutocomplete-warning', { role: 'alert' });
            warning.append(kpxcUI.createIcon('triangle-alert'), kpxcUI.createElement('span', '', {}, row.text));
            return warning;
        }

        if (row.kind === 'note') {
            return kpxcUI.createElement('div', 'kpxcAutocomplete-note', { role: 'note' }, row.text);
        }

        if (row.kind === 'login') {
            return this.drawLogin(row);
        }

        const action = kpxcUI.createElement('div', `kpxcAutocomplete-action${row.kind === 'status' ? ' kpxcAutocomplete-action--status' : ''}`);
        const label = kpxcUI.createElement('span', 'kpxcAutocomplete-action__label', {}, row.text);
        action.append(kpxcUI.createIcon(row.icon), label);

        if (row.button) {
            const button = kpxcUI.createElement('button', 'kpxcAutocomplete-button', { type: 'button' }, row.button);
            button.addEventListener('click', e => this.actionClick(e, row));
            action.append(button);
        } else if (row.kind === 'action') {
            action.setAttribute('role', 'button');
            action.setAttribute('tabindex', '-1');
            action.addEventListener('click', e => this.actionClick(e, row));
        }

        action.addEventListener('mousedown', e => e.stopPropagation());
        return action;
    }

    drawLogin(row) {
        const item = kpxcUI.createElement('div', 'kpxcAutocomplete-item', {
            role: 'option',
            'aria-selected': 'false',
            'aria-label': [ row.title, row.fills, row.vault ].filter(Boolean).join(', '),
        });
        item.dataset.uuid = row.uuid;

        const monogram = kpxcUI.createElement('div', 'kpxcAutocomplete-item__monogram', { 'aria-hidden': 'true' }, tileLetter(row.title));
        monogram.style.backgroundColor = `var(--kp-tile-${tileHue(row.uuid)})`;
        const names = kpxcUI.createElement('div', 'kpxcAutocomplete-item__names');
        const title = row.title.length < MAX_AUTOCOMPLETE_NAME_LEN ? row.title : row.title.substr(0, MAX_AUTOCOMPLETE_NAME_LEN) + '…';
        names.append(
            kpxcUI.createElement('div', 'kpxcAutocomplete-item__label', {}, title),
            kpxcUI.createElement('div', 'kpxcAutocomplete-item__value', {}, row.fills));
        item.append(monogram, names);

        if (row.vault) {
            item.append(kpxcUI.createElement('div', 'kpxcAutocomplete-item__vault', {}, row.vault));
        }

        item.addEventListener('click', e => this.itemClick(e, row));
        item.addEventListener('mousemove', e => this.mouseMove(e));
        item.addEventListener('mousedown', e => e.stopPropagation());
        item.addEventListener('mouseup', e => e.stopPropagation());
        return item;
    }

    async actionClick(e, row) {}

    // Whether a person's act on the open list may count: a key answers the row or offer it would pick.
    isGenuine(e) {
        const rect = this.container.getBoundingClientRect();
        return Boolean(this.input) && rect.width >= 40 && rect.height >= 20 && this.sight.counts(e, this.getAllItems()[this.index]);
    }

    mouseMove(e) {
        if (e.movementX === 0 && e.movementY === 0) {
            return;
        }

        const items = Array.from(this.getAllItems());
        this.index = items.indexOf(e.currentTarget);
        this.selectItem();
    }

    selectItem() {
        this.deselectItem();
        const item = this.getAllItems()[this.index];
        if (item !== undefined) {
            item.classList.add('kpxcAutocomplete-item--active');
            item.setAttribute('aria-selected', 'true');
            item.scrollIntoView({ block: 'nearest' });
            this.announcer.textContent = item.getAttribute('aria-label');
        }
    }

    deselectItem() {
        this.list?.querySelectorAll('.kpxcAutocomplete-item--active').forEach(item => {
            item.classList.remove('kpxcAutocomplete-item--active');
            item.setAttribute('aria-selected', 'false');
        });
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
        this.announcer.textContent = '';
        if (kpxcFields.popoverSupported && this.container.matches(':popover-open')) {
            this.container.hidePopover();
        }
    }

    isOpen() {
        return this.input !== undefined;
    }

    getAllItems() {
        return this.list?.getElementsByClassName('kpxcAutocomplete-item') ?? [];
    }

    /**
     * Keys while the list is open, focus staying in the page's field: ArrowDown and ArrowUp choose a login, Enter fills the one
     * chosen, Escape closes. Nothing opens the list but the field icon.
     */
    async keyDown(e) {
        if (!e.isTrusted || !this.isOpen()) {
            return;
        }

        const items = this.getAllItems();
        if (e.key === 'ArrowDown' && items.length > 0) {
            cancelEvent(e);
            this.index = (this.index + 1) % items.length;
            this.selectItem();
        } else if (e.key === 'ArrowUp' && items.length > 0) {
            cancelEvent(e);
            this.index = (this.index > 0 ? this.index : items.length) - 1;
            this.selectItem();
        } else if (e.key === 'Enter' && items[this.index] !== undefined) {
            cancelEvent(e);
            await this.itemEnter(e, items[this.index].dataset.uuid);
        } else if (e.key === 'Escape' || e.key === 'Tab') {
            this.closeList();
        }
    }

    updatePosition() {
        if (!this.container || !this.input) {
            return;
        }

        // The list is drawn at its own size whatever the page's zoom, so it is placed in the viewport's own pixels.
        const rect = this.input.getBoundingClientRect();
        setStyles(this.container, { minWidth: `min(${Pixels(Math.max(rect.width, 260))}, calc(100vw - ${Pixels(2 * VIEWPORT_MARGIN)}))` });
        setStyles(this.list, { maxWidth: `max(${Pixels(rect.width)}, 420px)` });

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

// keypaste's list of logins, its generated password offer and its list of codes, one open at a time.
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
new MutationObserver(records => {
    if (records.some(record => record.target instanceof HTMLDialogElement && record.target.open)) {
        raiseKeypaste();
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

    if (field.getRootNode().elementFromPoint?.(e.clientX, e.clientY) !== field || !kpxcFields.isVisible(field)) {
        return;
    }

    kpxcIcons.activate(field);
}, true);

window.addEventListener('resize', () => fieldMenus().forEach(menu => menu.updatePosition()));
window.addEventListener('scroll', () => fieldMenus().forEach(menu => menu.updatePosition()), true);
