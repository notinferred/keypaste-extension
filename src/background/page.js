'use strict';

// keypaste decides these; the extension offers no settings of its own.
const defaultSettings = {
    afterFillSorting: SORT_BY_MATCHING_CREDENTIALS_SETTING,
    autoCompleteUsernames: true,
    autoFillSingleEntry: false,
    autoFillRelevantCredential: false,
    autoSubmit: false,
    clearCredentialsTimeout: 10,
    debugLogging: false,
    showLoginFormIcon: true,
    showNotifications: true,
    useObserver: true,
    usePredefinedSites: true,
};

const AUTO_SUBMIT_TIMEOUT = 5000;

// keypaste continues a fill only within the window it names; this caps what an answer may name.
const LONGEST_CONTINUATION_SECONDS = 120;

/**
 * @Object page
 * Handles information between background and content scripts.
 */
const page = {};
page.autoSubmitPerformed = false;
// Per tab, the fill keypaste said the next click may continue: { uuid, site, until, filled }; never a value.
page.continuations = new Map();
page.currentRequest = {};
page.isFirefox = false;
page.manualFill = ManualFill.NONE;
page.menuContexts = [ 'editable' ];
page.passwordFilled = false;
page.settings = Object.freeze({ ...defaultSettings });

page.initBrowser = async function() {
    page.isFirefox = isFirefox();
};

page.getSettings = async function() {
    return page.settings;
};

