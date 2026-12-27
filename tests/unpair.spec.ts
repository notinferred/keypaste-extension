import { test, expect, Page } from '@playwright/test';

const OWN_URL = 'chrome-extension://test/options/options.html';
const OWN = { url: OWN_URL, tab: { id: 7, url: OWN_URL } };
const SITE = { url: 'https://site.test/', origin: 'https://site.test', frameId: 0, tab: { id: 8, url: 'https://site.test/' } };
const ASKED = [ { id: 'Chrome on laptop', created: 1 } ];

/**
 * The whole background over a keypaste that speaks the sealed protocol. window.ask sends a message as a sender would, window.seen
 * holds each request keypaste got, window.hold names an action it answers only at window.release(), window.mute one it never answers, window.slowness how many ms an answer takes, and storage writes land late, in order.
 */
const startBackground = async (page: Page, { locked = false, paired = true, toolbar = false, kept = {}, menuFails = false }: { locked?: boolean, paired?: boolean, toolbar?: boolean, kept?: object, menuFails?: boolean } = {}) => {
    await page.route('https://background.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Background</title>' }));
    await page.goto('https://background.test/');
    await page.addScriptTag({ path: 'src/common/global.js' });
    await page.evaluate(({ paired, locked, kept, menuFails }) => {
        const stored: Record<string, any> = paired ? { keyRing: { h1: { id: 'Chrome on laptop', key: 'OLD-KEY', hash: 'h1', created: 1, lastUsed: 2 } } } : {};
        Object.assign(stored, kept);
        const listeners: Record<string, any> = {};
        const event = (name: string) => ({ addListener: (listener: unknown) => (listeners[name] = listener) });
        Object.assign(window, { stored, locked, listeners, seen: [], hold: '', failWrites: false, tr: (key: string) => key, logError: () => {}, debugLogMessage: () => {},
            browserAction: { showDefault: async () => {}, useScheme: () => {}, restoreInk: async () => {} } });

        let writes: Promise<unknown> = Promise.resolve();
        const set = (items: object) => {
            const copy = structuredClone(items);
            return window.failWrites ? Promise.reject(new Error('Disk full'))
                : (writes = writes.then(() => new Promise(resolve => setTimeout(() => resolve(Object.assign(stored, copy)), 30))));
        };
        const get = async (wanted: any = {}) => structuredClone(typeof wanted === 'string' ? { [wanted]: stored[wanted] } : { ...wanted, ...stored });

        const connectNative = () => {
            const server = nacl.box.keyPair();
            const on: Record<string, any> = {};
            let client: Uint8Array;
            let open = true;
            const send = (answer: object) => setTimeout(() => open && on.message(answer), 5);
            const port = {
                onMessage: { addListener: (listener: unknown) => (on.message = listener) },
                onDisconnect: { addListener: (listener: unknown) => (on.disconnect = listener) },
                disconnect: () => (open = false),
                exit: () => {
                    open = false;
                    on.disconnect({});
                },
                postMessage: (request: any) => {
                    const nonce = keepassClient.incrementedNonce(request.nonce);
                    if (request.action === window.mute) {
                        return;
                    }

                    if (request.action === 'change-public-keys') {
                        client = nacl.util.decodeBase64(request.publicKey);
                        send({ action: request.action, publicKey: nacl.util.encodeBase64(server.publicKey), nonce, success: 'true' });
                        return;
                    }

                    const asked = JSON.parse(nacl.util.encodeUTF8(nacl.box.open(nacl.util.decodeBase64(request.message), nacl.util.decodeBase64(request.nonce), client, server.secretKey)));
                    window.seen.push({ action: request.action, key: asked.key, unlock: request.triggerUnlock === 'true' });
                    const answer = () => {
                        const reply = { hash: 'h1', id: asked.id ?? 'New pairing', entries: [], nonce, success: 'true' };
                        const box = nacl.box(nacl.util.decodeUTF8(JSON.stringify(reply)), nacl.util.decodeBase64(nonce), client, server.secretKey);
                        // At once when released, so the answer is delivered before the port closes.
                        on.message({ action: request.action, nonce, message: nacl.util.encodeBase64(box) });
                    };
                    if (request.action === window.hold) {
                        window.release = answer;
                    } else if (window.locked) {
                        send({ action: request.action, error: 'locked', errorCode: '1', keypaste: 'locked' });
                    } else {
                        setTimeout(() => open && answer(), window.slowness ?? 5);
                    }
                },
            };
            return window.port = port;
        };

        Object.assign(window, { browser: {
            storage: { local: { get, set } },
            runtime: { getManifest: () => ({ version: '1.0.0' }), getPlatformInfo: async () => ({ os: 'linux' }), getURL: (path: string) => `chrome-extension://test/${path}`, sendMessage: async () => {}, lastError: null,
                onInstalled: event('installed'), onMessage: event('message'), connectNative },
            tabs: { sendMessage: async () => {}, query: async () => [], get: async () => undefined,
                onActivated: event('activated'), onCreated: event('created'), onRemoved: event('removed'), onUpdated: event('updated') },
            webNavigation: { onCommitted: event('committed') },
            commands: { onCommand: event('command') },
            contextMenus: { onClicked: event('clicked'), removeAll: async () => { if (menuFails) { throw new Error('No menu'); } }, create: async () => {} },
        } });
        window.ask = (action: string, sender: object, args?: unknown[]) => listeners.message({ action, args }, structuredClone(sender));
        window.until = async (holds: () => boolean) => {
            while (!holds()) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }
        };
    }, { paired, locked, kept, menuFails });
    if (toolbar) {
        // The real toolbar: window.icons holds each icon it was given, window.toolbar each tab's now and window.counts its text.
        await page.evaluate(() => {
            delete window.browserAction;
            Object.assign(window, { icons: [], toolbar: {}, counts: {}, gone: [] });
            const set = (tabId: number, apply: () => void) => (window.gone.includes(tabId) ? Promise.reject(new Error(`No tab with id: ${tabId}`)) : Promise.resolve(apply()));
            Object.assign(browser, { action: {
                setIcon: ({ path, tabId }) => set(tabId, () => (window.icons.push(path[16]), window.toolbar[tabId] = path[16].replace('/icons/toolbar-dark', ''))),
                setBadgeText: ({ text, tabId }) => set(tabId, () => (window.counts[tabId] = text)),
                setBadgeBackgroundColor: ({ tabId }) => set(tabId, () => {}),
            } });
            // The tab in front of each of two windows, the first being the current one, and one behind it.
            window.fronts = [ 7, 8 ];
            browser.tabs.query = async ({ active, currentWindow }) => (active ? window.fronts.slice(0, currentWindow ? 1 : 2) : [ ...window.fronts, 9 ]).map(id => ({ id }));
            window.stored.toolbarInk = 'dark';
        });
    }
    for (const script of [ 'nacl.min.js', 'nacl-util.min.js', ...(toolbar ? [ 'browserAction.js' ] : []), 'client.js', 'keepass.js', 'tabs.js', 'page.js', 'never-sites.js', 'event.js', 'init.js' ]) {
        await page.addScriptTag({ path: `src/background/${script}` });
    }
    await page.waitForFunction((locked) => keepass.serverPublicKey && (locked ? window.seen.length > 0 : keepass.databaseHash) && !keepassClient.isWaiting(), locked);
};

