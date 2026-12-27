'use strict';

const keepass = {};
keepass.associated = { 'value': false, 'hash': null };
keepass.clientID = '';
keepass.databaseHash = '';
// What keypaste's owner advertised in its last answer to a pairing or its check; none behaves as 1.0.0 did.
keepass.features = [];
keepass.isConnected = false;
keepass.isDatabaseClosed = true;
keepass.isEncryptionKeyUnrecognized = false;
keepass.isKeypasteAvailable = false;
// Whether the app answers the relay: false when the relay says keypaste isn't running, which the popup tells apart from locked.
keepass.isKeypasteRunning = true;
// How many requests are waiting while the person unlocks keypaste for them, which the popup shows as Waiting for keypaste….
keepass.unlockWaits = 0;
// Counts the popup's Cancels, so a request that was still on its way to keypaste is not sent after one.
keepass.cancels = 0;
// The one pairing under way across the extension's pages: { idKeyPair, code, started, ended, end }.
keepass.pairing = null;
// While the connection is replaced to end what waited on it, the promise of the new one.
keepass.endingWaits = null;
// While a new connection opens and its keys are exchanged, the promise of whether they were.
keepass.keyExchange = null;
keepass.keyPair = { publicKey: null, secretKey: null };
keepass.previousDatabaseHash = '';
keepass.serverPublicKey = '';

const kpActions = {
    GET_LOGINS: 'get-logins',
    GET_LOGIN: 'get-login',
    OPEN_KEYPASTE: 'open-keypaste',
    ASSOCIATE: 'associate',
    TEST_ASSOCIATE: 'test-associate',
    GET_DATABASE_HASH: 'get-databasehash',
    CHANGE_PUBLIC_KEYS: 'change-public-keys',
    LOCK_DATABASE: 'lock-database',
    GENERATE_PASSWORD: 'generate-password',
    SET_LOGIN: 'set-login',
    GET_TOTP: 'get-totp',
    KEEP_DRAFT: 'keep-draft',
    DISCARD_DRAFT: 'discard-draft',
    UNDO_LOGIN: 'undo-login',
    NEVER_SITES: 'never-sites',
    HAS_CODE: 'has-code',
    DATABASE_LOCKED: 'database-locked',
    DATABASE_UNLOCKED: 'database-unlocked'
};

browser.storage.local.get({ 'keyRing': {} }).then((item) => {
    keepass.keyRing = item.keyRing;
});

//--------------------------------------------------------------------------
// Commands
//--------------------------------------------------------------------------

// Sends one request and keeps its error code, which tells keypaste being locked from a refusal.
keepass.ask = async function(kpAction, tab, messageData, triggerUnlock = false, timeoutMs = 0) {
    const nonce = keepassClient.getNonce();
    const request = keepassClient.buildRequest(kpAction, keepassClient.encrypt(messageData, nonce), nonce, keepass.clientID, triggerUnlock);
    const response = await keepassClient.sendNativeMessage(request, timeoutMs > 0, timeoutMs || undefined);
    const message = keepassClient.handleResponse(response, keepassClient.incrementedNonce(nonce), tab);
    return { message, errorCode: response?.errorCode, error: response?.error };
};

// Whether keypaste can say if a page's logins have codes: the person pressed nothing for it, so only one that is unlocked, paired and knows the question.
keepass.tellsCodes = () => keepass.features.includes(Feature.HAS_CODE) && keepass.isConnected && !keepass.isDatabaseClosed && keepass.isAssociated();

// Whether keypaste is sure that no login of a page has a one-time code: anything but its plain no is false, and no answer at all undefined.
keepass.lacksCode = async function(url) {
    try {
        const { message } = await keepass.ask(kpActions.HAS_CODE, null, { action: kpActions.HAS_CODE, url: url }, false, LIST_TIMEOUT_MS);
        return message && message.hasCode === 'false';
    } catch (err) {
        logError(`lacksCode failed: ${err}`);
        return undefined;
    }
};

// The names of a page's logins: keypaste sends each with an empty password, which never reaches the page. Without askTrust, a
// frame of another site keypaste neither knows nor was told to trust is refused with no question to the person. With unlock, which only
// the person's press on Unlock sets, a locked keypaste holds the request, asks the person to unlock for it and then answers it.
keepass.listLogins = async function(tab, args = []) {
    try {
        const [ url, submitUrl, topUrl, { askTrust = true, unlock = false } = {} ] = args;
        const associated = unlock || await keepass.testAssociation(tab, [ true, LIST_TIMEOUT_MS ]);
        if (!associated || !unlock && !keepass.isConnected) {
            return { state: !keepass.isKeypasteAvailable ? 'disconnected' : keepass.isDatabaseClosed ? 'locked' : 'unpaired' };
        }

        // keypaste was updated or replaced since the frame's addresses were chosen: a frame of another origin is not asked about.
        if (topUrl && !keepass.features.includes(Feature.FRAMES)) {
            return { state: 'frame' };
        }

        keepass.clearErrorMessage(tab);
        const messageData = { action: kpActions.GET_LOGINS, url: url, keys: keepass.getCryptoKeys() };
        if (submitUrl) {
            messageData.submitUrl = submitUrl;
        }
        if (topUrl) {
            messageData.topUrl = topUrl;
            if (!askTrust) {
                messageData.askTrust = 'false';
            }
        }

        const { message, errorCode } = unlock
            ? await keepass.askUnlocking(kpActions.GET_LOGINS, tab, messageData)
            : await keepass.ask(kpActions.GET_LOGINS, tab, { ...messageData, id: keepass.getCryptoKey()[0] });
        if (!message) {
            if ((unlock ? [ 'locked', 'disconnected', 'unpaired' ] : [ 'locked', 'disconnected' ]).includes(refusalOf(errorCode))) {
                return { state: refusalOf(errorCode) };
            }

            return { state: topUrl && errorCode === String(kpErrors.ACTION_CANCELLED_OR_DENIED) ? 'frame-refused' : 'refused' };
        }

        keepass.updateLastUsed(keepass.databaseHash);
        return {
            state: 'unlocked',
            entries: removeDuplicateEntries(message.entries ?? []).map(entry => ({ login: entry.login, name: entry.name, uuid: entry.uuid, vault: entry.vault ?? '',
                ...(isCodeless(entry) ? { codeless: true } : {}) })),
            lockedVaults: message.lockedVaults ?? [],
            site: message.site ?? '',
            warning: message.warning ?? '',
        };
    } catch (err) {
        logError(`listLogins failed: ${err}`);
        return { state: 'refused' };
    }
};

