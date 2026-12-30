'use strict';

const EXTENSION_NAME = 'keypaste';

// Credential sorting options
const SORT_BY_MATCHING_CREDENTIALS_SETTING = 'sortByMatchingCredentials';
const SORT_BY_RELEVANT_ENTRY = 'sortByRelevantEntry';

const URL_WILDCARD = '1kpxcwc1';

const AssociatedAction = {
    NOT_ASSOCIATED: 0,
    ASSOCIATED: 1,
    NEW_ASSOCIATION: 2,
    CANCELED: 3
};

const ManualFill = {
    NONE: 0,
    BOTH: 2
};

// Tells the background the browser's light or dark scheme now and whenever it changes, for the toolbar's ink.
const reportColorScheme = function() {
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    const report = () => browser.runtime.sendMessage({ action: 'color_scheme', args: [ dark.matches ] }).catch(() => undefined);
    dark.addEventListener('change', report);
    return report();
};

const isFirefox = function() {
    return browser.runtime.getURL('')?.startsWith('moz-extension');
};

const isSafari = function() {
    return browser.runtime.getURL('')?.startsWith('safari-web-extension');
};

// Returns a string with 'px' for CSS styles
const Pixels = function(value) {
    return String(value) + 'px';
};

// Checks if element's nodeName matches
const matchesWithNodeName = function(elem, name) {
    // Don't allow undefined element or 'name'
    if (!elem || !name) {
        return false;
    }

    return elem?.nodeName?.toUpperCase() === name?.toUpperCase();
};

// Match hostname or path with wildcards
const matchWithRegex = function(firstUrlPart, secondUrlPart, hostnameUsed = false) {
    if (firstUrlPart === secondUrlPart) {
        return true;
    }

    // If there's no wildcard with hostname, just compare directly
    if (hostnameUsed && !firstUrlPart.includes(URL_WILDCARD) && firstUrlPart !== secondUrlPart) {
        return false;
    }

    // Escape illegal characters
    let re = firstUrlPart.replaceAll(/[!\^$\+\-\(\)@<>]/g, '\\$&');
    if (hostnameUsed) {
        // Replace all host parts with wildcards so e.g. https://*.example.com is accepted with https://example.com
        re = re.replaceAll(`${URL_WILDCARD}.`, '(.*?)');
    }

    // Replace any remaining wildcards for paths
    re = re.replaceAll(URL_WILDCARD, '(.*?)');

    return secondUrlPart.match(new RegExp(re));
};

// Matches a site pattern, such as a predefined site's, with the current URL
const siteMatch = function(site, url) {
    try {
        site = site.replaceAll('*', URL_WILDCARD);
        const siteUrl = new URL(site);
        const currentUrl = new URL(url);

        // Match scheme and port. If the pattern does not use a port, all ports are ignored.
        if (siteUrl.protocol !== currentUrl.protocol || (siteUrl.port && siteUrl.port !== currentUrl.port)) {
            return false;
        }

        // Match hostname and path
        if (!matchWithRegex(siteUrl.hostname, currentUrl.hostname, true)
            || !matchWithRegex(siteUrl.pathname, currentUrl.pathname)) {
            return false;
        }

        return true;
    } catch(e) {
        logError(e);
    }

    return false;
};

function tr(key, params) {
    return browser.i18n.getMessage(key, params);
}

// Why keypaste did not open, to be shown as text only: keypaste's own reason, what keeps it from answering, or, with neither, otherwise.
const notOpenedWords = function(result, otherwise = tr('loginListRefused')) {
    if (result?.reason) {
        return tr('keypasteSays', [ result.reason ]);
    }

    return {
        locked: tr('loginListKeypasteLocked'),
        'not-running': tr('loginListNotRunning'),
        disconnected: tr('errorNotConnected'),
        'not-answering': tr('loginListNotAnswering'),
        unpaired: tr('loginListNotPaired'),
    }[result?.state] ?? otherwise;
};

const debugLogMessage = function(message, extra) {
    console.debug(`[Debug ${getFileAndLine()}] ${EXTENSION_NAME} - ${message}`);

    if (extra) {
        console.debug(extra);
    }
};

