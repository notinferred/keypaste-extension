'use strict';

// How far in from its field's edge the icon stands, and how far apart two in one field do, in pixels.
const ICON_INSET = 8;
const ICON_GAP = 4;

/**
 * @Object kpxcIcons
 * Icon handling.
 */
const kpxcIcons = {};
kpxcIcons.icons = [];
// What a field's key icon, and a trusted click in the field, offers: the page's logins, a generated password or a one-time code.
kpxcIcons.iconTypes = {
    DEFAULT: 0,
    NEW_PASSWORD: 1,
    ONE_TIME_CODE: 2
};

// Adds an icon to input field; one of a pair stands beside the other, each with its own job.
kpxcIcons.addIcon = async function(field, iconType, { pair = false } = {}) {
    if (!field || !Object.values(kpxcIcons.iconTypes).includes(iconType)) {
        return;
    }

    if (kpxcUsernameIcons.isValid(field, iconType, { pair })) {
        kpxcUsernameIcons.newIcon(field, kpxc.databaseState, iconType, { pair });
        kpxcIcons.icons.push({
            field: field,
            iconType: iconType
        });
    }
};

// Draws the icons on the page's new-password fields and one-time code fields, before any login icon can take them, and both a login's and a
// new password's on a field that could be either, where a click in the field itself lists the logins.
kpxcIcons.addPurposeIcons = function(root = document) {
    if (!kpxc.settings.showLoginFormIcon || !root?.querySelectorAll) {
        return;
    }

    for (const field of root.querySelectorAll('input[type=password]')) {
        if (!kpxcIcons.hasIcon(field) && kpxcNewPassword.isNewPasswordField(field)) {
            kpxcIcons.addIcon(field, kpxcIcons.iconTypes.NEW_PASSWORD);
        } else if (!kpxcIcons.hasIcon(field) && kpxcNewPassword.isEitherField(field)) {
            kpxcIcons.addIcon(field, kpxcIcons.iconTypes.DEFAULT, { pair: true });
            kpxcIcons.addIcon(field, kpxcIcons.iconTypes.NEW_PASSWORD, { pair: true });
        }
    }

    kpxcIcons.addCodeIcons(kpxcCodeFields.find(root));
};

// How long a code field waits for keypaste's word that no login has a code before it gets its icon.
const CODE_ANSWER_MS = 1000;

// Draws the icon in each code field, unless an open keypaste says that no login of the site has a code, which also takes off those drawn before
// it was unlocked. A field waits without its icon for the answer, so none comes and goes, and one whose answer was late keeps it.
kpxcIcons.addCodeIcons = function(groups, { again = false } = {}) {
    const isIconless = (group) => !group.some(field => kpxcIcons.hasIcon(field));
    const iconless = groups.filter(group => isIconless(group) && kpxcUsernameIcons.isValid(group.at(-1), kpxcIcons.iconTypes.ONE_TIME_CODE));
    const drawn = groups.map(group => group.at(-1)).filter(field => kpxcIcons.hasIcon(field, kpxcIcons.iconTypes.ONE_TIME_CODE));
    if (iconless.length + drawn.length === 0) {
        return;
    }

    const draw = () => iconless.filter(isIconless).forEach(group => kpxcIcons.addIcon(group.at(-1), kpxcIcons.iconTypes.ONE_TIME_CODE));
    if (!kpxc.features.includes(Feature.HAS_CODE) || kpxc.databaseState !== DatabaseState.UNLOCKED) {
        draw();
        return;
    }

    // Asked once for the page, and again after a vault locked or unlocked or, told no, when the person returns to it.
    const isNews = again || kpxcIcons.codeAsked?.since !== kpxc.databaseChanges;
    if (isNews) {
        const late = new Promise(resolve => setTimeout(resolve, CODE_ANSWER_MS, false));
        kpxcIcons.codeAsked = { since: kpxc.databaseChanges, lacksCode: Promise.race([ sendMessage('lacks_code').catch(() => false), late ]) };
    }
    const asked = kpxcIcons.codeAsked;
    const { since, lacksCode } = asked;
    lacksCode.then(lacks => {
        asked.saidNo = lacks === true;
        if (asked.saidNo) {
            kpxcIcons.watchReturns();
        }
        if (!lacks) {
            draw();
        } else if (isNews && since === kpxc.databaseChanges) {
            kpxcIcons.removeIcons(kpxcUsernameIcons.icons.filter(icon => drawn.includes(icon.inputField)));
        }
    });
};

