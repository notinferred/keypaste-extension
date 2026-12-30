'use strict';

// What the setup and settings pages share.

const BROWSER_BRANDS = [ [ 'Microsoft Edge', 'Edge' ], [ 'Brave', 'Brave' ], [ 'Opera', 'Opera' ], [ 'Google Chrome', 'Chrome' ], [ 'Chromium', 'Chromium' ] ];

// The browser's name, or "this browser" when it doesn't say one the person would know.
const browserName = function() {
    if (isFirefox()) {
        return 'Firefox';
    }

    const brands = (navigator.userAgentData?.brands ?? []).map(({ brand }) => brand);
    return BROWSER_BRANDS.find(([ brand ]) => brands.includes(brand))?.[1] ?? tr('thisBrowser');
};

// Says a change aloud in a screen reader, through the page's status line, which only it reads.
const announce = function(text) {
    document.getElementById('announcement').textContent = text;
};

// Whether this page's own pairing waits on keypaste.
let pairingUnderway = false;

const showUnlockFirst = function(waiting) {
    document.getElementById('unlock-first').hidden = !waiting;
    document.getElementById('code-check').hidden = waiting;
};

// Shows the code keypaste shows too while keypaste asks the person, and answers whether it paired.
const pairBrowser = async function() {
    const check = document.getElementById('pairing-check');
    const failed = document.getElementById('pairing-failed');
    const code = document.getElementById('pairing-code');
    pairingUnderway = true;
    failed.hidden = true;
    let paired = false;
    try {
        const begun = await browser.runtime.sendMessage({ action: 'begin_pairing' });
        // A newer press, here or on another page, leaves this one without a code.
        if (begun?.code) {
            code.textContent = begun.code;
            showUnlockFirst(false);
            check.hidden = false;
            // Digits apart are read one by one, as they are compared.
            announce(`${tr('popupConfirmCode')} ${[ ...begun.code.replace(' ', '') ].join(' ')}`);
            paired = await browser.runtime.sendMessage({ action: 'associate', args: [ begun.code ] }) !== AssociatedAction.NOT_ASSOCIATED;
        }
    } catch (err) {
        logError(`Pairing failed: ${err}`);
    } finally {
        pairingUnderway = false;
        check.hidden = true;
        code.textContent = '';
        failed.hidden = paired;
    }
    return paired;
};

// Pairing a locked keypaste asks for its unlock first, and shows the code there only then.
browser.runtime.onMessage.addListener((message, sender) => {
    if (isFromBackground(sender) && message?.action === 'unlock_wait_changed' && pairingUnderway) {
        showUnlockFirst(message.waiting);
        if (message.waiting) {
            announce(tr('popupUnlockingDetail'));
        }
    }
});

// Beside the name the symbol is the logo, which keeps its clear space.
const logo = createSymbol();
logo.setAttribute('viewBox', '0 0 64 64');
document.querySelector('.brand').prepend(logo);
