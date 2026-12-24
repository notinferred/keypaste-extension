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
    // The pairing under way, { code }, whose code is '' until the background gives it; keypaste may first ask the person to unlock.
    pairing: null,
    cancelling: false,
    filling: false,
    unlocking: false,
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
    closeSearch();
    $('#title').textContent = title;
    $('#count').textContent = '';
    $('#search-button').hidden = true;
    $('#new-login-button').hidden = true;
    $('#logins').hidden = true;
    $('#logins').replaceChildren();
    $('#locked-vaults').replaceChildren();
    $('#warning').hidden = true;
    $('#frame-note').hidden = true;
    $('#announcement').textContent = '';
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

const showPairing = () => showWaiting({ title: tr('popupPairTitle'), detail: tr('popupConfirmCode'), code: popup.pairing.code });

// Shows a status, with the problem of the pairing or unlock that led to it.
const showStatus = async function(status, problem = '') {
    const tryAgain = [ tr('popupReloadButton'), reconnect ];
    const pair = (detail, label) => show({ title: tr('popupPairTitle'), detail, problem,
        text: tr('loginListNotPaired'), action: [ label, connect ] });

    if (status.unlockWaiting) {
        showWaiting({ detail: tr('popupUnlockingDetail') });
    } else if (!status.keypasteAvailable || status.error === tr('errorMessageTimeout')) {
        show({ detail: tr('popupGettingStartedText'), text: tr('errorNotConnected'), action: tryAgain });
    } else if (status.keypasteRunning === false) {
        show({ detail: tr('popupLoginsOnceRunning'), text: tr('popupNotRunning'), action: tryAgain });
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
    $('#count').textContent = popup.logins.length;
    $('#search-button').hidden = popup.logins.length === 0;
    $('#new-login-button').hidden = false;
    $('#warning').hidden = !answer.warning;
    $('#warning-text').textContent = answer.warning;
    $('#frame-note').hidden = !status.iframeDetected;
    $('#locked-vaults').append(...answer.lockedVaults.map(createLockedVault));
    listLogins();
    if (popup.logins.length > 0) {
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
    if (Object.values(Feature).some(feature => !status.features?.includes(feature))) {
        showStrip({ text: tr('popupOutOfDate'), tone: 'warn', icon: 'alert-triangle', ready: true, action: [ tr('loginListOpenKeypaste'), () => openKeypaste('open') ] });
        return;
    }

    const vaults = vaultsOf(popup.logins);
    showStrip({ text: vaults.length === 1 ? vaults[0] : tr('popupUnlocked'), tone: 'ready', ready: true });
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

// The text with each match of the query marked.
const marked = function(text, query) {
    const lowered = text.toLowerCase();
    // A letter whose lower case is longer would shift every match after it.
    if (!query || lowered.length !== text.length) {
        return [ text ];
    }

    const parts = [];
    let from = 0;
    for (let at = lowered.indexOf(query); at >= 0; at = lowered.indexOf(query, from)) {
        const mark = document.createElement('mark');
        mark.textContent = text.slice(at, at + query.length);
        parts.push(text.slice(from, at), mark);
        from = at + query.length;
    }
    return [ ...parts, text.slice(from) ];
};

// The vaults the site's logins are in, which keypaste names only while several are open.
const vaultsOf = (logins) => [ ...new Set(logins.map(login => login.vault).filter(Boolean)) ];

// A login by its username, or its title where it has none, with the title added only to tell two of one username apart.
const createLogin = function(login, index, query) {
    const row = document.createElement('li');
    row.id = `login-${index}`;
    row.className = 'login';
    row.setAttribute('role', 'option');
    row.dataset.uuid = login.uuid;

    const name = login.login || login.name;
    const isShared = popup.logins.some(other => other !== login && (other.login || other.name) === name);
    const vault = vaultsOf(popup.logins).length > 1 ? login.vault : '';
    const names = [ [ 'login-name', name ], ...(login.login && isShared ? [ [ 'login-title', login.name ] ] : []) ].map(([ className, text ]) => {
        const shown = span(className, ...marked(text, query));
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

// Lists the site's logins whose title or username holds the words searched for.
const listLogins = function() {
    const words = $('#search').value.trim();
    const query = words.toLowerCase();
    const found = popup.logins.filter(login => [ login.name, login.login ].some(name => name.toLowerCase().includes(query)));
    $('#logins').replaceChildren(...found.map((login, i) => createLogin(login, i, query)));
    $('#logins').hidden = found.length === 0;
    $('#search').setAttribute('aria-expanded', String(found.length > 0));
    $('#problem').textContent = '';
    $('#detail').textContent = found.length > 0 ? '' : popup.logins.length === 0 ? tr('popupNoLogins') : tr('popupNoMatch', [ popup.site, words ]);
    $('#announcement').textContent = !query || found.length === 0 ? '' : found.length === 1 ? tr('popupFoundOne') : tr('popupFound', [ found.length ]);
    highlight($('#logins').firstElementChild);
};

const highlighted = () => $('.login[aria-selected="true"]');

const highlight = function(row) {
    if (row && row === highlighted()) {
        return;
    }

    for (const other of $('#logins').children) {
        other.setAttribute('aria-selected', String(other === row));
    }
    for (const holder of [ $('#logins'), $('#search') ]) {
        if (row) {
            holder.setAttribute('aria-activedescendant', row.id);
        } else {
            holder.removeAttribute('aria-activedescendant');
        }
    }
    row?.scrollIntoView({ block: 'nearest' });
};

const onListKey = function(e) {
    const row = highlighted();
    if (!e.isTrusted || e.isComposing || !row) {
        return;
    }

    const rows = $('#logins').children;
    const at = [ ...rows ].indexOf(row);
    const inSearch = e.currentTarget === $('#search');
    if (e.key === 'ArrowDown') {
        highlight(rows[(at + 1) % rows.length]);
    } else if (e.key === 'ArrowUp') {
        highlight(rows[(at - 1 + rows.length) % rows.length]);
    } else if (e.key === 'Home' && !inSearch) {
        highlight(rows[0]);
    } else if (e.key === 'End' && !inSearch) {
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

const openSearch = function() {
    $('#title-row').hidden = true;
    $('#search-row').hidden = false;
    $('#search').focus();
};

const closeSearch = function() {
    $('#search').value = '';
    $('#title-row').hidden = false;
    $('#search-row').hidden = true;
};

const leaveSearch = function() {
    closeSearch();
    listLogins();
    $('#logins').focus();
};

//--------------------------------------------------------------------------
// What the person presses
//--------------------------------------------------------------------------

const refreshStatus = async function(problem) {
    if (popup.cancelling) {
        return;
    }

    const turn = ++popup.turn;
    // While a request waits on an unlock, the status comes from the background alone, since keypaste answers nothing else until then.
    const known = await ask('get_status', [ true ]).catch(() => undefined);
    const status = known?.unlockWaiting ? known : await ask('get_status').catch((err) => logError('Could not get status: ' + err));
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
    const state = await ask('unlock_keypaste', [ popup.tab?.id ].filter(Boolean)).catch(() => undefined).finally(() => (popup.unlocking = false));
    // keypaste gives no reason: the person closed its unlock, or it still holds an earlier request, one cancelled here among them. Over a
    // page that is no website it was only asked to show its unlock.
    await refreshStatus(popup.site && [ 'locked', 'refused' ].includes(state) ? tr('popupNotUnlocked') : '');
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
        showPairing();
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
    if (await ask('open_keypaste', [ what, vault, popup.tab?.id ])) {
        window.close();
    } else {
        $('#problem').textContent = tr('loginListRefused');
    }
};

const openChangelog = async function() {
    await browser.tabs.create({ url: CHANGELOG });
    window.close();
};

// A website's content script reaches this page too: its sender has a tab, or the website's address where the page is in none. A browser
// may give the background's own messages no address.
const isFromBackground = ({ id, tab, url } = {}) => id === browser.runtime.id && !tab && (!url || url.startsWith(browser.runtime.getURL('')));

// The background says when a request starts or stops waiting on an unlock, and when logins may no longer be shown, as keypaste locks.
browser.runtime.onMessage.addListener((message, sender) => {
    if (!isFromBackground(sender)) {
        return;
    }

    if (message?.action === 'logins_cleared' && !popup.pairing) {
        startOver();
    } else if (message?.action === 'unlock_wait_changed' && (!popup.pairing || popup.pairing.code)) {
        if (popup.pairing && !message.waiting) {
            showPairing();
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
    }
});

(async () => {
    reportColorScheme();

    $('#search-button').addEventListener('click', openSearch);
    $('#close-search').addEventListener('click', leaveSearch);
    $('#new-login-button').addEventListener('click', () => openKeypaste('new-login', popup.logins[0]?.vault));
    $('#lock-button').addEventListener('click', async () => {
        const status = await ask('lock_database');
        await (status ? showStatus(status) : refreshStatus());
    });
    $('#options-button').addEventListener('click', () => browser.runtime.openOptionsPage().then(() => window.close()));

    $('#search').addEventListener('input', listLogins);
    $('#search').addEventListener('keydown', onListKey);
    $('#logins').addEventListener('keydown', onListKey);
    document.addEventListener('keydown', (e) => {
        const searching = !$('#search-row').hidden;
        if (e.key === '/' && !searching && !$('#search-button').hidden && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            openSearch();
        } else if (e.key === 'Escape' && searching && !e.isComposing) {
            e.preventDefault();
            leaveSearch();
        }
    });

    popup.tab = await getCurrentTab();
    followTab(popup.tab?.url);
    $('#title').textContent = popup.site || tr('popupTitle');
    await refreshStatus();
})();