// Asks again whether a login has a code when the person returns to a page told that none has, as keypaste gives no word of one saved meanwhile.
// Only the browser's own word that the page lost the focus or was hidden counts, so a page moving its focus about has nothing asked.
kpxcIcons.watchReturns = function() {
    if (kpxcIcons.isWatchingReturns) {
        return;
    }
    kpxcIcons.isWatchingReturns = true;

    // The whole page's, as focus moves between a page and its frames too; another site's frame can't read it and goes by its own.
    let whole = window;
    try {
        whole = window.top.document.defaultView;
    } catch (_err) {
        // Another site's frame
    }
    const isAway = () => document.visibilityState === 'hidden' || !whole.document.hasFocus();
    let left = isAway();
    const note = async function(e) {
        if (!e.isTrusted) {
            return;
        } else if (e.type === 'blur' || document.visibilityState === 'hidden') {
            // Once the event is over, as a browser may still count the page as focused during it.
            setTimeout(() => {
                left ||= isAway();
            });
        } else if (left) {
            left = false;
            await kpxcIcons.askCodesAgain();
        }
    };
    for (const target of new Set([ window, whole ])) {
        target.addEventListener('blur', note);
        target.addEventListener('focus', note);
    }
    document.addEventListener('visibilitychange', note);
};

kpxcIcons.askCodesAgain = async function() {
    if (!kpxcIcons.codeAsked?.saidNo) {
        return;
    }

    // keypaste may have locked or unlocked while the page was hidden.
    await kpxc.updateDatabaseState();
    const groups = kpxcCodeFields.find(document);
    if (groups.length === 0) {
        // A code field that comes later asks for itself.
        kpxcIcons.codeAsked = undefined;
        return;
    }

    kpxcIcons.addCodeIcons(groups, { again: true });
};

// What a field offers when its icon, or a trusted click in it, asks; undefined for a field keypaste drew no icon in.
kpxcIcons.iconTypeOf = function(field) {
    const icon = kpxcIcons.icons.find(i => i.field === field);
    if (icon) {
        return icon.iconType;
    }

    // A split code's boxes all open the code's list, though only its last box carries the icon.
    const group = kpxcCodeFields.groupOf(field);
    return group.length > 1 && kpxcIcons.icons.some(i => i.field === group.at(-1)) ? kpxcIcons.iconTypes.ONE_TIME_CODE : undefined;
};

// What a field keypaste drew no icon in offers when the person asks there by the shortcut or the menu.
kpxcIcons.offerOf = async function(field) {
    // First, as its icon goes before a login's: a masked code field can be the password of a form's login too.
    if (kpxcCodeFields.isCodeField(field)) {
        return kpxcIcons.iconTypes.ONE_TIME_CODE;
    } else if (await kpxcFields.getCombination(field)) {
        return kpxcIcons.iconTypes.DEFAULT;
    }

    return kpxcNewPassword.isNewPasswordField(field) ? kpxcIcons.iconTypes.NEW_PASSWORD : kpxcIcons.iconTypes.DEFAULT;
};

/**
 * Opens what a field offers: the list of the page's logins, the generated password offer, or the list of logins' codes. Direct, the
 * person clicked keypaste's own icon or pressed the fill shortcut, which fills with no list where nothing is left to choose: what
 * continues the tab's last fill, such as the password page after the username's or the code page after the password's, or the page's
 * one login. A click in the field itself, which a page can disguise, only opens the list. Reaching, the fill shortcut chose this
 * frame's first login field, which the person never pointed at, so only the login list may open there and only when keypaste already
 * serves the frame. Chosen, the person named the offer in the menu for that very field, whatever keypaste makes of it. Says whether it
 * filled or showed anything, or the person called it off.
 */