/**
 * The one login the person picked, which keypaste fills at once, or the next part of the fill it continues. Each member keypaste
 * would not understand is left out, so an older keypaste is asked as 1.0.0 asked it.
 * @param {object} tab      The tab
 * @param {Array} args      [ url, submitUrl, uuid, { fill, continued, topUrl } ]
 * @returns {object}        The login, with continueSite and continueSeconds; or { locked } when none was released
 */
keepass.getLogin = async function(tab, args = []) {
    try {
        const [ url, submitUrl, uuid, { fill, continued = false, emailOnly = false, topUrl } = {} ] = args;
        const [ dbid ] = keepass.getCryptoKey();
        const messageData = { action: kpActions.GET_LOGIN, id: dbid, url: url, uuid: uuid, keys: keepass.getCryptoKeys() };
        if (submitUrl) {
            messageData.submitUrl = submitUrl;
        }
        if (fill && keepass.features.includes(Feature.FILL)) {
            messageData.fill = fill;
            if (emailOnly && keepass.features.includes(Feature.FILL_EMAIL)) {
                messageData.emailOnly = 'true';
            }
        } else if (continued) {
            return {};
        }
        if (!addFeatureMembers(messageData, { continued, topUrl })) {
            return {};
        }

        const { message, errorCode } = await keepass.ask(kpActions.GET_LOGIN, tab, messageData);
        const entry = message?.entries?.[0];
        if (entry?.uuid === uuid) {
            return {
                login: entry.login ?? '',
                password: entry.password ?? '',
                name: entry.name,
                uuid: entry.uuid,
                ...continuationOf(message),
            };
        }

        return { locked: errorCode === String(kpErrors.DATABASE_NOT_OPENED) };
    } catch (err) {
        logError(`getLogin failed: ${err}`);
        return {};
    }
};

/**
 * Sends a request the person started that may unlock keypaste: it names the pairing, so a locked keypaste can hold it while the
 * person unlocks in keypaste's own window and then finish it, which can take up to two minutes. The popup says so meanwhile. Without
 * unlock, a locked keypaste refuses it at once.
 */
keepass.askUnlocking = async function(kpAction, tab, messageData, { unlock = true } = {}) {
    const cancels = keepass.cancels;
    if (!keepass.isConnected || !keepass.serverPublicKey) {
        await keepass.reconnect(tab);
    }

    const pairing = keepass.keyRing[keepass.databaseHash] ?? Object.values(keepass.keyRing)[0];
    if (!pairing) {
        return { message: undefined, errorCode: String(kpErrors.ASSOCIATION_FAILED) };
    }

    const waitsOnUnlock = unlock && keepass.isDatabaseClosed;
    if (waitsOnUnlock) {
        keepass.setUnlockWaits(keepass.unlockWaits + 1);
    }

    try {
        const connection = waitsOnUnlock ? await keepass.connectForPress(tab, keepass.unlockWaits - 1) : Connection.KEPT;
        if (connection === Connection.LOST) {
            return { message: undefined, errorCode: String(kpErrors.TIMEOUT_OR_NOT_CONNECTED) };
        }

        if (waitsOnUnlock && connection === Connection.KEPT) {
            // keypaste 1.0.2's relay holds a request only while it has no pairing proven, and keeps one proven before keypaste locked
            // until the next check, which a locked keypaste refuses at once.
            await keepass.ask(kpActions.TEST_ASSOCIATE, tab, { action: kpActions.TEST_ASSOCIATE, id: pairing.id, key: pairing.key,
                version: browser.runtime.getManifest().version });
        }

        if (cancels !== keepass.cancels) {
            return { message: undefined, errorCode: String(kpErrors.TIMEOUT_OR_NOT_CONNECTED) };
        }

        return await keepass.ask(kpAction, tab, { ...messageData, action: kpAction, id: pairing.id, key: pairing.key }, unlock);
    } finally {
        if (waitsOnUnlock) {
            keepass.setUnlockWaits(keepass.unlockWaits - 1);
            await keepass.testAssociation(tab, [ true ]);
            keepass.updateToolbar();
            keepass.updateDatabaseHashToContent();
        }
    }
};

const Connection = { KEPT: 'kept', NEW: 'new', LOST: 'lost' };

/**
 * Opens a new connection for a press that has keypaste ask for the unlock. On Windows only a host the browser has just started can let
 * keypaste's unlock have the keyboard, and only until the person's next key or click. The connection stays where others still wait on it,
 * and on other systems, which need none.
 */
keepass.connectForPress = async function(tab, others) {
    if (others > 0 || (await browser.runtime.getPlatformInfo()).os !== 'win') {
        return Connection.KEPT;
    }

    return await exchangeKeysAnew(tab, KEY_EXCHANGE_TIMEOUT_MS) ? Connection.NEW : Connection.LOST;
};

// Tells the popup, if it is open, that a request started or stopped waiting on an unlock.
keepass.setUnlockWaits = function(count) {
    keepass.unlockWaits = Math.max(0, count);
    browser.runtime.sendMessage({ action: 'unlock_wait_changed', waiting: keepass.unlockWaits > 0 }).catch(() => {});
};

// What a refused request came to: keypaste out of reach, as when its host exited, locked, the pairing unknown, or a refusal.
const refusalOf = function(errorCode) {
    if (Number(errorCode) === kpErrors.TIMEOUT_OR_NOT_CONNECTED) {
        return 'disconnected';
    }

    if (errorCode === String(kpErrors.DATABASE_NOT_OPENED)) {
        return 'locked';
    }

    return errorCode === String(kpErrors.ASSOCIATION_FAILED) ? 'unpaired' : 'refused';
};

