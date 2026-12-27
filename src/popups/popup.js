'use strict';

const $ = (selector) => document.querySelector(selector);
const ask = (action, args) => browser.runtime.sendMessage(args ? { action, args } : { action });

const CHANGELOG = 'https://github.com/notinferred/keypaste/blob/main/CHANGELOG.md';
// Cancel appears where Unlock was, so a double click there must not press it.
const CANCEL_DELAY_MS = 500;

const popup = {
    tab: undefined,
    // The tab's website, or '' for a page that is none, and its origin.
    site: '',
    origin: '',
    // The names of the site's logins, never a password.
    logins: [],
    // What the logins were listed for, as the background says it, which Fill sends back.
    listedFor: null,
    // The saved login the popup shows, which stays while it is open.
    savedShown: undefined,
    // The pairing under way, { code }, whose code is '' until the background gives it; keypaste may first ask the person to unlock.
    pairing: null,
    cancelling: false,
    filling: false,
    unlocking: false,
    // The press that is opening keypaste for a browser not paired yet, and whether the last one opened nothing.
    opening: null,
    notOpened: false,
    waitingSince: 0,
    // Counts what was shown and asked, so an answer that comes after something newer is dropped.
    turn: 0,
};

//--------------------------------------------------------------------------
// What the popup shows
//--------------------------------------------------------------------------

/**
 * Shows one state: its title, its body and its strip, with everything another state showed gone.
 * @param {object} state  { title, detail, problem, code, text, tone, icon, action: [ label, act ], ready }
 */
const show = function({ title = popup.site || tr('popupTitle'), detail = '', problem = '', code = '', ...strip }) {
    popup.turn++;
    popup.logins = [];
    popup.listedFor = null;
    $('#title').textContent = title;
    $('#count').textContent = '';
    $('#logins').hidden = true;
    $('#logins').replaceChildren();
    $('#locked-vaults').replaceChildren();
    $('#warning').hidden = true;
    $('#frame-note').hidden = true;
    $('#problem').textContent = problem;
    $('#detail').textContent = detail;
    $('#pairing-code').textContent = code;
    showStrip(strip);
};

const showStrip = function({ text, tone = '', icon, action, ready = false, dismiss = false }) {
    $('#strip').className = `strip ${tone}`;
    $('#strip-icon').replaceChildren(...(icon ? [ createIcon(icon) ] : []));
    $('#strip-text').textContent = text;
    $('#strip-action').hidden = !action;
    $('#strip-action').removeAttribute('aria-disabled');
    $('#strip-action').textContent = action?.[0] ?? '';
    $('#strip-action').onclick = action?.[1] ?? null;
    $('#dismiss-button').hidden = !dismiss;
    $('#lock-button').hidden = !ready;
    $('#options-button').hidden = !ready;
};

const showWaiting = function(state) {
    popup.waitingSince = Date.now();
    show({ ...state, text: tr('pairingWaiting'), tone: 'waiting-strip', action: [ tr('popupCancel'), cancelWaiting ] });
};

const showPairing = ({ code }) => showWaiting({ title: tr('popupPairTitle'), detail: tr('popupConfirmCode'), code });

// Shows keypaste closed, to a browser that holds no pairing.
const showClosed = function() {
    const { opening, notOpened } = popup;
    const text = tr(opening ? 'openingKeypaste' : 'popupNotRunning');
    // Said once, not again at each look.
    if (!opening || $('#strip-text').textContent !== text) {
        show({ detail: tr(notOpened ? 'loginListNotRunning' : 'popupLoginsOnceRunning'), text, action: opening ? undefined : [ tr(notOpened ? 'loginListTryAgain' : 'loginListOpenKeypaste'), startKeypaste ] });
    }
};

