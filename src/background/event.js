'use strict';

const kpxcEvent = {};

kpxcEvent.onMessage = async function(request, sender) {
    if (request.action in kpxcEvent.messageHandlers) {
        if (!Object.hasOwn(sender, 'tab') || sender?.tab?.id < 1) {
            sender.tab = {};
            sender.tab.id = tabs.currentTabId;
        }

        return await kpxcEvent.messageHandlers[request.action](sender.tab, request.args, sender);
    }
};

kpxcEvent.showStatus = async function(tab, configured, internalPoll, forceShowDefault = false) {
    if (!internalPoll || forceShowDefault) {
        browserAction.showDefault(tab);
    }

    const currentTab = tabs.getTabFromId(tab.id);
    const errorMessage = currentTab?.errorMessage ?? undefined;
    const iframeDetected = currentTab?.iframeDetected ?? false;

    return {
        associated: keepass.isAssociated(),
        configured: configured,
        databaseClosed: keepass.isDatabaseClosed,
        encryptionKeyUnrecognized: keepass.isEncryptionKeyUnrecognized,
        error: errorMessage,
        iframeDetected: iframeDetected,
        features: keepass.features,
        keypasteAvailable: keepass.isKeypasteAvailable,
        keypasteRunning: keepass.isKeypasteRunning,
        paired: Object.keys(keepass.keyRing ?? {}).length > 0,
        unlockWaiting: keepass.unlockWaits > 0
    };
};

// The status, with the code of a pairing keypaste asks about for the extension's own pages alone.
kpxcEvent.onGetStatus = async function(tab, args = [], sender) {
    const status = await kpxcEvent.lookUpStatus(tab, args);
    return keepass.pairing?.started && isOwnPage(sender) ? { ...status, pairing: { code: keepass.pairing.code } } : status;
};

kpxcEvent.lookUpStatus = async function(tab, args) {
    // When internalPoll is true the event is triggered from content script in intervals -> don't poll keypaste
    try {
        const [ internalPoll = false, forceShowDefault ] = args;
        // keypaste answers one request at a time, so a check sent while a request waits on an unlock, or a pairing on the person, would wait behind it.
        if (!internalPoll && keepass.unlockWaits === 0 && !keepass.pairing?.started) {
            const response = await keepass.testAssociation(tab, [ true ]);
            if (!response) {
                return kpxcEvent.showStatus(tab, false);
            }
        }

        const configured = await keepass.isConfigured();
        return kpxcEvent.showStatus(tab, configured, internalPoll, forceShowDefault);
    } catch (err) {
        logError('No status shown: ' + err);
        return Promise.reject();
    }
};

kpxcEvent.onReconnect = async function(tab) {
    const configured = await keepass.reconnect(tab);
    keepass.updateToolbar();
    if (configured) {
        browser.tabs.sendMessage(tab?.id, {
            action: 'redetect_fields'
        }).catch((err) => {
            logError(err);
            return;
        });
    }

    return kpxcEvent.showStatus(tab, configured);
};

kpxcEvent.lockDatabase = async function(tab) {
    try {
        await keepass.lockDatabase(tab);
        return kpxcEvent.showStatus(tab, false);
    } catch (err) {
        logError('kpxcEvent.lockDatabase error: ' + err);
        return false;
    }
};

kpxcEvent.onGetTabInformation = async function(tab) {
    const id = tab?.id || tabs.currentTabId;
    return tabs.getTabFromId(id);
};

// The page's list opened with this many logins, which the toolbar shows.
kpxcEvent.onLoginCount = async function(tab, [ count ] = []) {
    if (tab?.id) {
        tabs.updateTabValues(tab.id, { loginCount: count });
        await browserAction.show(tab, 'normal');
    }
};

kpxcEvent.onIframeDetected = async function(tab, detected) {
    tabs.updateTabValues(tab?.id, { iframeDetected: detected });
};

kpxcEvent.passwordGetFilled = async function() {
    return page.passwordFilled;
};

kpxcEvent.passwordSetFilled = async function(tab, state) {
    page.passwordFilled = state;
};

// The setup page's status, which reaches again for a keypaste that only now allowed this browser, or whose host exited.
kpxcEvent.onGetSetupStatus = async function(tab) {
    // A second connection opened beside one still being replaced would cut its key exchange short.
    await keepass.endingWaits;
    if (!keepass.isConnected) {
        await keepass.reconnect(tab);
    }

    return kpxcEvent.onGetStatus(tab);
};

// The pairing the extension holds, without its key, which no page needs.
kpxcEvent.onGetPairing = async function() {
    const pairing = Object.values(keepass.keyRing)[0];
    return pairing ? { id: pairing.id, created: pairing.created, lastUsed: pairing.lastUsed } : null;
};