// The locked member says what keypaste reported: true for a lock, false for an unlock, undefined when this is no word of its vaults.
page.clearCredentials = async function(tabId, complete, { locked } = {}) {
    if (!tabs.getTabFromId(tabId)) {
        return;
    }

    page.passwordFilled = false;
    tabs.updateTabValues(tabId, { credentials: [] });

    if (complete) {
        page.clearLogins(tabId);

        browser.tabs.sendMessage(tabId, {
            action: 'clear_credentials',
            locked,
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
        loginCount: 0
    });

    page.currentRequest = {};
    page.passwordFilled = false;
};

// Tells the popup, if it is open, that its logins may no longer be shown.
page.clearPopupLogins = function() {
    browser.runtime.sendMessage({ action: 'logins_cleared' }).catch(() => {});
};

// Clear all logins from all pages, the popup among them, and update the content scripts
page.clearAllLogins = function({ locked } = {}) {
    page.clearPopupLogins();
    page.continuations.clear();
    tabs.tabList.forEach((_tab, key) => {
        page.clearCredentials(Number(key), true, { locked });
    });
};

// The addresses a frame's request carries, from the browser's tab and the browser's word for the frame, never the page's.
const requestOf = async function(tab, sender) {
    // A message from a frame in another process can come without its tab's address, which the browser still gives by the tab's ID.
    const tabUrl = tab?.url ?? (tab?.id ? await browser.tabs.get(tab.id).then((found) => found?.url).catch(() => undefined) : undefined);
    const request = frameRequest(tabUrl, sender?.url ?? '', sender?.origin ?? '', keepass.features);
    if (!request && sender?.url && originOf(sender.url) !== originOf(tabUrl)) {
        logError(`A frame of ${originOf(sender.url) || 'no origin'} (the browser says ${sender?.origin ?? 'nothing'}) on ${originOf(tabUrl) || 'no address'} is not asked about; keypaste offers ${keepass.features.join(', ') || 'nothing beyond 1.0.0'}.`);
    }

    return request;
};

// The tab's own address, as the browser reports it, for a frame of the tab's origin that is not sandboxed; null for any other frame.
const pageUrlOf = function(tab, sender) {
    return frameRequest(tab?.url, sender?.url ?? '', sender?.origin ?? '')?.url ?? null;
};

// As requestOf, having first asked keypaste what it advertises when nothing told the extension yet, as after the worker starts.
const freshRequestOf = async function(tab, sender) {
    const request = await requestOf(tab, sender);
    if (request || keepass.features.length > 0 || !keepass.isConnected) {
        return request;
    }

    await keepass.testAssociation(tab, [ true, LIST_TIMEOUT_MS ]);
    return await requestOf(tab, sender);
};

// What a page is told of a keypaste that gave nothing: that it isn't running, which its host says as it does that it is locked, or that it
// is there and doesn't answer.
const withReach = function(answer) {
    if (answer.state === 'locked' && !keepass.isKeypasteRunning) {
        return { ...answer, state: 'not-running' };
    }

    return answer.state === 'disconnected' && keepassClient.nativePort ? { ...answer, state: 'not-answering' } : answer;
};

// The names of the page's logins, the site taken from the browser's tab and never from the page.
page.listLogins = async function(tab, args = [], sender) {
    const request = await freshRequestOf(tab, sender);
    if (!request) {
        return { state: 'frame' };
    }

    const [ submitUrl, options ] = args;
    const answer = await keepass.listLogins(tab, [ request.url, submitUrl, request.topUrl, options ]);
    return { ...withReach(answer), site: answer.site || new URL(request.url).hostname, otherSite: Boolean(request.topUrl) };
};

// Whether a message came from the toolbar popup, by the browser's word for its sender, which no page or content script can give.
const isFromPopup = (sender) => sender?.url === browser.runtime.getURL('popups/popup.html');

// How long the popup's list waits for a page to say where its login form posts, since a hung page never does.
const FORM_ANSWER_MS = 1000;

// Where a form posts when that is another origin than its page's, and otherwise ''.
const otherFormOrigin = function(submitUrl, pageOrigin) {
    const origin = /^https?:/.test(submitUrl ?? '') ? originOf(submitUrl) : '';
    return origin === pageOrigin ? '' : origin;
};

/**
 * What the popup's list is for: the tab's address, as the browser gives it, and where the login form the popup would fill posts, one
 * that posts elsewhere before any other. The forms are those of the frames of the tab's origin, since the list is of its logins.
 * @returns {object|null}   { url, submitUrl, listedFor: { origin, formOrigin } }, or null for a page that is no website
 */
const popupRequestOf = async function(tabId) {
    const url = await browser.tabs.get(tabId).then(found => found?.url).catch(() => undefined);
    if (!/^https?:/.test(url ?? '')) {
        return null;
    }

    const origin = originOf(url);
    const frames = await browser.webNavigation.getAllFrames({ tabId }).catch(() => null) ?? [];
    const late = new Promise(resolve => setTimeout(resolve, FORM_ANSWER_MS));
    const submitUrls = (await Promise.all(frames.filter(frame => originOf(frame.url) === origin).map(({ frameId }) =>
        Promise.race([ late, browser.tabs.sendMessage(tabId, { action: 'get_submit_url' }, { frameId }).catch(() => undefined) ])))).filter(Boolean);
    const submitUrl = submitUrls.find(found => otherFormOrigin(found, origin)) ?? submitUrls[0];
    return { url, submitUrl, listedFor: { origin, formOrigin: otherFormOrigin(submitUrl, origin) } };
};

// The names of the logins of the tab the popup opened over, which only the popup may name, and what they were listed for.
page.popupLogins = async function(_tab, [ tabId ] = [], sender) {
    const request = isFromPopup(sender) ? await popupRequestOf(tabId) : null;
    return request ? { ...await keepass.listLogins({ id: tabId }, [ request.url, request.submitUrl ]), listedFor: request.listedFor } : { state: 'refused' };
};

// What the popup's list would be for now, which its Fill compares with what it was listed for.
page.popupListedFor = async function(_tab, [ tabId ] = [], sender) {
    return (isFromPopup(sender) ? await popupRequestOf(tabId) : null)?.listedFor ?? null;
};

// The popup's Cancel, for whatever waits on the person in keypaste.
page.cancelWaiting = async function(tab, _args, sender) {
    if (isFromPopup(sender)) {
        await keepass.cancelWaiting(tab);
    }
};

// The toolbar popup's Unlock: asks as the page's list does, for the page of the tab it opened over, so keypaste knows which browser asks.
// keypaste holds a request only for a website, so over any other page, a new tab among them, it is only asked to show its unlock.
page.unlockForTab = async function(tab, [ tabId = tab?.id ] = []) {
    const url = await browser.tabs.get(tabId).then(found => found?.url).catch(() => undefined);
    if (!/^https?:/.test(url ?? '')) {
        if (!keepass.isConnected || !keepass.serverPublicKey) {
            await keepass.reconnect(tab);
        }
        await keepass.getDatabaseHash(tab, [ false, true ]);
        return keepass.isDatabaseClosed ? 'locked' : 'unlocked';
    }

    const { state } = await keepass.listLogins({ id: tabId }, [ url, undefined, undefined, { unlock: true } ]);
    return state;
};

// Whether a frame still is what the popup listed its logins for: on the origin the list names, and its form posting nowhere the list did not say.
const isStillListedFor = function(request, submitUrl, { origin, formOrigin }) {
    const formNow = otherFormOrigin(submitUrl, originOf(request.url));
    return originOf(request.url) === origin && (!formNow || formNow === formOrigin);
};

// The one login the person picked in the list or, with listedFor, in the popup, releasing only the parts the page shows when keypaste can.
page.fillLogin = async function(tab, args = [], sender) {
    const request = await requestOf(tab, sender);
    if (!request) {
        return {};
    }

    const [ uuid, submitUrl, fill, listedFor ] = args;
    if (listedFor && !isStillListedFor(request, submitUrl, listedFor)) {
        return {};
    }

    const login = await keepass.getLogin(tab, [ request.url, submitUrl, uuid, { fill, topUrl: request.topUrl } ]);
    page.keepContinuation(tab, login, [ fill ?? FillPart.BOTH ]);
    return login;
};

// The next part of the tab's last fill, with no list and no pick, while keypaste said it may continue on this page; null otherwise.
page.continueLogin = async function(tab, args = [], sender) {
    const request = await requestOf(tab, sender);
    const continuation = page.continuations.get(tab?.id);
    const [ part, submitUrl ] = args;
    if (!request || !continuation || !keepass.features.includes(Feature.CONTINUED)) {
        return null;
    }

    if (Date.now() > continuation.until || !continuesOn(new URL(request.url).hostname, continuation.site)) {
        page.continuations.delete(tab.id);
        return null;
    }

    if (![ FillPart.PASSWORD, FillPart.TOTP, FillPart.USERNAME ].includes(part) || continuation.filled.includes(part)) {
        return null;
    }

    // The code is keypaste's get-totp, the username and password its get-login; each names the continued fill's login.
    const options = { continued: true, topUrl: request.topUrl };
    const login = part === FillPart.TOTP
        ? await keepass.getTotp(tab, [ request.url, submitUrl, continuation.uuid, options ])
        : await keepass.getLogin(tab, [ request.url, submitUrl, continuation.uuid, { ...options, fill: part } ]);
    if (login?.uuid !== continuation.uuid || (part === FillPart.TOTP && login.state !== 'done')) {
        return null;
    }

    page.keepContinuation(tab, login, [ ...continuation.filled, part ]);
    return login;
};

// Keeps, for the tab, what keypaste said the next click may continue after a fill, or forgets it when nothing continues.
page.keepContinuation = function(tab, login, filled) {
    if (!tab?.id) {
        return;
    }

    const seconds = Math.min(login?.continueSeconds ?? 0, LONGEST_CONTINUATION_SECONDS);
    if (!login?.uuid || !login.continueSite || seconds <= 0) {
        page.continuations.delete(tab.id);
        return;
    }

    const parts = filled.flatMap(part => part === FillPart.BOTH ? [ FillPart.USERNAME, FillPart.PASSWORD ] : [ part ]);
    page.continuations.set(tab.id, { uuid: login.uuid, site: login.continueSite, until: Date.now() + (seconds * 1000), filled: parts });
};

// A tab that moved to another site, or closed, continues nothing.
page.forgetContinuation = function(tabId, url) {
    const continuation = page.continuations.get(tabId);
    if (!continuation) {
        return;
    }

    let host = '';
    try {
        host = url ? new URL(url).hostname : '';
    } catch {
        // Not an address: nothing continues there.
    }

    if (!continuesOn(host, continuation.site)) {
        page.continuations.delete(tabId);
    }
};

// How long a submitted login waits for its bar, across the page the form leads to, and how long Undo follows a save or update.
const SUBMITTED_LOGIN_MS = 2 * 60 * 1000;
const UNDO_MS = 30 * 1000;
// How long after a submit the page that sent it is asked to show the bar, if it is still there.
const SAVE_OFFER_DELAY_MS = 800;
// How many pages may show one unanswered offer.
const OFFERED_PAGES = 5;

// Each tab's last submitted login, held only in memory until the person answers its bar or it expires.
page.submittedLogins = new Map();
// Each tab's last save or update, which Undo takes back.
page.lastWrites = new Map();
// The draft login keypaste keeps for each tab's site since a generated password was filled there, which Save makes the login.
page.drafts = new Map();

// Whether the background holds nothing a restart would lose: a login waiting for its bar, an Undo still open, a draft keypaste
// keeps, or a fill the next click may continue, each only while it still counts.
page.holdsNothing = function(now = Date.now()) {
    return ![ ...page.submittedLogins.values() ].some(submitted => submitted.at + SUBMITTED_LOGIN_MS > now)
        && ![ ...page.lastWrites.values() ].some(write => write.at + UNDO_MS > now)
        && page.drafts.size === 0
        && ![ ...page.continuations.values() ].some(continuation => continuation.until > now);
};

// How long a site that was given a new password and asks for one again is taken to have refused it.
const NEW_PASSWORD_MS = 10 * 60 * 1000;
// Each tab's site last given a new password, { origin, at, pages }: never the password, and only until the page after the next.
page.newPasswords = new Map();

// The person applied keypaste's password in the page, or sent a new one from it.
page.newPasswordGiven = async function(tab, _args, sender) {
    const url = pageUrlOf(tab, sender);
    if (url && tab.id) {
        page.newPasswords.set(tab.id, { origin: originOf(url), at: Date.now(), pages: 0 });
    }
};

// Whether the page, or the one before it in the tab, was given a new password, so that a page asking for one again has refused it.
page.newPasswordWasGiven = async function(tab, _args, sender) {
    const url = pageUrlOf(tab, sender);
    const given = page.newPasswords.get(tab?.id);
    return Boolean(url && given) && given.origin === originOf(url) && given.pages <= 1 && Date.now() - given.at < NEW_PASSWORD_MS;
};

// The tab loaded another page.
page.countPage = function(tabId) {
    const given = page.newPasswords.get(tabId);
    if (given) {
        given.pages++;
    }
};

// A new password the person asked for in a page's new-password field, made to the field's rules and what the person chose.
page.generatePassword = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ rules, settings, options ] = args;
    return withReach(await keepass.generatePassword(tab, [ url, rules, settings, options ]));
};