kpxcIcons.activate = async function(field, { iconType, direct = false, reaching = false, chosen = false } = {}) {
    const asked = kpxcIcons.asked = { field };
    iconType ??= kpxcIcons.iconTypeOf(field) ?? await kpxcIcons.offerOf(field);
    const openSince = direct && kpxc.databaseState === DatabaseState.UNLOCKED ? kpxc.databaseChanges : undefined;
    await kpxc.reconnect();
    // Connecting can wait behind an unlock, and the person may have clicked elsewhere meanwhile. That settles the request: the fill
    // shortcut must not go on to another field.
    if (kpxcIcons.asked !== asked) {
        return true;
    }

    if (direct && iconType !== kpxcIcons.iconTypes.NEW_PASSWORD && await kpxcFill.fillContinued(field, { iconType, chosen, isCalledOff: () => kpxcIcons.asked !== asked })) {
        return true;
    }

    if (reaching) {
        return await kpxcUserAutocomplete.open(field, { reaching: true });
    }

    if (iconType === kpxcIcons.iconTypes.NEW_PASSWORD) {
        await kpxcPasswordOffer.open(field, { chosen: chosen || !kpxcNewPassword.isNewPasswordField(field) });
    } else if (iconType === kpxcIcons.iconTypes.ONE_TIME_CODE) {
        await kpxcCodeAutocomplete.open(field, { chosen });
    } else {
        await kpxcUserAutocomplete.open(field, { openSince, chosen });
    }
    return true;
};

const isInput = (element) => element instanceof HTMLInputElement;

// Does what the person chose in the menu for the field it was opened on. In what is no input, such as a comment box, a login or a code goes
// to the page's own field for it, where there is one, by that field's own rules. Never to the focused field in place of one not known, since
// the page chooses the focus.
kpxcIcons.actFromMenu = async function(act) {
    const target = kpxcMenuTarget.take();
    if (!target) {
        kpxcUI.createNotification('warning', tr('menuFieldUnknown'));
        return;
    }

    if (act === 'save-login') {
        await kpxcSaveBar.offerFrom(target);
    } else if (act === 'make-password') {
        await kpxcIcons.activate(target, { iconType: kpxcIcons.iconTypes.NEW_PASSWORD, chosen: true });
    } else if (act === 'fill-code') {
        const field = isInput(target) ? target : kpxcCodeFields.find()[0]?.at(-1) ?? target;
        await kpxcIcons.activate(field, { iconType: kpxcIcons.iconTypes.ONE_TIME_CODE, direct: true, chosen: field === target });
    } else if (act === 'fill-login') {
        const field = isInput(target) ? target : kpxc.firstLoginField() ?? target;
        await kpxcIcons.activate(field, { iconType: kpxcIcons.iconTypes.DEFAULT, direct: true, chosen: field === target });
    }
};

// Whether keypaste's list or offer is already open beside a field.
kpxcIcons.isOpenFor = function(field) {
    return [ kpxcUserAutocomplete, kpxcPasswordOffer, kpxcCodeAutocomplete ].some(menu => menu.isOpen() && menu.input === field);
};

// Adds all icons from a form struct
kpxcIcons.addIconsFromForm = async function(form) {
    // A code field left without its icon gets no login's either.
    const addLoginIcon = (field) => !kpxcCodeFields.isCodeField(field) && kpxcIcons.addIcon(field, kpxcIcons.iconTypes.DEFAULT);
    const addUsernameIcons = async function(c) {
        if (kpxc.settings.showLoginFormIcon && await kpxc.passwordFilledWithExceptions(c) === false) {
            // Special case where everything else has been hidden, but a single password field is now displayed.
            // For example PayPal and Amazon is handled like this.
            if (c.username && !c.password && c.passwordInputs.length === 1) {
                // Use password input directly from form if found (Epicgames)
                const passwordField = c.form?.querySelector('input[type=password]');
                if (c.form && passwordField) {
                    addLoginIcon(passwordField);
                } else {
                    addLoginIcon(c.passwordInputs[0]);
                }
            }
            const usernameFieldVisible = c.username && kpxcFields.isVisible(c.username);

            if (c.username && !c.username.readOnly && usernameFieldVisible && !kpxcCodeFields.isCodeField(c.username)) {
                addLoginIcon(c.username);
            } else if (c.password && (!c.username || (c.username && (c.username.readOnly || !usernameFieldVisible)))) {
                // Single password field, or username field is hidden (e.g. two-step login)
                addLoginIcon(c.password);
            }
        }
    };

    await addUsernameIcons(form);
};

