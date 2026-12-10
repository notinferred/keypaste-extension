'use strict';

const MAX_AUTOCOMPLETE_NAME_LEN = 50;

// A pick counts only once the list has been on screen this long, so a list slipped under a click already on its way fills nothing.
const LIST_SETTLE_MS = 500;

// The attribute a list's or bar's host carries once a person's act on it counts, which the page can read as it can the host itself.
const READY_ATTRIBUTE = 'data-keypaste-ready';

/**
 * Whether a list or bar has been on screen LIST_SETTLE_MS, so a person's act on it counts. Its host then carries READY_ATTRIBUTE,
 * naming when that showing began in milliseconds since the epoch, so whatever drives the page can wait until a pick counts on a
 * showing later than one it already answered, across pages too, rather than guess how long that takes.
 */
class Settling {
    constructor(attribute = READY_ATTRIBUTE) {
        this.attribute = attribute;
        this.settled = false;
        this.timer = undefined;
    }

    start(host) {
        this.stop(host);
        const showing = String(performance.timeOrigin + performance.now());
        this.timer = setTimeout(() => {
            this.settled = true;
            host.setAttribute(this.attribute, showing);
        }, LIST_SETTLE_MS);
    }

    stop(host) {
        clearTimeout(this.timer);
        this.settled = false;
        host?.removeAttribute(this.attribute);
    }
}

// How far the list keeps inside the viewport's edges.
const VIEWPORT_MARGIN = 8;

function cancelEvent(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
}

// Whether the page has made an element or one of its ancestors see-through, hidden or filtered, as an overlay attack does.
const isTampered = function(element) {
    for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (Number(style.opacity) < 1
            || style.visibility !== 'visible' && node === element
            || style.filter !== 'none'
            || style.mixBlendMode !== 'normal'
            || style.clipPath !== 'none'
            || style.mask && style.mask !== 'none') {
            return true;
        }
    }

    return false;
};

// Whether the browser can say that nothing is drawn over an element (IntersectionObserver v2, in Chromium); Firefox cannot.
const OCCLUSION_SUPPORTED = typeof IntersectionObserverEntry !== 'undefined' && 'isVisible' in IntersectionObserverEntry.prototype;

// How often a sight looks again for what no event reports, such as a style rule the page adds through the CSSOM to hide it.
const SIGHT_INTERVAL_MS = 100;

/**
 * Whether one of keypaste's elements has been seen, whole and unchanged, for LIST_SETTLE_MS: its settling starts again whenever the
 * element is shown, moved, uncovered or drawn again after the page changed it, and stops while the element is hidden, faded or,
 * where the browser can tell, covered. A page that hides it while showing a decoy and reveals it just before the person acts gets
 * nothing, since the act comes before the element has been seen long enough.
 */
class Sight {
    constructor(element, host, attribute = READY_ATTRIBUTE) {
        this.element = element;
        this.host = host;
        this.settling = new Settling(attribute);
        this.watch = undefined;
    }

    start() {
        this.stop();
        this.watch = new AbortController();
        const signal = this.watch.signal;
        this.unobscured = !OCCLUSION_SUPPORTED;
        this.look = undefined;

        // Any change to the page, an ancestor's class or a new style rule among them, may change how the element is drawn.
        let scheduled = false;
        const soon = () => {
            if (!scheduled) {
                scheduled = true;
                requestAnimationFrame(() => {
                    scheduled = false;
                    this.check();
                });
            }
        };
        const changes = new MutationObserver(soon);
        changes.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
        changes.observe(this.element, { attributes: true });
        signal.addEventListener('abort', () => changes.disconnect());
        for (const event of [ 'scroll', 'resize' ]) {
            window.addEventListener(event, soon, { capture: true, passive: true, signal });
        }
        const timer = setInterval(() => this.check(), SIGHT_INTERVAL_MS);
        signal.addEventListener('abort', () => clearInterval(timer));

        if (OCCLUSION_SUPPORTED) {
            const occlusion = new IntersectionObserver(entries => {
                this.unobscured = entries.at(-1).isVisible;
                this.check({ restart: true });
            }, { trackVisibility: true, delay: 100 });
            occlusion.observe(this.element);
            signal.addEventListener('abort', () => occlusion.disconnect());
        }

        this.check({ restart: true });
    }