const logError = function(message) {
    console.log(`[Error ${getFileAndLine()}] ${EXTENSION_NAME} - ${message}`);
};

// Returns file name and line number from error stack
const getFileAndLine = function() {
    const err = new Error().stack.split('\n');
    const line = err[4] ?? err.at(-1);
    const result = line.substring(line.lastIndexOf('/') + 1, line.lastIndexOf(':'));

    return result;
};

const getCurrentTab = async function() {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    return tabs?.length > 0 ? tabs[0] : undefined;
};

// Check if element b is inside a
const isElementInside = (a, b) => (b.x >= a.x && b.right <= a.right) && (b.y >= a.y && b.bottom <= a.bottom);

// Check if two elements overlap
const elementsOverlap = function(rect1, rect2) {
    const overlaps = (a, b) => !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
    return isElementInside(rect1, rect2) || overlaps(rect1, rect2);
};

// What keypaste's owner can do beyond 1.0.0, as it advertises in its answer to a pairing or its check; with none, the extension does as 1.0.0 did.
const Feature = Object.freeze({
    FILL: 'fill',
    CONTINUED: 'continued',
    FRAMES: 'frames',
    GENERATOR_WINDOW: 'generator-window',
    SAVES: 'saves',
    EMAIL: 'email',
    CODES: 'codes',
    NEVER_SITES: 'never-sites',
    HAS_CODE: 'has-code',
    FILL_EMAIL: 'fill-email',
});

// What an older keypaste goes without, and the extension with it, with no word to the person.
const QUIET_FEATURES = [ Feature.SAVES, Feature.EMAIL, Feature.CODES, Feature.NEVER_SITES, Feature.HAS_CODE, Feature.FILL_EMAIL ];

// The parts of a login one fill can release; the one-time code comes from get-totp, never with the username and password.
const FillPart = Object.freeze({
    USERNAME: 'username',
    PASSWORD: 'password',
    BOTH: 'both',
    TOTP: 'totp',
});

// The origin of an address, or '' for one that is not a URL.
const originOf = function(url) {
    try {
        return new URL(url).origin;
    } catch {
        return '';
    }
};

// What a pick asks keypaste to release: only the fields the page shows, so a username-only page gets no password.
const fillFor = function(usernameShown, passwordShown) {
    if (usernameShown && !passwordShown) {
        return FillPart.USERNAME;
    }

    return passwordShown && !usernameShown ? FillPart.PASSWORD : FillPart.BOTH;
};

/**
 * The addresses a request about a frame's logins carries, both as the browser reports them and never as the page says: the tab's
 * for a frame of the tab's origin; the frame's own with the tab's as topUrl for an https frame of another origin, when keypaste
 * decides frames; and null for any other frame, which keypaste is never asked about.
 * @param {string} tabUrl       The tab's address
 * @param {string} frameUrl     The asking frame's address, or '' for the tab's own document
 * @param {string} frameOrigin  The frame's origin as the browser reports it, 'null' for a sandboxed frame, or '' when it gives none
 * @param {Array} features      What keypaste advertised
 * @returns {object|null}       { url } or { url, topUrl }, or null
 */
const frameRequest = function(tabUrl, frameUrl, frameOrigin, features = []) {
    const tabOrigin = originOf(tabUrl);
    if (!tabOrigin || tabOrigin === 'null') {
        return null;
    }

    const origin = frameUrl ? originOf(frameUrl) : tabOrigin;
    if (origin === tabOrigin && frameOrigin !== 'null') {
        return { url: tabUrl };
    }

    if (!features.includes(Feature.FRAMES) || frameOrigin === 'null' || !origin.startsWith('https://')) {
        return null;
    }

    return { url: frameUrl, topUrl: tabUrl };
};

// Whether a page of this host may continue a fill keypaste bound to a registrable domain.
const continuesOn = function(host, site) {
    if (!host || !site) {
        return false;
    }

    const lowered = host.toLowerCase();
    return lowered === site || lowered.endsWith(`.${site}`);
};

