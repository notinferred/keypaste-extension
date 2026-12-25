import { test, expect, Page } from '@playwright/test';
import { loadSite, message, settle, wordsIn } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const FORM = `<form onsubmit="event.preventDefault()"><input id="username" autocomplete="username" ${FIELD}><input id="password" type="password" ${FIELD}></form>`;
const URL_ = 'https://site.test/';

// The real background scripts with real boxes, over a relay that answers as keypaste 1.0.2's does: one request at a time, database-unlocked before the first answer after a lock, _paired kept over a lock.
const background = async (bg: Page, site: Page | null, { locked = true, running = true, tabUrl = URL_ } = {}) => {
    await bg.route('https://background.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>b</title>' }));
    await bg.goto('https://background.test/');
    await bg.exposeFunction('toTab', async (m: unknown) => site?.evaluate(m => { window.runtimeListeners.forEach(l => l(m)); }, m));
    await bg.addScriptTag({ path: 'src/common/global.js' });
    await bg.evaluate(({ tabUrl }) => {
        const stored = { keyRing: { H: { id: 'Chrome', key: 'idkey', hash: 'H' } } };
        const listeners = [];
        Object.assign(window, {
            errors: [], tr: k => k, logError: e => window.errors.push(String(e)), debugLogMessage: () => {}, browserAction: { showDefault: () => {}, show: () => {} },
            nativeListeners: listeners, relay: { locked: true, paired: null, told: false, held: [], knocks: 0, log: [], queue: Promise.resolve() },
            browser: {
                storage: { local: { get: async d => ({ ...(typeof d === 'object' ? d : {}), ...stored }), set: async i => Object.assign(stored, i) } },
                runtime: { getURL: p => 'chrome-extension://keypaste/' + p, getManifest: () => ({ version: '1.0.3' }), lastError: null, sendMessage: async () => {},
                    connectNative: () => ({ postMessage: r => window.relayTake(r), disconnect() {}, onMessage: { addListener: l => listeners.push(l) }, onDisconnect: { addListener() {} } }) },
                tabs: { get: async id => ({ id, url: tabUrl }), sendMessage: async (id, m) => { await window.toTab(m); }, query: async q => (q.currentWindow ? [ { id: 7 } ] : []) },
            },
        });
    }, { tabUrl });
    for (const s of [ 'nacl.min.js', 'nacl-util.min.js', 'client.js', 'keepass.js', 'tabs.js', 'page.js', 'event.js' ]) {
        await bg.addScriptTag({ path: `src/background/${s}` });
    }
    await bg.evaluate(async ({ locked, running }) => {
        const r = relay, b64 = nacl.util.encodeBase64, un = nacl.util.decodeBase64;
        r.locked = locked;
        r.running = running;
        const out = m => nativeListeners.forEach(l => l(m));
        const attach = () => {
            if (r.locked) { r.told = true; return false; }
            if (r.told) { r.told = false; r.log.push('signal database-unlocked'); out({ action: 'database-unlocked' }); }
            return true;
        };
        const answer = async m => {
            const next = keepassClient.incrementedNonce(m.nonce);
            const err = (code, extra = {}) => ({ action: m.action, errorCode: String(code), error: 'e' + code, ...extra });
            if (m.action === 'change-public-keys') {
                r.keys = nacl.box.keyPair(); r.ext = un(m.publicKey); r.paired = null;
                return { action: m.action, version: '2.6.0', publicKey: b64(r.keys.publicKey), nonce: next, success: 'true' };
            }
            const inner = JSON.parse(nacl.util.encodeUTF8(nacl.box.open(un(m.message), un(m.nonce), r.ext, r.keys.secretKey)));
            const seal = f => ({ action: m.action, nonce: next, message: b64(nacl.box(nacl.util.decodeUTF8(JSON.stringify({ version: '2.6.0', success: 'true', nonce: next, ...f })), un(next), r.ext, r.keys.secretKey)) });
            const knock = m.triggerUnlock === 'true';
            r.log.push(`${m.action}${knock ? ' unlock' : ''}`);
            if (m.action === 'get-databasehash') { return attach() ? seal({ hash: 'H' }) : err(1, { keypaste: r.running ? 'locked' : 'not-running' }); }
            if (m.action === 'test-associate') {
                r.paired = null;
                if (!attach()) { return err(1); }
                r.paired = { id: inner.id };
                return seal({ hash: 'H', id: inner.id, features: [ 'fill', 'continued', 'frames' ] });
            }
            if (inner.what === 'start' && r.start) { return seal({}); }
            if (r.paired === null && knock && inner.id && inner.key) {
                if (!attach()) {
                    if (!/^https?:/.test(inner.url)) { r.log.push('hold refused: not a web page'); return err(1); }
                    // A closed keypaste is started for a request that may unlock, and then holds it.
                    r.running = true;
                    r.held.push({ id: inner.id, url: inner.url });
                    await new Promise(resolve => (r.release = resolve));
                    if (!attach()) { return err(1); }
                }
                r.paired = { id: inner.id };
            }
            if (r.paired === null) { return err(8); }
            if (!attach()) { if (knock) { r.knocks++; } return err(1); }
            if (m.action === 'set-login') { r.wrote = [ inner.answer, inner.login, inner.password, inner.url ]; return seal({ written: 'saved', uuid: 'n1' }); }
            return seal({ count: 1, entries: [ { login: 'dana', name: 'Site', uuid: 'a'.repeat(32), password: '', vault: '' } ], lockedVaults: [], site: 'site.test', warning: '', id: inner.id });
        };
        window.relayTake = m => { r.queue = r.queue.then(() => answer(m)).then(a => new Promise(res => setTimeout(() => { out(a); res(undefined); }, 5))); };
        window.lockApp = () => { r.locked = true; r.told = true; out({ action: 'database-locked' }); };
        window.unlockApp = () => { r.locked = false; r.release?.(); };
        window.ask = m => kpxcEvent.onMessage(m, { tab: { id: 7, url: 'https://site.test/' }, url: 'https://site.test/', origin: 'https://site.test', frameId: 0 });
        tabs.currentTabId = 7;
        await tabs.createTabEntry(7);
        await new Promise(res => setTimeout(res, 20));
        await keepass.reconnect(null, 5000);
        await keepass.updateDatabase();
    }, { locked, running });
};

