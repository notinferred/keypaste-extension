'use strict';

// The attribute an icon's host carries once a click on it may continue a fill, naming when its showing began, as READY_ATTRIBUTE
// does for the list, so whatever drives the page can wait for it rather than guess.
const ICON_READY_ATTRIBUTE = 'data-keypaste-icon-ready';

// Whether the browser can say that nothing is drawn over an element (IntersectionObserver v2, in Chromium); Firefox cannot.
const OCCLUSION_SUPPORTED = typeof IntersectionObserverEntry !== 'undefined' && 'isVisible' in IntersectionObserverEntry.prototype;

const kpxcUsernameIcons = {};
kpxcUsernameIcons.icons = [];
kpxcUsernameIcons.detectedFields = [];

kpxcUsernameIcons.newIcon = function(field, databaseState = DatabaseState.DISCONNECTED, iconType = kpxcIcons.iconTypes.DEFAULT) {
    kpxcUsernameIcons.icons.push(new UsernameFieldIcon(field, databaseState, iconType));
};

kpxcUsernameIcons.switchIcon = function(state) {
    kpxcUsernameIcons.icons.forEach(u => u.switchIcon(state));
};

kpxcUsernameIcons.isValid = function(field, iconType = kpxcIcons.iconTypes.DEFAULT) {
    if (!field
        || (field.offsetWidth < MIN_INPUT_FIELD_OFFSET_WIDTH && !isBesideField(field, iconType))
        || field.readOnly
        || kpxcIcons.hasIcon(field)
        || !kpxcFields.isVisible(field)) {
        return false;
    }

    return true;
};


class UsernameFieldIcon extends Icon {
    constructor(field, databaseState = DatabaseState.DISCONNECTED, iconType = kpxcIcons.iconTypes.DEFAULT) {
        super(field, databaseState);
        this.iconType = iconType;
        this.beside = isBesideField(field, iconType);

        this.initField(field);
        kpxcIcons.monitorIconPosition(this);
    }

    switchIcon(state) {
        if (!this.icon) {
            return;
        } else {
            this.observer.disconnect();
        }

        const text = getIconText(state, this.iconType);
        this.icon.title = text;
        this.icon.setAttribute('aria-label', text);
        this.icon.classList.toggle('inactive', state !== DatabaseState.UNLOCKED);
    }

    removeIcon() {
        this.backgroundWatch?.abort();
        this.fieldWatch?.abort();
        this.placeWatch?.abort();
        super.removeIcon();
    }
}

UsernameFieldIcon.prototype.initField = function(field) {
    // Observer the visibility
    if (this.observer) {
        this.observer.observe(field);
    }

    this.createIcon(field);
    this.inputField = field;
    this.watchField(field);
};

/**
 * Shows and places the icon again whenever its field gets the focus or the pointer, and once layout has settled after the page
 * loads: a visibility reading taken before then, as Firefox can give for a frame of another site on a reload, may have hidden it,
 * and no later reading need come unless the page scrolls or resizes (keypaste-extension's real-browser test, keypaste#54).
 */
UsernameFieldIcon.prototype.watchField = function(field) {
    this.fieldWatch = new AbortController();
    const recheck = () => kpxcIcons.showIfVisible(this);
    for (const event of [ 'focus', 'pointerenter' ]) {
        field.addEventListener(event, recheck, { signal: this.fieldWatch.signal });
    }

    // Two frames after load, the first layout and paint that follow it have happened.
    const afterLayout = () => requestAnimationFrame(() => requestAnimationFrame(recheck));
    if (document.readyState === 'complete') {
        afterLayout();
    } else {
        window.addEventListener('load', afterLayout, { once: true, signal: this.fieldWatch.signal });
    }
};

UsernameFieldIcon.prototype.createIcon = function(field) {
    const size = this.calculateIconSize(field);

    // Don't create the icon if the input field is too small
    if (!this.beside && (field.offsetWidth < (size * 1.5) || field.offsetHeight < size)) {
        this.observer.unobserve(field);
        return;
    }

    const text = getIconText(this.databaseState, this.iconType);
    const icon = kpxcUI.createElement('div', `kpxc kpxc-username-icon ${browserClassName()} ${ICON_KINDS[this.iconType] ?? ''}`.trim(),
        {
            'title': text,
            'role': 'button',
            'aria-label': text,
            'size': size,
            'popover': 'manual',
            ...(this.beside ? { 'beside': 'true' } : {})
        });

    if (kpxcFields.popoverSupported) {
        icon.style.margin = 0;
    } else {
        icon.style.zIndex = '10000000';
    }
    icon.style.width = Pixels(size);
    icon.style.height = Pixels(size);

    const iconClass = this;
    icon.addEventListener('click', function(e) {
        if (!e.isTrusted) {
            return;
        }

        if (e.shiftKey) {
            if (kpxcFields.popoverSupported) {
                icon.hidePopover();
            } else {
                icon.style.display = 'none';
            }
            return;
        }

        e.stopPropagation();
        iconClicked(field, icon, iconClass.mayContinue(e));
    });

    icon.addEventListener('mousedown', ev => ev.stopPropagation());
    icon.addEventListener('mouseup', ev => ev.stopPropagation());

    kpxcIcons.setIconPosition(icon, field, this.rtl);
    this.icon = icon;
    icon.classList.toggle('inactive', this.databaseState !== DatabaseState.UNLOCKED);
    this.watchFieldBackground(field);
    this.createWrapper('css/username.css');
    if (kpxcFields.popoverSupported) {
        icon.showPopover();
    }
    this.watchPlace();
};