// The words every refusal without a reason carries, which tell a person nothing.
const NO_REASON = 'Action cancelled or denied';

const REASON_LENGTH = 200;

// keypaste's own words for a refusal, on one line and with nothing that could hide or reorder what stands around them; empty when it gave none.
const reasonOf = function(errorCode, error) {
    if (Number(errorCode) !== kpErrors.ACTION_CANCELLED_OR_DENIED || typeof error !== 'string' || error === NO_REASON) {
        return '';
    }

    const words = [ ...error.replace(/[\p{C}\s]+/gu, ' ').trim() ];
    return words.length > REASON_LENGTH ? `${words.slice(0, REASON_LENGTH - 1).join('')}…` : words.join('');
};

// A new password for a page's field, made by keypaste to the field's own rules: passwordrules, minlength, maxlength and pattern. One made to
// the person's settings (feature generator) is adjustable: keypaste only holds it until useGenerated says it is applied or copied. A locked
// keypaste asks the person to unlock it only with unlock, their press on Unlock.
keepass.generatePassword = async function(tab, args = []) {
    try {
        const [ url, rules = {}, settings, { unlock = false } = {} ] = args;
        // The news of an unlock may not have come.
        if (!unlock && keepass.isDatabaseClosed && !await keepass.testAssociation(tab, [ true, LIST_TIMEOUT_MS ]) && keepass.isDatabaseClosed) {
            return { state: keepass.isKeypasteAvailable ? 'locked' : 'disconnected' };
        }

        const messageData = { url: url };
        for (const name of [ 'passwordrules', 'minlength', 'maxlength', 'pattern' ]) {
            if (rules[name]) {
                messageData[name] = String(rules[name]);
            }
        }

        // What a locked keypaste decides is not known until it is unlocked for this request, so the settings go with it, and its answer
        // says whether it followed them.
        const decides = () => keepass.features.includes(Feature.GENERATOR);
        const guessed = !decides() && keepass.isDatabaseClosed;
        const adjusted = typeof settings === 'string' && (decides() || guessed);
        let { message, errorCode } = await keepass.askUnlocking(kpActions.GENERATE_PASSWORD, tab, adjusted ? { ...messageData, settings: settings } : messageData, { unlock });
        if (guessed && adjusted && !message?.password && refusalOf(errorCode) === 'refused' && !decides()) {
            ({ message, errorCode } = await keepass.askUnlocking(kpActions.GENERATE_PASSWORD, tab, messageData, { unlock }));
        }

        if (!message?.password) {
            return { state: refusalOf(errorCode) };
        }

        const made = { state: 'done', password: message.password, generated: message.generated ?? '' };
        return message.bits === undefined ? made : { ...made, adjustable: true, bits: Number(message.bits), limits: message.limits ?? '' };
    } catch (err) {
        logError(`generatePassword failed: ${err}`);
        return { state: 'refused' };
    }
};

// Has keypaste keep a password it holds, and answers with the generator history's id for it. A keypaste that locked since holds none, so
// it is not asked to unlock.
keepass.useGenerated = async function(tab, args = []) {
    try {
        const [ url, generated ] = args;
        if (keepass.isDatabaseClosed) {
            return { state: 'locked' };
        }

        const { message, errorCode } = await keepass.askUnlocking(kpActions.GENERATE_PASSWORD, tab, { url: url, used: String(generated) });
        return message?.generated ? { state: 'done', generated: message.generated } : { state: refusalOf(errorCode) };
    } catch (err) {
        logError(`useGenerated failed: ${err}`);
        return { state: 'refused' };
    }
};

/**
 * Writes a login as the person answered: set-login with save, update or choose, or keep-draft, discard-draft and undo-login; or
 * set-login with automatic for a new login no one was asked about, which never has keypaste ask to unlock.
 * Answered with what keypaste wrote (saved, updated, drafted, discarded, undone or none), the login's uuid and its vault when named.
 */
keepass.writeLogin = async function(tab, args = []) {
    try {
        const [ kpAction, url, submitUrl, fields = {} ] = args;
        if (![ kpActions.SET_LOGIN, kpActions.KEEP_DRAFT, kpActions.DISCARD_DRAFT, kpActions.UNDO_LOGIN ].includes(kpAction)) {
            return { state: 'refused' };
        }

        const messageData = { url: url, ...fields };
        if (submitUrl) {
            messageData.submitUrl = submitUrl;
        }

        const [ id, key ] = keepass.getCryptoKey();
        const { message, errorCode } = fields.answer === 'automatic'
            ? await keepass.ask(kpAction, tab, { ...messageData, action: kpAction, id, key })
            : await keepass.askUnlocking(kpAction, tab, messageData);
        if (!message) {
            return { state: refusalOf(errorCode) };
        }

        return { state: 'done', written: message.written ?? '', uuid: message.uuid ?? '', vault: message.vault ?? '' };
    } catch (err) {
        logError(`writeLogin failed: ${err}`);
        return { state: 'refused' };
    }
};

/**
 * The current one-time code of the login the person picked, or of the tab's last fill it continues, which keypaste fills at once;
 * nothing else of the login comes with it.
 * @param {object} tab      The tab
 * @param {Array} args      [ url, submitUrl, uuid, { continued, topUrl } ]
 * @returns {object}        { state, totp, uuid, continueSite, continueSeconds }
 */
keepass.getTotp = async function(tab, args = []) {
    try {
        const [ url, submitUrl, uuid, { continued = false, topUrl } = {} ] = args;
        const messageData = { url: url, uuid: uuid };
        if (submitUrl) {
            messageData.submitUrl = submitUrl;
        }
        if (!addFeatureMembers(messageData, { continued, topUrl })) {
            return { state: 'refused' };
        }

        const { message, errorCode } = await keepass.askUnlocking(kpActions.GET_TOTP, tab, messageData);
        if (!message?.totp) {
            return { state: refusalOf(errorCode) };
        }

        return { state: 'done', totp: message.totp, uuid: uuid, ...continuationOf(message) };
    } catch (err) {
        logError(`getTotp failed: ${err}`);
        return { state: 'refused' };
    }
};

