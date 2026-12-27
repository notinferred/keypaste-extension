'use strict';

const MIN_INPUT_FIELD_WIDTH_PX = 8;
const MIN_INPUT_FIELD_OFFSET_WIDTH = 60;
const MIN_OPACITY = 0.7;
const MAX_OPACITY = 1;

const ALLOWED_OBSERVER_NODETYPES = [
    Node.ELEMENT_NODE,
    Node.DOCUMENT_NODE,
    Node.DOCUMENT_FRAGMENT_NODE
];

const OBSERVER_OPTIONS = { attributes: true, attributeFilter: [ 'style' ] };

const DatabaseState = {
    DISCONNECTED: 0,
    LOCKED: 1,
    UNLOCKED: 2
};

let notificationWrapper;
let notificationTimeout;

// jQuery style wrapper for querySelector()
const $ = function(elem) {
    return document.querySelector(elem);
};

const kpxcUI = {};
kpxcUI.mouseDown = false;

if (document.body) {
    const bodyRect = document.body.getBoundingClientRect();
    kpxcUI.bodyRect = {
        left: bodyRect.left + window.pageXOffset,
        top: bodyRect.top + window.pageYOffset
    };
    kpxcUI.bodyStyle = getComputedStyle(document.body);
}

// Wrapper for creating elements
kpxcUI.createElement = function(type, classes, attributes, textContent) {
    const element = document.createElement(type);

    if (classes) {
        const splitted = classes.split(' ');
        for (const c of splitted) {
            element.classList.add(c);
        }
    }

    if (attributes !== undefined) {
        Object.keys(attributes).forEach((key) => {
            element.setAttribute(key, attributes[key]);
        });
    }

    if (textContent !== undefined) {
        element.textContent = textContent;
    }

    return element;
};

kpxcUI.getScrollTop = function() {
    return document.defaultView?.scrollY ?? document.scrollingElement?.scrollTop ?? 0;
};

kpxcUI.getScrollLeft = function() {
    return document.defaultView?.scrollX ?? document.scrollingElement?.scrollLeft ?? 0;
};

kpxcUI.getRelativeLeftPosition = function(rect) {
    return kpxcUI.bodyStyle.position.toLowerCase() === 'relative' ? rect.left - kpxcUI.bodyRect.left : rect.left;
};

kpxcUI.getRelativeTopPosition = function(rect) {
    return kpxcUI.bodyStyle.position.toLowerCase() === 'relative' ? rect.top - kpxcUI.bodyRect.top : rect.top;
};

kpxcUI.isRTL = function(field) {
    if (!field) {
        return false;
    }

    const style = getComputedStyle(field);
    if (style.textAlign.toLowerCase() === 'left') {
        return false;
    } else if (style.textAlign.toLowerCase() === 'right') {
        return true;
    }

    return kpxcFields.traverseParents(field,
        f => [ 'ltr', 'rtl' ].includes(f.getLowerCaseAttribute('dir')),
        f => ({ 'ltr': false, 'rtl': true })[f.getLowerCaseAttribute('dir')]);
};

// Whether the first opaque background behind element, its own or an ancestor's, is dark; with none, whether the
// person's system asks for a dark scheme.
kpxcUI.isOnDarkBackground = function(element) {
    for (let node = element; node; node = node.parentElement ?? node.getRootNode().host) {
        const channels = channelsOf(getComputedStyle(node).backgroundColor);
        if (channels[3] === 1) {
            return relativeLuminance(channels) < 0.5;
        }
    }

    return window.matchMedia('(prefers-color-scheme: dark)').matches;
};

// A computed colour's 0-255 sRGB channels and its alpha; one written in another colour space, such as oklch, is read as it paints.
const channelsOf = function(color) {
    const written = /^rgba?\(([^)]+)\)$/.exec(color)?.[1].split(/[\s,/]+/).map(Number);
    if (written) {
        return [ ...written.slice(0, 3), written[3] ?? 1 ];
    }

    const context = new OffscreenCanvas(1, 1).getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [ red, green, blue, alpha ] = context.getImageData(0, 0, 1, 1).data;
    return [ red, green, blue, alpha / 255 ];
};

