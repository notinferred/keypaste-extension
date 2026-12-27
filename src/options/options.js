'use strict';

// A day other than today as its date, and a time today as Today and its hour and minute.
const formatTime = function(time, now = new Date()) {
    const date = new Date(time);
    if (date.toDateString() === now.toDateString()) {
        return tr('optionsToday', [ date.toLocaleTimeString(undefined, { timeStyle: 'short' }) ]);
    }

    return date.toLocaleDateString(undefined, { dateStyle: 'medium' });
};

// The pairing on the page, and the one the open question is about.
let shownPairing = null;
let askedPairing = null;

const showPairing = async function() {
    const pairing = await browser.runtime.sendMessage({ action: 'get_pairing' });
    shownPairing = pairing;
    document.getElementById('paired').hidden = !pairing;
    document.getElementById('not-paired').hidden = Boolean(pairing);

    if (pairing) {
        // keypaste's own names, such as "Chrome on laptop", already say the browser.
        document.getElementById('pairing-browser').textContent = pairing.id.startsWith(browserName()) ? '' : browserName();
        document.getElementById('pairing-name').textContent = pairing.id;
        document.getElementById('paired-at').textContent = formatTime(pairing.created);
        document.getElementById('last-used').textContent = formatTime(pairing.lastUsed);
    }
};

const showPairedElsewhere = async function() {
    const wasPaired = Boolean(shownPairing);
    await showPairing();
    if (shownPairing && !wasPaired) {
        announce(tr('statePaired'));
    }
};

// The sites where the person chose Never save on this site that keypaste does not have, each with when and Remove, which offers saving there
// again. keypaste lists and removes the others itself, so this page says where once it keeps a list.
const showNeverSites = async function() {
    const { sites = [], inKeypaste = false } = await browser.runtime.sendMessage({ action: 'get_never_sites' }) ?? {};
    document.getElementById('never-here').hidden = inKeypaste && sites.length === 0;
    document.getElementById('never-waiting').hidden = !inKeypaste;
    document.getElementById('never-in-keypaste').hidden = !inKeypaste;
    const list = document.getElementById('never-sites');
    list.replaceChildren();

    if (sites.length === 0) {
        const none = document.createElement('li');
        none.className = 'row';
        none.textContent = tr('optionsNeverNone');
        list.append(none);
        return;
    }

    for (const entry of sites) {
        const row = document.createElement('li');
        row.className = 'row acts';
        const remove = Object.assign(document.createElement('button'), { className: 'button small', type: 'button', textContent: tr('optionsNeverRemove') });
        remove.setAttribute('aria-label', `${tr('optionsNeverRemove')} ${entry.site}`);
        remove.addEventListener('click', async () => {
            const removed = await browser.runtime.sendMessage({ action: 'remove_never_site', args: [ entry.site ] });
            await showNeverSites();
            // The pressed button went with its row.
            document.getElementById(document.getElementById('never-here').hidden ? 'never-open' : 'never-heading').focus();
            announce(tr(removed ? 'optionsNeverRemoved' : 'optionsNeverTaken', [ entry.site ]));
        });
        const act = Object.assign(document.createElement('span'), { className: 'act' });
        act.append(remove);
        row.append(
            createIcon('globe'),
            Object.assign(document.createElement('span'), { className: 'site', textContent: entry.site }),
            Object.assign(document.createElement('span'), { className: 'added', textContent: tr('optionsNeverAdded', [ formatTime(entry.added) ]) }),
            act);
        list.append(row);
    }
};

const openKeypaste = async function() {
    const problem = document.getElementById('never-problem');
    problem.textContent = '';
    const opened = await browser.runtime.sendMessage({ action: 'open_keypaste', args: [ 'open' ] }).catch(() => undefined);
    if (opened?.state !== 'done') {
        problem.textContent = notOpenedWords(opened);
    }
};

// Shows whether keypaste saves new logins by itself, and again as it is once the person changed it, which the browser may not have stored.
const showSavesByItself = async function() {
    document.getElementById('saves-by-itself').checked = await browser.runtime.sendMessage({ action: 'get_saves_by_itself' });
};

const pair = async function() {
    const offer = document.getElementById('pair-offer');
    offer.hidden = true;
    const paired = await pairBrowser();
    offer.hidden = false;
    await showPairing();
    if (paired) {
        document.getElementById('unpair-button').focus();
        announce(tr('statePaired'));
    } else {
        document.getElementById('connect-button').focus();
    }
};

// The question names the pairing shown as it was asked, and only that one is unpaired.
const askUnpair = function() {
    askedPairing = shownPairing;
    document.getElementById('unpair-title').textContent = tr('optionsUnpairTitle', [ askedPairing.id ]);
    document.getElementById('unpair-problem').hidden = true;
    document.getElementById('unpair-dialog').showModal();
};

const unpair = async function() {
    const { id, created } = askedPairing;
    let problem = '';
    try {
        if (!await browser.runtime.sendMessage({ action: 'unpair', args: [ { id, created } ] })) {
            problem = 'optionsUnpairChanged';
        }
    } catch (err) {
        logError(`Unpairing failed: ${err}`);
        problem = 'optionsUnpairFailed';
    }

    await showPairing();
    document.getElementById('unpair-problem').hidden = !problem;
    if (problem) {
        document.getElementById('unpair-problem-text').textContent = tr(problem);
        return;
    }

    await showNeverSites();
    document.getElementById('unpair-dialog').close();
    document.getElementById('connect-button').focus();
    announce(tr('stateNotPaired'));
};

(async () => {
    const name = browserName();
    document.getElementById('title').textContent = tr('optionsTitle', [ name ]);
    document.getElementById('version').textContent = browser.runtime.getManifest().version;
    document.getElementById('unpair-effect').textContent = tr('optionsUnpairEffect', [ name ]);

    document.getElementById('connect-button').addEventListener('click', pair);
    document.getElementById('unpair-button').addEventListener('click', askUnpair);
    document.getElementById('unpair-cancel').addEventListener('click', () => document.getElementById('unpair-dialog').close());
    document.getElementById('unpair-confirm').addEventListener('click', unpair);
    document.getElementById('never-open').addEventListener('click', openKeypaste);

    document.getElementById('saves-by-itself').addEventListener('change', async ({ target }) => {
        await browser.runtime.sendMessage({ action: 'set_saves_by_itself', args: [ target.checked ] }).catch(err => logError(`Setting not stored: ${err}`));
        await showSavesByItself();
    });

    // The pairing may have changed on the setup page or in the popup meanwhile, and keypaste may have taken sites.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !pairingUnderway) {
            showPairing();
            showNeverSites();
        }
    });

    // A pairing made in the popup or another window leaves this page in view, so the background's word of it has the page look again.
    browser.runtime.onMessage.addListener((message, sender) => {
        if (isFromBackground(sender) && message?.action === 'pairing_ended' && !pairingUnderway) {
            showPairedElsewhere();
        }
    });

    await showPairing();
    await showSavesByItself();
    await showNeverSites();
})();
