'use strict';

/**
 * The sites where the person chose Never save on this site. keypaste keeps one list for every browser paired on the computer. The extension
 * keeps a choice of its own only until keypaste has it (neverSave: site, added and url, the scheme and host it was made on), and a copy of
 * keypaste's list (keypasteNeverSave: fingerprint and sites), which holds while keypaste is locked too.
 */
const neverSites = {};
// What keypaste's last check named its list by; undefined while it named none, as when it can't read its list or is older.
neverSites.fingerprint = undefined;
// The choices keypaste refused, and '' for a reading, none asked again until its list changed or it was locked or connected anew.
neverSites.refused = new Set();
// Each exchange and removal, one after another, so none is removed while it is on its way to keypaste.
neverSites.queue = Promise.resolve();

const FINGERPRINT = /^[0-9a-f]{16}$/;

const readNeverSites = () => browser.storage.local.get({ neverSave: [], keypasteNeverSave: null });

// One change at a time, since each writes back what it read. Undefined leaves the store as it is.
const changeNeverSites = (change) => navigator.locks.request('neverSites', async () => {
    const changed = change(await readNeverSites());
    if (changed) {
        await browser.storage.local.set(changed);
    }
});

const inTurn = function(act) {
    const turn = neverSites.queue.then(act);
    neverSites.queue = turn.catch(err => logError(`Never-save list: ${err}`));
    return turn;
};

const withoutDot = (host) => host.replace(/\.$/, '');

// An older entry names its site alone, some a full host, which this moves to its registrable domain.
neverSites.upgrade = () => changeNeverSites(({ neverSave }) => {
    if (neverSave.every(entry => entry.url)) {
        return undefined;
    }

    const upgraded = [];
    for (const entry of neverSave) {
        const site = registrableDomain(entry.site);
        if (!upgraded.some(kept => kept.site === site)) {
            upgraded.push({ ...entry, site, url: entry.url ?? `https://${entry.site}` });
        }
    }
    return { neverSave: upgraded };
});

// Whether keypaste offers nothing to save on a page. keypaste works out its sites by the full list of public suffixes, which the extension
// has not, so the page's host is compared with each as it is.
neverSites.has = async function(url) {
    const host = withoutDot(hostOf(url));
    const { neverSave, keypasteNeverSave } = await readNeverSites();
    return neverSave.some(({ site }) => site === registrableDomain(host))
        || (keypasteNeverSave?.sites ?? []).some(site => host === site || (site.includes('.') && host.endsWith(`.${site}`)));
};

// Keeps the person's choice at once, whatever keypaste's state, and has keypaste add it when it can.
neverSites.add = async function(url) {
    const { protocol, hostname } = new URL(url);
    const host = withoutDot(hostname);
    await changeNeverSites(({ neverSave }) => ({
        neverSave: [ ...neverSave.filter(entry => hostOf(entry.url) !== host), { site: registrableDomain(host), added: Date.now(), url: `${protocol}//${host}` } ],
    }));
    inTurn(exchange).catch(() => {});
};

// For the settings page: the sites keypaste does not have yet, and whether keypaste keeps a list, where the others are.
neverSites.list = async function() {
    const { neverSave, keypasteNeverSave } = await readNeverSites();
    // Two hosts keypaste may know as two sites can look like one here.
    const sites = neverSave.filter(({ site }, i) => neverSave.findIndex(entry => entry.site === site) === i);
    return { sites: sites.map(({ site, added }) => ({ site, added })), inKeypaste: Boolean(keypasteNeverSave) };
};

// Takes a site off those keypaste does not have yet; false when it is not one of them, as once keypaste took it.
neverSites.remove = function(_tab, [ site ] = []) {
    return inTurn(async () => {
        let removed = false;
        await changeNeverSites(({ neverSave }) => {
            const kept = neverSave.filter(entry => entry.site !== site);
            removed = kept.length < neverSave.length;
            return removed ? { neverSave: kept } : undefined;
        });
        return removed;
    });
};

// Follows what a check of the pairing named keypaste's list by.
neverSites.follow = function(fingerprint) {
    const named = keepass.features.includes(Feature.NEVER_SITES) && FINGERPRINT.test(fingerprint) ? fingerprint : undefined;
    if (named !== neverSites.fingerprint) {
        neverSites.refused.clear();
    }
    neverSites.fingerprint = named;
    inTurn(exchange).catch(() => {});
};

// keypaste locked, unlocked or was connected anew, so what it refused may be asked again once a check names its list.
neverSites.forgetSession = function() {
    neverSites.fingerprint = undefined;
};

// Whether keypaste can be asked, still under this pairing.
const isListAsked = (pairing) => Boolean(neverSites.fingerprint && pairing) && keepass.getCryptoKey()[0] === pairing && keepass.isAssociated() && !keepass.isDatabaseClosed;

// Asks keypaste for its list, first adding a choice when given one, which leaves the extension only once keypaste says it has it. False when
// keypaste is out of reach or locked, so there is nothing more to ask it now.
const askForList = async function(pairing, choice) {
    const added = choice ? { url: choice.url, added: String(choice.added) } : {};
    const { message, errorCode } = await keepass.ask(kpActions.NEVER_SITES, null, { action: kpActions.NEVER_SITES, ...added }, false, LIST_TIMEOUT_MS);
    if (!message && refusalOf(errorCode) !== 'refused') {
        return false;
    }

    if (!FINGERPRINT.test(message?.neverSites) || !Array.isArray(message.sites)) {
        neverSites.refused.add(choice?.url ?? '');
        return true;
    }

    const held = { fingerprint: message.neverSites, sites: message.sites.filter(site => typeof site === 'string' && site) };
    await changeNeverSites(({ neverSave }) => keepass.getCryptoKey()[0] === pairing
        ? { keypasteNeverSave: held, neverSave: neverSave.filter(({ url, added }) => url !== choice?.url || added !== choice?.added) } : undefined);
    if (neverSites.fingerprint) {
        neverSites.fingerprint = held.fingerprint;
    }
    return true;
};

// Hands keypaste each choice waiting as it starts, once, then reads its list when that is not the one held. A later choice has an exchange of its own.
const exchange = async function() {
    const [ pairing ] = keepass.getCryptoKey();
    // An entry the browser could not upgrade has no address to send, and stays here.
    const waiting = (await readNeverSites()).neverSave.filter(({ url }) => url && !neverSites.refused.has(url));
    for (const choice of waiting) {
        if (!isListAsked(pairing) || !await askForList(pairing, choice)) {
            return;
        }
    }

    const { keypasteNeverSave } = await readNeverSites();
    if (isListAsked(pairing) && keypasteNeverSave?.fingerprint !== neverSites.fingerprint && !neverSites.refused.has('')) {
        await askForList(pairing);
    }
};