const site = async (page: Page, bg: Page) => {
    await loadSite(page, FORM);
    await page.exposeFunction('toBackground', (m: { action: string }) => bg.evaluate(m => window.ask(m), m));
    await page.evaluate(() => {
        const local = browser.runtime.sendMessage;
        browser.runtime.sendMessage = async m => ([ 'load_settings', 'open_options' ].includes(m.action) ? local(m) : (await window.toBackground(m)) ?? undefined);
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
};
const list = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const pressUnlock = async (page: Page) => {
    await page.locator('#username').click();
    await settle(page);
    await page.getByRole('button', { name: message('loginListUnlock'), exact: true }).click();
};
const state = (bg: Page) => bg.evaluate(() => ({ held: relay.held, knocks: relay.knocks, log: relay.log, errors }));

test('A request held through an unlock answers with the page\'s logins', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null);
    const answer = await bg.evaluate(async () => {
        const asking = ask({ action: 'list_logins', args: [ '', { unlock: true } ] });
        await new Promise(resolve => setTimeout(resolve, 200));
        unlockApp();
        return asking;
    });
    expect(answer).toMatchObject({ state: 'unlocked', entries: [ { login: 'dana' } ] });
    expect((await state(bg)).held).toEqual([ { id: 'Chrome', url: URL_ } ]);
});

for (const [ when, locked ] of [ [ 'started locked', true ], [ 'locked while this browser was connected', false ] ] as const) {
    test(`Unlock in the list names the pairing and then shows the logins, when keypaste ${when}`, async ({ context, page }) => {
        const bg = await context.newPage();
        await background(bg, page, { locked });
        await site(page, bg);
        if (!locked) {
            await bg.evaluate(async () => { lockApp(); await new Promise(resolve => setTimeout(resolve, 300)); });
        }
        await pressUnlock(page);
        await expect.poll(async () => (await state(bg)).held.length).toBe(1);
        await expect(list(page)).toContainText(message('unlockingInKeypaste'));
        await expect(list(page)).not.toContainText(message('errorNotConnected'));
        await expect(list(page).getByRole('button')).toHaveCount(0);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('username');

        await bg.evaluate(() => unlockApp());
        await expect.poll(() => wordsIn(list(page))).toContain('dana');
        // Past the last word of the unlock, which must not take the list down.
        await page.waitForTimeout(700);
        await expect.poll(() => wordsIn(list(page))).toContain('dana');

        await bg.evaluate(() => lockApp());
        await expect(list(page)).toHaveCount(0);
    });
}

test('Open keypaste in the list opens a closed keypaste, which shows the logins once it is unlocked', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page, { running: false });
    await site(page, bg);
    await page.locator('#username').click();
    await expect(list(page)).toContainText(message('popupNotRunning'));
    expect((await state(bg)).held).toEqual([]);

    await settle(page);
    await page.getByRole('button', { name: message('loginListOpenKeypaste'), exact: true }).click();
    await expect.poll(async () => (await state(bg)).held).toEqual([ { id: 'Chrome', url: URL_ } ]);
    await expect(list(page)).toContainText(message('openingKeypaste'));
    await expect(list(page)).not.toContainText(message('errorNotConnected'));
    await expect(list(page).getByRole('button')).toHaveCount(0);
    await bg.evaluate(() => unlockApp());
    await expect.poll(() => wordsIn(list(page))).toContain('dana');
    await expect(page.locator('#username')).toHaveValue('');
});

