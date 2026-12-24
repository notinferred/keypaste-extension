'use strict';

// A day other than today as its date, and a time today as Today and its hour and minute.
const formatTime = function(time, now = new Date()) {
    const date = new Date(time);
    if (date.toDateString() === now.toDateString()) {
        return tr('optionsToday', [ date.toLocaleTimeString(undefined, { timeStyle: 'short' }) ]);
    }

    return date.toLocaleDateString(undefined, { dateStyle: 'medium' });
};

const showPairing = async function() {
    const pairing = await browser.runtime.sendMessage({ action: 'get_pairing' });
    document.getElementById('paired').hidden = !pairing;
    document.getElementById('not-paired').hidden = Boolean(pairing);
    document.getElementById('connect-actions').hidden = Boolean(pairing);

    if (pairing) {
        document.getElementById('pairing-name').textContent = pairing.id;
        document.getElementById('paired-at').textContent = formatTime(pairing.created);
        document.getElementById('last-used').textContent = formatTime(pairing.lastUsed);
    }
};

// The sites where the person chose Never for this site in keypaste's bar, each with when and Remove, which offers saving there again.
const showNeverSites = async function() {
    const sites = await browser.runtime.sendMessage({ action: 'get_never_sites' }) ?? [];
    const list = document.getElementById('never-sites');
    list.replaceChildren();

    if (sites.length === 0) {
        const none = document.createElement('li');
        none.className = 'row';
        none.append(Object.assign(document.createElement('span'), { className: 'row-label', textContent: tr('optionsNeverNone') }));
        list.append(none);
        return;
    }

    for (const entry of sites) {
        const row = document.createElement('li');
        row.className = 'row';
        const remove = Object.assign(document.createElement('button'), { className: 'button', type: 'button', textContent: tr('optionsNeverRemove') });
        remove.setAttribute('aria-label', `${tr('optionsNeverRemove')} ${entry.site}`);
        remove.addEventListener('click', async () => {
            await browser.runtime.sendMessage({ action: 'remove_never_site', args: [ entry.site ] });
            await showNeverSites();
        });
        row.append(
            Object.assign(document.createElement('span'), { className: 'row-label', textContent: entry.site }),
            Object.assign(document.createElement('span'), { className: 'helper', textContent: tr('optionsNeverAdded', [ formatTime(entry.added) ]) }),
            remove);
        list.append(row);
    }
};

(async () => {
    document.getElementById('version').textContent = browser.runtime.getManifest().version;

    document.getElementById('connect-button').addEventListener('click', async () => {
        const { code } = await browser.runtime.sendMessage({ action: 'begin_pairing' });
        document.getElementById('pairing-code').textContent = code;
        document.getElementById('pairing-check').hidden = false;
        document.getElementById('connect-actions').hidden = true;
        document.getElementById('connect-result').hidden = true;

        const result = await browser.runtime.sendMessage({ action: 'associate', args: [ code ] });
        document.getElementById('pairing-check').hidden = true;
        document.getElementById('connect-result').hidden = result !== AssociatedAction.NOT_ASSOCIATED;
        await showPairing();
    });

    await showPairing();
    await showNeverSites();
})();