// Shows a status, with the problem of the pairing or unlock that led to it.
const showStatus = async function(status, problem = '') {
    const tryAgain = [ tr('popupReloadButton'), reconnect ];
    const pair = (detail, label) => show({ title: tr('popupPairTitle'), detail, problem,
        text: tr('loginListNotPaired'), action: [ label, connect ] });
    const isUnreached = !status.keypasteAvailable || status.error === tr('errorMessageTimeout');
    if (!isUnreached && status.keypasteRunning === false && status.paired === false) {
        showClosed();
        return;
    }

    popup.opening = null;
    popup.notOpened = false;
    if (status.unlockWaiting) {
        showWaiting({ detail: tr('popupUnlockingDetail') });
    } else if (status.pairing) {
        // Begun on another page, or before this popup was opened again.
        showPairing(status.pairing);
    } else if (isUnreached) {
        show({ detail: tr('popupGettingStartedText'), text: tr('errorNotConnected'), action: tryAgain });
    } else if (status.keypasteRunning === false) {
        // One keypaste could not open is opened by hand.
        show({ detail: tr('popupLoginsOnceRunning'), text: tr('popupNotRunning'), action: popup.askedToOpen ? tryAgain : [ tr('loginListOpenKeypaste'), unlock ] });
    } else if (status.databaseClosed && status.paired !== false) {
        show({ problem, detail: tr('popupLoginsOnceUnlocked'), text: tr('loginListKeypasteLocked'), icon: 'lock', action: [ tr('popupUnlock'), unlock ] });
    } else if (status.databaseClosed || !status.configured) {
        // Pairing a locked keypaste is still one step: Pair this browser… asks keypaste to unlock first.
        pair(tr('popupPairDetail'), tr('popupConnectButton'));
    } else if (status.encryptionKeyUnrecognized || !status.associated) {
        pair(tr('popupNeedReconfigure'), tr('popupReconnectButton'));
    } else if (status.error || status.refused) {
        show({ problem: status.error, detail: tr('popupErrorRetry'), text: tr('loginListRefused'), action: tryAgain });
    } else {
        await showLogins(status);
    }
};

const showLogins = async function(status) {
    show({ text: tr('popupCheckingStatus') });
    if (!popup.site) {
        $('#detail').textContent = tr('popupLoginsOnSites');
        await showReadyStrip(status);
        return;
    }

    const turn = popup.turn;
    const answer = await ask('popup_logins', [ popup.tab.id ]).catch(() => undefined);
    if (turn !== popup.turn) {
        return;
    }

    if (answer?.state !== 'unlocked') {
        // What stopped the list, shown as the status that says the same.
        await showStatus({ ...status, ...{
            locked: { databaseClosed: true },
            disconnected: { keypasteAvailable: false },
            unpaired: { associated: false },
        }[answer?.state] ?? { refused: true } });
        return;
    }

    popup.logins = answer.entries;
    popup.listedFor = answer.listedFor;
    $('#count').textContent = popup.logins.length || '';
    $('#detail').textContent = popup.logins.length > 0 ? '' : tr('noLoginYet');
    $('#warning').hidden = !answer.warning;
    $('#warning-text').textContent = answer.warning;
    $('#frame-note').hidden = !status.iframeDetected;
    $('#locked-vaults').append(...answer.lockedVaults.map(createLockedVault));
    if (popup.logins.length > 0) {
        $('#logins').replaceChildren(...popup.logins.map(createLogin));
        $('#logins').hidden = false;
        highlight($('#logins').firstElementChild);
        $('#logins').focus();
    }

    await showReadyStrip(status);
};

// The strip while keypaste is unlocked: an update of the extension once, then that keypaste is out of date, or nothing amiss.
const showReadyStrip = async function(status) {
    const turn = popup.turn;
    const { version } = browser.runtime.getManifest();
    const { updatedTo } = await browser.storage.local.get({ updatedTo: '' });
    if (turn !== popup.turn) {
        return;
    }

    if (updatedTo === version) {
        await browser.storage.local.remove('updatedTo');
        if (turn === popup.turn) {
            showStrip({ text: tr('popupUpdated', [ version ]), tone: 'ready', icon: 'check', dismiss: true, action: [ tr('popupWhatsNew'), openChangelog ] });
            $('#dismiss-button').onclick = () => showReadyStrip(status).then(() => $('#options-button').focus());
        }
        return;
    }

    // Every keypaste since these features came offers all of them once paired, so one missing means an older keypaste.
    if (Object.values(Feature).some(feature => !QUIET_FEATURES.includes(feature) && !status.features?.includes(feature))) {
        showStrip({ text: tr('popupOutOfDate'), tone: 'warn', icon: 'alert-triangle', ready: true, action: [ tr('loginListOpenKeypaste'), () => openKeypaste('open') ] });
        return;
    }

    const vaults = vaultsOf(popup.logins);
    showStrip({ text: vaults.length === 1 ? vaults[0] : tr('popupUnlocked'), tone: 'ready', ready: true });
};

//--------------------------------------------------------------------------
// Logins the site's page is saving
//--------------------------------------------------------------------------