test('Never-save choices of an earlier version are upgraded though a later step of the start fails', async ({ page }) => {
    await startBackground(page, { kept: { neverSave: [ { site: 'old.test', added: 1 } ] }, menuFails: true });
    expect(await page.evaluate(() => window.stored.neverSave)).toEqual([ { site: 'old.test', added: 1, url: 'https://old.test' } ]);
});

// The names of the pairings held once every connection and write has settled.
const held = async (page: Page) => {
    await page.evaluate(() => keepass.endingWaits);
    await page.waitForFunction(() => keepass.isConnected && !keepassClient.isWaiting());
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)));
    return page.evaluate(() => [ window.stored.keyRing, keepass.keyRing ].map(ring => Object.values(ring ?? {}).map((pairing: any) => pairing.id)));
};

for (const [ what, action, args, order ] of [
    [ 'a page\'s logins are answered', 'list_logins', [ '', {} ], 'before' ],
    [ 'a page\'s logins are answered', 'list_logins', [ '', {} ], 'after' ],
    [ 'keypaste says Pair was pressed', 'associate', [], 'before' ],
    [ 'keypaste says Pair was pressed', 'associate', [], 'after' ],
] as const) {
    test(`An unpair stands though ${what} just ${order} it`, async ({ page }) => {
        await startBackground(page);
        await page.evaluate(async ({ OWN, SITE, ASKED, action, args, order }) => {
            window.hold = action === 'associate' ? 'associate' : 'get-logins';
            if (action === 'associate') {
                keepass.associated = { value: false, hash: null };
                args = [ (await window.ask('begin_pairing', OWN)).code ];
            }
            const asking = window.ask(action, action === 'associate' ? OWN : SITE, args);
            await window.until(() => window.release);
            if (order === 'before') {
                window.release();
            }
            // The handler itself, as a message already past the background's start reaches it in the same turn.
            const unpairing = kpxcEvent.messageHandlers.unpair(OWN.tab, ASKED, OWN);
            if (order === 'after') {
                window.release();
            }
            await Promise.all([ unpairing, asking ]);
        }, { OWN, SITE, ASKED, action, args: [ ...args ], order });
        expect(await held(page)).toEqual([ [], [] ]);
    });
}

