'use strict';

const keepassClient = {};
keepassClient.keySize = 24;
keepassClient.messageTimeout = 500; // Milliseconds
keepassClient.nativeHostName = 'com.keypaste.browser';
keepassClient.nativePort = null;
// Settles once every request of the connection last closed has ended.
keepassClient.closing = null;
// The ports the extension closed itself, whose answers no longer count.
const closedPorts = new WeakSet();

const kpErrors = {
    UNKNOWN_ERROR: 0,
    DATABASE_NOT_OPENED: 1,
    DATABASE_HASH_NOT_RECEIVED: 2,
    CLIENT_PUBLIC_KEY_NOT_RECEIVED: 3,
    CANNOT_DECRYPT_MESSAGE: 4,
    TIMEOUT_OR_NOT_CONNECTED: 5,
    ACTION_CANCELLED_OR_DENIED: 6,
    PUBLIC_KEY_NOT_FOUND: 7,
    ASSOCIATION_FAILED: 8,
    KEY_CHANGE_FAILED: 9,
    ENCRYPTION_KEY_UNRECOGNIZED: 10,
    NO_SAVED_DATABASES_FOUND: 11,
    INCORRECT_ACTION: 12,
    EMPTY_MESSAGE_RECEIVED: 13,
    NO_URL_PROVIDED: 14,
    NO_LOGINS_FOUND: 15,

    errorMessages: {
        0: { msg: tr('errorMessageUnknown') },
        1: { msg: tr('errorMessageDatabaseNotOpened') },
        2: { msg: tr('errorMessageDatabaseHash') },
        3: { msg: tr('errorMessageClientPublicKey') },
        4: { msg: tr('errorMessageDecrypt') },
        5: { msg: tr('errorMessageTimeout') },
        6: { msg: tr('errorMessageCanceled') },
        7: { msg: tr('errorMessageEncrypt') },
        8: { msg: tr('errorMessageAssociate') },
        9: { msg: tr('errorMessageKeyExchange') },
        10: { msg: tr('errorMessageEncryptionKey') },
        11: { msg: tr('errorMessageSavedDatabases') },
        12: { msg: tr('errorMessageIncorrectAction') },
        13: { msg: tr('errorMessageEmptyMessage') },
        14: { msg: tr('errorMessageNoURL') },
        15: { msg: tr('errorMessageNoLogins') }
    },

    getError(errorCode) {
        return (this.errorMessages[errorCode] ?? this.errorMessages[this.UNKNOWN_ERROR]).msg;
    }
};

const messageBuffer = {
    buffer: [],

    addMessage(message) {
        this.buffer.push(message);
    },

    // Returns corresponding message from the response. If the response is an error,
    // return the first matching action from the buffer.
    getMessage(response) {
        const isError = Boolean(!response.nonce && response.error && response.errorCode);
        return this.buffer.find(message => {
            if (keepassClient.incrementedNonce(message.request.nonce) === response.nonce
                || (isError && message.request?.action === response?.action)) {
                // Cancel timeout
                if (message.enableTimeout) {
                    message.cancelTimeout();
                }

                return message;
            }
        });
    },

    removeMessage(message) {
        const index = this.buffer.indexOf(message);
        if (index >= 0 && index < this.buffer.length) {
            this.buffer.splice(index, 1);
        }
    },

    // Answers each request sent on a port that was closed, which nothing can answer any more, as not connected.
    dropPort(port) {
        for (const message of this.buffer.filter(pending => pending.port === port)) {
            message.cancelTimeout();
            message.resolve({
                action: message.request.action,
                error: kpErrors.getError(kpErrors.TIMEOUT_OR_NOT_CONNECTED),
                errorCode: kpErrors.TIMEOUT_OR_NOT_CONNECTED
            });
            this.removeMessage(message);
        }
    },
};