// Brings keypaste forward for what the person pressed: open, unlock with the locked vault's name, or login with the page and uuid of one just
// saved or filled. Says what came of it, with keypaste's own reason for a refusal where it gave one.
keepass.openKeypaste = async function(tab, args = []) {
    const [ what, vault = '', login ] = args;
    const request = what === 'login' ? { url: login.url, uuid: login.uuid } : { vault: vault, url: '' };
    try {
        const { message, errorCode, error } = await keepass.ask(kpActions.OPEN_KEYPASTE, tab, { action: kpActions.OPEN_KEYPASTE, what: what, ...request });
        return message ? { state: 'done' } : { state: refusalOf(errorCode), reason: reasonOf(errorCode, error) };
    } catch (err) {
        logError(`openKeypaste failed: ${err}`);
        return { state: 'disconnected', reason: '' };
    }
};

// Has keypaste's host start a closed keypaste for a browser that holds no pairing yet. An older host refuses it, and every
// failure is answered alike. A paired browser's requests open keypaste themselves.
keepass.startKeypaste = async function() {
    const isPaired = Object.keys(keepass.keyRing ?? {}).length > 0;
    if (isPaired || !keepass.isConnected || !keepass.isKeypasteAvailable || keepass.isKeypasteRunning) {
        return { state: 'refused' };
    }

    try {
        const { message } = await keepass.ask(kpActions.OPEN_KEYPASTE, null, { action: kpActions.OPEN_KEYPASTE, what: 'start' }, false, START_TIMEOUT_MS);
        return { state: message ? 'done' : 'refused' };
    } catch (err) {
        logError(`startKeypaste failed: ${err}`);
        return { state: 'refused' };
    } finally {
        // Every answer marks the browser as associated, which one to a browser with no pairing can't show.
        keepass.associated.value = false;
        keepass.associated.hash = null;
    }
};

// keypaste's six digits for an identification key: the first four bytes of its SHA-256, big-endian, modulo a million.
keepass.pairingCode = async function(publicKey) {
    const hash = new DataView(await crypto.subtle.digest('SHA-256', publicKey));
    const digits = String(hash.getUint32(0) % 1000000).padStart(6, '0');
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
};

// Whether a message came from one of the extension's own pages, by the browser's word for its sender, and not from a website's.
const isOwnPage = (sender) => Boolean(sender?.url?.startsWith(browser.runtime.getURL('')));

// Makes the identification key a pairing sends and gives its code, which the page shows while keypaste asks and sends back with
// associate. The latest press wins: it ends the pairing before it, on whichever page, and one pressed meanwhile gets no code.
keepass.beginPairing = async function(tab, _args, sender) {
    if (!isOwnPage(sender)) {
        return {};
    }

    const wasAsking = keepass.pairing?.started;
    endPairing();
    const idKeyPair = nacl.box.keyPair();
    const pairing = keepass.pairing = { idKeyPair, code: '', started: false };
    pairing.ended = new Promise(resolve => (pairing.end = resolve));
    if (wasAsking) {
        keepass.endWaits(tab);
    }

    // A connection still being replaced would take this pairing's request down with it.
    await keepass.endingWaits;
    const code = await keepass.pairingCode(idKeyPair.publicKey);
    if (keepass.pairing !== pairing) {
        return {};
    }

    pairing.code = code;
    return { code };
};

const endPairing = function() {
    const pairing = keepass.pairing;
    keepass.pairing = null;
    pairing?.end();
    // A popup opened since the pairing began shows it from the status alone, so it is told to look again.
    if (pairing?.started) {
        browser.runtime.sendMessage({ action: 'pairing_ended' }).catch(() => {});
    }
};

// Pairs with the key whose code the page shows and sends, and with no other.
keepass.associate = async function(tab, [ code ] = [], sender) {
    if (keepass.isAssociated()) {
        return AssociatedAction.ASSOCIATED;
    }

    const pairing = keepass.pairing;
    if (!isOwnPage(sender) || !pairing || pairing.started || !code || pairing.code !== code) {
        return AssociatedAction.NOT_ASSOCIATED;
    }

    pairing.started = true;
    const isEnded = () => keepass.pairing !== pairing;
    try {
        // Connect pressed while the browser is still starting keypaste waits for it rather than giving up unasked.
        if (!keepass.isConnected || !keepass.serverPublicKey) {
            await keepass.reconnect(tab);
        }

        await keepass.getDatabaseHash(tab);
        if (!isEnded() && keepass.isDatabaseClosed && keepass.isKeypasteAvailable && keepass.isKeypasteRunning) {
            await keepass.waitForUnlock(tab, pairing);
        }

        if (isEnded() || keepass.isDatabaseClosed || !keepass.isKeypasteAvailable) {
            return AssociatedAction.NOT_ASSOCIATED;
        }

        keepass.clearErrorMessage(tab);

        const kpAction = kpActions.ASSOCIATE;
        const key = nacl.util.encodeBase64(keepass.keyPair.publicKey);
        const nonce = keepassClient.getNonce();
        const idKey = nacl.util.encodeBase64(pairing.idKeyPair.publicKey);

        const messageData = {
            action: kpAction,
            key: key,
            idKey: idKey
        };

        const response = await keepassClient.sendMessage(kpAction, tab, messageData, nonce, false, true);
        if (isEnded()) {
            return AssociatedAction.NOT_ASSOCIATED;
        }

        if (response) {
            keepass.setCryptoKey(response.id, idKey);
            keepass.features = featuresOf(response);
            keepass.associated.value = true;
            keepass.associated.hash = response.hash || 0;

            keepass.updateToolbar();
            return AssociatedAction.NEW_ASSOCIATION;
        }

        keepass.handleError(tab, kpErrors.ASSOCIATION_FAILED);
        return AssociatedAction.NOT_ASSOCIATED;
    } catch (err) {
        logError(`associate failed: ${err}`);
    } finally {
        if (!isEnded()) {
            endPairing();
        }
    }

    return AssociatedAction.NOT_ASSOCIATED;
};