// The person applied or copied a password keypaste holds for the page, so keypaste keeps it before it goes anywhere.
page.useGenerated = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ generated ] = args;
    return await keepass.useGenerated(tab, [ url, generated ]);
};

// The generated password was filled in the page, so keypaste keeps a draft login with it until the person saves or cancels.
page.keepDraft = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ username = '', generated = '' ] = args;
    const kept = await page.writeLogin(tab, [ kpActions.KEEP_DRAFT, url, '', { login: username, generated: generated } ]);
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
    return await page.writeLogin(tab, [ kpActions.DISCARD_DRAFT, url, '' ]);
};

/**
 * Holds the login a form sent, for the bar that offers to save or update it: kind is new for a sign-up form, change for a
 * change-password form and login for a sign-in the person typed. Nothing is held for a site on the never list.
 */
page.rememberSubmittedLogin = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    const [ sent = {} ] = args;
    if (!url || !tab?.id || !sent.password || ![ 'new', 'change', 'login' ].includes(sent.kind)) {
        return false;
    }

    if (sent.kind !== 'login') {
        await page.newPasswordGiven(tab, [], sender);
    }

    if (await page.isNeverSite(url)) {
        return false;
    }

    const submitted = {
        id: crypto.randomUUID(),
        url: url,
        submitUrl: sent.submitUrl ?? '',
        username: String(sent.username ?? ''),
        password: String(sent.password),
        kind: sent.kind,
        at: Date.now(),
        shown: 0,
    };
    page.submittedLogins.set(tab.id, submitted);

    // A form that stays on its page shows the bar there; one that leads to another page shows it when that page asks, and one that
    // already asked is not told to show it again.
    setTimeout(() => {
        if (page.submittedLogins.get(tab.id) === submitted && !submitted.offering) {
            browser.tabs.sendMessage(tab.id, { action: 'show_save_offer' }, { frameId: 0 }).catch(() => {});
        }
    }, SAVE_OFFER_DELAY_MS);

    setTimeout(() => {
        if (page.submittedLogins.get(tab.id) === submitted) {
            page.submittedLogins.delete(tab.id);
        }
    }, SUBMITTED_LOGIN_MS);
    return true;
};

