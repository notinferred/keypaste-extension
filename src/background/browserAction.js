'use strict';

const browserActionWrapper = browser.action || browser.browserAction;
const browserAction = {};

// Each state's badge on keypaste's symbol, by what page.popupData calls it.
const TOOLBAR_STATES = { normal: '', locked: '-locked', cross: '-disconnected', bang: '-unpaired' };

// The symbol stands on the toolbar itself, whose colour no browser tells an extension: a page's report of the browser's light or dark
// scheme picks its ink. Until the first one, the manifest's icon shows it on its own tile.
browserAction.ink = '';

browserAction.useScheme = async function(_tab, [ dark ] = []) {
    const ink = dark ? 'light' : 'dark';
    if (browserAction.ink !== ink) {
        browserAction.ink = ink;
        await browser.storage.local.set({ toolbarInk: ink });
        await browserAction.showDefault();
    }
};

browserAction.restoreInk = async function() {
    const { toolbarInk } = await browser.storage.local.get({ toolbarInk: '' });
    browserAction.ink ||= toolbarInk;
};

browserAction.show = async function(tab, popupData) {
    popupData ??= page.popupData;
    page.popupData = popupData;

    browserActionWrapper.setIcon({
        path: browserAction.iconPaths(popupData.iconType),
        tabId: tab.id
    });

    if (popupData.popup && tab?.id) {
        browserActionWrapper.setPopup({
            popup: `popups/${popupData.popup}.html`,
            tabId: tab.id
        });

        let badgeText = '';
        const currentTab = tabs.getTabFromId(tab.id);
        if (popupData.popup === 'popup_login') {
            badgeText = currentTab?.loginList.length;
        }

        browserAction.setBadgeText(tab?.id, badgeText);
    }
};

browserAction.showDefault = async function(tab) {
    const popupData = {
        iconType: 'normal',
        popup: 'popup'
    };

    const response = await keepass.isConfigured().catch((err) => {
        logError('Cannot show default popup: ' + err);
    });

    // This should not be possible. Database cannot be open without a hash.
    if (!keepass.isDatabaseClosed && !keepass.associated.hash) {
        return;
    }

    if (!response && !keepass.isKeypasteAvailable) {
        popupData.iconType = 'cross';
    } else if (!keepass.isAssociated() && !keepass.isDatabaseClosed) {
        popupData.iconType = 'bang';
    } else if (keepass.isKeypasteAvailable && keepass.isDatabaseClosed) {
        popupData.iconType = 'locked';
    }

    // Get the current tab if no tab given
    tab ??= await getCurrentTab();
    if (!tab) {
        return;
    }

    const currentTab = tabs.getTabFromId(tab?.id);
    if (currentTab?.loginList.length > 0) {
        popupData.iconType = 'normal';
        popupData.popup = 'popup_login';
        browserAction.setBadgeText(tab?.id, currentTab?.loginList.length);
    }

    await browserAction.show(tab, popupData);
};

browserAction.setBadgeText = function(tabId, badgeText) {
    if (!tabId) {
        return;
    }

    browserActionWrapper.setBadgeBackgroundColor({ color: '#2A6AD8' });
    browserActionWrapper.setBadgeText({ text: String(badgeText), tabId: tabId });
};

browserAction.iconPaths = function(state) {
    const name = browserAction.ink ? `toolbar-${browserAction.ink}${TOOLBAR_STATES[state] ?? ''}` : 'keypaste';
    return { 16: `/icons/${name}-16.png`, 32: `/icons/${name}-32.png` };
};