// Basic class for a message to be sent. The Promise inside the class will be resolved when
// the response to the message is received.
class Message {
    constructor(request, enableTimeout, timeoutValue) {
        this.enableTimeout = enableTimeout;
        this.request = request;
        this.timeout = undefined;

        this.timeoutValue = timeoutValue || keepassClient.messageTimeout;

        this.promise = new Promise((resolve, reject) => {
            this.reject = reject;
            this.resolve = resolve;
        });
    }

    startTimeout() {
        if (!this.enableTimeout) {
            return;
        }

        this.timeout = setTimeout(() => {
            const errorMessage = {
                action: this.request.action,
                error: kpErrors.getError(kpErrors.TIMEOUT_OR_NOT_CONNECTED),
                errorCode: kpErrors.TIMEOUT_OR_NOT_CONNECTED
            };

            keepass.isKeypasteAvailable = false;
            this.resolve(errorMessage);
        }, this.timeoutValue);
    }

    cancelTimeout() {
        this.enableTimeout = false;
        clearTimeout(this.timeout);
    }
}

//--------------------------------------------------------------------------
// Messaging
//--------------------------------------------------------------------------

keepassClient.sendNativeMessage = async function(request, enableTimeout = false, timeoutValue) {
    if (!keepassClient.nativePort) {
        logError('No native messaging port defined.');
        return;
    }

    const port = keepassClient.nativePort;
    const message = new Message(request, enableTimeout, timeoutValue);
    message.port = port;
    let earlier = [];
    await navigator.locks.request('messageBuffer', async (lock) => {
        earlier = messageBuffer.buffer.filter(pending => pending.port === port).map(pending => pending.promise);
        messageBuffer.addMessage(message);
    });

    port.postMessage(request);

    // keypaste answers one request at a time, so the wait is timed from when the requests sent before this one are answered.
    Promise.all(earlier).then(() => message.startTimeout());

    const response = await message.promise;

    // Remove a timeouted message
    if (response.error && response?.errorCode === kpErrors.TIMEOUT_OR_NOT_CONNECTED) {
        messageBuffer.removeMessage(message);
    }

    return response;
};

// Whether any request sent to keypaste still waits for its answer.
keepassClient.isWaiting = function() {
    return messageBuffer.buffer.length > 0;
};

keepassClient.handleNativeMessage = async function(response) {
    // Parse through the message buffer to find the corresponding Promise.
    await navigator.locks.request('messageBuffer', async (lock) => {
        const message = messageBuffer.getMessage(response);
        // An answer that arrived just before the extension closed its port counts as lost with it; one from a host that exited counts.
        if (message && closedPorts.has(message.port)) {
            return;
        }

        if (message) {
            message.resolve(response);
            messageBuffer.removeMessage(message);
            return;
        }

        debugLogMessage('Corresponding request not found in the message buffer for response: ', response);
    });
};

keepassClient.handleResponse = function(response, incrementedNonce, tab) {
    if (response.message && response.nonce) {
        const res = keepassClient.decrypt(response.message, response.nonce);
        if (!res) {
            keepass.handleError(tab, kpErrors.CANNOT_DECRYPT_MESSAGE);
            return undefined;
        }

        const message = nacl.util.encodeUTF8(res);
        const parsed = JSON.parse(message);

        if (keepassClient.verifyResponse(parsed, incrementedNonce)) {
            return parsed;
        }
    } else if (response.error && response.errorCode) {
        keepass.handleError(tab, response.errorCode, response.error);
    }

    return undefined;
};

keepassClient.buildRequest = function(action, encrypted, nonce, clientID, triggerUnlock = false) {
    const request = {
        action: action,
        message: encrypted,
        nonce: nonce,
        clientID: clientID
    };

    if (triggerUnlock) {
        request.triggerUnlock = 'true';
    }

    return request;
};