// The tab's submitted login while it may still be offered or answered: two minutes from its submit, however often it is offered.
page.heldLogin = function(tabId) {
    const submitted = page.submittedLogins.get(tabId);
    if (submitted && Date.now() - submitted.at > SUBMITTED_LOGIN_MS) {
        page.submittedLogins.delete(tabId);
        return undefined;
    }

    return submitted;
};

/**
 * What the bar offers for the tab's submitted login: save a new login, update the one login that matches, or choose in keypaste's
 * window when several do; null when there is nothing to offer. Each page the sign-in passes through is given the same offer until
 * the person answers it or five have shown it, since the page that showed it may have been on its way out. Only the names of the site's logins are asked for.
 */
page.takeSaveOffer = async function(tab, args = [], sender) {
    const submitted = page.heldLogin(tab?.id);
    if (!submitted || (sender?.frameId ?? 0) !== 0) {
        return null;
    }

    // The bar shows only while the tab is still on the site the form was sent from.
    if (!page.isSameSite(tab.url, submitted.url)) {
        page.submittedLogins.delete(tab.id);
        return null;
    }

    const offering = submitted.offering ??= page.offerFor(tab, submitted);
    const offer = await offering;
    // While keypaste was asked, the login may have been answered, replaced by a later submit, or dropped.
    if (page.heldLogin(tab.id) !== submitted) {
        return null;
    }

    // What keypaste holds changed meanwhile, so the offer is made again from what it holds now.
    if (submitted.offering !== offering) {
        return page.takeSaveOffer(tab, args, sender);
    }

    if (!offer || submitted.shown >= OFFERED_PAGES) {
        page.submittedLogins.delete(tab.id);
        return null;
    }

    const moved = page.hasMoved(submitted, tab, sender);
    // A login typed on one address must not replace another's from here, so an update or a choice waits for the address it was typed on.
    if (moved && offer.offer !== 'save') {
        return null;
    }

    submitted.shown++;
    // On another address of the site, the bar names the one the login was typed on, which it is saved for.
    const typedOn = new URL(submitted.url).host;
    return moved ? { ...offer, site: typedOn, typedOn: typedOn } : offer;
};