// How long pairing waits for the person to unlock keypaste, which keypaste's own unlock window asks.
const PAIRING_UNLOCK_WAIT_MS = 2 * 60 * 1000;
const PAIRING_UNLOCK_POLL_MS = 1500;

// Brings keypaste's unlock forward and waits until a vault is open, the pairing ends or the wait does, so pairing a locked keypaste is one step.
keepass.waitForUnlock = async function(tab, pairing) {
    const isEnded = () => keepass.pairing !== pairing;
    keepass.setUnlockWaits(keepass.unlockWaits + 1);
    try {
        await keepass.connectForPress(tab, keepass.unlockWaits - 1);
        await keepass.getDatabaseHash(tab, [ false, true ]);
        const deadline = Date.now() + PAIRING_UNLOCK_WAIT_MS;
        while (!isEnded() && keepass.isDatabaseClosed && keepass.isConnected && keepass.isKeypasteRunning && Date.now() < deadline) {
            await Promise.race([ pairing.ended, new Promise(resolve => setTimeout(resolve, PAIRING_UNLOCK_POLL_MS)) ]);
            if (!isEnded()) {
                await keepass.getDatabaseHash(tab);
            }
        }
    } finally {
        keepass.setUnlockWaits(keepass.unlockWaits - 1);
    }
};

// Ends all that waits on the person in keypaste: the pairing, whichever page began it, and every unlock. No message says so: closing the
// port does, and a new one opens. keypaste may show an unlock it was asked for a while longer, since its app is not told.
keepass.cancelWaiting = async function(tab) {
    endPairing();
    await keepass.endWaits(tab);
};

// Replaces the connection, which ends every request that waited on the old one.
keepass.endWaits = async function(tab) {
    keepass.cancels++;
    const ending = keepass.endingWaits = (async () => {
        await keepassClient.disconnectNative();
        await keepass.reconnect(tab);
    })().catch(err => logError(`endWaits failed: ${err}`));
    await ending;
    if (keepass.endingWaits === ending) {
        keepass.endingWaits = null;
    }
};

keepass.testAssociation = async function(tab, args = []) {
    keepass.clearErrorMessage(tab);

    try {
        const [ enableTimeout = false, timeoutValue ] = args;
        const dbHash = await keepass.getDatabaseHash(tab, [ enableTimeout, false, timeoutValue ]);
        if (!dbHash) {
            return false;
        }

        if (keepass.isDatabaseClosed || !keepass.isKeypasteAvailable) {
            return false;
        }

        if (!keepass.serverPublicKey) {
            if (tab && tabs.getTabFromId(tab.id)) {
                keepass.handleError(tab, kpErrors.PUBLIC_KEY_NOT_FOUND);
            }
            return false;
        }

        const kpAction = kpActions.TEST_ASSOCIATE;
        const nonce = keepassClient.getNonce();
        const [ dbid, dbkey ] = keepass.getCryptoKey();

        if (dbkey === null || dbid === null) {
            if (tab && tabs.getTabFromId(tab.id)) {
                keepass.handleError(tab, kpErrors.NO_SAVED_DATABASES_FOUND);
            }
            return false;
        }

        // The version lets keypaste say when this extension is older than it expects; a keypaste before it ignores it.
        const messageData = {
            action: kpAction,
            id: dbid,
            key: dbkey,
            version: browser.runtime.getManifest().version
        };

        const response = await keepassClient.sendMessage(kpAction, tab, messageData, nonce, enableTimeout, false, timeoutValue);
        keepass.features = featuresOf(response);
        if (response?.checkUpdate === 'true' && await keepass.updateCheckDue()) {
            keepass.checkForUpdate();
        }
        if (!response) {
            const hash = response.hash || 0;
            keepass.deleteKey(hash);
            keepass.isEncryptionKeyUnrecognized = true;
            keepass.handleError(tab, kpErrors.ENCRYPTION_KEY_UNRECOGNIZED);
            keepass.associated.value = false;
            keepass.associated.hash = null;
        } else if (!keepass.isAssociated()) {
            keepass.handleError(tab, kpErrors.ASSOCIATION_FAILED);
        } else {
            keepass.isEncryptionKeyUnrecognized = false;
            keepass.clearErrorMessage(tab);
            neverSites.follow(response.neverSites);
        }

        return keepass.isAssociated();
    } catch (err) {
        logError(`testAssociation failed: ${err}`);
        keepass.features = [];
        return false;
    }
};

// How long keypaste has to answer a new connection.
const KEY_EXCHANGE_TIMEOUT_MS = 1500;
// How long keypaste's host has to say that it starts keypaste: on macOS it may wait 10 seconds for the system to take the request.
const START_TIMEOUT_MS = 12000;
// How long a list the person asked for waits on a keypaste that is slow to answer.
const LIST_TIMEOUT_MS = 3000;

