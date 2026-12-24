'use strict';

// How far in from its field's edge the icon stands, in pixels.
const ICON_INSET = 8;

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

// Adds an icon to input field
kpxcIcons.addIcon = async function(field, iconType) {
    if (!field || !Object.values(kpxcIcons.iconTypes).includes(iconType)) {
        return;
    }

    if (kpxcUsernameIcons.isValid(field, iconType)) {
        kpxcUsernameIcons.newIcon(field, kpxc.databaseState, iconType);
        kpxcIcons.icons.push({
            field: field,
            iconType: iconType
        });
    }
};

// Draws the key icon on the page's new-password fields and one-time code fields, before any login icon can take them.
kpxcIcons.addPurposeIcons = function(root = document) {
    if (!kpxc.settings.showLoginFormIcon || !root?.querySelectorAll) {
        return;
    }

    for (const field of root.querySelectorAll('input[type=password]')) {
        if (!kpxcIcons.hasIcon(field) && kpxcNewPassword.isNewPasswordField(field)) {
            kpxcIcons.addIcon(field, kpxcIcons.iconTypes.NEW_PASSWORD);
        }
    }

    for (const group of kpxcCodeFields.find(root)) {
        const anchor = group.at(-1);
        if (!group.some(field => kpxcIcons.hasIcon(field))) {
            kpxcIcons.addIcon(anchor, kpxcIcons.iconTypes.ONE_TIME_CODE);
        }
    }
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
    if (await kpxcFields.getCombination(field)) {
        return kpxcIcons.iconTypes.DEFAULT;
    } else if (kpxcCodeFields.isCodeField(field)) {
        return kpxcIcons.iconTypes.ONE_TIME_CODE;
    }

    return kpxcNewPassword.isNewPasswordField(field) ? kpxcIcons.iconTypes.NEW_PASSWORD : kpxcIcons.iconTypes.DEFAULT;
};

/**
 * Opens what a field offers: the list of the page's logins, the generated password offer, or the list of logins' codes. Direct, the
 * person clicked keypaste's own icon or pressed the fill shortcut, which fills with no list where nothing is left to choose: what
 * continues the tab's last fill, such as the password page after the username's or the code page after the password's, or the page's
 * one login. A click in the field itself, which a page can disguise, only opens the list. Reaching, the fill shortcut chose this
 * frame's first login field, which the person never pointed at, so only the login list may open there and only when keypaste already
 * serves the frame. Says whether it filled or showed anything, or the person called it off.
 */
kpxcIcons.activate = async function(field, { direct = false, reaching = false } = {}) {
    const asked = kpxcIcons.asked = { field };
    const iconType = kpxcIcons.iconTypeOf(field) ?? await kpxcIcons.offerOf(field);
    const openSince = direct && kpxc.databaseState === DatabaseState.UNLOCKED ? kpxc.databaseChanges : undefined;
    await kpxc.reconnect();
    // Connecting can wait behind an unlock, and the person may have clicked elsewhere meanwhile. That settles the request: the fill
    // shortcut must not go on to another field.
    if (kpxcIcons.asked !== asked) {
        return true;
    }

    if (direct && iconType !== kpxcIcons.iconTypes.NEW_PASSWORD && await kpxcFill.fillContinued(field)) {
        field.focus();
        return true;
    }

    if (reaching) {
        return await kpxcUserAutocomplete.open(field, { reaching: true });
    }

    if (iconType === kpxcIcons.iconTypes.NEW_PASSWORD) {
        await kpxcPasswordOffer.open(field);
    } else if (iconType === kpxcIcons.iconTypes.ONE_TIME_CODE) {
        await kpxcCodeAutocomplete.open(field);
    } else {
        await kpxcUserAutocomplete.open(field, { openSince });
    }
    return true;
};

// Whether keypaste's list or offer is already open beside a field.
kpxcIcons.isOpenFor = function(field) {
    return [ kpxcUserAutocomplete, kpxcPasswordOffer, kpxcCodeAutocomplete ].some(menu => menu.isOpen() && menu.input === field);
};

// Adds all icons from a form struct
kpxcIcons.addIconsFromForm = async function(form) {
    const addUsernameIcons = async function(c) {
        if (kpxc.settings.showLoginFormIcon && await kpxc.passwordFilledWithExceptions(c) === false) {
            // Special case where everything else has been hidden, but a single password field is now displayed.
            // For example PayPal and Amazon is handled like this.
            if (c.username && !c.password && c.passwordInputs.length === 1) {
                // Use password input directly from form if found (Epicgames)
                const passwordField = c.form?.querySelector('input[type=password]');
                if (c.form && passwordField) {
                    kpxcIcons.addIcon(passwordField, kpxcIcons.iconTypes.DEFAULT);
                } else {
                    kpxcIcons.addIcon(c.passwordInputs[0], kpxcIcons.iconTypes.DEFAULT);
                }
            }
            const usernameFieldVisible = c.username && kpxcFields.isVisible(c.username);

            if (c.username && !c.username.readOnly && usernameFieldVisible && !kpxcCodeFields.isCodeField(c.username)) {
                kpxcIcons.addIcon(c.username, kpxcIcons.iconTypes.DEFAULT);
            } else if (c.password && (!c.username || (c.username && (c.username.readOnly || !usernameFieldVisible)))) {
                // Single password field, or username field is hidden (e.g. two-step login)
                kpxcIcons.addIcon(c.password, kpxcIcons.iconTypes.DEFAULT);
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

kpxcIcons.hasIcon = function(field) {
    return !field ? false : kpxcIcons.icons.some(i => i.field === field);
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
    const inset = Math.min(offset, ICON_INSET) + kpxcIcons.siteIconInset(field, rtl) / zoom;
    icon.style.visibility = inset + size > field.offsetWidth / 2 ? 'hidden' : 'visible';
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