const createSave = function(title, details, buttons) {
    const save = document.createElement('div');
    save.className = 'save';
    const lines = [ [ 'save-title', title ], ...details.filter(Boolean).map(text => [ 'save-detail', text ]) ].map(([ className, text ]) =>
        Object.assign(document.createElement('p'), { className, textContent: text }));
    const actions = Object.assign(document.createElement('div'), { className: 'actions' });
    actions.append(...buttons.map(([ label, act, primary ]) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', className: `button${primary ? ' primary' : ''}`, textContent: tr(label) });
        button.addEventListener('click', e => e.isTrusted && act());
        return button;
    }));
    save.append(...lines, actions);
    return save;
};

const agoOf = (at) => new Intl.RelativeTimeFormat(browser.i18n.getUILanguage(), { numeric: 'auto' }).format(-Math.floor((Date.now() - at) / 60000), 'minute');

// Shows the tab's login that waits to be saved and the site's last one saved, with what came of a press on them.
const showSaves = async function(problem = '') {
    const { site } = popup;
    const { waiting, saved } = (site ? await ask('popup_saves', [ popup.tab.id, popup.savedShown ]).catch(() => undefined) : undefined) ?? {};
    if (site !== popup.site) {
        return;
    }

    if (saved) {
        popup.savedShown = saved.uuid;
        ask('notice_seen', [ saved.uuid ]).catch(() => {});
    }

    const nameOf = ({ username }) => username || tr('credentialsNoUsername');
    const answer = (act) => async () => {
        const { state } = await ask('answer_from_popup', [ popup.tab.id, waiting.id, act ]).catch(() => undefined) ?? {};
        // Asked again, where keypaste has the username, by the buttons the login now shows.
        await showSaves([ 'done', 'ask' ].includes(state) ? '' : tr('popupSaveFailed'));
        await refreshStatus();
    };
    const undo = async () => {
        const { state } = await ask('undo_login', [ saved.uuid ]).catch(() => undefined) ?? {};
        await showSaves(state === 'done' ? '' : tr('barNotUndone'));
        await refreshStatus();
    };
    const edit = async () => {
        const opened = await ask('open_keypaste', [ 'login', saved.uuid ]).catch(() => undefined);
        if (opened?.state === 'done') {
            window.close();
        } else {
            await showSaves(notOpenedWords(opened, tr('barNotOpened')));
        }
    };

    const act = { save: 'barSave', update: 'barUpdate', choose: 'barChoose' }[waiting?.offer];
    $('#saves').replaceChildren(
        ...(waiting ? [ createSave(tr('popupNotSaved'), [ nameOf(waiting), waiting.refused ? tr(waiting.refused) : '' ],
            waiting.refused ? [ [ 'notificationDismiss', answer('not-now') ] ] : [ [ act, answer(waiting.offer), true ], [ 'popupDontSave', answer('not-now') ] ]) ] : []),
        ...(saved ? [ createSave(nameOf(saved), [ saved.site, tr(saved.written === 'updated' ? 'popupUpdatedAt' : 'popupSavedAt', [ agoOf(saved.at) ]) ],
            [ ...(saved.written === 'saved' ? [ [ 'barEdit', edit ] ] : []), [ 'barUndo', undo ] ]) ] : []));
    if (problem) {
        $('#saves').append(Object.assign(document.createElement('p'), { className: 'message danger', role: 'alert', textContent: problem }));
    }
};

//--------------------------------------------------------------------------
// The site's logins
//--------------------------------------------------------------------------

const span = (className, ...content) => {
    const element = document.createElement('span');
    element.className = className;
    element.append(...content);
    return element;
};

// The vaults the site's logins are in, which keypaste names only while several are open.
const vaultsOf = (logins) => [ ...new Set(logins.map(login => login.vault).filter(Boolean)) ];

// A login by its username, or its title where it has none, with the title added only to tell two of one username apart.
const createLogin = function(login, index) {
    const row = document.createElement('li');
    row.id = `login-${index}`;
    row.className = 'login';
    row.setAttribute('role', 'option');
    row.dataset.uuid = login.uuid;

    const name = login.login || login.name;
    const isShared = popup.logins.some(other => other !== login && beginAlike(other.login || other.name, name));
    const vault = vaultsOf(popup.logins).length > 1 ? login.vault : '';
    const names = [ [ 'login-name', name ], ...(login.login && isShared ? [ [ 'login-title', login.name ] ] : []) ].map(([ className, text ]) => {
        const shown = span(className, text);
        shown.title = text;
        return shown;
    });
    row.setAttribute('aria-label', [ name, login.login && login.name, vault ].filter(Boolean).join(', '));
    const hint = span('fill', tr('popupFill'), createIcon('return'));
    hint.setAttribute('aria-hidden', 'true');
    row.append(createIcon('user'), span('login-names', ...names), ...(vault ? [ span('login-vault', vault) ] : []), hint);

    row.addEventListener('pointermove', () => highlight(row));
    row.addEventListener('click', (e) => e.isTrusted && fill(row));
    return row;
};