/**
 * A click on the key icon can continue a fill with no list, so it counts as a pick on the list does (autocomplete.js): once the
 * icon has been on screen in one place LIST_SETTLE_MS, so an icon a page slips under a click already on its way continues nothing,
 * and, where the browser can tell, with nothing of the page's drawn over it, as a see-through decoy over the icon would be.
 */
UsernameFieldIcon.prototype.watchPlace = function() {
    this.settling = new Settling(ICON_READY_ATTRIBUTE);
    this.unobscured = !OCCLUSION_SUPPORTED;
    this.placeWatch = new AbortController();
    const signal = this.placeWatch.signal;
    const recheck = () => this.recheckPlace();

    const changes = new MutationObserver(recheck);
    changes.observe(this.icon, { attributes: true, attributeFilter: [ 'style' ] });
    changes.observe(this.shadowRoot.host, { attributes: true, attributeFilter: [ 'style', 'class' ] });
    signal.addEventListener('abort', () => changes.disconnect());
    // A scroll or resize can move the icon without a change to its style.
    for (const event of [ 'scroll', 'resize' ]) {
        window.addEventListener(event, recheck, { capture: true, passive: true, signal });
    }

    if (OCCLUSION_SUPPORTED) {
        const occlusion = new IntersectionObserver(entries => {
            this.unobscured = entries.at(-1).isVisible;
            this.recheckPlace({ restart: true });
        }, { trackVisibility: true, delay: 100 });
        occlusion.observe(this.icon);
        signal.addEventListener('abort', () => occlusion.disconnect());
    }

    recheck();
};

// Starts the icon's settling again when it is shown, moved or uncovered, and stops it while it is hidden or covered.
UsernameFieldIcon.prototype.recheckPlace = function({ restart = false } = {}) {
    const host = this.shadowRoot.host;
    const rect = this.icon.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || !this.unobscured) {
        this.place = undefined;
        this.settling.stop(host);
        return;
    }

    const place = [ rect.left, rect.top, rect.width, rect.height ].join();
    if (restart || place !== this.place) {
        this.place = place;
        this.settling.start(host);
    }
};

// Whether a trusted click on the icon may continue the tab's last fill; any other click opens the list, where the person picks.
UsernameFieldIcon.prototype.mayContinue = function(e) {
    this.recheckPlace();
    const host = this.shadowRoot.host;
    if (!this.settling.settled || isTampered(host)) {
        return false;
    }

    // A closed shadow root shows its host to the page's hit test: anything else on top is the page's.
    return e.detail === 0 || document.elementFromPoint(e.clientX, e.clientY) === host;
};

// Draws the inverse mark on a dark field, deciding again when the field's own background may have changed.
UsernameFieldIcon.prototype.watchFieldBackground = function(field) {
    const match = () => this.icon.classList.toggle('on-dark', kpxcUI.isOnDarkBackground(field));
    match();

    this.backgroundWatch = new AbortController();
    const observer = new MutationObserver(match);
    observer.observe(field, { attributes: true, attributeFilter: [ 'class', 'style' ] });
    this.backgroundWatch.signal.addEventListener('abort', () => observer.disconnect());
    for (const event of [ 'focus', 'blur', 'transitionend' ]) {
        field.addEventListener(event, match, { signal: this.backgroundWatch.signal });
    }
};

const iconClicked = async function(field, icon, continuing) {
    if (!kpxcFields.isVisible(field)) {
        icon.parentNode.removeChild(icon);
        return;
    }

    // The person's click is the only thing that asks keypaste for this page's logins; the list says if keypaste is locked.
    await kpxcIcons.activate(field, { continuing });
};

// A code split into one box per digit has its icon beside its last box, which is too small to hold it.
const isBesideField = function(field, iconType) {
    return iconType === kpxcIcons.iconTypes.ONE_TIME_CODE && kpxcCodeFields.groupOf(field).length > 1;
};

// Which of username.css's rules names the icon's address in this browser.
const browserClassName = function() {
    return isFirefox() ? 'moz' : isSafari() ? 'safari' : 'chrome';
};

// Which of username.css's rules draws what the icon offers, by icon type: the mark for logins, a timer for a code, a wand for a new password.
const ICON_KINDS = [ '', 'generate', 'code' ];

const ICON_TEXTS = {
    [DatabaseState.UNLOCKED]: [ 'usernameFieldText', 'newPasswordFieldText', 'codeFieldText' ],
    [DatabaseState.LOCKED]: [ 'usernameLockedFieldText', 'newPasswordLockedFieldText', 'codeLockedFieldText' ],
    [DatabaseState.DISCONNECTED]: [ 'usernameDisconnectedFieldText', 'newPasswordDisconnectedFieldText', 'codeDisconnectedFieldText' ],
};

const getIconText = function(state, iconType = 0) {
    return tr((ICON_TEXTS[state] ?? ICON_TEXTS[DatabaseState.UNLOCKED])[iconType] ?? 'usernameFieldText');
};