test('Open keypaste on the question to save opens a closed keypaste for this pairing, and once it is unlocked looks for the username before it saves', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page, { running: false });
    await site(page, bg);
    await bg.evaluate(() => ask({ action: 'remember_submitted_login', args: [ { username: 'robin', password: 'made-up', kind: 'new', submitUrl: '' } ] }));
    const bar = page.locator('.kpxc-bar--visible');
    await expect(bar).toContainText(message('barOpenToSave'));
    expect((await state(bg)).held).toEqual([]);

    await settle(page);
    await page.getByRole('button', { name: message('loginListOpenKeypaste'), exact: true }).click();
    await expect.poll(async () => (await state(bg)).held).toEqual([ { id: 'Chrome', url: URL_ } ]);
    await expect(bar).toContainText(message('openingKeypaste'));
    await bg.evaluate(() => unlockApp());
    await expect(bar).toContainText(message('barSaved'));
    expect(await bg.evaluate(() => relay.wrote)).toEqual([ 'save', 'robin', 'made-up', URL_ ]);
    const { log } = await state(bg);
    expect(log.indexOf('get-logins')).toBeGreaterThan(log.indexOf('get-logins unlock'));
    expect(log.findIndex(line => line.startsWith('set-login'))).toBeGreaterThan(log.lastIndexOf('get-logins'));
});

test('A keypaste that opened and was not unlocked is not said to be closed', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page, { running: false });
    await site(page, bg);
    await page.locator('#username').click();
    await settle(page);
    await page.getByRole('button', { name: message('loginListOpenKeypaste'), exact: true }).click();
    await expect.poll(async () => (await state(bg)).held.length).toBe(1);
    await bg.evaluate(() => relay.release());
    await expect(list(page)).toContainText(message('loginListNotFilled'));
});

test('The popup\'s Unlock over a page that is no website asks keypaste to show its unlock', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { tabUrl: 'chrome://newtab/' });
    expect(await bg.evaluate(() => kpxcEvent.onMessage({ action: 'unlock_keypaste' }, {}))).toBe('locked');
    expect((await state(bg)).log.at(-1)).toBe('get-databasehash unlock');
    expect((await state(bg)).held).toEqual([]);
});

test('A list closed while keypaste unlocks stays closed, even when its field was pressed again meanwhile', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page);
    await site(page, bg);
    await pressUnlock(page);
    await expect.poll(async () => (await state(bg)).held.length).toBe(1);
    await page.mouse.click(700, 550);
    await expect(list(page)).toHaveCount(0);
    await page.locator('#username').click();
    await page.mouse.click(700, 550);
    await bg.evaluate(() => unlockApp());
    await page.waitForTimeout(900);
    await expect(list(page)).toHaveCount(0);
});

test('A password asked for while keypaste is locked is not lost once it unlocks', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null);
    const answer = await bg.evaluate(async () => {
        const asking = keepass.askUnlocking('generate-password', { id: 7 }, { url: 'https://site.test/' });
        await new Promise(resolve => setTimeout(resolve, 200));
        unlockApp();
        return asking;
    });
    expect(answer.message).toBeTruthy();
});

test('An answer whose nonce is not this request\'s is refused', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false });
    expect(await bg.evaluate(() => {
        const nonce = keepassClient.getNonce();
        return [ keepassClient.verifyResponse({ success: 'true', nonce }, nonce), keepassClient.verifyResponse({ success: 'true', nonce: keepassClient.getNonce() }, nonce) ];
    })).toEqual([ true, false ]);
});

test('A click in a field after keypaste was unlocked in its own window opens the list', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page);
    await site(page, bg);
    // A locked relay cannot tell the browser of an unlock, so the click's own request brings the news.
    await bg.evaluate(() => unlockApp());
    await page.locator('#username').click();
    await expect.poll(() => wordsIn(list(page))).toContain('dana');
});

test('The list a first click after an unlock opened stays through the late news of that unlock, and a lock closes it', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page);
    await site(page, bg);
    // The news reaches the page only after the click's own answer, as on a busy computer.
    await bg.evaluate(() => {
        const send = keepass.updateDatabaseHashToContent;
        keepass.updateDatabaseHashToContent = async () => {
            await new Promise(resolve => setTimeout(resolve, 400));
            await send();
            window.told = (window.told ?? 0) + 1;
        };
        unlockApp();
    });
    await page.locator('#username').click();
    await expect.poll(() => wordsIn(list(page))).toContain('dana');
    await expect.poll(() => bg.evaluate(() => window.told ?? 0)).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    expect(await wordsIn(list(page))).toContain('dana');

    await bg.evaluate(() => lockApp());
    await expect(list(page)).toHaveCount(0);
});