const createLockedVault = function(vault) {
    const row = document.createElement('div');
    row.className = 'locked-vault';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = tr('loginListUnlock');
    button.setAttribute('aria-label', `${tr('loginListUnlock')} ${vault}`);
    button.addEventListener('click', () => openKeypaste('unlock', vault));
    row.append(createIcon('lock'), span('', tr('loginListVaultLocked', [ vault ])), button);
    return row;
};

const highlighted = () => $('.login[aria-selected="true"]');

const highlight = function(row) {
    if (row === highlighted()) {
        return;
    }

    for (const other of $('#logins').children) {
        other.setAttribute('aria-selected', String(other === row));
    }
    $('#logins').setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
};

const onListKey = function(e) {
    const row = highlighted();
    if (!e.isTrusted || e.isComposing || !row) {
        return;
    }

    const rows = $('#logins').children;
    const at = [ ...rows ].indexOf(row);
    if (e.key === 'ArrowDown') {
        highlight(rows[(at + 1) % rows.length]);
    } else if (e.key === 'ArrowUp') {
        highlight(rows[(at - 1 + rows.length) % rows.length]);
    } else if (e.key === 'Home') {
        highlight(rows[0]);
    } else if (e.key === 'End') {
        highlight(rows[rows.length - 1]);
    } else if (e.key === 'Enter') {
        // A key still held from opening the popup picks nothing.
        if (!e.repeat) {
            fill(row);
        }
    } else {
        return;
    }
    e.preventDefault();
};

// Has the page ask keypaste for the picked login and fill it, once it has looked for its login fields again and still is what was listed.
const fill = async function(row) {
    if (popup.filling) {
        return;
    }

    popup.filling = true;
    await fillPicked(row.dataset.uuid).finally(() => (popup.filling = false));
};

const fillPicked = async function(uuid) {
    const { turn, listedFor } = popup;
    const { id } = popup.tab;
    const frames = await browser.webNavigation.getAllFrames({ tabId: id }).catch(() => null) ?? [];
    const counts = await Promise.all(frames.map(({ frameId }) =>
        browser.tabs.sendMessage(id, { action: 'redetect_fields' }, { frameId }).catch(() => 0)));
    if (turn === popup.turn && !counts.some(count => count > 0)) {
        $('#problem').textContent = tr('popupNoFields');
        return;
    }

    const now = await ask('popup_listed_for', [ id ]).catch(() => null);
    // Something newer took the list's place meanwhile.
    if (turn !== popup.turn) {
        return;
    }

    // The tab moved, or its form now posts somewhere the list gave no warning of.
    if (now?.origin !== listedFor.origin || now.formOrigin !== listedFor.formOrigin) {
        await startOver();
        return;
    }

    browser.tabs.sendMessage(id, { action: 'fill_user_pass_with_specific_login', uuid, listedFor }).catch(() => {});
    window.close();
};

//--------------------------------------------------------------------------
// What the person presses
//--------------------------------------------------------------------------

const refreshStatus = async function(problem) {
    if (popup.cancelling) {
        return;
    }

    const turn = ++popup.turn;
    // While a request waits on an unlock or a pairing on the person, the status comes from the background alone, since keypaste answers nothing else until then.
    const known = await ask('get_status', [ true ]).catch(() => undefined);
    const status = known?.unlockWaiting || known?.pairing ? known : await ask('get_status').catch((err) => logError('Could not get status: ' + err));
    if (turn === popup.turn) {
        await showStatus(status ?? { keypasteAvailable: false }, problem);
    }
};

// Takes the logins off the screen at once, then shows what is so now.
const startOver = async function() {
    show({ text: tr('popupCheckingStatus') });
    await refreshStatus();
};

// Heads the popup with the tab's website, and says whether that is another than before.
const followTab = function(url) {
    const { origin, hostname } = /^https?:/.test(url ?? '') ? new URL(url) : { origin: '', hostname: '' };
    const moved = popup.origin !== origin;
    popup.origin = origin;
    popup.site = hostname;
    return moved;
};

const reconnect = async function() {
    await showStatus(await ask('reconnect') ?? { keypasteAvailable: false });
};