kpxcIcons.calculateIconOffset = function(field, size) {
    const offset = Math.floor((field.offsetHeight / 2) - (size / 2) - 1);
    return (offset < 0) ? 0 : offset;
};

// Delete all icons that have been hidden from the page view
kpxcIcons.deleteAllHiddenIcons = function() {
    kpxcIcons.deleteIcons(kpxcUsernameIcons.icons);
};

// Takes icons off fields that stay in the page.
kpxcIcons.removeIcons = function(icons) {
    for (const icon of icons) {
        icon.removeIcon();
        kpxcUsernameIcons.icons.splice(kpxcUsernameIcons.icons.indexOf(icon), 1);
        kpxcIcons.icons.splice(kpxcIcons.icons.findIndex(({ field }) => field === icon.inputField), 1);
    }
};

// Delete hidden icons from the list
kpxcIcons.deleteIcons = function(iconList) {
    const deletedIcons = [];
    for (const icon of [ ...iconList ]) {
        if (icon.inputField && (!icon.inputField.isConnected || !kpxcFields.isVisible(icon.inputField) || icon.inputField?.disabled)) {
            const index = iconList.indexOf(icon);
            icon.removeIcon();
            iconList.splice(index, 1);
            deletedIcons.push(icon.inputField);

            // Delete the input field from detected fields so the icon can be detected again
            const inputFieldIndex = kpxc.inputs.indexOf(icon.inputField);
            if (inputFieldIndex >= 0) {
                kpxc.inputs.splice(inputFieldIndex, 1);
            }
        }
    }

    // Remove the same icons from kpxcIcons.icons array
    for (const input of deletedIcons) {
        const index = kpxcIcons.icons.findIndex(e => e.field === input);
        if (index >= 0) {
            kpxcIcons.icons.splice(index, 1);
        }
    }
};

// Initializes all icons needed to be shown
kpxcIcons.initIcons = async function(combinations = []) {
    kpxcIcons.addPurposeIcons();

    for (const c of combinations) {
        await kpxcIcons.addIconsFromForm(c);
    }
};

kpxcIcons.hasIcon = function(field, iconType) {
    return !field ? false : kpxcIcons.icons.some(i => i.field === field && (iconType === undefined || i.iconType === iconType));
};

kpxcIcons.monitorIconPosition = function(iconClass) {
    // Handle icon position on resize
    window.addEventListener('resize', function(e) {
        kpxcIcons.updateIconPosition(iconClass);
    });

    // Handle icon position on scroll
    window.addEventListener('scroll', function(e) {
        kpxcIcons.updateIconPosition(iconClass);
    }, true);

    window.addEventListener('transitionend', function(e) {
        if (matchesWithNodeName(e.target, 'INPUT') || matchesWithNodeName(e.target, 'TEXTAREA')) {
            kpxcIcons.updateIconPosition(iconClass);
        }
    });
};

kpxcIcons.setIconPosition = function(icon, field, rtl = false) {
    const rect = field.getBoundingClientRect();
    const size = Number(icon.getAttribute('size'));
    const offset = kpxcIcons.calculateIconOffset(field, size);
    const zoom = kpxcUI.bodyStyle.zoom || 1;
    let left = kpxcUI.getRelativeLeftPosition(rect) / zoom;
    let top = kpxcUI.getRelativeTopPosition(rect) / zoom;

    // Adjusts the icon offset for certain sites
    const iconOffset = kpxcSites.iconOffset(left, top, size, field?.getLowerCaseAttribute('type'));
    if (iconOffset) {
        left = iconOffset[0];
        top = iconOffset[1];
    }

    const scrollTop = kpxcUI.getScrollTop() / zoom;
    const scrollLeft = kpxcUI.getScrollLeft() / zoom;
    icon.style.top = Pixels(top + scrollTop + offset + 1);
    if (icon.getAttribute('beside')) {
        icon.style.left = rtl ? Pixels(left + scrollLeft - size - 4) : Pixels(left + scrollLeft + field.offsetWidth + 4);
        return;
    }

    // As far in from the field's edge as from its top, and past whatever the site has put there.
    const edge = Math.min(offset, ICON_INSET) + kpxcIcons.siteIconInset(field, rtl) / zoom;
    const fits = (inset) => inset + size <= field.offsetWidth / 2;
    // Of a pair, the symbol stands in from the wand, or takes its place where the field has room for one.
    const beyond = edge + size + ICON_GAP;
    const pair = icon.getAttribute('pair');
    const inset = pair === 'symbol' && fits(beyond) ? beyond : edge;
    icon.style.visibility = fits(pair === 'wand' ? beyond : inset) ? 'visible' : 'hidden';
    icon.style.left = rtl
        ? Pixels(left + scrollLeft + inset)
        : Pixels(left + scrollLeft + field.offsetWidth - size - inset);
};