for (const delay of [ 0, 10, 25, 60 ]) {
    test(`A lock ${delay} ms after the unlock's answer leaves no list open`, async ({ context, page }) => {
        const bg = await context.newPage();
        await background(bg, page);
        await site(page, bg);
        await pressUnlock(page);
        await expect.poll(async () => (await state(bg)).held.length).toBe(1);
        await bg.evaluate(delay => {
            const take = relayTake;
            window.relayTake = message => {
                take(message);
                if (message.action === 'get-databasehash' && !relay.locked) {
                    window.relayTake = take;
                    setTimeout(() => lockApp(), delay);
                }
            };
            unlockApp();
        }, delay);
        await page.waitForTimeout(900);
        expect(await wordsIn(list(page))).not.toContain('dana');
    });
}

test('A click elsewhere while keypaste is still being reached calls the list off', async ({ page }) => {
    await loadSite(page, FORM, { list_logins: { state: 'unlocked', site: 'site.test', entries: [], lockedVaults: [] } });
    await page.evaluate(() => (kpxc.reconnect = () => new Promise(resolve => (window.reached = resolve))));
    await page.locator('#username').click();
    await page.mouse.click(700, 550);
    await page.evaluate(() => window.reached());
    await page.waitForTimeout(200);
    await expect(list(page)).toHaveCount(0);

    // The fill shortcut goes on to another field only when told nothing was done here.
    await page.evaluate(() => {
        window.shortcut = kpxcIcons.activate(document.querySelector('#username'), { direct: true });
    });
    await page.mouse.click(700, 550);
    await page.evaluate(() => window.reached());
    expect(await page.evaluate(() => window.shortcut)).toBe(true);

    await page.locator('#username').click();
    await page.evaluate(() => window.reached());
    await expect(list(page)).toHaveCount(1);
});

test('Clearing a tab left behind closes the logins an unlock brought', async ({ context, page }) => {
    const bg = await context.newPage();
    await background(bg, page);
    await site(page, bg);
    await pressUnlock(page);
    await expect.poll(async () => (await state(bg)).held.length).toBe(1);
    await bg.evaluate(() => unlockApp());
    await expect.poll(() => wordsIn(list(page))).toContain('dana');
    await page.waitForTimeout(300);
    await bg.evaluate(() => tabs.tabList.forEach((_tab, id) => page.clearCredentials(Number(id), true)));
    await expect(list(page)).toHaveCount(0);
});

test('A browser that holds no pairing has keypaste started by its own message, which unlock_keypaste never does for it', async ({ context }) => {
    for (const tabUrl of [ URL_, 'chrome://newtab/' ]) {
        const bg = await context.newPage();
        await background(bg, null, { running: false, tabUrl });
        const [ unlocked, started ] = await bg.evaluate(async () => {
            keepass.keyRing = {};
            const popup = { tab: { id: 7 }, url: browser.runtime.getURL('popups/popup.html') };
            const asked = async (action, args = undefined) => {
                relay.log = [];
                await kpxcEvent.onMessage({ action, args }, { ...popup });
                return relay.log;
            };
            return [ await asked('unlock_keypaste', [ 7 ]), await asked('start_keypaste') ];
        });
        expect(unlocked.filter(sent => sent.startsWith('open-keypaste') || sent.startsWith('get-logins'))).toEqual([]);
        expect(started).toEqual([ 'open-keypaste' ]);
        expect(await bg.evaluate(() => relay.running)).toBe(false);
        await bg.close();
    }
});

for (const replaced of [ false, true ]) {
    test(`A start leaves a browser that holds no pairing not associated once keypaste is unlocked, over ${replaced ? 'a connection made since' : 'the same connection'}`, async ({ context }) => {
        const bg = await context.newPage();
        await background(bg, null, { running: false });
        const result = await bg.evaluate(async replaced => {
            keepass.keyRing = {};
            relay.start = true;
            const popup = { tab: { id: 7 }, url: browser.runtime.getURL('popups/popup.html') };
            const answer = await kpxcEvent.onMessage({ action: 'start_keypaste' }, { ...popup });
            const port = keepassClient.nativePort;
            if (replaced) {
                await keepass.reconnect();
            }
            // A new host has no word of a lock to take back, so it says nothing of the unlock.
            relay.locked = false;
            relay.told = !replaced;
            const { associated, paired, databaseClosed } = await kpxcEvent.onMessage({ action: 'get_status' }, { ...popup });
            return { answer, isReplaced: port !== keepassClient.nativePort, associated: Boolean(associated), paired, databaseClosed };
        }, replaced);
        expect(result).toEqual({ answer: { state: 'done' }, isReplaced: replaced, associated: false, paired: false, databaseClosed: false });
    });
}
