'use strict';

const REFRESH_MS = 2000;

const STEPS = [ 'open', 'allow', 'check' ];

// The steps done at the last look, or null before the first, whose steps are not news to announce.
let doneBefore = null;
let ready = false;
let timer;
// The timer of the press that is opening keypaste, and whether the last one opened nothing.
let opening;
let notOpened = false;

const isReached = (status) => status.keypasteAvailable && status.error !== tr('errorMessageTimeout');

const showOpening = function() {
    document.getElementById('open-state').textContent = tr(opening ? 'openingKeypaste' : notOpened ? 'loginListNotRunning' : 'popupNotRunning');
    document.getElementById('open-button').hidden = Boolean(opening);
    document.getElementById('open-button').textContent = tr(notOpened ? 'loginListTryAgain' : 'loginListOpenKeypaste');
};

// Offers to open a closed keypaste, which only a host that answers can do, and only a browser that holds no pairing asks for so.
const offerToOpen = function(status) {
    const isOffered = Boolean(isReached(status) && status.keypasteRunning === false && !status.paired);
    if (!isOffered) {
        clearTimeout(opening);
        opening = undefined;
        notOpened = false;
    }
    document.getElementById('open-detail').hidden = isOffered;
    document.getElementById('open-offer').hidden = !isOffered;
    showOpening();
};

/**
 * Which steps are done. The browser starts keypaste's relay only once keypaste allowed this browser, so any answer means allowed,
 * and without one nothing tells whether keypaste runs.
 */
const stepsDone = function(status) {
    const reached = isReached(status);
    return {
        open: Boolean(reached && status.keypasteRunning !== false),
        allow: Boolean(reached),
        // Only an open vault can say it no longer knows the pairing.
        check: Boolean(status.associated || status.paired && (!reached || status.databaseClosed)),
    };
};

const showSteps = function(status) {
    const done = stepsDone(status);
    const current = !done.allow ? [ 'open', 'allow' ] : STEPS.filter(step => !done[step]).slice(0, 1);
    for (const step of STEPS) {
        const item = document.getElementById(`step-${step}`);
        item.classList.toggle('done', done[step]);
        item.classList.toggle('current', current.includes(step));
        if (current.includes(step)) {
            item.setAttribute('aria-current', 'step');
        } else {
            item.removeAttribute('aria-current');
        }
    }

    offerToOpen(status);

    const lost = Boolean(status.paired);
    document.getElementById('pairing-lost').hidden = !lost;
    document.getElementById('pair-button').textContent = tr(lost ? 'popupReconnectButton' : 'popupConnectButton');

    ready = STEPS.every(step => done[step]);
    document.getElementById('title').textContent = tr(ready ? 'welcomeReady' : 'welcomeTitle');
    document.getElementById('intro').textContent = tr(ready ? 'welcomeReadyIntro' : 'welcomeIntro');

    const news = STEPS.filter(step => doneBefore && done[step] && !doneBefore[step])
        .map(step => [ 'h2', '.step-state' ].map(part => document.querySelector(`#step-${step} ${part}`).textContent).join(': '));
    if (news.length > 0) {
        announce([ ...news, ...(ready ? [ tr('welcomeReady') ] : []) ].join('. '));
    }
    doneBefore = done;
};

// Looks again until every step is done, and then only when the person comes back to the page.
const refresh = async function() {
    clearTimeout(timer);
    if (document.hidden || pairingUnderway) {
        return;
    }

    const status = await browser.runtime.sendMessage({ action: 'get_setup_status' }).catch((err) => {
        logError(`Could not get status: ${err}`);
    }) ?? { keypasteAvailable: false };
    if (pairingUnderway) {
        return;
    }

    showSteps(status);
    clearTimeout(timer);
    if (!ready) {
        timer = setTimeout(refresh, REFRESH_MS);
    }
};

document.getElementById('allow-detail').textContent = tr('welcomeAllowDetail', [ browserName() ]);

document.getElementById('open-button').addEventListener('click', async (e) => {
    if (!e.isTrusted || opening) {
        return;
    }

    const title = document.getElementById('open-title');
    const giveUp = () => {
        clearTimeout(press);
        if (opening === press) {
            opening = undefined;
            notOpened = true;
            showOpening();
            announce(tr('loginListNotRunning'));
            if (document.activeElement === title) {
                document.getElementById('open-button').focus();
            }
        }
    };
    const press = opening = setTimeout(giveUp, OPENING_MS);
    // The pressed button goes, so the keyboard stays on its step.
    title.focus();
    showOpening();
    announce(tr('openingKeypaste'));
    const started = await browser.runtime.sendMessage({ action: 'start_keypaste' }).catch(() => undefined);
    await refresh();
    if (started?.state !== 'done') {
        giveUp();
    }
});

document.getElementById('pair-button').addEventListener('click', async () => {
    const offer = document.getElementById('pair-offer');
    offer.hidden = true;
    // The pressed button goes, so the keyboard stays on its step.
    document.getElementById('check-title').focus();
    const paired = await pairBrowser();
    offer.hidden = false;
    if (!paired) {
        document.getElementById('pair-button').focus();
    }
    await refresh();
});

document.addEventListener('visibilitychange', refresh);
window.addEventListener('focus', refresh);
refresh();