// How far a field's own icons, such as show password, reach in from the edge keypaste's icon stands at.
kpxcIcons.siteIconInset = function(field, rtl) {
    const rect = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const padding = parseFloat(rtl ? style.paddingLeft : style.paddingRight);
    let inset = style.backgroundImage.includes('url(') && padding >= MIN_ICON_SIZE ? padding : 0;

    // Each step looks a little further in than what was found so far; what covers half the field, as a label can, is no icon.
    for (let probe = 4; probe < Math.min(rect.width / 2, inset + MAX_ICON_SIZE + ICON_INSET); probe += 6) {
        const x = rtl ? rect.left + probe : rect.right - probe;
        const stack = field.getRootNode().elementsFromPoint?.(x, rect.top + rect.height / 2) ?? [];
        const over = stack.slice(0, Math.max(stack.indexOf(field), 0))
            .filter(element => !kpxcUsernameIcons.icons.some(({ shadowRoot }) => shadowRoot?.host === element) && !fieldMenus().some(({ wrapper }) => wrapper === element));
        for (const element of over) {
            const box = element.getBoundingClientRect();
            const reach = rtl ? box.right - rect.left : rect.right - box.left;
            if (box.width > 0 && box.width < rect.width / 2 && reach < rect.width / 2) {
                inset = Math.max(inset, reach);
            }
        }
    }

    return inset;
};

// Sets the icons to corresponding database lock status
kpxcIcons.switchIcons = async function() {
    const uuid = await sendMessage('page_get_login_id');

    kpxcUsernameIcons.switchIcon(kpxc.databaseState, uuid);
};

/**
* Detects if the input field appears or disappears -> show/hide the icon
* - boundingClientRect with slightly (< -10) negative values -> hidden
* - intersectionRatio === 0 -> hidden
* - isIntersecting === false -> hidden
* - intersectionRatio > 0 -> shown
* - isIntersecting === true -> shown
*/
kpxcIcons.updateFromIntersectionObserver = function(iconClass, entries) {
    for (const entry of entries) {
        const rect = DOMRectToArray(entry.boundingClientRect);

        if ((entry.intersectionRatio === 0 && !entry.isIntersecting) || (rect.some(x => x < -10))) {
            iconClass.icon.style.display = 'none';
            iconClass.sight?.stop();
        } else if (entry.intersectionRatio > 0 && entry.isIntersecting) {
            iconClass.icon.style.display = 'block';
            kpxcUsernameIcons.watch();

            // Wait for possible DOM animations
            setTimeout(() => {
                kpxcIcons.setIconPosition(iconClass.icon, entry.target, iconClass.rtl);
            }, 400);
        }
    }
};

// Shows a field's icon and places it again when the field is visible, whatever an earlier visibility reading said.
kpxcIcons.showIfVisible = function(iconClass) {
    if (!iconClass.icon || !iconClass.inputField?.isConnected || !kpxcFields.isVisible(iconClass.inputField)) {
        return;
    }

    iconClass.icon.style.display = 'block';
    kpxcIcons.setIconPosition(iconClass.icon, iconClass.inputField, iconClass.rtl);
};

kpxcIcons.updateIconPosition = function(iconClass) {
    if (iconClass.inputField && iconClass.icon) {
        kpxcIcons.setIconPosition(iconClass.icon, iconClass.inputField, iconClass.rtl);
    }
};

const DOMRectToArray = function (domRect) {
    return [
        domRect.bottom,
        domRect.height,
        domRect.left,
        domRect.right,
        domRect.top,
        domRect.width,
        domRect.x,
        domRect.y,
    ];
};