    get watching() {
        return this.watch !== undefined;
    }

    stop() {
        this.watch?.abort();
        this.watch = undefined;
        this.look = undefined;
        this.settling.stop(this.host);
    }

    // Looks at the element now: starts its settling again when it has changed since the last look, and stops it while it is unseen.
    check({ restart = false } = {}) {
        if (!this.watch) {
            return;
        }

        const rect = this.element.getBoundingClientRect();
        const seen = rect.width > 0 && rect.height > 0 && this.unobscured && !isTampered(this.host)
            && (this.element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true);
        if (!seen) {
            this.look = undefined;
            this.settling.stop(this.host);
            return;
        }

        const look = [ rect.left, rect.top, rect.width, rect.height ].join();
        if (restart || look !== this.look) {
            this.look = look;
            this.settling.start(this.host);
        }
    }

    // Whether the element has been seen, whole and unchanged, for LIST_SETTLE_MS up to now.
    get settled() {
        this.check();
        return this.settling.settled;
    }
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
        this.sight = new Sight(this.container, this.wrapper);
    }

    /**
     * Puts the open list back on top of the page's own top-layer content, which a page opens after it to draw over it, and starts its
     * settling again, so a pick counts only once the list has been seen on top for LIST_SETTLE_MS.
     */
    raise() {
        if (!this.isOpen() || !kpxcFields.popoverSupported) {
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

    /**
     * Whether a person's act on the list may count: a trusted event, on a list that has been on screen a moment, that is opaque,
     * unfiltered and the topmost thing where the pointer is, or for a key, where the row or offer it answers is drawn.
     */
    isGenuine(e) {
        if (!e.isTrusted || !this.input || !this.sight.settled) {
            return false;
        }

        const rect = this.container.getBoundingClientRect();
        if (isTampered(this.wrapper) || isTampered(this.container) || rect.width < 40 || rect.height < 20) {
            return false;
        }

        // A closed shadow root shows its host to the page's hit test: anything else on top is the page's.
        if (e.type === 'click' && e.detail > 0) {
            return document.elementFromPoint(e.clientX, e.clientY) === this.wrapper;
        }

        // A key has no pointer, so it counts only where the person could see what it answers: a page that covers the list with its
        // own element and asks for Enter is hit there instead.
        if (e.type === 'keydown') {
            const answered = (this.getAllItems()[this.index] ?? this.container).getBoundingClientRect();
            return document.elementFromPoint(answered.left + answered.width / 2, answered.top + answered.height / 2) === this.wrapper;
        }

        return true;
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

    closeList() {
        this.input = undefined;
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

        const rect = this.input.getBoundingClientRect();
        this.container.style.minWidth = `min(${Pixels(Math.max(this.input.offsetWidth, 260))}, calc(100vw - ${Pixels(2 * VIEWPORT_MARGIN)}))`;
        this.list.style.maxWidth = `max(${Pixels(this.input.offsetWidth)}, 420px)`;

        const zoom = kpxcUI.bodyStyle?.zoom || 1;
        const menuRect = this.container.getBoundingClientRect();
        const viewport = window.self.visualViewport;
        // Below the field when it fits there, or when there is more room below than above.
        const below = (rect.bottom + menuRect.height) / zoom <= viewport.height || rect.top / zoom < viewport.height - rect.bottom / zoom;
        const top = (below ? rect.bottom + 4 : rect.top - menuRect.height - 4) / zoom;
        const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left / zoom, viewport.width - menuRect.width / zoom - VIEWPORT_MARGIN));

        // In the top layer the list is placed against the viewport, beside the field.
        if (kpxcFields.popoverSupported) {
            this.container.style.top = Pixels(top);
            this.container.style.left = Pixels(left);
            return;
        }

        this.container.style.top = Pixels(top + kpxcUI.getScrollTop() / zoom);
        this.container.style.left = Pixels(left + kpxcUI.getScrollLeft() / zoom);
    }
}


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
// and list among them; Firefox cannot tell that they cover those, so each one the page opens puts the icons and the list back on top.
const raiseKeypaste = function() {
    kpxcUsernameIcons.icons.forEach(icon => icon.raise());
    fieldMenus().forEach(menu => menu.raise());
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
