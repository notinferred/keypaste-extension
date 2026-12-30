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
};

// Tells the popup, if it is open, that its logins may no longer be shown.
page.clearPopupLogins = function() {
    browser.runtime.sendMessage({ action: 'logins_cleared' }).catch(() => {});
};

// Clear all logins from all pages, the popup among them, and update the content scripts
page.clearAllLogins = function({ locked } = {}) {
    page.clearPopupLogins();
    page.continuations.clear();
    page.filledEmails.clear();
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

// Tells a keypaste that isn't running, which its host says as it does that it is locked, from a locked one.
const withRunning = (answer) => answer.state === 'locked' && !keepass.isKeypasteRunning ? { ...answer, state: 'not-running' } : answer;

// What a page is told of a keypaste that gave nothing: that it isn't running, or that it is there and doesn't answer.
const withReach = (answer) => answer.state === 'disconnected' && keepassClient.nativePort ? { ...answer, state: 'not-answering' } : withRunning(answer);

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

// Whether a page's code field gets no icon, as no login of the tab's own site has a code: that alone, never a name or a number.
page.lacksCode = async function(tab, _args, sender) {
    const url = pageUrlOf(tab, sender);
    if (!url || !tab?.id || !keepass.tellsCodes()) {
        return false;
    }

    const site = `${tab.id} ${originOf(url)}`;
    const pairing = keepass.getCryptoKey().join(' ');
    const { codeAnswers } = page;
    if (!page.mayLookUp(`codes ${tab.id}`, url)) {
        const kept = codeAnswers.get(site);
        return kept?.pairing === pairing && kept.lacksCode;
    }

    const lacksCode = await keepass.lacksCode(url);
    if (lacksCode === undefined) {
        return false;
    }

    const answer = { pairing: pairing, lacksCode: lacksCode };
    codeAnswers.set(site, answer);
    setTimeout(() => {
        if (codeAnswers.get(site) === answer) {
            codeAnswers.delete(site);
        }
    }, LOOKUP_WINDOW_MS);
    return lacksCode;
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
        if (keepass.isDatabaseClosed) {
            await keepass.connectForPress(tab, keepass.unlockWaits);
        }
        await keepass.getDatabaseHash(tab, [ false, true ]);
        return keepass.isDatabaseClosed ? 'locked' : 'unlocked';
    }

    const { state } = await keepass.listLogins({ id: tabId }, [ url, undefined, undefined, { unlock: true } ]);
    return state;
};

// The unlock a person asked for in the popup over a tab's page, by the tab's id, while the page's frames hold their keys for it.
const popupUnlocks = new Map();

// Unlocks for the person's press on Unlock. The page has the keyboard once the popup closes, so its frames hold the keys until the
// answer; one that holds them for its own bar is not told.
page.unlockAsked = async function(tab, args = [], sender) {
    const [ tabId ] = args;
    if (!isFromPopup(sender) || !tabId || !keepass.isDatabaseClosed) {
        return page.unlockForTab(tab, args);
    }

    return page.holdKeysDuring(tabId, page.unlockForTab(tab, args));
};

page.holdKeysDuring = async function(tabId, asking) {
    let answered;
    const waiting = new Promise(resolve => (answered = resolve));
    popupUnlocks.set(tabId, { waiting, answered });
    // A tab without the extension's scripts has nothing to hold.
    browser.tabs.sendMessage(tabId, { action: 'hold_keys' }).catch(() => {});
    try {
        return await asking;
    } finally {
        answered();
        if (popupUnlocks.get(tabId)?.waiting === waiting) {
            popupUnlocks.delete(tabId);
        }
    }
};

// Answers a frame that holds its keys once it need not any more: at once without an unlock, and by itself when this script stops.
page.awaitUnlock = async function(tab) {
    await popupUnlocks.get(tab.id)?.waiting;
};

// The person took the keys back in one of the tab's frames, which every other then does too.
page.releaseKeys = async function(tab) {
    popupUnlocks.get(tab.id)?.answered();
};

// Asks a tab's topmost frame whether the keyboard is in the page or in any frame of it.
page.hasKeyboard = async function(tab) {
    return await browser.tabs.sendMessage(tab.id, { action: 'has_keyboard' }, { frameId: 0 }).catch(() => false) === true;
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

    const [ uuid, submitUrl, fill, listedFor, emailOnly ] = args;
    if (listedFor && !isStillListedFor(request, submitUrl, listedFor)) {
        return {};
    }

    const login = await keepass.getLogin(tab, [ request.url, submitUrl, uuid, { fill, emailOnly: emailOnly === true, topUrl: request.topUrl } ]);
    page.keepContinuation(tab, login, [ fill ?? FillPart.BOTH ]);
    if (login?.uuid && fill !== FillPart.PASSWORD) {
        page.keepFilledEmail(tab, login, { emailOnly, url: request.topUrl ?? request.url });
    }
    page.endFilledEmail(tab, login, fill);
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
    page.endFilledEmail(tab, login, part);
    return login;
};