test('An unpair the browser cannot store fails and keeps the pairing', async ({ page }) => {
    await startBackground(page);
    const failed = await page.evaluate(async ({ OWN, ASKED }) => {
        window.failWrites = true;
        const failed = await window.ask('unpair', OWN, ASKED).then(() => false, () => true);
        window.failWrites = false;
        return failed;
    }, { OWN, ASKED });
    expect(failed).toBe(true);
    expect(await held(page)).toEqual([ [ 'Chrome on laptop' ], [ 'Chrome on laptop' ] ]);
});

test('An unpair asked about another pairing, or none, changes nothing', async ({ page }) => {
    await startBackground(page);
    for (const args of [ [ { id: 'Chrome on laptop', created: 9 } ], [ { id: 'Chrome', created: 1 } ], [], undefined ]) {
        expect(await page.evaluate(({ OWN, args }) => window.ask('unpair', OWN, args), { OWN, args })).toBe(false);
    }
    expect(await held(page)).toEqual([ [ 'Chrome on laptop' ], [ 'Chrome on laptop' ] ]);
});

test('An unpair ends a pairing that waits for the unlock, so nothing asks to pair once keypaste opens', async ({ page }) => {
    await startBackground(page, { locked: true });
    const result = await page.evaluate(async ({ OWN, ASKED }) => {
        const { code } = await window.ask('begin_pairing', OWN);
        const pairing = window.ask('associate', OWN, [ code ]);
        await window.until(() => keepass.unlockWaits > 0);
        await window.ask('unpair', OWN, ASKED);
        // The setup page looks meanwhile, and its new connection must not carry the old pairing on.
        const look = window.ask('get_setup_status', OWN);
        window.locked = false;
        const paired = await pairing;
        await look;
        return { paired, asked: window.seen.filter((request: any) => request.action === 'associate').length };
    }, { OWN, ASKED });
    expect(result).toEqual({ paired: 0, asked: 0 });
    expect(await held(page)).toEqual([ [], [] ]);
});

test('After an unpair no request names the forgotten pairing, though a save waited on the unlock', async ({ page }) => {
    await startBackground(page, { locked: true });
    await page.evaluate(async ({ OWN, SITE, ASKED }) => {
        keepass.writeLogin(SITE.tab, [ 'set-login', SITE.url, '', { login: 'dana', password: 'typed-1', answer: 'save' } ]);
        await window.ask('unpair', OWN, ASKED);
        window.before = window.seen.length;
    }, { OWN, SITE, ASKED });
    await held(page);
    expect(await page.evaluate(() => window.seen.slice(window.before).filter((request: any) => request.key === 'OLD-KEY'))).toEqual([]);
});

test('The setup page looking as an unpair connects again leaves a working connection', async ({ page }) => {
    await startBackground(page);
    await page.evaluate(async ({ OWN, ASKED }) => {
        await Promise.all([ window.ask('unpair', OWN, ASKED), window.ask('get_setup_status', OWN), window.ask('get_setup_status', OWN) ]);
    }, { OWN, ASKED });
    await held(page);
    expect(await page.evaluate((OWN) => window.ask('get_setup_status', OWN), OWN))
        .toMatchObject({ paired: false, associated: false, keypasteAvailable: true, databaseClosed: false });
});