// Whether a page of the tab is on another origin than the one the login was typed on, by the browser's word for tab and page.
page.hasMoved = (submitted, tab, sender) => [ tab?.url, sender?.url ].some(url => url !== undefined && originOf(url) !== originOf(submitted.url));

// The offer for a submitted login, as the bar is given it: never its password.
page.offerFor = async function(tab, submitted) {
    const answer = await page.namesFor(tab, submitted);
    if (!answer) {
        return null;
    }

    // keypaste lists a draft login with the site's others, and Save, not Update, makes it the login.
    const draft = page.drafts.get(tab.id);
    const offer = draft?.origin === originOf(submitted.url) && submitted.kind === 'new'
        ? { offer: 'save', count: 0 }
        : saveOfferFor(submitted, answer);
    if (!offer) {
        return null;
    }

    submitted.offer = offer.offer;
    submitted.uuid = offer.uuid ?? '';
    return {
        id: submitted.id,
        site: answer.site || new URL(submitted.url).hostname,
        username: offer.username ?? submitted.username,
        offer: offer.offer,
        count: offer.count,
    };
};

// How many times a minute the bar may ask keypaste for one tab's site's login names, so a page cannot flood the lookups.
const LOOKUPS_PER_MINUTE = 3;
const LOOKUP_WINDOW_MS = 60 * 1000;
page.lookups = new Map();
// Each tab's last answer with its site's login names, { origin, answer }, kept a minute to stand in once the tab may not ask again.
page.siteNames = new Map();