keepass.getDatabaseHash = async function(tab, args = []) {
    if (!keepass.isConnected && !keepass.keyExchange) {
        keepass.handleError(tab, kpErrors.TIMEOUT_OR_NOT_CONNECTED);
        return '';
    }

    // A request sealed before the key exchange has answered would go to keypaste with no key to open it.
    if ((!keepass.serverPublicKey || !keepass.isConnected) && !await (keepass.keyExchange ?? keepass.changePublicKeys(tab, true, KEY_EXCHANGE_TIMEOUT_MS))) {
        return '';
    }

    const [ enableTimeout = false, triggerUnlock = false, timeoutValue ] = args;
    const kpAction = kpActions.GET_DATABASE_HASH;
    const [ nonce, incrementedNonce ] = keepassClient.getNonces();

    const messageData = {
        action: kpAction,
        connectedKeys: Object.keys(keepass.keyRing) // This will be removed in the future
    };

    const encrypted = keepassClient.encrypt(messageData, nonce);
    if (encrypted.length <= 0) {
        keepass.handleError(tab, kpErrors.PUBLIC_KEY_NOT_FOUND);
        keepass.updateDatabaseHashToContent();
        return keepass.databaseHash;
    }

    try {
        const request = keepassClient.buildRequest(
            kpAction,
            keepassClient.encrypt(messageData, nonce),
            nonce,
            keepass.clientID,
            triggerUnlock,
        );
        const response = await keepassClient.sendNativeMessage(request, enableTimeout, timeoutValue);
        if (response.message && response.nonce) {
            const res = keepassClient.decrypt(response.message, response.nonce);
            if (!res) {
                keepass.handleError(tab, kpErrors.CANNOT_DECRYPT_MESSAGE);
                return '';
            }

            const message = nacl.util.encodeUTF8(res);
            const parsed = JSON.parse(message);
            if (keepassClient.verifyDatabaseResponse(parsed, incrementedNonce) && parsed.hash) {
                const oldDatabaseHash = keepass.databaseHash;
                keepass.databaseHash = parsed.hash || '';

                if (oldDatabaseHash && oldDatabaseHash !== keepass.databaseHash) {
                    keepass.associated.value = false;
                    keepass.associated.hash = null;
                }

                keepass.isDatabaseClosed = false;
                keepass.isKeypasteAvailable = true;
                keepass.isKeypasteRunning = true;

                // Update the databaseHash from legacy hash
                if (parsed.oldHash) {
                    keepass.updateDatabaseHash(parsed.oldHash, parsed.hash);
                }

                return parsed.hash;
            } else if (parsed.errorCode) {
                keepass.databaseHash = '';
                keepass.isDatabaseClosed = true;
                keepass.handleError(tab, kpErrors.DATABASE_NOT_OPENED);
                return keepass.databaseHash;
            }

            return keepass.databaseHash;
        }

        keepass.databaseHash = '';
        keepass.isDatabaseClosed = true;
        if ((response.message && response.message === '') || response.errorCode === kpErrors.TIMEOUT_OR_NOT_CONNECTED) {
            keepass.isKeypasteAvailable = false;
            keepass.isConnected = false;
            keepass.handleError(tab, kpErrors.TIMEOUT_OR_NOT_CONNECTED);
        } else {
            // The relay answers a locked keypaste and one that isn't running alike, but names which in its keypaste member.
            keepass.isKeypasteRunning = response.keypaste !== 'not-running';
            keepass.handleError(tab, response.errorCode, response.error);
        }
        return keepass.databaseHash;
    } catch (err) {
        logError(`getDatabaseHash failed: ${err}`);
        return keepass.databaseHash;
    }
};

keepass.changePublicKeys = async function(tab, enableTimeout = false, connectionTimeout) {
    if (!keepass.isConnected) {
        keepass.handleError(tab, kpErrors.TIMEOUT_OR_NOT_CONNECTED);
        return false;
    }

    const kpAction = kpActions.CHANGE_PUBLIC_KEYS;
    const key = nacl.util.encodeBase64(keepass.keyPair.publicKey);
    const [ nonce, incrementedNonce ] = keepassClient.getNonces();
    keepass.clientID = nacl.util.encodeBase64(nacl.randomBytes(keepassClient.keySize));

    const request = {
        action: kpAction,
        publicKey: key,
        nonce: nonce,
        clientID: keepass.clientID
    };

    try {
        const response = await keepassClient.sendNativeMessage(request, enableTimeout, connectionTimeout);

        if (!keepassClient.verifyKeyResponse(response, key, incrementedNonce)) {
            if (tab && tabs.getTabFromId(tab.id)) {
                keepass.handleError(tab, kpErrors.KEY_CHANGE_FAILED);
            }

            keepass.updateDatabaseHashToContent();
            return false;
        }

        keepass.isKeypasteAvailable = true;
        console.log(`${EXTENSION_NAME}: Server public key: ${nacl.util.encodeBase64(keepass.serverPublicKey)}`);
        return true;
    } catch (err) {
        logError(`changePublicKeys failed: ${err}`);
        return false;
    }
};

keepass.lockDatabase = async function(tab) {
    if (!keepass.isConnected) {
        keepass.handleError(tab, kpErrors.TIMEOUT_OR_NOT_CONNECTED);
        return false;
    }

    const kpAction = kpActions.LOCK_DATABASE;
    const nonce = keepassClient.getNonce();

    const messageData = {
        action: kpAction
    };

    try {
        const response = await keepassClient.sendMessage(kpAction, tab, messageData, nonce);
        if (response) {
            keepass.isDatabaseClosed = true;
            keepass.updateDatabase();

            // Display error message in the popup
            keepass.handleError(tab, kpErrors.DATABASE_NOT_OPENED);
            return true;
        } else {
            keepass.isDatabaseClosed = true;
        }

        return false;
    } catch (err) {
        logError(`ockDatabase failed: ${err}`);
        return false;
    }
};

//--------------------------------------------------------------------------
// Keyring
//--------------------------------------------------------------------------

keepass.migrateKeyRing = function() {
    return new Promise((resolve, reject) => {
        browser.storage.local.get('keyRing').then((item) => {
            const keyring = item.keyRing;
            // Change dates to numbers, for compatibility with Chromium based browsers
            if (keyring) {
                let num = 0;
                for (const keyHash in keyring) {
                    const key = keyring[keyHash];
                    [ 'created', 'lastUsed' ].forEach((fld) => {
                        const v = key[fld];
                        if (v instanceof Date && v.valueOf() >= 0) {
                            key[fld] = v.valueOf();
                            num++;
                        } else if (typeof v !== 'number') {
                            key[fld] = Date.now().valueOf();
                            num++;
                        }
                    });
                }
                if (num > 0) {
                    browser.storage.local.set({ keyRing: keyring });
                }
            }
            resolve();
        });
    });
};

