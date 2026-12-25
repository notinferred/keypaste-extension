'use strict';

const browserActionWrapper = browser.action || browser.browserAction;
const browserAction = {};

// Each state's badge on keypaste's symbol, by its name.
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

// Shows a state's icon on the tab, with a mark while a login there waits to be saved or was saved unseen, or how many logins the page's last list held.
browserAction.show = async function(tab, state) {
    const isWaiting = page.isWaiting(tab.id) || page.hasUnseenSave(tab.id);
    await Promise.all([
        browserActionWrapper.setIcon({ path: browserAction.iconPaths(state), tabId: tab.id }),
        browserAction.setBadgeText(tab.id, isWaiting ? '!' : tabs.getTabFromId(tab.id)?.loginCount || '', isWaiting ? '#E8C37A' : '#2A6AD8'),
    ]).catch(err => logError(`Cannot draw the toolbar of tab ${tab.id}, which may have closed: ${err}`));
};

browserAction.showDefault = async function(tab) {
    let state = 'normal';

    const response = await keepass.isConfigured().catch((err) => {
        logError('Cannot show the toolbar state: ' + err);
    });

    // This should not be possible. Database cannot be open without a hash.
    if (!keepass.isDatabaseClosed && !keepass.associated.hash) {
        return;
    }

    if (!response && !keepass.isKeypasteAvailable) {
        state = 'cross';
    } else if (!keepass.isAssociated() && !keepass.isDatabaseClosed) {
        state = 'bang';
    } else if (keepass.isKeypasteAvailable && keepass.isDatabaseClosed) {
        state = 'locked';
    }

    // Get the current tab if no tab given
    tab ??= await getCurrentTab();
    if (!tab) {
        return;
    }

    if (tabs.getTabFromId(tab.id)?.loginCount > 0) {
        state = 'normal';
    }

    await browserAction.show(tab, state);
};

browserAction.setBadgeText = async function(tabId, badgeText, color) {
    if (!tabId) {
        return;
    }

    await Promise.all([ browserActionWrapper.setBadgeBackgroundColor({ color, tabId: tabId }), browserActionWrapper.setBadgeText({ text: String(badgeText), tabId: tabId }) ]);
};

browserAction.iconPaths = function(state) {
    const name = browserAction.ink ? `toolbar-${browserAction.ink}${TOOLBAR_STATES[state] ?? ''}` : 'keypaste';
    return { 16: `/icons/${name}-16.png`, 32: `/icons/${name}-32.png` };
};