test('A website\'s content script, or a sender that only looks like the extension, gets nothing of the pairing', async ({ page }) => {
    await startBackground(page);
    const urls = [ SITE.url, 'https://chrome-extension://test/', 'chrome-extension://testing/', 'chrome-extension://test', 'blob:chrome-extension://test/x', 'https://site.test/?chrome-extension://test/', undefined ];
    const answers = await page.evaluate(async ({ urls, SITE, ASKED }) => {
        const answers = [];
        for (const url of urls) {
            for (const action of [ 'unpair', 'get_pairing', 'get_setup_status' ]) {
                answers.push(await window.ask(action, { ...SITE, url }, ASKED));
            }
            answers.push((await window.ask('begin_pairing', { ...SITE, url })).code);
        }
        return answers.filter(answer => answer !== undefined);
    }, { urls, SITE, ASKED });
    expect(answers).toEqual([]);
    expect(await page.evaluate(() => keepass.pairing ?? null)).toBeNull();
    expect(await page.evaluate((OWN) => window.ask('get_pairing', OWN), OWN)).toEqual({ id: 'Chrome on laptop', created: 1, lastUsed: 2 });
});

const LISTED = [ '', {} ];

test('An answer that came just before keypaste\'s host exited still counts, and leaves the browser disconnected', async ({ page }) => {
    await startBackground(page);
    const result = await page.evaluate(async (SITE) => {
        window.hold = 'set-login';
        const saving = keepass.writeLogin(SITE.tab, [ 'set-login', SITE.url, '', { login: 'dana', password: 'typed-1', answer: 'save' } ]);
        await window.until(() => window.release);
        window.release();
        window.port.exit();
        const { state } = await saving;
        window.hold = '';

        await keepass.reconnect();
        window.release = null;
        window.hold = 'get-databasehash';
        const looking = keepass.getDatabaseHash(SITE.tab);
        await window.until(() => window.release);
        window.release();
        window.port.exit();
        await looking;
        await new Promise(resolve => setTimeout(resolve, 20));
        return { state, available: keepass.isKeypasteAvailable, closed: keepass.isDatabaseClosed, hash: keepass.databaseHash, key: keepass.serverPublicKey };
    }, SITE);
    expect(result.state).toBe('done');
    expect(result).toMatchObject({ available: false, closed: true, hash: '', key: '' });
});

test('The exit of a host already replaced ends nothing on the new connection', async ({ page }) => {
    await startBackground(page);
    const state = await page.evaluate(async ({ SITE, LISTED }) => {
        const replaced = window.port;
        await keepass.reconnect();
        window.hold = 'get-logins';
        const asking = window.ask('list_logins', SITE, LISTED);
        await window.until(() => window.release);
        replaced.exit();
        await new Promise(resolve => setTimeout(resolve, 20));
        window.release();
        return Promise.race([ asking.then((answer: any) => answer.state), new Promise(resolve => setTimeout(() => resolve('hung'), 2000)) ]);
    }, { SITE, LISTED });
    expect(state).toBe('unlocked');
});

test('A reconnect in the middle of open requests ends each of them and leaves a connection that answers', async ({ page }) => {
    await startBackground(page);
    for (const after of [ 0, 2, 6, 12, 20 ]) {
        const result = await page.evaluate(async ({ SITE, LISTED, after }) => {
            const asking = Array.from({ length: 4 }, () => window.ask('list_logins', SITE, LISTED));
            const status = window.ask('get_status', SITE);
            await new Promise(resolve => setTimeout(resolve, after));
            const ended = await Promise.race([ Promise.all([ ...asking, status, keepass.reconnect(), keepass.reconnect() ]).then(() => true),
                new Promise(resolve => setTimeout(() => resolve(false), 3000)) ]);
            return { ended, connected: keepass.isConnected, waiting: keepassClient.isWaiting(), next: (await window.ask('list_logins', SITE, LISTED)).state };
        }, { SITE, LISTED, after });
        expect(result, `${after} ms in`).toEqual({ ended: true, connected: true, waiting: false, next: 'unlocked' });
    }
});