// The relative luminance of 0-255 sRGB channels, as WCAG defines it.
const relativeLuminance = function([ red, green, blue ]) {
    const linear = (channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
};

// What a person clicks to type or choose in; a button is none.
const PAGE_FIELDS = 'input:not([type=hidden], [type=submit], [type=button], [type=image], [type=reset]), textarea, select';

// Whether an element of keypaste's lies over a field the page shows. Another site's frame keeps its fields to itself.
const coversField = function(element) {
    const own = element.getBoundingClientRect();
    return [ ...document.querySelectorAll(PAGE_FIELDS), ...kpxc.inputs ].some(field => {
        const rect = field.getBoundingClientRect();
        return rect.width > 0 && rect.left < own.right && rect.right > own.left && rect.top < own.bottom && rect.bottom > own.top
            && (field.checkVisibility?.({ checkVisibilityCSS: true }) ?? true);
    });
};

// Moves an element of keypaste's between the window's upper and lower edge where it lies over a field, unless it would there too.
kpxcUI.keepOffFields = function(element, below) {
    if (coversField(element)) {
        element.classList.toggle(below);
        if (coversField(element)) {
            element.classList.toggle(below);
        }
    }
};

kpxcUI.makeNotificationWay = () => {};

const NOTIFICATION_ICONS = {
    success: 'circle-check',
    info: 'info',
    warning: 'alert-triangle',
    error: 'circle-alert',
};

/**
 * Creates a self-disappearing notification to DOM
 * @param {string} type     Notification type: (success, info, warning, error)
 * @param {string} message  The message shown
 */
kpxcUI.createNotification = async function(type, message) {
    if (!kpxc.settings.showNotifications || !type || !message) {
        return;
    }

    // Send the notification to top window from iframe
    if (window.self !== window.top) {
        await sendMessage('frame_message', [ 'notification_from_frame', type, message ]);
        return;
    }

    // Removes notification from the body element
    const removeNotification = function() {
        // Catch cross-domain exception
        let parentBody;
        try {
            parentBody = window.parent.document.body;
        } catch(_e) {
            parentBody = window.document.body;
        }

        if (notificationWrapper && parentBody.contains(notificationWrapper)) {
            parentBody.removeChild(notificationWrapper);
            notificationWrapper = undefined;
            return;
        }

        // Notification is not in the parent
        if (notificationWrapper && parentBody !== window.document.body && window.document.body.contains(notificationWrapper)) {
            window.document.body.removeChild(notificationWrapper);
            notificationWrapper = undefined;
        }
    };

    logDebug(message);

    const urgent = type === 'error' || type === 'warning';
    const notification = kpxcUI.createElement('div', 'kpxc-notification kpxc-notification-' + type,
        { role: urgent ? 'alert' : 'status' });
    const icon = createIcon(NOTIFICATION_ICONS[type] ?? NOTIFICATION_ICONS.info);
    const text = kpxcUI.createElement('div', 'kpxc-notification-text');
    text.append(
        kpxcUI.createElement('span', 'kpxc-notification-source', {}, tr('popupTitle')),
        kpxcUI.createElement('span', 'kpxc-notification-message', {}, message)
    );
    const dismiss = kpxcUI.createElement('button', 'kpxc-notification-dismiss',
        { type: 'button', title: tr('notificationDismiss'), 'aria-label': tr('notificationDismiss') });
    dismiss.append(createIcon('x'));

    notification.addEventListener('click', function() {
        removeNotification();
    });

    notification.appendMultiple(icon, text, dismiss);

    notification.classList.toggle('kp-on-dark', kpxcUI.isOnDarkBackground(document.body));
    const colorStyleSheet = createStylesheet('css/on-page.css');
    const styleSheet = createStylesheet('css/notification.css');
    notificationWrapper = notificationWrapper || document.createElement('div');
    notificationWrapper.style.all = 'unset';
    notificationWrapper.style.display = 'none';
    styleSheet.addEventListener('load', () => {
        notificationWrapper.style.display = 'block';
        kpxcUI.makeNotificationWay();
    });
    this.shadowRoot = notificationWrapper.attachShadow({ mode: 'closed' });
    if (!this.shadowRoot) {
        return;
    }

    this.shadowRoot.append(colorStyleSheet, styleSheet, notification);
    document.body.append(notificationWrapper);
    kpxcUI.makeNotificationWay = () => notification.isConnected && kpxcUI.keepOffFields(notification, 'kpxc-notification--below');

    if (notificationTimeout) {
        clearTimeout(notificationTimeout);
    }

    // Destroy the notification after five seconds
    notificationTimeout = setTimeout(() => {
        removeNotification();
    }, 5000);
};

// The page's open modal dialogs, the last opened last.
let modalDialogs = [];

kpxcUI.noteDialog = function(dialog) {
    modalDialogs = modalDialogs.filter(other => other !== dialog);
    if (dialog.matches('dialog:modal')) {
        modalDialogs.push(dialog);
    }
};

/**
 * Where keypaste's elements live: in the page's body, or, while a modal dialog is open, in the dialog, since the browser takes no
 * click or key on anything outside it. A field's own elements go in the dialog around the field; the bar, which has no field, in the
 * last one opened, or else beside the body, which a page could hide for one it shows in its place. A dialog in a page's shadow root is not one, as a hit test on the page could not tell what is drawn in it.
 */
kpxcUI.homeOf = function(field) {
    let node = field;
    while (node?.getRootNode() instanceof ShadowRoot) {
        node = node.getRootNode().host;
    }

    return kpxcFields.popoverSupported && node?.closest('dialog:modal') || document.body;
};

kpxcUI.barHome = function() {
    if (!kpxcFields.popoverSupported) {
        return document.documentElement;
    }

    const open = Array.from(document.querySelectorAll('dialog:modal'));
    modalDialogs = [ ...modalDialogs.filter(dialog => open.includes(dialog)), ...open.filter(dialog => !modalDialogs.includes(dialog)) ];
    return modalDialogs.at(-1) ?? document.documentElement;
};

// Puts a host where it lives, which takes what it draws out of the top layer, and says whether it had to.
kpxcUI.bringHome = function(host, home) {
    if (host.parentElement === home) {
        return false;
    }

    home.append(host);
    host.style.cssText = hostStyle(host);
    return true;
};

// As the browser writes a style back, which is not always as it was given.
const writtenStyle = function(css) {
    const { style } = document.createElement('div');
    style.cssText = css;
    return style.cssText;
};
const HOST_STYLE = writtenStyle('all: unset;');
// Out of the flow in a dialog, whose layout may leave a gap for each of its children.
const DIALOG_HOST_STYLE = writtenStyle('all: unset; position: absolute;');
const hostStyle = (host) => (host.parentElement === document.body ? HOST_STYLE : DIALOG_HOST_STYLE);

// How often in a second a host's style is put back before the page is let have its way, since one that answers each time would freeze.
const STYLE_RESETS = 20;
const styleResets = new WeakMap();
// What takes each host away from a page that will not leave its style alone.
const giveUps = new WeakMap();

// Whether an event's target is something keypaste draws, whose shadow root the page's document sees only by its host.
kpxcUI.isOwn = (target) => giveUps.has(target) || target !== undefined && target === notificationWrapper;

// Observe and prevent style changes to wrapper div elements
kpxcUI.createWrapperObserver = function() {
    kpxcUI.wrapperObserver = new MutationObserver(function(mutations, obs) {
        for (const mut of mutations) {
            const host = mut.target;
            const resets = styleResets.get(host) ?? 0;
            if (host.style?.cssText === hostStyle(host) || resets > STYLE_RESETS) {
                continue;
            }

            if (resets === 0) {
                setTimeout(() => styleResets.delete(host), 1000);
            }
            styleResets.set(host, resets + 1);
            if (resets === STYLE_RESETS) {
                giveUps.get(host)();
            } else {
                host.style.cssText = hostStyle(host);
            }
        }
    });
};

kpxcUI.observeWrapper = function(elem, giveUp = () => elem.remove()) {
    giveUps.set(elem, giveUp);
    kpxcUI.wrapperObserver?.observe(elem, OBSERVER_OPTIONS);
};

// Observer <html> and <body> style changes
kpxcUI.createPageObserver = function() {
    kpxcUI.pageObserver = new MutationObserver(function(mutations, obs) {
        for (const mut of mutations) {
            const currentStyle = getComputedStyle(mut?.target);
            if (currentStyle.opacity && currentStyle.opacity < MIN_OPACITY) {
                kpxc.clearAllFromPage();
            }
        }
    });

    if (document?.documentElement && ALLOWED_OBSERVER_NODETYPES.includes(document.documentElement.nodeType)) {
        kpxcUI.pageObserver.observe(document.documentElement, OBSERVER_OPTIONS);
    }
    if (document?.body && ALLOWED_OBSERVER_NODETYPES.includes(document.body.nodeType)) {
        kpxcUI.pageObserver.observe(document.body, OBSERVER_OPTIONS);
    }
};

// Kept from the first icon drawn, since an update leaves the scripts of the open pages cut off from the extension.
let extensionUrl;

// Whether the extension was updated or removed since this page loaded, so that every message to it fails.
const isCutOff = function() {
    try {
        return !browser.runtime?.id;
    } catch {
        return true;
    }
};

const createStylesheet = function(file) {
    extensionUrl ??= browser.runtime.getURL('');
    const stylesheet = document.createElement('link');
    stylesheet.setAttribute('rel', 'stylesheet');
    stylesheet.setAttribute('href', extensionUrl + file);
    return stylesheet;
};

const logDebug = function(message, extra) {
    if (kpxc.settings.debugLogging) {
        debugLogMessage(message, extra);
    }
};

const initObservers = function() {
    kpxcUI.createWrapperObserver();
    kpxcUI.createPageObserver();
};

document.addEventListener('mousedown', function(e) {
    if (!e.isTrusted) {
        return;
    }

    kpxcUI.mouseDown = true;
});

document.addEventListener('mouseup', function(e) {
    if (!e.isTrusted) {
        return;
    }

    kpxcUI.mouseDown = false;
});

if (document.readyState === 'complete' || (document.readyState !== 'loading' && !document.documentElement.doScroll)) {
    initObservers();
} else {
    document.addEventListener('DOMContentLoaded', initObservers);
}

HTMLDivElement.prototype.appendMultiple = function(...args) {
    for (const a of args) {
        this.append(a);
    }
};

Element.prototype.getLowerCaseAttribute = function(attr) {
    return this.getAttribute(attr) ? this.getAttribute(attr).toLowerCase() : undefined;
};

Element.prototype._attachShadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function () {
    try {
        return this._attachShadow({ mode: 'closed' });
    } catch (e) {
        logError(e);
    }
};

Object.prototype.shadowSelector = function(value) {
    return this.shadowRoot ? this.shadowRoot.querySelector(value) : undefined;
};

Object.prototype.shadowSelectorAll = function(value) {
    return this.shadowRoot ? this.shadowRoot.querySelectorAll(value) : undefined;
};