kpxcEvent.onUnpair = async function(tab, [ asked ] = []) {
    return keepass.unpair(tab, asked);
};

// Answers the extension's own pages alone, by the browser's word for the sender; a website's content script gets nothing.
const forOwnPages = (handler) => async function(tab, args, sender) {
    return isOwnPage(sender) ? handler(tab, args, sender) : undefined;
};

// The pages whose button may start keypaste before this browser is paired.
const STARTS_KEYPASTE = [ 'popups/popup.html', 'welcome/welcome.html' ];

// Any other sender gets nothing back, whatever keypaste's state, so a website learns nothing of it.
kpxcEvent.onStartKeypaste = async function(_tab, _args, sender) {
    return STARTS_KEYPASTE.some(path => sender?.url === browser.runtime.getURL(path)) ? keepass.startKeypaste() : undefined;
};

kpxcEvent.pageClearLogins = async function(tab, alreadyCalled) {
    if (!alreadyCalled && tab?.id) {
        page.clearLogins(tab.id);
    }
};

kpxcEvent.getIsKeypasteAvailable = async function() {
    return keepass.isKeypasteAvailable;
};

// Bounce message back to all frames
kpxcEvent.sendBackToTabs = async function(tab, args = []) {
    if (tab?.id) {
        await browser.tabs.sendMessage(tab.id, { action: 'frame_message', args: args });
    }
};

// All methods named in this object have to be declared BEFORE this!
kpxcEvent.messageHandlers = {
    'associate': keepass.associate,
    'begin_pairing': keepass.beginPairing,
    'cancel_waiting': page.cancelWaiting,
    'check_database_hash': keepass.checkDatabaseHash,
    'frame_message': kpxcEvent.sendBackToTabs,
    'get_pairing': forOwnPages(kpxcEvent.onGetPairing),
    'color_scheme': browserAction.useScheme,
    'get_setup_status': forOwnPages(kpxcEvent.onGetSetupStatus),
    'get_status': kpxcEvent.onGetStatus,
    'get_tab_information': kpxcEvent.onGetTabInformation,
    'iframe_detected': kpxcEvent.onIframeDetected,
    'is_connected': kpxcEvent.getIsKeypasteAvailable,
    'is_iframe_allowed': page.isIframeAllowed,
    'list_logins': page.listLogins,
    'lacks_code': page.lacksCode,
    'unlock_keypaste': page.unlockForTab,
    'fill_login': page.fillLogin,
    'fill_totp': page.fillTotp,
    'generate_password': page.generatePassword,
    'use_generated': page.useGenerated,
    'new_password_given': page.newPasswordGiven,
    'new_password_was_given': page.newPasswordWasGiven,
    'keep_draft': page.keepDraft,
    'discard_draft': page.discardDraft,
    'remember_submitted_login': page.rememberSubmittedLogin,
    'remember_username': page.rememberUsername,
    'take_save_offer': page.takeSaveOffer,
    'answer_save_offer': page.answerSaveOffer,
    'answer_from_popup': page.answerFromPopup,
    'login_stayed': page.noteStayed,
    'code_awaited': page.noteCode,
    'never_save_here': page.neverSaveHere,
    'notice_dismissed': page.noteNoticeDismissed,
    'notice_seen': page.noteNoticeSeen,
    'popup_saves': page.popupSaves,
    'undo_login': page.undoLogin,
    'unpair': forOwnPages(kpxcEvent.onUnpair),
    'get_never_sites': forOwnPages(neverSites.list),
    'remove_never_site': forOwnPages(neverSites.remove),
    'get_saves_by_itself': forOwnPages(page.savesByItself),
    'set_saves_by_itself': forOwnPages(page.setSavesByItself),
    'continue_login': page.continueLogin,
    'load_settings': page.getSettings,
    'open_keypaste': page.openKeypaste,
    'open_options': () => browser.runtime.openOptionsPage(),
    'lock_database': kpxcEvent.lockDatabase,
    'login_count': kpxcEvent.onLoginCount,
    'page_clear_logins': kpxcEvent.pageClearLogins,
    'page_get_autosubmit_performed': page.getAutoSubmitPerformed,
    'page_get_login_id': page.getLoginId,
    'page_get_manual_fill': page.getManualFill,
    'page_set_autosubmit_performed': page.setAutoSubmitPerformed,
    'page_set_login_id': page.setLoginId,
    'page_set_manual_fill': page.setManualFill,
    'password_get_filled': kpxcEvent.passwordGetFilled,
    'password_set_filled': kpxcEvent.passwordSetFilled,
    'popup_listed_for': page.popupListedFor,
    'popup_logins': page.popupLogins,
    'reconnect': kpxcEvent.onReconnect,
    'start_keypaste': kpxcEvent.onStartKeypaste,
    'show_default_browseraction': browserAction.showDefault
};