// The extension holds one pairing: a new one replaces any other.
keepass.saveKey = function(hash, id, key) {
    keepass.keyRing = {
        [hash]: {
            id: id,
            key: key,
            hash: hash,
            created: new Date().valueOf(),
            lastUsed: new Date().valueOf()
        }
    };

    browser.storage.local.set({ 'keyRing': keepass.keyRing });
};

/**
 * Forgets the pairing the person was asked about and all held under it. keypaste has no message for this, so its own list keeps
 * the pairing. The connection and memory go before storage, so no answer still on its way can write the pairing back.
 * @param {object} tab      The tab
 * @param {object} asked    The pairing's id and created, as the person was shown them
 * @returns {boolean}       False when that is no longer the pairing held; it rejects when the browser can't store the change
 */
keepass.unpair = async function(tab, { id, created } = {}) {
    const held = keepass.keyRing;
    const [ pairing ] = Object.values(held);
    if (!pairing || pairing.id !== id || pairing.created !== created) {
        return false;
    }

    keepass.keyRing = {};
    keepass.associated.value = false;
    keepass.associated.hash = null;
    page.clearAllLogins();
    page.forgetSubmittedLogins();
    keepass.cancelWaiting(tab)
        .then(() => browserAction.showDefault(tab))
        .catch(err => logError(`unpair failed to reconnect: ${err}`));

    try {
        await browser.storage.local.set({ 'keyRing': {}, 'keypasteNeverSave': null });
    } catch (err) {
        // A pairing made since the write began stands in its place.
        if (Object.keys(keepass.keyRing).length === 0) {
            keepass.keyRing = held;
        }
        throw err;
    }
    return true;
};

keepass.updateLastUsed = function(hash) {
    if (Object.hasOwn(keepass.keyRing, hash)) {
        keepass.keyRing[hash].lastUsed = new Date().valueOf();
        browser.storage.local.set({ 'keyRing': keepass.keyRing });
    }
};

// Update the databaseHash from legacy hash
keepass.updateDatabaseHash = function(oldHash, newHash) {
    if (!oldHash || !newHash || oldHash === newHash) {
        return;
    }

    if ((oldHash in keepass.keyRing)) {
        keepass.keyRing[newHash] = keepass.keyRing[oldHash];
        keepass.keyRing[newHash].hash = newHash;
        delete keepass.keyRing[oldHash];
        browser.storage.local.set({ 'keyRing': keepass.keyRing });
    }
};

keepass.deleteKey = function(hash) {
    delete keepass.keyRing[hash];
    browser.storage.local.set({ 'keyRing': keepass.keyRing });
};

keepass.getCryptoKey = function() {
    let dbkey = null;
    let dbid = null;

    if (!(keepass.databaseHash in keepass.keyRing)) {
        return [ dbid, dbkey ];
    }

    dbid = keepass.keyRing[keepass.databaseHash].id;

    if (dbid) {
        dbkey = keepass.keyRing[keepass.databaseHash].key;
    }

    return [ dbid, dbkey ];
};

keepass.setCryptoKey = function(id, key) {
    keepass.saveKey(keepass.databaseHash, id, key);
};

keepass.getCryptoKeys = function() {
    const keys = [];

    for (const keyHash in keepass.keyRing) {
        keys.push({
            id: keepass.keyRing[keyHash].id,
            key: keepass.keyRing[keyHash].key
        });
    }

    return keys;
};

//--------------------------------------------------------------------------
// Connection
//--------------------------------------------------------------------------

// Replaces the connection and has its host make the keys all it answers is sealed with.
const exchangeKeysAnew = async function(tab, connectionTimeout) {
    const keyExchange = keepass.keyExchange = (async () => {
        await keepassClient.replaceNative();
        keepass.features = [];
        neverSites.forgetSession();
        keepass.generateNewKeyPair();
        return keepass.changePublicKeys(tab, !!connectionTimeout, connectionTimeout);
    })().catch(() => false);
    const keyChangeResult = await keyExchange;
    if (keepass.keyExchange === keyExchange) {
        keepass.keyExchange = null;
    }

    return keyChangeResult;
};

keepass.reconnect = async function(tab = null, connectionTimeout = KEY_EXCHANGE_TIMEOUT_MS) {
    // Change public keys timeout
    if (!await exchangeKeysAnew(tab, connectionTimeout)) {
        return false;
    }

    // Timed as the key exchange is, so nothing that waits for the connection waits on a keypaste that stopped answering.
    const hash = await keepass.getDatabaseHash(tab, [ !!connectionTimeout, false, connectionTimeout ]);
    if (hash !== '') {
        keepass.clearErrorMessage(tab);
    } else {
        // The news of a lock can go down with the connection it was sent on.
        page.clearPopupLogins();
    }

    await keepass.testAssociation(null, [ true ]);
    await keepass.isConfigured();
    keepass.updateDatabaseHashToContent();
    page.offerQuiet();
    return true;
};

//--------------------------------------------------------------------------
// Updates
//--------------------------------------------------------------------------

// How often an update waiting for the extension to be idle looks again.
const UPDATE_IDLE_RETRY_MS = 60 * 1000;
// Each check keypaste's answer asks for while the extension is behind is at most hourly, as the browser throttles more often ones.
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
keepass.reloadPending = false;
// Kept in session storage where the browser has it, so a restarted service worker does not ask again within the hour.
keepass.lastUpdateCheck = -Infinity;

keepass.updateCheckDue = async function() {
    const stored = await browser.storage.session?.get({ lastUpdateCheck: -Infinity }).catch(() => undefined);
    const last = Math.max(keepass.lastUpdateCheck, stored?.lastUpdateCheck ?? -Infinity);
    return Date.now() - last >= UPDATE_CHECK_INTERVAL_MS;
};

keepass.rememberUpdateCheck = async function() {
    keepass.lastUpdateCheck = Date.now();
    await browser.storage.session?.set({ lastUpdateCheck: keepass.lastUpdateCheck }).catch(() => {});
};