keepassClient.sendMessage = async function(kpAction, tab, messageData, nonce, enableTimeout = false, triggerUnlock = false, timeoutValue = undefined) {
    const request = keepassClient.buildRequest(kpAction, keepassClient.encrypt(messageData, nonce), nonce, keepass.clientID, triggerUnlock);
    if (messageData.requestID) {
        request['requestID'] = messageData.requestID;
    }

    const response = await keepassClient.sendNativeMessage(request, enableTimeout, timeoutValue);
    const incrementedNonce = keepassClient.incrementedNonce(nonce);

    return keepassClient.handleResponse(response, incrementedNonce, tab);
};

//--------------------------------------------------------------------------
// Utils
//--------------------------------------------------------------------------

keepassClient.getNonce = function() {
    return nacl.util.encodeBase64(nacl.randomBytes(keepassClient.keySize));
};

// Creates a random 8 character string for Request ID
keepassClient.getRequestId = function() {
    return Math.random().toString(16).substring(2, 10);
};

keepassClient.incrementedNonce = function(nonce) {
    const oldNonce = nacl.util.decodeBase64(nonce);
    const newNonce = oldNonce.slice(0);

    // from libsodium/utils.c
    let i = 0;
    let c = 1;
    for (; i < newNonce.length; ++i) {
        c += newNonce[i];
        newNonce[i] = c;
        c >>= 8;
    }

    return nacl.util.encodeBase64(newNonce);
};

keepassClient.getNonces = function() {
    const nonce = keepassClient.getNonce();
    const incrementedNonce = keepassClient.incrementedNonce(nonce);
    return [ nonce, incrementedNonce ];
};

keepassClient.verifyKeyResponse = function(response, key, nonce) {
    if (!response.success || !response.publicKey) {
        keepass.associated.hash = null;
        return false;
    }

    if (!keepassClient.checkNonceLength(response.nonce)) {
        logError('Invalid nonce length.');
        return false;
    }

    const reply = (response.nonce === nonce);
    if (response.publicKey && reply) {
        keepass.serverPublicKey = nacl.util.decodeBase64(response.publicKey);
        return true;
    }

    return reply;
};

keepassClient.verifyResponse = function(response, nonce, id) {
    keepass.associated.value = response.success;
    if (response.success !== 'true') {
        keepass.associated.hash = null;
        return false;
    }

    keepass.associated.hash = keepass.databaseHash;

    if (!keepassClient.checkNonceLength(response.nonce)) {
        return false;
    }

    keepass.associated.value = (response.nonce === nonce);
    if (keepass.associated.value === false) {
        logError('Nonce compare failed');
        return false;
    }

    if (id) {
        keepass.associated.value = (keepass.associated.value && id === response.id);
    }

    keepass.associated.hash = (keepass.associated.value) ? keepass.databaseHash : null;
    // The answer stands on its own: one keypaste held through an unlock comes before the vault's hash is known again.
    return keepass.associated.value;
};

keepassClient.verifyDatabaseResponse = function(response, nonce) {
    if (response.success !== 'true') {
        keepass.associated.hash = null;
        return false;
    }

    if (!keepassClient.checkNonceLength(response.nonce)) {
        logError('Invalid nonce length.');
        return false;
    }

    if (response.nonce !== nonce) {
        logError('Nonce compare failed.');
        return false;
    }

    keepass.associated.hash = response.hash;
    return response.hash !== '' && response.success === 'true';
};

keepassClient.checkNonceLength = function(nonce) {
    return nacl.util.decodeBase64(nonce).length === nacl.secretbox.nonceLength;
};

keepassClient.encrypt = function(input, nonce) {
    const messageData = nacl.util.decodeUTF8(JSON.stringify(input));
    const messageNonce = nacl.util.decodeBase64(nonce);

    if (keepass.serverPublicKey) {
        const message = nacl.box(messageData, messageNonce, keepass.serverPublicKey, keepass.keyPair.secretKey);
        if (message) {
            return nacl.util.encodeBase64(message);
        }
    }

    return '';
};

keepassClient.decrypt = function(input, nonce) {
    // An answer read as its connection closed has no key left to open it.
    if (!keepass.serverPublicKey) {
        return null;
    }

    const m = nacl.util.decodeBase64(input);
    const n = nacl.util.decodeBase64(nonce);
    const res = nacl.box.open(m, n, keepass.serverPublicKey, keepass.keyPair.secretKey);
    return res;
};