// The popup says it is waiting once the request waits; keypaste taking the focus closes it, which ends nothing.
const unlock = async function() {
    if (popup.unlocking) {
        return;
    }

    popup.unlocking = true;
    popup.askedToOpen = true;
    const state = await ask('unlock_keypaste', [ popup.tab?.id ].filter(Boolean)).catch(() => undefined).finally(() => (popup.unlocking = false));
    // keypaste gives no reason: the person closed its unlock, or it still holds an earlier request, one cancelled here among them. Over a
    // page that is no website it was only asked to show its unlock.
    await refreshStatus(popup.site && [ 'locked', 'refused' ].includes(state) ? tr('popupNotUnlocked') : '');
};

// Has keypaste started where this browser holds no pairing for a request to name, then looks until it runs.
const startKeypaste = async function(e) {
    if (!e.isTrusted || popup.opening) {
        return;
    }

    const opening = popup.opening = {};
    popup.notOpened = false;
    const giveUp = () => {
        if (popup.opening === opening) {
            popup.opening = null;
            popup.notOpened = true;
            showClosed();
            $('#strip-action').focus();
        }
    };
    showClosed();
    setTimeout(giveUp, OPENING_MS);
    const started = await ask('start_keypaste').catch(() => undefined);
    await refreshStatus();
    if (started?.state !== 'done') {
        giveUp();
    }
    while (popup.opening === opening) {
        await new Promise(resolve => setTimeout(resolve, OPENING_LOOK_MS));
        if (popup.opening === opening) {
            await refreshStatus();
        }
    }
};

// Shows the code keypaste shows too while it asks the person, then what pairing came to.
const connect = async function() {
    if (popup.pairing) {
        return;
    }

    const pairing = popup.pairing = { code: '' };
    // Kept focusable, so the keyboard stays on the button that becomes Cancel.
    $('#strip-action').setAttribute('aria-disabled', 'true');
    pairing.code = (await ask('begin_pairing').catch(() => undefined))?.code ?? '';
    let result = AssociatedAction.NOT_ASSOCIATED;
    if (pairing.code) {
        showPairing(pairing);
        result = await ask('associate', [ pairing.code ]).catch(() => AssociatedAction.NOT_ASSOCIATED);
    }
    if (popup.pairing !== pairing) {
        return;
    }

    popup.pairing = null;
    await showStatus(await ask('get_status') ?? { keypasteAvailable: false }, result === AssociatedAction.NOT_ASSOCIATED ? tr('pairingFailed') : '');
};

const cancelWaiting = async function() {
    if (Date.now() - popup.waitingSince < CANCEL_DELAY_MS) {
        return;
    }

    popup.pairing = null;
    popup.cancelling = true;
    show({ text: tr('popupCheckingStatus') });
    await ask('cancel_waiting').finally(() => (popup.cancelling = false));
    await refreshStatus();
};

const openKeypaste = async function(what, vault = '') {
    const opened = await ask('open_keypaste', [ what, vault, popup.tab?.id ]).catch(() => undefined);
    if (opened?.state === 'done') {
        window.close();
    } else {
        $('#problem').textContent = notOpenedWords(opened);
    }
};

const openChangelog = async function() {
    await browser.tabs.create({ url: CHANGELOG });
    window.close();
};

// The background says when a request starts or stops waiting on an unlock, when a pairing ends, and when logins may no longer be shown, as keypaste locks.
browser.runtime.onMessage.addListener((message, sender) => {
    if (!isFromBackground(sender)) {
        return;
    }

    if ([ 'logins_cleared', 'pairing_ended' ].includes(message?.action) && !popup.pairing) {
        startOver();
    } else if (message?.action === 'unlock_wait_changed' && (!popup.pairing || popup.pairing.code)) {
        if (popup.pairing && !message.waiting) {
            showPairing(popup.pairing);
        } else {
            refreshStatus();
        }
    }
});

browser.tabs.onUpdated.addListener((tabId, { url }) => {
    if (url && tabId === popup.tab?.id && followTab(url)) {
        // A pairing is for no site, so its code stays.
        if (!popup.pairing) {
            startOver();
        }
        showSaves();
    }
});

(async () => {
    reportColorScheme();

    $('#lock-button').addEventListener('click', async () => {
        const status = await ask('lock_database');
        await (status ? showStatus(status) : refreshStatus());
    });
    $('#options-button').addEventListener('click', () => browser.runtime.openOptionsPage().then(() => window.close()));

    $('#logins').addEventListener('keydown', onListKey);

    popup.tab = await getCurrentTab();
    followTab(popup.tab?.url);
    $('#title').textContent = popup.site || tr('popupTitle');
    await Promise.all([ refreshStatus(), showSaves() ]);
})();
