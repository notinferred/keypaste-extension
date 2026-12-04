'use strict';

// keypaste decides these; the extension offers no settings of its own.
const defaultSettings = {
    afterFillSorting: SORT_BY_MATCHING_CREDENTIALS_SETTING,
    autoCompleteUsernames: true,
    autoFillSingleEntry: false,
    autoFillRelevantCredential: false,
    autoSubmit: false,
    clearCredentialsTimeout: 10,
    credentialSorting: SORT_BY_GROUP_AND_TITLE,
    debugLogging: false,
    showGroupNameInAutocomplete: true,
    showLoginFormIcon: true,
    showNotifications: true,
    useCompactMode: false,
    useObserver: true,
    usePredefinedSites: true,
};

const AUTO_SUBMIT_TIMEOUT = 5000;

/**
 * @Object page
 * Handles information between background and content scripts.
 */
const page = {};
page.autoSubmitPerformed = false;
page.currentRequest = {};
page.isFirefox = false;
page.manualFill = ManualFill.NONE;
page.menuContexts = [ 'editable' ];
page.passwordFilled = false;
page.settings = Object.freeze({ ...defaultSettings });

page.popupData = {
    iconType: 'normal',
    popup: 'popup'
};

page.initBrowser = async function() {
    page.isFirefox = isFirefox();
};

page.getSettings = async function() {
    return page.settings;
};

page.clearCredentials = async function(tabId, complete) {
    if (!tabs.getTabFromId(tabId)) {
        return;
    }

    page.passwordFilled = false;
    tabs.updateTabValues(tabId, { credentials: [] });

    if (complete) {
        page.clearLogins(tabId);

        browser.tabs.sendMessage(tabId, {
            action: 'clear_credentials'
        }).catch((e) => {});
    }
};

page.clearLogins = async function(tabId) {
    const currentTab = tabs.getTabFromId(tabId);
    if (!currentTab) {
        return;
    }

    tabs.updateTabValues(tabId, {
        credentials: [],
        loginList: []
    });

    page.currentRequest = {};
    page.passwordFilled = false;
};

// Clear all logins from all pages and update the content scripts
page.clearAllLogins = function() {
    tabs.tabList.forEach((_tab, key) => {
        page.clearCredentials(Number(key), true);
    });
};

// The tab's own address, as the browser reports it, for a frame of the tab's origin; null for a frame of another origin.
const pageUrlOf = function(tab, sender) {
    const tabOrigin = originOf(tab?.url);
    const frameOrigin = sender?.url ? originOf(sender.url) : tabOrigin;
    return tabOrigin && frameOrigin === tabOrigin ? tab.url : null;
};

// The names of the page's logins, the site taken from the browser's tab and never from the page.
page.listLogins = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ submitUrl ] = args;
    const answer = await keepass.listLogins(tab, [ url, submitUrl ]);
    return { ...answer, site: answer.site || new URL(url).hostname };
};

// The one login the person picked in the list, for the tab's own address.
page.fillLogin = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return {};
    }

    const [ uuid, submitUrl ] = args;
    return await keepass.getLogin(tab, [ url, submitUrl, uuid ]);
};

// How long a submitted login waits for its bar, across the page the form leads to, and how long Undo follows a save or update.
const SUBMITTED_LOGIN_MS = 2 * 60 * 1000;
const UNDO_MS = 30 * 1000;
// How long after a submit the page that sent it is asked to show the bar, if it is still there.
const SAVE_OFFER_DELAY_MS = 800;

// Each tab's last submitted login, held only in memory until the person answers its bar or it expires.
page.submittedLogins = new Map();
// Each tab's last save or update, which Undo takes back.
page.lastWrites = new Map();
// The draft login keypaste keeps for each tab's site since a generated password was filled there, which Save makes the login.
page.drafts = new Map();

// A new password the person asked for in a page's new-password field, made to the field's rules.
page.generatePassword = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ rules ] = args;
    return await keepass.generatePassword(tab, [ url, rules ]);
};

// The generated password was filled in the page, so keypaste keeps a draft login with it until the person saves or cancels.
page.keepDraft = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ username = '', generated = '' ] = args;
    const kept = await keepass.writeLogin(tab, [ kpActions.KEEP_DRAFT, url, '', { login: username, generated: generated } ]);
    if (kept.state === 'done' && kept.written === 'drafted') {
        page.drafts.set(tab.id, { origin: originOf(url), uuid: kept.uuid });
    }
    return kept;
};