test('An unpair whose write fails after a new pairing was made leaves the new one alone', async ({ page }) => {
    await startBackground(page);
    await page.evaluate(async ({ OWN, ASKED }) => {
        const { set } = browser.storage.local;
        let fail: (err: Error) => void;
        browser.storage.local.set = () => new Promise((_resolve, reject) => (fail = reject));
        const unpairing = window.ask('unpair', OWN, ASKED).catch(() => {});
        await window.until(() => fail);
        browser.storage.local.set = set;
        keepass.saveKey('h2', 'New pairing', 'NEW-KEY');
        fail(new Error('Disk full'));
        await unpairing;
    }, { OWN, ASKED });
    expect(await held(page)).toEqual([ [ 'New pairing' ], [ 'New pairing' ] ]);
});

for (const silent of [ 'get-databasehash', 'test-associate' ]) {
    test(`A status look is answered though the new connection never answers ${silent}`, async ({ page }) => {
        await startBackground(page);
        const answered = await page.evaluate(async ({ OWN, silent }) => {
            window.hold = silent;
            keepass.cancelWaiting(OWN.tab);
            return Promise.race([ window.ask('get_setup_status', OWN).then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 8000)) ]);
        }, { OWN, silent });
        expect(answered).toBe(true);
    });
}

test('A website\'s content script learns no pairing\'s name from any status', async ({ page }) => {
    await startBackground(page);
    const said = await page.evaluate(async (SITE) => JSON.stringify([ await window.ask('get_status', SITE, [ true ]), await window.ask('get_status', SITE),
        await window.ask('get_connected_database', SITE), await window.ask('reconnect', SITE) ]), SITE);
    expect(said).toContain('"associated":true');
    expect(said).not.toContain('Chrome on laptop');
});

test('Cancel while a pairing waits for its connection asks for no unlock after it', async ({ page }) => {
    await startBackground(page, { locked: true, paired: false });
    for (let after = 0; after <= 40; after += 4) {
        const result = await page.evaluate(async ({ OWN, after }) => {
            const { code } = await window.ask('begin_pairing', OWN);
            keepass.reconnect();
            const pairing = window.ask('associate', OWN, [ code ]);
            await new Promise(resolve => setTimeout(resolve, after));
            const before = window.seen.length;
            keepass.cancelWaiting(OWN.tab);
            const answer = await pairing;
            await keepass.endingWaits;
            await new Promise(resolve => setTimeout(resolve, 100));
            return { answer, unlocks: window.seen.slice(before).filter((request: any) => request.unlock).length, waits: keepass.unlockWaits };
        }, { OWN, after });
        expect(result, `${after} ms in`).toEqual({ answer: 0, unlocks: 0, waits: 0 });
    }
});

for (const mute of [ 'change-public-keys', 'get-databasehash', 'test-associate' ]) {
    test(`A keypaste that never answers ${mute} hangs no status, list or code`, async ({ page }) => {
        await startBackground(page);
        const hung = await page.evaluate(async ({ OWN, SITE, mute }) => {
            window.mute = mute;
            const hung: string[] = [];
            const ends = (what: string, asked: Promise<unknown>) => Promise.race([ asked.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 5000)) ])
                .then(ended => ended || hung.push(what));
            // The list first, while the connection still counts as open.
            await ends('list', window.ask('list_logins', SITE, [ '', {} ]));
            await ends('reconnect', keepass.reconnect());
            await ends('list again', window.ask('list_logins', SITE, [ '', {} ]));
            await ends('status', window.ask('get_status', OWN));
            await ends('setup', window.ask('get_setup_status', OWN));
            await ends('code', window.ask('begin_pairing', OWN));
            return hung;
        }, { OWN, SITE, mute });
        expect(hung).toEqual([]);
    });
}