// The names of the site's logins: asked of keypaste while the tab may, and otherwise those it gave within the last minute.
page.namesFor = async function(tab, submitted) {
    const origin = originOf(submitted.url);
    if (!page.mayLookUp(tab.id, submitted.url)) {
        const kept = page.siteNames.get(tab.id);
        return kept?.origin === origin ? kept.answer : null;
    }

    const siteNames = page.siteNames;
    const answer = await keepass.listLogins(tab, [ submitted.url, submitted.submitUrl ]);
    if (answer.state === 'unlocked' && page.siteNames === siteNames && page.submittedLogins.get(tab.id) === submitted) {
        const kept = { origin: origin, answer: answer };
        page.siteNames.set(tab.id, kept);
        setTimeout(() => {
            if (page.siteNames.get(tab.id) === kept) {
                page.siteNames.delete(tab.id);
            }
        }, LOOKUP_WINDOW_MS);
    }
    return answer;
};

// Drops the names kept for every tab, and the unanswered offers made from them, since what keypaste holds has changed.
page.forgetSiteNames = function() {
    page.siteNames = new Map();
    for (const submitted of page.submittedLogins.values()) {
        submitted.offering = undefined;
    }
};

// Has keypaste write, forgetting the names it gave before and any it gave while it wrote.
page.writeLogin = async function(tab, args) {
    page.forgetSiteNames();
    const result = await keepass.writeLogin(tab, args);
    page.forgetSiteNames();
    return result;
};

page.mayLookUp = function(tabId, url) {
    const key = `${tabId} ${originOf(url)}`;
    const recent = (page.lookups.get(key) ?? []).filter(at => Date.now() - at < LOOKUP_WINDOW_MS);
    if (recent.length >= LOOKUPS_PER_MINUTE) {
        page.lookups.set(key, recent);
        return false;
    }

    page.lookups.set(key, [ ...recent, Date.now() ]);
    return true;
};

// Drops every tab's submitted login, and the names kept to offer it, as keypaste locks.
page.forgetSubmittedLogins = function() {
    page.submittedLogins.clear();
    page.forgetSiteNames();
};

// Drops what the extension holds for a tab: its submitted login, its site's names, its draft and its last write.
page.forgetTab = function(tabId) {
    page.siteNames.delete(tabId);
    page.continuations.delete(tabId);
    page.submittedLogins.delete(tabId);
    page.drafts.delete(tabId);
    page.lastWrites.delete(tabId);
    page.newPasswords.delete(tabId);
};