// Asks the browser to check its store for a newer version now, as keypaste says this extension is older than it expects; Firefox
// has no such call, and Chrome and Edge may answer throttled. What it found is returned, and an update found applies once idle.
keepass.checkForUpdate = async function() {
    if (typeof browser.runtime.requestUpdateCheck !== 'function') {
        return 'unsupported';
    }

    await keepass.rememberUpdateCheck();

    try {
        const result = await browser.runtime.requestUpdateCheck();
        // Chrome resolves to { status, version }; the polyfill's callback form resolves to [ status, details ].
        const status = Array.isArray(result) ? result[0] : (typeof result === 'string' ? result : result?.status);
        if (status === 'update_available') {
            keepass.reloadWhenIdle();
        }
        return status ?? 'unknown';
    } catch (err) {
        logError(`Update check failed: ${err}`);
        return 'failed';
    }
};

// Restarting applies an update but loses what the background holds in memory, so it waits until no request waits on keypaste,
// whether on an unlock or the person's answer, and the page state holds nothing still in use.
keepass.isIdle = function() {
    return keepass.unlockWaits === 0
        && !keepassClient.isWaiting()
        && (typeof page === 'undefined' || page.holdsNothing());
};

keepass.reloadWhenIdle = function() {
    if (keepass.isIdle()) {
        keepass.reloadPending = false;
        browser.runtime.reload();
        return;
    }

    if (!keepass.reloadPending) {
        keepass.reloadPending = true;
        setTimeout(() => {
            keepass.reloadPending = false;
            keepass.reloadWhenIdle();
        }, UPDATE_IDLE_RETRY_MS);
    }
};

//--------------------------------------------------------------------------
// Utils
//--------------------------------------------------------------------------

keepass.generateNewKeyPair = function() {
    keepass.keyPair = nacl.box.keyPair();
};

keepass.isConfigured = async function() {
    if (typeof(keepass.databaseHash) === 'undefined') {
        const hash = keepass.getDatabaseHash();
        return Object.hasOwn(keepass.keyRing, hash);
    }

    return keepass.databaseHash in keepass.keyRing;
};

keepass.checkDatabaseHash = async function(tab) {
    return keepass.databaseHash;
};

keepass.isAssociated = function() {
    return (keepass.associated.value && keepass.associated.hash && keepass.associated.hash === keepass.databaseHash);
};

keepass.clearErrorMessage = function(tab) {
    tabs.updateTabValues(tab?.id, { errorMessage: undefined });
};

keepass.handleError = function(tab, errorCode, errorMessage = '') {
    if (errorMessage.length === 0) {
        errorMessage = kpErrors.getError(errorCode);
    }

    logError(`${errorCode}: ${errorMessage}`);
    tabs.updateTabValues(tab?.id, { errorMessage: errorMessage });
};

// Shows keypaste's state on the toolbar of each window's tab in front; a tab behind it shows it once it comes to the front.
keepass.updateToolbar = async function() {
    try {
        for (const tab of await browser.tabs.query({ active: true })) {
            browserAction.showDefault(tab).catch(logError);
        }
    } catch (err) {
        logError(`updateToolbar failed: ${err}`);
    }
};

// Updates the database hashes to content script
keepass.updateDatabase = async function({ locked } = {}) {
    keepass.associated.value = false;
    keepass.associated.hash = null;
    keepass.features = [];
    neverSites.forgetSession();
    page.clearAllLogins({ locked });

    await keepass.testAssociation(null, [ true ]);

    keepass.updateToolbar();
    keepass.updateDatabaseHashToContent();
    page.offerQuiet();
};

keepass.updateDatabaseHashToContent = async function() {
    try {
        // Get all active tabs from all windows
        const currentWindowTabs = await browser.tabs.query({ active: true, currentWindow: true, discarded: false });
        const otherTabs = await browser.tabs.query({ active: true, currentWindow: false, discarded: false });
        const allTabs = [ ...currentWindowTabs, ...otherTabs ];

        for (const tab of allTabs) {
            if (tab?.id) {
                // Send message to content script
                browser.tabs.sendMessage(tab.id, {
                    action: 'check_database_hash',
                    hash: { old: keepass.previousDatabaseHash, new: keepass.databaseHash },
                    connected: keepass.isKeypasteAvailable
                }).catch((err) => {
                    logError('No content script available for this tab.');
                });
            }
        }

        keepass.previousDatabaseHash = keepass.databaseHash;
    } catch (err) {
        logError(`updateDatabaseHashToContent failed: ${err}`);
    }
};

// The features an answer advertises, each a string; an answer with none, or none at all, advertises nothing.
const featuresOf = function(response) {
    const features = response?.features;
    return Array.isArray(features) ? features.filter(feature => typeof feature === 'string') : [];
};

// Adds what continues a fill or names a frame's tab, each only while keypaste offers it; false when keypaste does not, so nothing is asked.
const addFeatureMembers = function(messageData, { continued = false, topUrl } = {}) {
    if (continued) {
        if (!keepass.features.includes(Feature.CONTINUED)) {
            return false;
        }
        messageData.continued = 'true';
    }

    if (topUrl) {
        if (!keepass.features.includes(Feature.FRAMES)) {
            return false;
        }
        messageData.topUrl = topUrl;
    }

    return true;
};

// Where and for how long keypaste said the next click in the tab may continue a fill; nothing when it named none.
const continuationOf = function(message) {
    return {
        continueSite: typeof message?.continueSite === 'string' ? message.continueSite.toLowerCase() : '',
        continueSeconds: Number(message?.continueSeconds) || 0,
    };
};

// Whether keypaste says that a login has no one-time code. Without its word that is not known.
const isCodeless = (entry) => keepass.features.includes(Feature.CODES) && entry.hasCode === 'false';

const removeDuplicateEntries = function(arr) {
    const newArray = [];

    for (const a of arr) {
        if (newArray.some(i => i.uuid === a.uuid)) {
            continue;
        }

        newArray.push(a);
    }

    return newArray;
};