//--------------------------------------------------------------------------
// Native Messaging related
//--------------------------------------------------------------------------

keepassClient.connectToNative = function() {
    const previous = keepassClient.nativePort;
    // Each connection has keys of its own.
    keepass.serverPublicKey = '';
    if (previous) {
        closedPorts.add(previous);
        previous.disconnect();
        navigator.locks.request('messageBuffer', () => messageBuffer.dropPort(previous));
    }
    keepassClient.nativeConnect();
};

// Answers what waited on a closed port as not connected, and settles once each such request has finished, since it takes that answer to
// mean keypaste is out of reach.
const letGo = function(port) {
    keepassClient.closing = (async () => {
        await navigator.locks.request('messageBuffer', () => messageBuffer.dropPort(port));
        await new Promise(resolve => setTimeout(resolve, 0));
    })();
    return keepassClient.closing;
};

// Closes the port, so keypaste lets go of what it asks the person there, and answers what waited on it as not connected.
keepassClient.disconnectNative = function() {
    const port = keepassClient.nativePort;
    keepassClient.nativePort = null;
    keepass.isConnected = false;
    keepass.serverPublicKey = '';
    if (port) {
        closedPorts.add(port);
        port.disconnect();
    }

    return letGo(port);
};

// Opens a new connection once the requests of every one before it have ended.
keepassClient.replaceNative = async function() {
    let closing;
    do {
        if (keepassClient.nativePort) {
            keepassClient.disconnectNative();
        }
        closing = keepassClient.closing;
        await closing;
    } while (keepassClient.nativePort || closing !== keepassClient.closing);
    keepassClient.connectToNative();
};

keepassClient.nativeConnect = function() {
    console.log(`${EXTENSION_NAME}: Connecting to native messaging host ${keepassClient.nativeHostName}`);
    const port = keepassClient.nativePort = browser.runtime.connectNative(keepassClient.nativeHostName);
    port.onMessage.addListener(keepassClient.onNativeMessage);
    // The port itself, not the one the event hands over, so an exit is never taken for another port's.
    port.onDisconnect.addListener(() => onDisconnected(port));
    keepass.isConnected = true;
    return port;
};

// The host exited: nothing can answer what waits on its port any more, so each request there is answered as not connected now.
function onDisconnected(port) {
    if (port !== keepassClient.nativePort) {
        return;
    }

    keepassClient.nativePort = null;
    keepass.isConnected = false;
    const forgetState = () => {
        keepass.isDatabaseClosed = true;
        keepass.isKeypasteAvailable = false;
        keepass.associated.value = false;
        keepass.associated.hash = null;
        keepass.databaseHash = '';
    };
    forgetState();
    letGo(port).then(() => {
        // The key opens an answer that came just before the exit, which can also set the state again, so both go after it.
        if (!keepassClient.nativePort) {
            keepass.serverPublicKey = '';
            forgetState();
        }
    });

    page.clearAllLogins();
    page.forgetSubmittedLogins();
    keepass.updatePopup('cross');
    keepass.updateDatabaseHashToContent();
    logError(`Failed to connect: ${(browser.runtime.lastError === null ? 'Unknown error' : browser.runtime.lastError?.message)}`);
}

keepassClient.onNativeMessage = function(response) {
    // Handle database lock/unlock status
    if (response.action === kpActions.DATABASE_LOCKED || response.action === kpActions.DATABASE_UNLOCKED) {
        // A login a form sent waits for its bar only while keypaste stays unlocked.
        if (response.action === kpActions.DATABASE_LOCKED) {
            page.forgetSubmittedLogins();
        } else {
            page.forgetSiteNames();
        }
        keepass.updateDatabase({ locked: response.action === kpActions.DATABASE_LOCKED });
        return;
    }

    // Generic response handling
    keepassClient.handleNativeMessage(response);
};