test('A keypaste slow to answer still lists a page\'s logins, then and after', async ({ page }) => {
    await startBackground(page);
    const states = await page.evaluate(async (SITE) => {
        await keepass.reconnect();
        window.slowness = 700;
        const slow = await window.ask('list_logins', SITE, [ '', {} ]);
        window.slowness = 5;
        await new Promise(resolve => setTimeout(resolve, 800));
        return [ slow.state, (await window.ask('list_logins', SITE, [ '', {} ])).state ];
    }, SITE);
    expect(states).toEqual([ 'unlocked', 'unlocked' ]);
});

test('A reconnect that finds keypaste locked tells the popup its logins may no longer be shown, and one that finds it open does not', async ({ page }) => {
    await startBackground(page);
    // The background's own start clears once too.
    await held(page);
    const told = await page.evaluate(async () => {
        const told: string[][] = [];
        for (const locked of [ false, true ]) {
            const said: string[] = [];
            browser.runtime.sendMessage = async ({ action }: { action: string }) => said.push(action);
            const reconnecting = keepass.reconnect();
            window.locked = locked;
            await reconnecting;
            told.push(said);
        }
        return told;
    });
    expect(told).toEqual([ [], [ 'logins_cleared' ] ]);
});

test('While keypaste asks about a pairing its code is in the status of the extension\'s own pages alone, and its end is told without it', async ({ page }) => {
    await startBackground(page, { paired: false });
    const result = await page.evaluate(async ({ OWN, SITE }) => {
        const POPUP = { url: browser.runtime.getURL('popups/popup.html') };
        const told: object[] = [];
        window.hold = 'associate';
        const { code } = await window.ask('begin_pairing', OWN);
        const pairing = window.ask('associate', OWN, [ code ]);
        await window.until(() => window.release);
        browser.runtime.sendMessage = async (message: object) => told.push(message);
        const status = (sender: object, args?: unknown[]) => Promise.race([ window.ask('get_status', sender, args), new Promise(resolve => setTimeout(() => resolve('hung'), 2000)) ]);
        const own = [ await status(POPUP, [ true ]), await status(POPUP), await status(OWN) ].map((answer: any) => answer.pairing?.code === code);
        const others = JSON.stringify([ await status(SITE, [ true ]), await status(SITE), await status({ ...SITE, url: 'https://chrome-extension://test/' }), await status({ ...SITE, url: undefined }) ]);
        window.release();
        await pairing;
        return { own, leaked: others.includes(code) || others.includes('pairing'), others, told, after: 'pairing' in (await status(POPUP) as object) };
    }, { OWN, SITE });
    expect(result.others).not.toContain('hung');
    expect(result).toMatchObject({ own: [ true, true, true ], leaked: false, told: [ { action: 'pairing_ended' } ], after: false });
});

for (const [ state, icon, options ] of [
    [ 'open and paired', 'toolbar-dark-16.png', {} ],
    [ 'open and not paired', 'toolbar-dark-unpaired-16.png', { paired: false } ],
    [ 'locked', 'toolbar-dark-locked-16.png', { locked: true } ],
] as const) {
    test(`The toolbar shows keypaste ${state} once a page asks, and out of reach once its host has exited`, async ({ page }) => {
        await startBackground(page, { ...options, toolbar: true });
        const iconOnceAsked = () => page.evaluate(async (SITE) => {
            await window.ask('get_status', SITE, []);
            return window.icons.at(-1);
        }, SITE);
        await expect.poll(iconOnceAsked).toBe(`/icons/${icon}`);
        await page.evaluate(() => {
            browser.runtime.connectNative = () => { throw new Error('No such host'); };
            window.port.exit();
        });
        await expect.poll(iconOnceAsked).toBe('/icons/toolbar-dark-disconnected-16.png');
    });
}

const PLAIN = '-16.png';
const LOCKED = '-locked-16.png';
const UNPAIRED = '-unpaired-16.png';
const DISCONNECTED = '-disconnected-16.png';
const toolbar = (page: Page) => page.evaluate(() => window.toolbar);

