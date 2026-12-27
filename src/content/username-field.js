'use strict';

// The attribute an icon's host carries once a click on it may fill, naming when its showing began, as READY_ATTRIBUTE
// does for the list, so whatever drives the page can wait for it rather than guess.
const ICON_READY_ATTRIBUTE = 'data-keypaste-icon-ready';

// How long the icons stay watched once the person last did something in the page, and how many are watched all together: with more in
// the page, one is watched from when the pointer or the focus comes to its field.
const WATCHED_AFTER_MS = 30 * 1000;
const MOST_WATCHED = 12;

const kpxcUsernameIcons = {};
kpxcUsernameIcons.icons = [];
kpxcUsernameIcons.detectedFields = [];

kpxcUsernameIcons.newIcon = function(field, databaseState = DatabaseState.DISCONNECTED, iconType = kpxcIcons.iconTypes.DEFAULT, options = {}) {
    kpxcUsernameIcons.icons.push(new UsernameFieldIcon(field, databaseState, iconType, options));
    kpxcUsernameIcons.watch();
};

kpxcUsernameIcons.switchIcon = function(state) {
    kpxcUsernameIcons.icons.forEach(u => u.switchIcon(state));
};

kpxcUsernameIcons.isValid = function(field, iconType = kpxcIcons.iconTypes.DEFAULT, { pair = false } = {}) {
    if (!field
        || (field.offsetWidth < MIN_INPUT_FIELD_OFFSET_WIDTH && !isBesideField(field, iconType))
        || field.readOnly
        || kpxcIcons.hasIcon(field, pair ? iconType : undefined)
        || !kpxcFields.isVisible(field)) {
        return false;
    }

    return true;
};


class UsernameFieldIcon extends Icon {
    constructor(field, databaseState = DatabaseState.DISCONNECTED, iconType = kpxcIcons.iconTypes.DEFAULT, { pair = false } = {}) {
        super(field, databaseState);
        this.iconType = iconType;
        this.pair = pair;
        this.beside = isBesideField(field, iconType);

        this.initField(field);
        if (this.icon) {
            kpxcIcons.monitorIconPosition(this);
        }
    }

    switchIcon(state) {
        if (!this.icon) {
            return;
        }

        const text = getIconText(state, this.iconType);
        this.icon.title = text;
        this.icon.setAttribute('aria-label', text);
        this.icon.classList.toggle('inactive', state !== DatabaseState.UNLOCKED);
    }

    removeIcon() {
        this.backgroundWatch?.abort();
        this.fieldWatch?.abort();
        this.observer?.disconnect();
        this.follower?.stop();
        this.sight?.stop();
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
        field.addEventListener(event, () => {
            recheck();
            this.watch();
        }, { signal: this.fieldWatch.signal });
    }

    // Two frames after load, the first layout and paint that follow it have happened.
    const afterLayout = () => requestAnimationFrame(() => requestAnimationFrame(recheck));
    if (document.readyState === 'complete') {
        afterLayout();
    } else {
        window.addEventListener('load', afterLayout, { once: true, signal: this.fieldWatch.signal });
    }
};

// Longer than any browser lets a double click take by default.
const REPEAT_MS = 1000;
// Each field's last click on an icon of its, kept as the page has the icon drawn anew.
const lastClicks = new WeakMap();

UsernameFieldIcon.prototype.createIcon = function(field) {
    const size = this.calculateIconSize(field);

    // Don't create the icon if the input field is too small
    if (!this.beside && (field.offsetWidth < (size * 1.5) || field.offsetHeight < size)) {
        this.observer.unobserve(field);
        return;
    }

    const text = getIconText(this.databaseState, this.iconType);
    const icon = kpxcUI.createElement('div', 'kpxc kpxc-username-icon',
        {
            'title': text,
            'role': 'button',
            'aria-label': text,
            'size': size,
            'popover': 'manual',
            ...(this.beside ? { 'beside': 'true' } : {}),
            ...(this.pair ? { 'pair': this.iconType === kpxcIcons.iconTypes.DEFAULT ? 'symbol' : 'wand' } : {})
        });

    icon.append(this.iconType === kpxcIcons.iconTypes.DEFAULT ? createSymbol() : createIcon(ICON_KINDS[this.iconType]));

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
        // The second click of a double click on this icon is a repeat, also of a fill that is in by then; a click elsewhere before it is none.
        const last = lastClicks.get(field);
        const isRepeat = e.detail > 1 && last?.iconType === iconClass.iconType && e.detail === last.count + 1 && e.timeStamp - last.at < REPEAT_MS;
        lastClicks.set(field, { iconType: iconClass.iconType, count: e.detail, at: e.timeStamp });
        if (isRepeat) {
            return;
        }

        iconClicked(field, icon, iconClass.iconType, iconClass.mayFill(e));
    });

    icon.addEventListener('mousedown', ev => ev.stopPropagation());
    icon.addEventListener('mouseup', ev => ev.stopPropagation());

    kpxcIcons.setIconPosition(icon, field, this.rtl);
    this.icon = icon;
    icon.classList.toggle('inactive', this.databaseState !== DatabaseState.UNLOCKED);
    this.watchFieldBackground(field);
    this.createWrapper('css/username.css', field);
    if (kpxcFields.popoverSupported) {
        icon.showPopover();
    }
    this.watchPlace();
};