// The email keypaste filled in each tab for a login the list names by its username, { uuid, email, url, until }: only in memory, so that
// signing in with it is taken for that login and not for a new one.
page.filledEmails = new Map();

// Keeps what went in a box that asks only for an email, or forgets the tab's last one as another login is filled.
page.keepFilledEmail = function(tab, login, { emailOnly, url }) {
    if (!tab?.id) {
        return;
    }

    page.filledEmails.delete(tab.id);
    if (emailOnly === true && keepass.features.includes(Feature.FILL_EMAIL) && login.login?.includes('@')) {
        page.filledEmails.set(tab.id, { uuid: login.uuid, email: login.login.toLowerCase(), url });
    }
};

// Counts the sign-in with a filled email as over two minutes after its password was last filled or sent, since a wrong one is typed again.
page.endFilledEmail = function(tab, { uuid } = {}, part) {
    const filled = page.filledEmails.get(tab?.id);
    if (!filled || filled.uuid !== uuid || part === FillPart.USERNAME || part === FillPart.TOTP) {
        return;
    }

    filled.until = Date.now() + SUBMITTED_LOGIN_MS;
    clearTimeout(filled.ending);
    filled.ending = setTimeout(() => page.filledEmails.get(tab.id) === filled && page.filledEmails.delete(tab.id), SUBMITTED_LOGIN_MS);
};