// Drops a tab's submitted login and its site's names once the tab's page is on another site.
page.forgetOnOtherSite = function(tabId, url) {
    const submitted = page.submittedLogins.get(tabId);
    if (submitted && !page.isSameSite(url, submitted.url)) {
        page.submittedLogins.delete(tabId);
    }
    if (!page.isSameSite(url, page.siteNames.get(tabId)?.origin)) {
        page.siteNames.delete(tabId);
    }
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
    const sameUsername = (entry) => Boolean(submitted.username) && entry.login.toLowerCase() === submitted.username.toLowerCase();
    if (submitted.kind === 'login') {
        return entries.length === 0 || (submitted.username && !entries.some(sameUsername)) ? { offer: 'save', count: 0 } : null;
    }

    if (entries.length === 0 || (submitted.kind === 'new' && !entries.some(sameUsername))) {
        return { offer: 'save', count: 0 };
    }

    // keypaste updates by the bar's word only when one login matches the page at all, and the bar offers it only for that
    // login's username, named as keypaste holds it; otherwise keypaste's window asks which.
    return entries.length === 1 && sameUsername(entries[0])
        ? { offer: 'update', uuid: entries[0].uuid, username: entries[0].login, count: 1 }
        : { offer: 'choose', count: entries.length };
};

/**
 * The person's answer in the bar: save, update or choose write through keypaste, not-now drops the login, never adds the site to
 * the never list. The submitted password is dropped whatever the answer.
 */
page.answerSaveOffer = async function(tab, args = [], sender) {
    const [ id, answer ] = args;
    const submitted = page.heldLogin(tab?.id);
    if (!submitted || submitted.id !== id) {
        return { state: 'refused' };
    }

    page.submittedLogins.delete(tab.id);
    if (answer === 'never') {
        await page.addNeverSite(submitted.url);
        return { state: 'done', written: 'none' };
    }

    const writes = [ 'save', 'update', 'choose' ].includes(answer);
    if (writes && page.hasMoved(submitted, tab, sender) && (answer !== 'save' || submitted.offer !== 'save')) {
        return { state: 'refused' };
    }

    if (!writes || (answer === 'update' && submitted.offer !== 'update')) {
        return { state: 'done', written: 'none' };
    }

    const fields = { login: submitted.username, password: submitted.password, answer: answer };
    if (answer === 'update') {
        fields.uuid = submitted.uuid;
    }

    const result = await page.writeLogin(tab, [ kpActions.SET_LOGIN, submitted.url, submitted.submitUrl, fields ]);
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
    return await page.writeLogin(tab, [ kpActions.UNDO_LOGIN, last.url, '', { uuid: uuid } ]);
};

// The current one-time code of the login the person picked in a code field's list, for the tab's own address.
page.fillTotp = async function(tab, args = [], sender) {
    const request = await requestOf(tab, sender);
    if (!request) {
        return { state: 'frame' };
    }

    const [ uuid, submitUrl ] = args;
    const code = await keepass.getTotp(tab, [ request.url, submitUrl, uuid, { topUrl: request.topUrl } ]);
    if (code.state === 'done') {
        page.keepContinuation(tab, code, [ FillPart.TOTP ]);
    }
    return withReach(code);
};

// The sites where the person chose Never for this site, each with when, kept in the extension and listed on its settings page.
page.getNeverSites = async function() {
    const { neverSave = [] } = await browser.storage.local.get({ neverSave: [] });
    // Entries kept before the list held registrable domains name a full host, which this moves to its domain.
    const sites = [];
    for (const entry of neverSave) {
        const site = registrableDomain(entry.site);
        if (!sites.some(kept => kept.site === site)) {
            sites.push({ ...entry, site: site });
        }
    }

    if (sites.some((entry, i) => entry.site !== neverSave[i]?.site) || sites.length !== neverSave.length) {
        await browser.storage.local.set({ neverSave: sites });
    }
    return sites;
};

page.isNeverSite = async function(url) {
    const site = registrableDomain(hostOf(url));
    return (await page.getNeverSites()).some(entry => entry.site === site);
};

page.addNeverSite = async function(url) {
    const site = registrableDomain(hostOf(url));
    const neverSave = (await page.getNeverSites()).filter(entry => entry.site !== site);
    neverSave.push({ site: site, added: Date.now() });
    await browser.storage.local.set({ neverSave: neverSave });
};

page.removeNeverSite = async function(tab, args = []) {
    const [ site ] = args;
    await browser.storage.local.set({ neverSave: (await page.getNeverSites()).filter(entry => entry.site !== site) });
    return true;
};