/**
 * A click on the icon can fill with no list, so it counts as a pick on the list does (autocomplete.js): once the icon has been seen,
 * whole and unchanged, LIST_SETTLE_MS, so an icon a page slips under a click already on its way, or reveals just before it, fills
 * nothing, and, where the browser can tell, with nothing of the page's drawn over it.
 */
UsernameFieldIcon.prototype.watchPlace = function() {
    // The icon grows with the page's zoom as its field does, but one the page has blown up or shrunk beyond that fills nothing.
    this.sight = new Sight(this.icon, this.shadowRoot.host, { attribute: ICON_READY_ATTRIBUTE, ownSize: false, home: () => kpxcUI.homeOf(this.inputField),
        fits: rect => rect.width >= MIN_ICON_SIZE - 1 && rect.width <= 2 * MAX_ICON_SIZE && isWhollyInWindow(rect) });
};

// Watching costs the page work, so an icon the page has scrolled away is not watched.
UsernameFieldIcon.prototype.watch = function() {
    if (this.sight && !this.sight.watching && this.icon.style.display !== 'none') {
        this.sight.start();
    }
};

kpxcUsernameIcons.watchedUntil = 0;

// Watches the icons while the person is there: from when they are drawn or the person does anything in the page, for WATCHED_AFTER_MS.
kpxcUsernameIcons.watch = function() {
    kpxcUsernameIcons.watchedUntil = Date.now() + WATCHED_AFTER_MS;
    kpxcUsernameIcons.startWatching();
    kpxcUsernameIcons.watchTimer ??= setTimeout(kpxcUsernameIcons.rest, WATCHED_AFTER_MS);
};

kpxcUsernameIcons.startWatching = function() {
    if (kpxcUsernameIcons.icons.length <= MOST_WATCHED) {
        kpxcUsernameIcons.icons.forEach(icon => icon.watch());
    }
};

kpxcUsernameIcons.rest = function() {
    const left = kpxcUsernameIcons.watchedUntil - Date.now();
    kpxcUsernameIcons.watchTimer = left > 0 ? setTimeout(kpxcUsernameIcons.rest, left) : undefined;
    if (left <= 0) {
        kpxcUsernameIcons.icons.forEach(icon => icon.sight?.stop());
    }
};

for (const event of [ 'pointermove', 'pointerdown', 'keydown', 'focus' ]) {
    window.addEventListener(event, e => e.isTrusted && kpxcUsernameIcons.watch(), { capture: true, passive: true });
}

// Puts the icon back on top of top-layer content the page opened after it, in its field's dialog if that is what opened, and has it seen again before a click on it fills.
UsernameFieldIcon.prototype.raise = function() {
    if (!this.icon || !kpxcFields.popoverSupported || !this.icon.matches(':popover-open')) {
        return;
    }

    this.icon.hidePopover();
    kpxcUI.bringHome(this.shadowRoot.host, kpxcUI.homeOf(this.inputField));
    this.icon.showPopover();
    this.sight.check({ restart: true });
};

// Whether a trusted click on the icon may fill with no list; any other click opens the list, where the person picks.
UsernameFieldIcon.prototype.mayFill = function(e) {
    // The page may have moved the field since the last frame, which moves the icon and has it seen again.
    this.follower.look();
    return this.sight.watching && this.sight.counts(e);
};

// Draws the icon in light ink on a dark field, deciding again when the field's own background may have changed.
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

const iconClicked = async function(field, icon, iconType, direct) {
    if (!kpxcFields.isVisible(field)) {
        icon.parentNode.removeChild(icon);
        return;
    }

    if (isCutOff()) {
        await kpxcUserAutocomplete.tellCutOff(field);
        return;
    }

    // A second click on the same icon while the first one's fill is under way asks for nothing more.
    if (kpxcFill.underWay?.field === field && kpxcFill.underWay.iconType === iconType) {
        return;
    }

    // The person's click is the only thing that asks keypaste for this page's logins; the list says if keypaste is locked.
    await kpxcIcons.activate(field, { iconType, direct });
};

// A code split into one box per digit has its icon beside its last box, which is too small to hold it.
const isBesideField = function(field, iconType) {
    return iconType === kpxcIcons.iconTypes.ONE_TIME_CODE && kpxcCodeFields.groupOf(field).length > 1;
};

// The library's icon for what a new-password or code field offers; a login field has keypaste's own symbol. A login's
// and a new password's are drawn whether or not keypaste has anything for the site, since an icon that came only with a login would tell the page
// that there is one. A code's is not drawn where no login has a code, which a page can notice.
const ICON_KINDS = { 1: 'wand-2', 2: 'one-time-code' };

const ICON_TEXTS = {
    [DatabaseState.UNLOCKED]: [ 'usernameFieldText', 'newPasswordFieldText', 'codeFieldText' ],
    [DatabaseState.LOCKED]: [ 'usernameLockedFieldText', 'newPasswordLockedFieldText', 'codeLockedFieldText' ],
    [DatabaseState.DISCONNECTED]: [ 'usernameDisconnectedFieldText', 'newPasswordDisconnectedFieldText', 'codeDisconnectedFieldText' ],
};

const getIconText = function(state, iconType = 0) {
    return tr((ICON_TEXTS[state] ?? ICON_TEXTS[DatabaseState.UNLOCKED])[iconType] ?? 'usernameFieldText');
};