// The login a sent username is of, where it is the email keypaste filled for it in this tab.
page.loginFilledAs = function(tab, names) {
    const filled = page.filledEmails.get(tab?.id);
    return filled && names.some(name => name.toLowerCase() === filled.email) ? filled.uuid : '';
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

// How long a submitted login waits for its bar, across the page the form leads to.
const SUBMITTED_LOGIN_MS = 2 * 60 * 1000;
// How long keypaste takes Undo of a save or update, and one before feature saves did.
const UNDO_MS = 30 * 60 * 1000;
const UNDO_BEFORE_SAVES_MS = 30 * 1000;
// How long the notice of a login saved by itself follows the tab from page to page.
const NOTICE_MS = 30 * 1000;
// How long the notice may take to be seen before the toolbar marks the tab.
const NOTICE_SEEN_MS = 2 * 1000;
// How long after a submit the page that sent it is asked to show the bar, if it is still there.
const SAVE_OFFER_DELAY_MS = 800;
// How many pages may show one unanswered offer.
const OFFERED_PAGES = 5;

// Each tab's last submitted login, held only in memory until it is saved, the person answers its bar or it expires.
page.submittedLogins = new Map();
// Each tab's username from the first step of a sign-in or sign-up, { url, username, signsUp, at }.
page.typedNames = new Map();
// What keypaste saved or updated, by the login's uuid, while Undo may take it back; never a password.
page.lastWrites = new Map();
// The draft login keypaste keeps for each tab's site since a generated password was filled there, which Save makes the login.
page.drafts = new Map();

const undoMs = () => keepass.features.includes(Feature.SAVES) ? UNDO_MS : UNDO_BEFORE_SAVES_MS;

// Whether the background holds nothing a restart would lose: a login waiting for its bar, an Undo still open, a draft keypaste
// keeps, a fill the next click may continue, or an email filled for a sign-in just sent, each only while it still counts.
page.holdsNothing = function(now = Date.now()) {
    return ![ ...page.submittedLogins.values() ].some(submitted => submitted.at + SUBMITTED_LOGIN_MS > now)
        && ![ ...page.lastWrites.values() ].some(write => write.at + undoMs() > now)
        && page.drafts.size === 0
        && ![ ...page.continuations.values(), ...page.filledEmails.values() ].some(({ until }) => until > now);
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

// How long keypaste is left between two questions of whether the person has applied a password. It takes a page that asks nothing for five
// seconds to have gone.
const GENERATOR_LOOK_MS = 400;

// Has keypaste open its generator window for a page's new-password field, held to the field's rules, at the person's press.
page.openGenerator = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (!url) {
        return { state: 'frame' };
    }

    const [ rules, options ] = args;
    return withReach(await keepass.openGenerator(tab, [ url, rules, options ]));
};

// What the person applied in that window: open while nothing yet, done with the password, or closed. The wait is here, since a browser
// holds back the timers of a page it no longer shows.
page.askGenerator = async function(tab, args = [], sender) {
    const [ generator ] = args;
    await new Promise(resolve => setTimeout(resolve, GENERATOR_LOOK_MS));
    const url = pageUrlOf(tab, sender);
    return url ? await keepass.askGenerator(tab, [ url, generator ]) : { state: 'closed' };
};

// The page waits for the window no more.
page.leaveGenerator = async function(tab, args = [], sender) {
    const [ generator ] = args;
    const url = pageUrlOf(tab, sender);
    return url ? await keepass.askGenerator(tab, [ url, generator, true ]) : { state: 'closed' };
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
    if (page.submittedLogins.get(tab.id)?.unsent) {
        page.dropSubmitted(tab.id);
    }
    return await page.writeLogin(tab, [ kpActions.DISCARD_DRAFT, url, '' ]);
};

const isStepNamed = (sent, step) => step !== undefined && sent.foundName === step.username.toLowerCase();

// An address a site gives for itself, which is no one's username.
const SITE_ADDRESS = /^(support|help(desk)?|info|contact|service|sales|privacy|hello|no-?reply|admin|office|team|security|feedback|press|jobs|billing|legal|abuse)@/;

// The accounts a password may be for, by the addresses its page shows above it: the one typed in the step before where the page's words
// have it, and otherwise what they or its buttons name, always with the one typed where a button has it. Empty when they name none, which
// leaves the one typed. The one typed is an account though it reads like a site's own address.
const namesAskedAbout = function({ said = [], offered = [] } = {}, step) {
    const typed = step.username.toLowerCase();
    if (said.includes(typed)) {
        return [];
    }

    const [ people, choices ] = [ said, offered ].map(addresses => addresses.filter(address => address === typed || !SITE_ADDRESS.test(address)));
    const names = people.length > 0 ? people : choices;
    return offered.includes(typed) && !names.includes(typed) ? [ ...names, typed ] : names;
};

/**
 * Holds the login a form sent, for the bar that offers to save or update it: kind is new for a sign-up form, change for a
 * change-password form and login for a sign-in the person typed. unsent marks one with keypaste's password whose form was not seen
 * sent, and asked one the person asked to save. Nothing is held for a site on the never list, unless the person asked.
 */
page.rememberSubmittedLogin = async function(tab, args = [], sender) {
    const url = pageUrlOf(tab, sender);
    const [ sent = {} ] = args;
    if (!url || !tab?.id || !sent.password || ![ 'new', 'change', 'login' ].includes(sent.kind)) {
        return false;
    }

    if (sent.kind !== 'login' && !sent.asked) {
        await page.newPasswordGiven(tab, [], sender);
    }

    if (!sent.asked && await neverSites.has(url)) {
        return false;
    }

    const typed = page.typedNames.get(tab.id);
    const step = typed && Date.now() - typed.at <= SUBMITTED_LOGIN_MS && page.isSameSite(url, typed.url) ? typed : undefined;
    // A sign-up that asked for its username on the page before sends its email with the password.
    const isStepName = sent.kind === 'new' && step?.signsUp === true && String(sent.username ?? '').includes('@');
    const username = isStepName ? step.username : String(sent.username ?? '');
    const names = username || !step || isStepNamed(sent, step) ? [] : namesAskedAbout(sent.above, step);
    const stepEmail = sent.kind === 'new' && username && step?.username.includes('@') && !username.includes('@') ? step.username : '';
    const submitted = {
        id: crypto.randomUUID(),
        url: url,
        submitUrl: sent.submitUrl ?? '',
        username: username || (names.length > 1 ? '' : names[0] ?? step?.username ?? ''),
        // The accounts the page offers when it does not say which one the password is for.
        mayBe: names.length > 1 ? names : [],
        // Whether the username is the person's: typed or filled by keypaste in sight, or in the step before and the one address the page
        // names, which foundName gives.
        nameGiven: !isStepName && sent.foundName === undefined || isStepNamed(sent, step) && [ '', sent.foundName ].includes(username.toLowerCase()),
        // The email typed beside a sign-up's username, or in the step before, kept with the login. It also finds a login saved under it.
        email: String(sent.email ?? (isStepName ? sent.username : stepEmail)),
        password: String(sent.password),
        kind: sent.kind,
        signs: Array.isArray(sent.signs) ? sent.signs.map(String) : [],
        unsent: sent.unsent === true,
        asked: sent.asked === true,
        at: Date.now(),
        shown: 0,
        // The top page, which looks for the site moving on, does not see what becomes of a form in a frame.
        stayed: (sender?.frameId ?? 0) !== 0,
    };
    // The login it is of, where the username is the email keypaste filled for one the list names otherwise.
    submitted.filledFor = page.loginFilledAs(tab, [ submitted.username, ...submitted.mayBe ]);
    page.endFilledEmail(tab, { uuid: submitted.filledFor });
    // One keypaste refuses to save is told of, and never sent.
    submitted.refused = refusalToSave(submitted.username, submitted.password);
    page.dropSubmitted(tab.id);
    page.submittedLogins.set(tab.id, submitted);

    // A form that stays on its page shows the bar there; one that leads to another page shows it when that page asks, and one that
    // already asked is not told to show it again.
    setTimeout(() => {
        if (page.submittedLogins.get(tab.id) === submitted && !submitted.offering && !submitted.unsent) {
            page.showOffer(tab.id);
        }
    }, submitted.asked ? 0 : SAVE_OFFER_DELAY_MS);

    setTimeout(() => {
        if (page.submittedLogins.get(tab.id) === submitted) {
            page.dropSubmitted(tab.id);
        }
    }, SUBMITTED_LOGIN_MS);
    return true;
};

// Keeps the username the person sent in the first step of a sign-in, for the password they send next on the site.
page.rememberUsername = async function(tab, [ username, signsUp = false ] = [], sender) {
    const url = pageUrlOf(tab, sender);
    if (url && tab?.id && username) {
        page.typedNames.set(tab.id, { url, username: String(username), signsUp: signsUp === true, at: Date.now() });
    }
};

// Has each tab holding a sign-in typed while keypaste could not say whether it knows it ask again, now that keypaste is unlocked.
page.offerQuiet = function() {
    if (!keepass.isDatabaseClosed) {
        page.submittedLogins.forEach(({ quiet }, tabId) => quiet && page.showOffer(tabId));
    }
};

// Has the tab's page ask again for what it may offer.
page.showOffer = (tabId) => browser.tabs.sendMessage(tabId, { action: 'show_save_offer' }, { frameId: 0 }).catch(() => {});

// Drops a tab's submitted login, and the toolbar's mark for it.
page.dropSubmitted = function(tabId) {
    const submitted = page.submittedLogins.get(tabId);
    page.submittedLogins.delete(tabId);
    if (submitted?.waiting) {
        browserAction.showDefault({ id: tabId });
    }
};

// Marks a submitted login as one that waits for the person, which the toolbar shows.
const markWaiting = function(tabId, submitted) {
    if (!submitted.waiting) {
        submitted.waiting = true;
        browserAction.showDefault({ id: tabId });
    }
};

page.isWaiting = (tabId) => Boolean(page.heldLogin(tabId)?.waiting);

// The page still asked for the login when the person carried on, so it may be wrong and is no longer saved by itself.
page.noteStayed = async function(tab, _args, sender) {
    const submitted = page.heldLogin(tab?.id);
    if (submitted && (sender?.frameId ?? 0) === 0) {
        submitted.stayed = true;
    }
};

// Whether the page asks for a one-time code the person has not given, who may leave it with the sign-in unfinished.
page.noteCode = async function(tab, [ awaited ] = [], sender) {
    const submitted = page.heldLogin(tab?.id);
    if (submitted && (sender?.frameId ?? 0) === 0) {
        submitted.awaitsCode = awaited === true;
    }
};

// The tab's submitted login while it may still be offered or answered: two minutes from its submit, however often it is offered.
page.heldLogin = function(tabId) {
    const submitted = page.submittedLogins.get(tabId);
    if (submitted && Date.now() - submitted.at > SUBMITTED_LOGIN_MS) {
        page.dropSubmitted(tabId);
        return undefined;
    }

    return submitted;
};

/**
 * What the bar offers for the tab's submitted login: save a new login, update the one login that matches, or choose in keypaste's
 * window when several do; null when there is nothing to offer. automatic says keypaste may save it by itself once the page shows
 * a clear sign that the person is signed in. stayed is the page's word that it shows none, after which the person is asked; moved that
 * the site moved on, for a login not seen sent; again that the person pressed for the offer on this page. Each page the sign-in passes
 * through is given the same offer until the person answers it or five have shown it, since the page that showed it may have been on
 * its way out; the toolbar's popup keeps it longer. Only the names of the site's logins are asked for.
 */
page.takeSaveOffer = async function(tab, args = [], sender) {
    const [ { stayed = false, moved = false, again = false } = {} ] = args;
    if ((sender?.frameId ?? 0) !== 0) {
        return null;
    }

    const writing = page.submittedLogins.get(tab?.id)?.writing;
    if (writing) {
        await writing;
    }

    const submitted = page.heldLogin(tab?.id);
    if (!submitted) {
        return page.savedNotice(tab);
    }

    // The bar shows only while the tab is still on the site the form was sent from.
    if (!page.isSameSite(tab.url, submitted.url)) {
        page.dropSubmitted(tab.id);
        return null;
    }

    submitted.stayed ||= stayed;
    submitted.pressed ||= again;
    if (submitted.unsent && !moved && !submitted.waiting) {
        return { unsent: true, until: submitted.at + SUBMITTED_LOGIN_MS };
    }

    const offer = await page.offerHeld(tab, submitted);
    if (!offer || submitted.notYet || (submitted.shown >= OFFERED_PAGES && !again)) {
        return null;
    }

    const hasMoved = page.hasMoved(submitted, tab, sender);
    // A login typed on one address must not replace another's from here, so an update or a choice waits for the address it was typed on.
    if (hasMoved && offer.offer !== 'save') {
        return null;
    }

    // On another address of the site, the bar names the one the login was typed on, which it is saved for.
    const typedOn = new URL(submitted.url).host;
    const shown = hasMoved ? { ...offer, site: typedOn, typedOn: typedOn } : offer;
    if (await page.maySaveByItself(submitted) && page.heldLogin(tab.id) === submitted) {
        return { ...shown, automatic: true };
    }

    submitted.shown += again ? 0 : 1;
    markWaiting(tab.id, submitted);
    return shown;
};

// The offer for a held login, made once and again when what keypaste holds has changed; null once the login was answered, replaced by a
// later submit, or dropped, as one there is nothing to offer for is, and while a sign-in waits for keypaste to be unlocked.
page.offerHeld = async function(tab, submitted) {
    const offering = submitted.offering ??= page.offerFor(tab, submitted);
    const offer = await offering;
    if (page.heldLogin(tab.id) !== submitted) {
        return null;
    }

    if (submitted.offering !== offering) {
        return page.offerHeld(tab, submitted);
    }

    // What became of the sign-in while keypaste was locked or closed was not looked at.
    submitted.stayed ||= offer === QUIET || (Boolean(offer) && offer.state !== 'unlocked');
    submitted.quiet = offer === QUIET;
    if (submitted.quiet) {
        submitted.offering = undefined;
        return null;
    }

    if (!offer) {
        page.dropSubmitted(tab.id);
    } else if (offer.state !== 'unlocked') {
        // keypaste may be open the next time it is asked.
        submitted.offering = undefined;
    }
    return offer;
};

// Whether keypaste may save a login with no answer: a new one with a username the person gave, sent by them, that no page still asked for,
// with keypaste unlocked since and the setting on.
page.maySaveByItself = async function(submitted) {
    return !submitted.refused && submitted.offer === 'save' && submitted.kind !== 'change' && submitted.username !== '' && submitted.nameGiven
        && !submitted.stayed && !submitted.awaitsCode && !submitted.unsent && !submitted.asked
        && !keepass.isDatabaseClosed && keepass.features.includes(Feature.SAVES) && await page.savesByItself();
};

page.savesByItself = async function() {
    return (await browser.storage.local.get({ saveByItself: true })).saveByItself !== false;
};

page.setSavesByItself = async function(_tab, [ on ] = []) {
    await browser.storage.local.set({ saveByItself: on === true });
};

// The notice of a login the tab saved by itself, for the next page when the one that saved it was left at once, until it is dismissed.
page.savedNotice = function(tab) {
    const write = [ ...page.lastWrites.values() ].findLast(({ tabId }) => tabId === tab?.id);
    return write?.automatic && !write.dismissed && Date.now() - write.at < NOTICE_MS && page.isSameSite(tab.url, write.url)
        ? { saved: { uuid: write.uuid, username: write.username, site: write.site, vault: write.vault, written: write.written } } : null;
};

// The person had a save's notice before them, or dismissed it, in the page it was shown in or the popup.
const noteNotice = (what) => async function(_tab, [ uuid ] = []) {
    const write = page.lastWrites.get(uuid);
    if (write) {
        write[what] = true;
        browserAction.showDefault({ id: write.tabId });
    }
};
page.noteNoticeSeen = noteNotice('seen');
page.noteNoticeDismissed = noteNotice('dismissed');

// Whether a page of the tab is on another origin than the one the login was typed on, by the browser's word for tab and page.
page.hasMoved = (submitted, tab, sender) => [ tab?.url, sender?.url ].some(url => url !== undefined && originOf(url) !== originOf(submitted.url));

// The offer for a submitted login, as the bar is given it: never its password.
page.offerFor = async function(tab, submitted) {
    // With no more lookups for now, what was offered before still stands, and what the person asked to save is saved as new.
    const answer = await page.namesFor(tab, submitted) ?? submitted.names ?? (submitted.asked ? { state: 'unlocked' } : null);
    if (!answer) {
        return null;
    }

    // keypaste lists a draft login with the site's others, and Save, not Update, makes it the login.
    const draft = page.drafts.get(tab.id);
    const offer = draft?.origin === originOf(submitted.url) && submitted.kind === 'new'
        ? { offer: 'save', count: 0 }
        : saveOfferFor(submitted, answer);
    if (!offer || offer === QUIET) {
        return offer;
    }

    submitted.names = answer;
    submitted.offer = offer.offer;
    submitted.uuid = offer.uuid ?? '';
    return {
        id: submitted.id,
        until: submitted.at + SUBMITTED_LOGIN_MS,
        state: answer.state,
        ...(submitted.unsent ? { asks: 'finished' } : {}),
        ...(submitted.refused ? { refused: submitted.refused } : {}),
        ...(submitted.asked ? { length: submitted.password.length } : {}),
        site: answer.site || new URL(submitted.url).hostname,
        kind: submitted.kind,
        signs: submitted.signs,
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
// Whether each tab's site lacks a code, { pairing, lacksCode }, by tab and origin and kept the same way.
page.codeAnswers = new Map();

// The names of the site's logins: asked of keypaste while the tab may, and otherwise those it gave within the last minute.
page.namesFor = async function(tab, submitted) {
    const origin = originOf(submitted.url);
    if (!page.mayLookUp(tab.id, submitted.url)) {
        const kept = page.siteNames.get(tab.id);
        return kept?.origin === origin ? kept.answer : null;
    }

    const siteNames = page.siteNames;
    const answer = withRunning(await keepass.listLogins(tab, [ submitted.url, submitted.submitUrl ]));
    if (answer.state !== 'unlocked') {
        // No vault was looked in, so it does not count, and the person can try again as often as they need.
        page.lookups.get(`${tab.id} ${origin}`)?.pop();
    }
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

// Drops the names and code answers kept for every tab, and the unanswered offers made from the names, since what keypaste holds has changed.
page.forgetSiteAnswers = function() {
    page.siteNames = new Map();
    page.codeAnswers = new Map();
    for (const submitted of page.submittedLogins.values()) {
        submitted.offering = undefined;
    }
};

// Has keypaste write, forgetting the names it gave before and any it gave while it wrote. A username or password it refuses is not sent.
page.writeLogin = async function(tab, args) {
    const { login = '', password = '' } = args[3] ?? {};
    if (refusalToSave(login, password)) {
        return { state: 'refused' };
    }

    page.forgetSiteAnswers();
    const result = await keepass.writeLogin(tab, args);
    page.forgetSiteAnswers();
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

// Drops every tab's submitted login, and the names kept to offer it, as the browser is unpaired.
page.forgetSubmittedLogins = function() {
    [ ...page.submittedLogins.keys() ].forEach(page.dropSubmitted);
    page.typedNames.clear();
    page.forgetSiteAnswers();
};

// Drops what the extension holds for a closed tab: its submitted login, its sites' names and code answers, and its draft.
page.forgetTab = function(tabId) {
    [ ...page.codeAnswers.keys() ].filter(site => site.startsWith(`${tabId} `)).forEach(site => page.codeAnswers.delete(site));
    page.siteNames.delete(tabId);
    page.continuations.delete(tabId);
    page.filledEmails.delete(tabId);
    page.submittedLogins.delete(tabId);
    page.typedNames.delete(tabId);
    page.drafts.delete(tabId);
    page.newPasswords.delete(tabId);
};

// Drops a tab's submitted login and its site's names once the tab's page is on another site.
page.forgetOnOtherSite = function(tabId, url) {
    const submitted = page.submittedLogins.get(tabId);
    if (submitted && !page.isSameSite(url, submitted.url)) {
        page.dropSubmitted(tabId);
    }
    if (!page.isSameSite(url, page.filledEmails.get(tabId)?.url)) {
        page.filledEmails.delete(tabId);
    }
    if (!page.isSameSite(url, page.typedNames.get(tabId)?.url)) {
        page.typedNames.delete(tabId);
    }
    if (!page.isSameSite(url, page.siteNames.get(tabId)?.origin)) {
        page.siteNames.delete(tabId);
    }
};

// A sign-in typed for a login that a locked or closed keypaste may have: held with nothing said, in case keypaste is unlocked in time.
const QUIET = 'quiet';

// Which bar a submitted login gets from the names of the site's logins; a sign-in for a login keypaste has is left alone, unless the
// person pressed to save it, who is then asked.
const saveOfferFor = function(submitted, answer) {
    const isSignIn = submitted.kind === 'login' && !submitted.asked;
    if (answer.state !== 'unlocked') {
        if (![ 'locked', 'not-running', 'disconnected' ].includes(answer.state)) {
            return null;
        }
        if (isSignIn && submitted.offer !== 'save') {
            return QUIET;
        }
        return { offer: submitted.kind === 'change' ? 'choose' : 'save', count: 0 };
    }

    const entries = answer.entries ?? [];
    const has = (name) => entries.some(entry => entry.login.toLowerCase() === name.toLowerCase());
    // The login may have been saved under the email typed beside its username.
    const username = submitted.email && !has(submitted.username) && has(submitted.email) ? submitted.email : submitted.username;
    const isFilledFor = (entry) => Boolean(submitted.filledFor) && entry.uuid === submitted.filledFor;
    const sameUsername = (entry) => isFilledFor(entry) || Boolean(username) && entry.login.toLowerCase() === username.toLowerCase();
    if (isSignIn) {
        const isUnknown = submitted.username ? !entries.some(sameUsername) : submitted.mayBe.length > 0 && !entries.some(entry => isFilledFor(entry) || submitted.mayBe.includes(entry.login.toLowerCase()));
        if (entries.length === 0 || isUnknown) {
            return { offer: 'save', count: 0 };
        }
        if (!submitted.pressed) {
            return null;
        }
    } else if (entries.length === 0 || (submitted.kind !== 'change' && !entries.some(sameUsername))) {
        return { offer: 'save', count: 0 };
    }

    // keypaste updates by the bar's word only when one login matches the page at all, and the bar offers it only for that
    // login's username, named as keypaste holds it; otherwise keypaste's window asks which.
    return entries.length === 1 && sameUsername(entries[0])
        ? { offer: 'update', uuid: entries[0].uuid, username: entries[0].login, count: 1 }
        : { offer: 'choose', count: entries.length };
};

/**
 * The person's answer in the bar or the popup: save, update or choose write through keypaste, not-now drops the login, not-yet leaves it
 * to the popup, never adds the site to the never list. automatic is the page's word that it shows a clear sign of success, for a login
 * that needs no answer. A login keypaste did not write is held for the rest of its two minutes, so the person can try again; state ask
 * says that keypaste has its username, with the offer to put to the person instead.
 */
page.answerSaveOffer = async function(tab, args = [], sender) {
    const [ id, answer ] = args;
    const submitted = page.heldLogin(tab?.id);
    // A write may wait on an unlock, and the person may still say no meanwhile.
    if (!submitted || submitted.id !== id || (submitted.writing && ![ 'not-now', 'never' ].includes(answer))) {
        return { state: 'refused' };
    }

    if (answer === 'not-yet') {
        submitted.notYet = true;
        return { state: 'done', written: 'none' };
    }

    if (answer === 'never') {
        page.dropSubmitted(tab.id);
        await neverSites.add(submitted.url);
        return { state: 'done', written: 'none' };
    }

    const automatic = answer === 'automatic';
    const writes = automatic || [ 'save', 'update', 'choose' ].includes(answer);
    if (writes && page.hasMoved(submitted, tab, sender) && (![ 'save', 'automatic' ].includes(answer) || submitted.offer !== 'save')) {
        page.dropSubmitted(tab.id);
        return { state: 'refused' };
    }

    if (!writes || (answer === 'update' && submitted.offer !== 'update')) {
        page.dropSubmitted(tab.id);
        return { state: 'done', written: 'none' };
    }

    // Said before keypaste is unlocked for it.
    if (submitted.refused) {
        return { state: 'refused' };
    }

    const fields = { login: submitted.username, password: submitted.password, answer: answer };
    if (answer === 'update') {
        fields.uuid = submitted.uuid;
    }

    submitted.writing = (async () => {
        const stopped = automatic ? !await page.maySaveByItself(submitted) && { state: 'refused' } : await page.checkAnswer(tab, submitted, answer, sender);
        // A locked keypaste says what it can do only once it is unlocked.
        const email = submitted.email.trim();
        if (answer !== 'update' && keepass.features.includes(Feature.EMAIL) && isKeptEmail(email) && email.toLowerCase() !== submitted.username.toLowerCase()) {
            fields.email = email;
        }
        return stopped || withRunning(await page.writeLogin(tab, [ kpActions.SET_LOGIN, submitted.url, submitted.submitUrl, fields ]));
    })();
    const result = await submitted.writing;
    submitted.writing = undefined;
    if (result.state !== 'done') {
        if (!automatic && page.submittedLogins.get(tab.id) === submitted) {
            markWaiting(tab.id, submitted);
        }
        return result;
    }

    if (page.submittedLogins.get(tab.id) === submitted) {
        page.dropSubmitted(tab.id);
    }
    if ([ 'saved', 'updated' ].includes(result.written)) {
        page.noteWrite({ ...result, tabId: tab.id, url: submitted.url, site: new URL(submitted.url).hostname, username: submitted.username, automatic, at: Date.now() });
        page.drafts.delete(tab.id);
    }

    return result;
};

// Makes sure of an answer before it is written: opens or unlocks a closed keypaste first, since the person may say no while the unlock waits,
// and looks again at what keypaste holds. Gives what stops the write, with the offer to put to the person where it is no longer the one
// they answered, and nothing when it may be written.
page.checkAnswer = async function(tab, submitted, answer, sender) {
    const { uuid } = submitted;
    const wasClosed = keepass.isDatabaseClosed;
    const isLookedUp = submitted.names?.state === 'unlocked' && !wasClosed;
    if (!wasClosed && (answer !== 'save' || (isLookedUp && submitted.offer === 'save'))) {
        return undefined;
    }

    submitted.pressed = true;
    if (!isLookedUp) {
        const state = await page.unlockForTab({ id: tab.id });
        if (state !== 'unlocked') {
            return withRunning({ state });
        }
        page.forgetSiteAnswers();
        // Names from before the unlock must not decide a save. Only an unlock the press caused allows the look again, never the page.
        if (wasClosed) {
            page.lookups.delete(`${tab.id} ${originOf(submitted.url)}`);
        }
    }

    // Which login to update is chosen in keypaste's own window.
    if (answer === 'choose') {
        return page.heldLogin(tab.id) === submitted ? undefined : { state: 'refused' };
    }

    const offer = await page.offerHeld(tab, submitted);
    if (offer?.state !== 'unlocked') {
        return { state: offer?.state ?? 'refused' };
    }

    if (offer.offer === answer && (answer === 'save' || submitted.uuid === uuid)) {
        return undefined;
    }

    // From another address than it was typed on, the login may replace none, so there is nothing to ask.
    return page.hasMoved(submitted, tab, sender) ? { state: 'refused' } : { state: 'ask', offer };
};

// Keeps what keypaste wrote while Undo may take it back, and drops what it no longer may.
page.noteWrite = function({ state: _state, ...write }) {
    for (const [ uuid, { at } ] of page.lastWrites) {
        if (Date.now() - at > undoMs()) {
            page.lastWrites.delete(uuid);
        }
    }
    page.lastWrites.delete(write.uuid);
    page.lastWrites.set(write.uuid, write);
    if (write.automatic) {
        // The notice is seen within moments, or the page may have hidden it or been left.
        setTimeout(() => page.hasUnseenSave(write.tabId) && browserAction.showDefault({ id: write.tabId }), NOTICE_SEEN_MS);
    }
};

const isUnseen = (write) => write.automatic && !write.seen && Date.now() - write.at <= undoMs();
page.hasUnseenSave = (tabId) => [ ...page.lastWrites.values() ].some(write => write.tabId === tabId && isUnseen(write));

// A save or update keypaste may still undo or open, for a page of its site or the popup.
const writeFor = function(tab, uuid, sender) {
    const write = [ ...page.lastWrites.values() ].find(last => last.uuid === uuid);
    return write && Date.now() - write.at <= undoMs() && (isFromPopup(sender) || page.isSameSite(tab?.url, write.url)) ? write : undefined;
};

const urlOfTab = (tabId) => browser.tabs.get(tabId).then(found => found?.url).catch(() => undefined);

// Undo of a save or update.
page.undoLogin = async function(tab, [ uuid ] = [], sender) {
    const write = writeFor(tab, uuid, sender);
    if (!write) {
        return { state: 'refused' };
    }

    const result = await page.writeLogin(tab, [ kpActions.UNDO_LOGIN, write.url, '', { uuid: write.uuid } ]);
    if (result.state === 'done') {
        page.lastWrites.forEach((last, key) => last === write && page.lastWrites.delete(key));
        browserAction.showDefault({ id: write.tabId });
    }
    return result;
};

// Never offers to save on the page's site again, for the person who took back a save there.
page.neverSaveHere = async function(tab, _args, sender) {
    const url = pageUrlOf(tab, sender);
    if (url) {
        await neverSites.add(url);
    }
};

// What the popup shows: the login of the tab it opened over that waits to be saved, and the last one saved on that tab's site, or on any
// while the person has not seen its notice, with shown the one the popup already shows; never a password.
page.popupSaves = async function(_tab, [ tabId, shown ] = [], sender) {
    const url = isFromPopup(sender) ? await urlOfTab(tabId) : undefined;
    if (!url) {
        return {};
    }

    const tab = { id: tabId, url };
    const submitted = page.heldLogin(tabId);
    const offer = submitted?.waiting && page.isSameSite(url, submitted.url) ? await page.offerHeld(tab, submitted) : null;
    const waiting = offer && (offer.offer === 'save' || !page.hasMoved(submitted, tab)) ? { id: offer.id, username: offer.username, offer: offer.offer, ...(offer.refused ? { refused: offer.refused } : {}) } : null;
    const write = keepass.features.includes(Feature.SAVES)
        ? [ ...page.lastWrites.values() ].filter(last => Date.now() - last.at <= UNDO_MS)
            .findLast(last => page.isSameSite(url, last.url) || isUnseen(last) || last.uuid === shown) : undefined;
    const site = write && !page.isSameSite(url, write.url) ? write.site : '';
    return { waiting, saved: write && { uuid: write.uuid, username: write.username, site, written: write.written, at: write.at } };
};

// The popup's answer for the waiting login of the tab it opened over, whose page then takes its bar down.
page.answerFromPopup = async function(_tab, [ tabId, id, answer ] = [], sender) {
    const url = isFromPopup(sender) ? await urlOfTab(tabId) : undefined;
    if (!url || ![ 'save', 'update', 'choose', 'not-now' ].includes(answer)) {
        return { state: 'refused' };
    }

    const answering = page.answerSaveOffer({ id: tabId, url }, [ id, answer ]);
    const result = await (answer !== 'not-now' && keepass.isDatabaseClosed ? page.holdKeysDuring(tabId, answering) : answering);
    if ([ 'done', 'ask' ].includes(result.state)) {
        page.showOffer(tabId);
    }
    return result;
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

// The popup names the tab it opened over, since the background may have last seen another window's. A page opens a login of its own site,
// which keypaste checks, or one just saved there, and the popup one just saved.
page.openKeypaste = async function(tab, args = [], sender) {
    const [ what, vault, tabId ] = args;
    // Starting keypaste is asked for by the popup and the setup page alone, through a message of their own.
    if (![ 'open', 'unlock', 'login' ].includes(what)) {
        return { state: 'refused', reason: '' };
    }

    if (what === 'login') {
        const write = writeFor(tab, vault, sender);
        const url = write || isFromPopup(sender) ? write?.url : pageUrlOf(tab, sender);
        return url ? withReach(await keepass.openKeypaste(tab, [ what, '', { url, uuid: vault } ])) : { state: 'refused', reason: '' };
    }

    return withReach(await keepass.openKeypaste(isFromPopup(sender) && tabId ? { id: tabId } : tab, [ what, vault ]));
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