// Suffixes under which each name is a site of its own: country codes' second levels such as co.uk, shared hosts,
// and longer registry endings.
const SECOND_LEVELS = new Set([ 'ac', 'co', 'com', 'edu', 'gov', 'net', 'org', 'ne', 'or', 'go', 'gob', 'mil' ]);
const SHARED_SUFFIXES = [ 'github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev', 'herokuapp.com', 'blogspot.com',
    'azurewebsites.net', 'cloudfront.net', 'appspot.com', 'web.app', 'firebaseapp.com', 's3.amazonaws.com',
    'geek.nz', 'school.nz', 'maori.nz', 'asso.fr', 'info.pl', 'tokyo.jp', 'firm.in', 'police.uk', 'blog.br', 'store.ro' ];

/**
 * A host's registrable domain, such as example.com for login.example.com, shop.co.uk for www.shop.co.uk and alice.github.io
 * for itself. The extension bundles no public suffix list, so this knows two-letter country codes' common second levels and
 * the shared suffixes above; an address or a single-label host stays as it is.
 */
const registrableDomain = function(host = '') {
    const name = host.toLowerCase().replace(/\.$/, '');
    if (!name.includes('.') || /^[\d.]+$/.test(name) || name.includes(':')) {
        return name;
    }

    const labels = name.split('.');
    const shared = SHARED_SUFFIXES.find(suffix => name.endsWith(`.${suffix}`));
    if (shared) {
        return labels.slice(-(shared.split('.').length + 1)).join('.');
    }

    const countrySecondLevel = labels.length >= 3 && labels.at(-1).length === 2 && SECOND_LEVELS.has(labels.at(-2));
    return labels.slice(countrySecondLevel ? -3 : -2).join('.');
};

/**
 * The registrable domain two addresses must share to be one site, or null when it can't be told: an address or a single-label
 * host, a domain others may register names under, such as github.io, amazonaws.com or blogspot.de, and a two-letter country's
 * short second level, such as me.uk, which may be a suffix registrableDomain doesn't know.
 */
const siteOf = function(url) {
    const site = registrableDomain(hostOf(url));
    const labels = site.split('.');
    if (labels.length < 2 || /^[\d.]+$/.test(site) || site.includes(':')
        || SHARED_SUFFIXES.some(suffix => suffix === site || suffix.endsWith(`.${site}`)) || labels[0] === 'blogspot'
        || (labels.length === 2 && labels[1].length === 2 && labels[0].length <= 3)) {
        return null;
    }

    return site;
};

// Whether a login typed on one address may still be offered on another: the same origin, or both https on one site.
page.isSameSite = function(url, typedOn) {
    const origin = originOf(url);
    if (origin && origin === originOf(typedOn)) {
        return true;
    }

    const bothHttps = [ origin, originOf(typedOn) ].every(address => address.startsWith('https://'));
    return bothHttps && siteOf(url) !== null && siteOf(url) === siteOf(typedOn);
};

const hostOf = function(url) {
    try {
        return new URL(url).hostname;
    } catch {
        return '';
    }
};

// The popup names the tab it opened over, since the background may have last seen another window's.
page.openKeypaste = async function(tab, args = [], sender) {
    const [ what, vault, tabId ] = args;
    if (what === 'login') {
        const url = pageUrlOf(tab, sender);
        return Boolean(url) && await keepass.openKeypaste(tab, [ what, '', { url, uuid: vault } ]);
    }

    return await keepass.openKeypaste(isFromPopup(sender) && tabId ? { id: tabId } : tab, [ what, vault ]);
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
// Whether the asking frame may ask keypaste at all: the tab's own origin, or, when keypaste decides frames, an https frame that is not sandboxed.
page.isIframeAllowed = async function(tab, args = [], sender) {
    return await freshRequestOf(tab, sender) !== null;
};

const logDebug = function(message, extra) {
    if (page.settings.debugLogging) {
        debugLogMessage(message, extra);
    }
};
