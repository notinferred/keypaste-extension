'use strict';

const FILL_SHORTCUT = 'fill_username_password';

// What the person may choose for a field they right-clicked, whether or not keypaste drew an icon in it.
const contextMenuItems = [
    { title: tr('contextMenuFillLogin'), act: 'fill-login' },
    { title: tr('contextMenuFillCode'), act: 'fill-code' },
    { title: tr('contextMenuMakePassword'), act: 'make-password' },
    { title: tr('contextMenuSaveLogin'), act: 'save-login' },
];

// Runs a keyboard shortcut the person pressed in the current tab; named so the real-browser test, which cannot press a browser's
// own shortcut, runs it as the browser does.
const runShortcut = async function(command) {
    if (command !== FILL_SHORTCUT) {
        return;
    }

    const tab = await getCurrentTab();
    if (!tab?.id) {
        return;
    }

    // Every frame hears it, and only the one holding the focus acts, in its focused field or its first login field. With none
    // acting, the top document and then each frame, as the browser numbers them, reach for their first login field until one does.
    const frameIds = (await browser.webNavigation.getAllFrames({ tabId: tab.id }) ?? []).map(frame => frame.frameId).sort((a, b) => a - b);
    const send = (frameId, reaching) => browser.tabs.sendMessage(tab.id, { action: command, reaching }, { frameId }).catch(() => false);
    if ((await Promise.all(frameIds.map(frameId => send(frameId, false)))).some(Boolean)) {
        return;
    }

    for (const frameId of frameIds) {
        if (await send(frameId, true)) {
            return;
        }
    }
};

const initListeners = async function() {
    // Clear credentials on reload so a new retrieval can be made
    browser.webNavigation.onCommitted.addListener(async (details) => {
        if (details.transitionType === 'reload') {
            page.clearLogins(details.tabId);
        }

        if (details.frameId === 0) {
            page.countPage(details.tabId);
        }
    });

    browser.commands.onCommand.addListener(runShortcut);

    browser.contextMenus.onClicked.addListener(async (item, tab) => {
        if (!tab?.id) {
            return;
        }

        browser.tabs.sendMessage(tab.id, {
            action: 'act_from_menu',
            act: item.menuItemId
        }, {
            frameId: item.frameId
        }).catch((err) => {
            logError(err);
        });
    });
};

const initContextMenuItems = async function() {
    page.menuContexts = [ 'editable' ];
    if (page.isFirefox) {
        page.menuContexts.push('password');
    }

    // Create context menu items
    await browser.contextMenus.removeAll();
    for (const item of contextMenuItems) {
        try {
            await browser.contextMenus.create({
                title: item.title,
                contexts: page.menuContexts,
                id: item.act
            });
        } catch (e) {
            logError(e);
        }
    }
};

const initialized = (async () => {
    // On its own, so nothing that fails below leaves it undone.
    await neverSites.upgrade().catch(err => logError(`Never-save list not upgraded: ${err}`));
    try {
        await keepass.migrateKeyRing();
        await page.initBrowser();
        await browserAction.restoreInk();
        await tabs.initOpenedTabs();
        await tabs.initListeners();
        await initListeners();
        await initContextMenuItems();
    } catch (e) {
        logError(`init.js failed: ${e}`);
    }
})();

// Opens the setup page once, on the first install; an update of the extension or the browser opens nothing.
browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') {
        browser.tabs.create({ url: browser.runtime.getURL('welcome/welcome.html') }).catch(err => logError(`Setup page not opened: ${err}`));
    }
});

// Registered at once, since the browser delivers the message that starts this worker only to listeners added in its first turn.
// With no listener, Chrome applies a downloaded update only once the worker stops, which the open native port can put off for days.
browser.runtime.onUpdateAvailable?.addListener(() => keepass.reloadWhenIdle());

// Kept for the popup to say once; a browser also reports a reload of the same version as an update.
browser.runtime.onInstalled?.addListener(({ reason, previousVersion }) => {
    const { version } = browser.runtime.getManifest();
    if (reason === 'update' && previousVersion !== version) {
        browser.storage.local.set({ updatedTo: version });
    }
});

browser.runtime.onMessage.addListener(async (request, sender) => {
    await initialized;
    return kpxcEvent.onMessage(request, sender);
});

(async () => {
    await initialized;
    try {
        await keepass.reconnect(null, 5000); // 5 second timeout for the first connect
        await keepass.updateDatabase();
    } catch (e) {
        logError(`init.js failed: ${e}`);
    }
})();
