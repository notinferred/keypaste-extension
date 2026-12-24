'use strict';

const $ = function(elem) {
    return document.querySelector(elem);
};

async function initSettings() {
    reportColorScheme();
    $('#settings #options-button').addEventListener('click', () => {
        browser.runtime.openOptionsPage().then(close());
    });
}

// Unlock asks for the tab this popup opened over, whichever window the background last saw active.
async function unlockKeypaste() {
    const tab = await getCurrentTab();
    return browser.runtime.sendMessage({ action: 'unlock_keypaste', args: tab ? [ tab.id ] : [] });
}

async function getLoginData() {
    const tab = await getCurrentTab();
    if (!tab) {
        return [];
    }

    const logins = await browser.runtime.sendMessage({
        action: 'get_login_list'
    });

    return logins;
}

(async () => {
    if (document.readyState === 'complete' || (document.readyState !== 'loading' && !document.documentElement.doScroll)) {
        await initSettings();
    } else {
        document.addEventListener('DOMContentLoaded', initSettings);
    }
})();