// How long a page says keypaste is opening before it leaves that to the person: as long as keypaste's host gives it to start.
const OPENING_MS = 45000;
// How often it looks meanwhile.
const OPENING_LOOK_MS = 2000;

// The longest email address keypaste keeps.
const LONGEST_EMAIL = 320;

// Whether keypaste keeps this as a login's email: it refuses a save whose email it does not take.
const isKeptEmail = (text) => text.length <= LONGEST_EMAIL && !refusalToSave(text) && /^[^\s@:{}\p{Cc}]+@[^\s@:{}\p{Cc}]+$/u.test(text) && /@[^.].*\.(.*[^.])$/.test(text);

// Refused in a username or password: a kp:// address, and these words in braces anywhere in it.
const REFUSED_WORDS = /^kp:\/\/|\{(title|username|password|url|notes|uuid|totp|timeotp|db_dir|dt_[a-z_]+)\}/i;
const REFUSED_OPENING = /\{(s|ref|url|t-conv|t-replace-rx):/i;
// Refused as it was typed, wherever it stands and whether or not its braces close: what KeePass 2 carries out from a field.
const REFUSED_COMMAND = /\{(cmd:|clipboard\}|clipboard-set:|c:|newpassword[:}]|hmacotp\}|pickchars[:}]|pickpasswordchars|pickfield\})/i;
// Refused as it was typed too: what KeePass 2 fills in from around a login, such as its folder, its vault's file or a program's path.
const REFUSED_SURROUNDING = /\{(base[:}]|(password_enc|group|group_?path|group_notes|group_sel|group_sel_?path|group_sel_notes|db_path|db_name|db_basename|db_ext|docdir|appdir|env_dirsep|env_programfiles_x86|internetexplorer|firefox|opera|googlechrome|safari|edge)\})/i;
// The shapes of an environment variable's name between percent signs, which the percent signs of a password or an address seldom make.
const REFUSED_VARIABLE = /%([A-Z]{4,}|[a-z]{4,}|[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]*)%/;
// What XML, and so a vault's file, has no place for: half an emoji, and the control characters but tab and the line ends.
const NOT_STORABLE = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

// Whether this could be read as a link to another value or as a command, which keypaste saves from no page. One written as \{…\} is judged by what is
// between, in plain braces, and one that holds such a text inside braces is refused.
const standsForAnother = function(value) {
    const given = value.startsWith('\\{') && value.endsWith('\\}') ? `{${value.slice(2, -2)}}` : value;
    // Each opening and its end are looked for apart, since one pattern would take minutes over a long value that never closes.
    const closes = (opening, end) => opening >= 0 && given.lastIndexOf(end) > opening;
    return REFUSED_COMMAND.test(value) || REFUSED_SURROUNDING.test(value) || REFUSED_VARIABLE.test(value) || REFUSED_WORDS.test(given) || closes(given.search(REFUSED_OPENING), '}') || closes(given.indexOf('{\\{'), '\\}}');
};

// The message that says why keypaste refuses to save any of these as a username or password, and undefined when it takes them all.
const refusalToSave = (...values) => values.some(value => NOT_STORABLE.test(value)) ? 'barNotStorable' : values.some(standsForAnother) ? 'barRefused' : undefined;

// How many letters of a username the narrowest list has room for, and whether two may read the same once cut short.
const SURE_TO_SHOW = 20;
const beginAlike = (name, other) => name.slice(0, SURE_TO_SHOW) === other.slice(0, SURE_TO_SHOW);

// A website's content script reaches the extension's pages too: its sender has a tab, or the website's address where the site's page is in none. A browser
// may give the background's own messages no address.
const isFromBackground = ({ id, tab, url } = {}) => id === browser.runtime.id && !tab && (!url || url.startsWith(browser.runtime.getURL('')));

// Exports for tests
if (typeof module === 'object') {
    module.exports = {
        continuesOn,
        elementsOverlap,
        fillFor,
        frameRequest,
        matchesWithNodeName,
        refusalToSave,
        siteMatch,
    };
}