page.discardDraft = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    page.drafts.delete(tab.id);
    return await keepass.writeLogin(tab, [ kpActions.DISCARD_DRAFT, url, '' ]);
};

/**
 * Holds the login a form sent, for the bar that offers to save or update it: kind is new for a sign-up form, change for a
 * change-password form and login for a sign-in the person typed. Nothing is held for a site on the never list.
 */
page.rememberSubmittedLogin = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    const [ submitted = {} ] = args;
    if (!url || !tab?.id || !submitted.password || ![ 'new', 'change', 'login' ].includes(submitted.kind)) {
        return false;
    }

    if (await page.isNeverSite(url)) {
        return false;
    }

    page.submittedLogins.set(tab.id, {
        id: crypto.randomUUID(),
        url: url,
        submitUrl: submitted.submitUrl ?? '',
        username: String(submitted.username ?? ''),
        password: String(submitted.password),
        kind: submitted.kind,
        at: Date.now(),
        offered: false,
    });

    // A form that stays on its page shows the bar there; one that leads to another page shows it when that page asks.
    setTimeout(() => {
        browser.tabs.sendMessage(tab.id, { action: 'show_save_offer' }, { frameId: 0 }).catch(() => {});
    }, SAVE_OFFER_DELAY_MS);

    setTimeout(() => {
        if (page.submittedLogins.get(tab.id)?.at + SUBMITTED_LOGIN_MS <= Date.now()) {
            page.submittedLogins.delete(tab.id);
        }
    }, SUBMITTED_LOGIN_MS);
    return true;
};

/**
 * What the bar offers for the tab's submitted login, once: save a new login, update the one login that matches, or choose in
 * keypaste's window when several do; null when there is nothing to offer. Only the names of the site's logins are asked for.
 */
page.takeSaveOffer = async function(tab, args = [], sender) {
    const submitted = page.submittedLogins.get(tab?.id);
    if (!submitted || submitted.offered || (sender?.frameId ?? 0) !== 0 || Date.now() - submitted.at > SUBMITTED_LOGIN_MS) {
        return null;
    }

    submitted.offered = true;
    const answer = await keepass.listLogins(tab, [ submitted.url, submitted.submitUrl ]);
    // keypaste lists a draft login with the site's others, and Save, not Update, makes it the login.
    const draft = page.drafts.get(tab.id);
    const offer = draft?.origin === originOf(submitted.url) && submitted.kind === 'new'
        ? { offer: 'save', count: 0 }
        : saveOfferFor(submitted, answer);
    if (!offer) {
        page.submittedLogins.delete(tab.id);
        return null;
    }

    submitted.offer = offer.offer;
    submitted.uuid = offer.uuid ?? '';
    return {
        id: submitted.id,
        site: answer.site || new URL(submitted.url).hostname,
        username: submitted.username,
        offer: offer.offer,
        count: offer.count,
    };
};

// Which bar a submitted login gets from the names of the site's logins; a sign-in typed for a login keypaste may have is left alone.
const saveOfferFor = function(submitted, answer) {
    if (answer.state !== 'unlocked') {
        if (answer.state !== 'locked' || submitted.kind === 'login') {
            return null;
        }
        return { offer: submitted.kind === 'change' ? 'choose' : 'save', count: 0 };
    }

    const entries = answer.entries ?? [];
    const sameUsername = entries.some(entry => entry.login === submitted.username);
    if (submitted.kind === 'login') {
        return entries.length === 0 || (submitted.username && !sameUsername) ? { offer: 'save', count: 0 } : null;
    }

    if (entries.length === 0 || (submitted.kind === 'new' && !sameUsername)) {
        return { offer: 'save', count: 0 };
    }

    // keypaste updates by the bar's word only when one login matches the page at all; otherwise its window asks which.
    return entries.length === 1 ? { offer: 'update', uuid: entries[0].uuid, count: 1 } : { offer: 'choose', count: entries.length };
};

/**
 * The person's answer in the bar: save, update or choose write through keypaste, not-now drops the login, never adds the site to
 * the never list. The submitted password is dropped whatever the answer.
 */