for (const [ state, icon, options ] of [ [ 'open and paired', PLAIN, {} ], [ 'open and not paired', UNPAIRED, { paired: false } ], [ 'locked', LOCKED, { locked: true } ] ] as const) {
    test(`With no page to ask, the toolbar of each window's tab shows keypaste ${state} as the browser starts, and each change after`, async ({ page }) => {
        await startBackground(page, { ...options, toolbar: true });
        await expect.poll(() => toolbar(page)).toEqual({ 7: icon, 8: icon });
        const asked = await page.evaluate(() => window.seen.length);
        await page.evaluate(() => keepass.updateToolbar());
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
        // Drawing it asks keypaste nothing.
        expect(await page.evaluate(() => window.seen.length)).toBe(asked);

        const tell = (locked: boolean) => page.evaluate((locked) => {
            window.locked = locked;
            keepassClient.onNativeMessage({ action: locked ? 'database-locked' : 'database-unlocked' });
        }, locked);
        const open = icon === LOCKED ? PLAIN : icon;
        await tell(false);
        await expect.poll(() => toolbar(page)).toEqual({ 7: open, 8: open });
        await tell(true);
        await expect.poll(() => toolbar(page)).toEqual({ 7: LOCKED, 8: LOCKED });
        await page.evaluate(() => {
            browser.runtime.connectNative = () => { throw new Error('No such host'); };
            window.port.exit();
        });
        await expect.poll(() => toolbar(page)).toEqual({ 7: DISCONNECTED, 8: DISCONNECTED });
    });
}

test('A lock takes each tab\'s count of logins off the toolbar, and a tab closed meanwhile stops no other', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await startBackground(page, { toolbar: true });
    await page.evaluate(async () => {
        for (const id of [ 7, 8, 9 ]) {
            await tabs.createTabEntry(id);
            await kpxcEvent.onLoginCount({ id }, [ id ]);
        }
    });
    expect(await page.evaluate(() => window.counts)).toEqual({ 7: '7', 8: '8', 9: '9' });
    await page.evaluate(() => {
        window.gone = [ 7 ];
        window.locked = true;
        keepassClient.onNativeMessage({ action: 'database-locked' });
    });
    await expect.poll(() => page.evaluate(() => [ window.toolbar[8], window.counts[8] ])).toEqual([ LOCKED, '' ]);
    // The tab behind shows its own state once it comes to the front.
    await page.evaluate(() => {
        browser.tabs.get = async id => ({ id, status: 'complete' });
        return tabs.onActivated({ tabId: 9 });
    });
    await expect.poll(() => page.evaluate(() => [ window.toolbar[9], window.counts[9] ])).toEqual([ LOCKED, '' ]);
    expect(errors).toEqual([]);
});

test('Pairing takes the unpaired mark off the tab of each window', async ({ page }) => {
    await startBackground(page, { paired: false, toolbar: true });
    await expect.poll(() => toolbar(page)).toEqual({ 7: UNPAIRED, 8: UNPAIRED });
    await page.evaluate(async (OWN) => {
        const { code } = await window.ask('begin_pairing', OWN);
        await window.ask('associate', OWN, [ code ]);
    }, OWN);
    await expect.poll(() => toolbar(page)).toEqual({ 7: PLAIN, 8: PLAIN });
});

test('Try again shows on the tab of each window that keypaste is back', async ({ page }) => {
    await startBackground(page, { toolbar: true });
    await expect.poll(() => toolbar(page)).toEqual({ 7: PLAIN, 8: PLAIN });
    await page.evaluate(() => {
        const { connectNative } = browser.runtime;
        window.bringBack = () => (browser.runtime.connectNative = connectNative);
        browser.runtime.connectNative = () => { throw new Error('No such host'); };
        window.port.exit();
    });
    await expect.poll(() => toolbar(page)).toEqual({ 7: DISCONNECTED, 8: DISCONNECTED });
    await page.evaluate((SITE) => {
        window.bringBack();
        return window.ask('reconnect', SITE);
    }, SITE);
    await expect.poll(() => toolbar(page)).toEqual({ 7: PLAIN, 8: PLAIN });
});

test('A change between the browser\'s light and dark scheme redraws the tab of each window', async ({ page }) => {
    await startBackground(page, { toolbar: true });
    await expect.poll(() => toolbar(page)).toEqual({ 7: PLAIN, 8: PLAIN });
    await page.evaluate((SITE) => window.ask('color_scheme', SITE, [ true ]), SITE);
    const light = `/icons/toolbar-light${PLAIN}`;
    await expect.poll(() => toolbar(page)).toEqual({ 7: light, 8: light });
});