page.answerSaveOffer = async function(tab, args = []) {
    const [ id, answer ] = args;
    const submitted = page.submittedLogins.get(tab?.id);
    if (!submitted || submitted.id !== id) {
        return { state: 'refused' };
    }

    page.submittedLogins.delete(tab.id);
    if (answer === 'never') {
        await page.addNeverSite(submitted.url);
        return { state: 'done', written: 'none' };
    }

    if (![ 'save', 'update', 'choose' ].includes(answer) || (answer === 'update' && submitted.offer !== 'update')) {
        return { state: 'done', written: 'none' };
    }

    const fields = { login: submitted.username, password: submitted.password, answer: answer };
    if (answer === 'update') {
        fields.uuid = submitted.uuid;
    }

    const result = await keepass.writeLogin(tab, [ kpActions.SET_LOGIN, submitted.url, submitted.submitUrl, fields ]);
    if (result.state === 'done' && [ 'saved', 'updated' ].includes(result.written)) {
        page.lastWrites.set(tab.id, { url: submitted.url, uuid: result.uuid, at: Date.now() });
        page.drafts.delete(tab.id);
    }

    return result;
};

// Undo of the tab's last save or update, for 30 seconds after it.
page.undoLogin = async function(tab, args = []) {
    const [ uuid ] = args;
    const last = page.lastWrites.get(tab?.id);
    if (!last || last.uuid !== uuid || Date.now() - last.at > UNDO_MS) {
        return { state: 'refused' };
    }

    page.lastWrites.delete(tab.id);
    return await keepass.writeLogin(tab, [ kpActions.UNDO_LOGIN, last.url, '', { uuid: uuid } ]);
};

// The current one-time code of the login the person picked in a code field's list, for the tab's own address.
page.fillTotp = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ uuid, submitUrl ] = args;
    return await keepass.getTotp(tab, [ url, submitUrl, uuid ]);
};

// The sites where the person chose Never for this site, each with when, kept in the extension and listed on its options page.
page.getNeverSites = async function() {
    const { neverSave = [] } = await browser.storage.local.get({ neverSave: [] });
    return neverSave;
};

page.isNeverSite = async function(url) {
    const site = hostOf(url);
    return (await page.getNeverSites()).some(entry => entry.site === site);
};

page.addNeverSite = async function(url) {
    const site = hostOf(url);
    const neverSave = (await page.getNeverSites()).filter(entry => entry.site !== site);
    neverSave.push({ site: site, added: Date.now() });
    await browser.storage.local.set({ neverSave: neverSave });
};

page.removeNeverSite = async function(tab, args = []) {
    const [ site ] = args;
    await browser.storage.local.set({ neverSave: (await page.getNeverSites()).filter(entry => entry.site !== site) });
    return true;
};

const hostOf = function(url) {
    try {
        return new URL(url).hostname;
    } catch {
        return '';
    }
};

page.openKeypaste = async function(tab, args = []) {
    return await keepass.openKeypaste(tab, args);
};

const originOf = function(url) {
    try {
        return new URL(url).origin;
    } catch {
        return '';
    }
};

page.getLoginId = async function(tab, returnSingle = true) {
    // If there's only one credential available and loginId is not set
    const currentTab = tabs.getTabFromId(tab.id);
    if (currentTab && returnSingle && !currentTab.loginId && currentTab.credentials.length === 1) {
        return currentTab.credentials[0].uuid;
    }

    return currentTab ? currentTab.loginId : undefined;
};

page.setLoginId = async function(tab, loginId) {
    tabs.updateTabValues(tab?.id, { loginId: loginId });
};

page.getManualFill = async function(tab) {
    return page.manualFill;
};

page.setManualFill = async function(tab, manualFill) {
    page.manualFill = manualFill;
};

page.getAutoSubmitPerformed = async function(tab) {
    return page.autoSubmitPerformed;
};

// Set autoSubmitPerformed to false after 5 seconds, preventing possible endless loops
page.setAutoSubmitPerformed = async function(tab) {
    if (!page.autoSubmitPerformed) {
        page.autoSubmitPerformed = true;

        setTimeout(() => {
            page.autoSubmitPerformed = false;
        }, AUTO_SUBMIT_TIMEOUT);
    }
};

// Returns login list for the extension popup
page.getLoginList = async function(tab) {
    return tabs.getTabFromId(tab.id)?.loginList ?? [];
};

page.isIframeAllowed = async function(tab, args = []) {
    try {
        const [ url ] = args;
        const currentFrameUrl = new URL(url);
        const tabUrl = new URL(tab?.url);
        return currentFrameUrl.origin === tabUrl.origin;
    } catch (e) {
        logError(e);
        return false;
    }
};

const logDebug = function(message, extra) {
    if (page.settings.debugLogging) {
        debugLogMessage(message, extra);
    }
};
