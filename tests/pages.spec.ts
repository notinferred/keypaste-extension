import { test, expect, Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { tileHue, tileLetter } from '../src/common/global.js';

const messages = JSON.parse(fs.readFileSync('src/_locales/en/messages.json', 'utf8'));
const message = (key: string) => messages[key].message;

// The extension's pages over a browser.* that answers each runtime message from answers, sends tabs' messages to tabAnswers.
const stubExtension = async (page: Page, answers: Record<string, unknown>, tabAnswers: Record<string, unknown> = {}, base = pathToFileURL('src/').toString()) => {
    await page.addInitScript(({ messages, answers, tabAnswers, base }) => {
        const getMessage = (key: string, subs?: unknown) => {
            const list = subs === undefined ? [] : Array.isArray(subs) ? subs : [ subs ];
            return (messages[key]?.message ?? '').replace(/\$(\d)/g, (_m: string, n: string) => String(list[Number(n) - 1] ?? ''));
        };
        const sent: string[] = [];
        const calls: unknown[] = [];
        Object.assign(globalThis, {
            sent,
            calls,
            chrome: { runtime: { id: 'test' } },
            browser: {
                runtime: {
                    id: 'test',
                    getURL: (path: string) => base + path,
                    getManifest: () => ({ version: '1.0.0' }),
                    sendMessage: (m: { action: string, args?: unknown }) => {
                        sent.push(m.action);
                        calls.push({ action: m.action, args: m.args ?? null });
                        const answer = answers[m.action];
                        return answer === 'pending' ? new Promise(() => {}) : Promise.resolve(answer);
                    },
                    openOptionsPage: () => Promise.resolve(),
                    onMessage: { addListener: () => {} },
                },
                i18n: { getMessage, getUILanguage: () => 'en' },
                tabs: {
                    query: () => Promise.resolve([ { id: 1, url: 'https://github.com/login' } ]),
                    sendMessage: (_id: number, m: { action: string }) => Promise.resolve(tabAnswers[m.action]),
                },
                webNavigation: { getAllFrames: () => Promise.resolve([ { frameId: 0 }, { frameId: 3 } ]) },
                storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
            },
        });
    }, { messages, answers, tabAnswers, base });
};

const STATUS = (status = {}) => ({
    keypasteAvailable: true, configured: true, associated: true, databaseClosed: false, encryptionKeyUnrecognized: false,
    error: undefined, iframeDetected: false, identifier: 'Chrome on MacBook Pro', ...status,
});

const openPopup = async (page: Page, answers: Record<string, unknown>, tabAnswers = {}) => {
    await stubExtension(page, answers, tabAnswers);
    await page.goto(pathToFileURL('src/popups/popup.html').toString());
};

test('A login takes one of seven tile hues, the same every time, and its title\'s first letter or digit', () => {
    const uuid = '0123456789abcdef0123456789abcdef';
    expect(tileHue(uuid)).toBe(tileHue(uuid.toUpperCase()));
    const hues = new Set(Array.from({ length: 50 }, (_, i) => tileHue(i.toString(16).padStart(32, '0'))));
    expect([ ...hues ].every(hue => hue >= 1 && hue <= 7)).toBe(true);
    expect(hues.size).toBe(7);
    expect(tileLetter('  github.com')).toBe('G');
    expect(tileLetter('(old) 2fa')).toBe('O');
    expect(tileLetter('…')).toBe('?');
});

test('The popup heads each state with its name and shows only that state', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() });
    await expect(page.locator('h1')).toHaveText(`${message('statePaired')} · Chrome on MacBook Pro`);
    await expect(page.locator('#configured-and-associated')).toBeVisible();
    await expect(page.locator('#lock-database-button')).toBeVisible();
    await expect(page.locator('main section:visible')).toHaveCount(1);
});

test('The popup keeps the lock button\'s place while it is hidden, so Settings does not move', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ databaseClosed: true }) });
    await expect(page.locator('h1')).toHaveText(message('stateLocked'));
    await expect(page.locator('#lock-database-button')).toBeHidden();
    const gear = await page.locator('#options-button').boundingBox();
    expect(gear?.x).toBeGreaterThan(300);
});

test('Not reaching keypaste, by its absence or a timeout, names what to do once', async ({ page }) => {
    for (const status of [ STATUS({ keypasteAvailable: false }), STATUS({ error: message('errorMessageTimeout') }) ]) {
        await openPopup(page, { get_status: status });
        await expect(page.locator('h1')).toHaveText(message('errorNotConnected'));
        await expect(page.locator('#keypaste-unreachable')).toHaveText(new RegExp(message('popupGettingStartedText').replace(/[›.]/g, '.')));
        await expect(page.getByText('Settings › Browser')).toHaveCount(1);
    }
});

test('A problem keypaste reports says to try again and keeps its detail in the tooltip', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ error: message('errorMessageDatabaseHash') }) });
    await expect(page.locator('h1')).toHaveText(message('loginListRefused'));
    await expect(page.locator('#error-problem')).toHaveAttribute('title', message('errorMessageDatabaseHash'));
});

test('A pairing that ends unpaired says so above Pair this browser', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ configured: false, associated: false }), begin_pairing: { code: '482 913' }, associate: 0 });
    await expect(page.locator('#pairing-failed')).toBeHidden();
    await page.locator('#connect-button').click();
    await expect(page.locator('#pairing-failed')).toBeVisible();
    await expect(page.locator('h1')).toHaveText(message('stateNotPaired'));
});

test('While keypaste asks, the popup shows the code and that it is waiting', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ configured: false, associated: false }), begin_pairing: { code: '482 913' }, associate: 'pending' });
    await page.locator('#connect-button').click();
    await expect(page.locator('h1')).toHaveText(message('statePairing'));
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await expect(page.locator('#checking-keypaste')).toContainText(message('pairingWaiting'));
});

test('Find login fields again says how many fields every frame found', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 1 });
    await page.locator('#redetect-fields-button').click();
    await expect(page.locator('#redetect-result')).toHaveText(message('popupRedetectFound').replace('$1', '2'));
});

test('The options page shows the pairing as rows and offers pairing only while unpaired', async ({ page }) => {
    const now = new Date();
    await stubExtension(page, { get_pairing: { id: 'Chrome on MacBook Pro', created: Date.parse('2026-11-02T10:14:00'), lastUsed: now.valueOf() } });
    await page.goto(pathToFileURL('src/options/options.html').toString());
    await expect(page.locator('#pairing-name')).toHaveText('Chrome on MacBook Pro');
    await expect(page.locator('#last-used')).toHaveText(/^Today /);
    await expect(page.locator('#paired-at')).not.toContainText(':');
    await expect(page.locator('#connect-button')).toBeHidden();
    await expect(page.locator('#version')).toHaveText('1.0.0');
});

test('The options page offers pairing while unpaired', async ({ page }) => {
    await stubExtension(page, { get_pairing: null });
    await page.goto(pathToFileURL('src/options/options.html').toString());
    await expect(page.locator('#not-paired')).toBeVisible();
    await expect(page.locator('#connect-button')).toBeVisible();
});

const CONTENT_SCRIPTS = [ 'common/browser-polyfill.min.js', 'common/global.js', 'common/sites.js', 'content/ui.js', 'content/autocomplete.js',
    'content/credential-autocomplete.js', 'content/fields.js', 'content/fill.js', 'content/form.js', 'content/icon.js',
    'content/icon-handler.js', 'content/keypaste.js', 'content/observer-helper.js', 'content/username-field.js' ];

// The page's list for an answer on a site's page, opened beside a field placed at left, its rows read through a shadow root left open.
const openList = async (page: Page, answer: Record<string, unknown>, left = 40) => {
    const extension = 'https://extension.test/';
    // The colors, which carry the list's fonts and spacing, arrive after its layout, as they may on a busy page.
    let layoutServed: () => void;
    const layout = new Promise<void>(resolve => layoutServed = resolve);
    await page.route(`${extension}**`, async route => {
        const path = new URL(route.request().url()).pathname.slice(1);
        if (path === 'css/colors.css') {
            await layout;
        }
        await route.fulfill({ path: `src/${path}` });
        if (path === 'css/autocomplete.css') {
            layoutServed();
        }
    });
    await page.route('https://site.test/', route => route.fulfill({ contentType: 'text/html',
        body: `<!doctype html><body><input id="field" style="position:absolute;top:40px;left:${left}px;width:200px"></body>` }));
    await stubExtension(page, { list_logins: answer, load_settings: {}, get_status: { keypasteAvailable: true }, is_connected: true, is_iframe_allowed: true }, {}, extension);
    await page.setViewportSize({ width: 480, height: 600 });
    await page.goto('https://site.test/');
    for (const script of CONTENT_SCRIPTS) {
        await page.addScriptTag({ path: `src/${script}` });
    }
    return page.evaluate(async () => {
        const opened = { open: Element.prototype._attachShadow };
        Element.prototype.attachShadow = function() {
            const root = opened.open.call(this, { mode: 'open' });
            Object.assign(window, { listRoot: root });
            return root;
        };
        kpxcFields.getCombination = async () => ({});
        kpxc.getFormActionUrl = () => '';
        await kpxcUserAutocomplete.open(document.getElementById('field'));
        const root = window.listRoot;
        await new Promise(resolve => setTimeout(resolve, 200));
        const container = root.querySelector('.kpxcAutocomplete-container').getBoundingClientRect();
        return {
            rows: [ ...root.querySelectorAll('.kpxcAutocomplete-action, .kpxcAutocomplete-warning, .kpxcAutocomplete-note') ]
                .map(row => [ row.textContent, row.querySelector('button')?.textContent ?? null ]),
            tiles: [ ...root.querySelectorAll('.kpxcAutocomplete-item__monogram') ].map(tile => tile.style.backgroundColor),
            left: container.left,
            right: container.right,
        };
    });
};

// A site's page holding body, and in a frame of the site frameBody when given, with the content scripts in each and the fields found.
const shortcutPage = async (page: Page, answers: Record<string, unknown>, body: string, frameBody?: string) => {
    const extension = 'https://extension.test/';
    await page.route(`${extension}**`, route => route.fulfill({ path: `src/${new URL(route.request().url()).pathname.slice(1)}` }));
    const field = 'display:block;width:240px;height:32px;margin:8px';
    const html = (inner: string) => `<!doctype html><body style="margin:0">${inner.replace(/STYLE/g, field)}</body>`;
    await page.route('https://site.test/', route => route.fulfill({ contentType: 'text/html',
        body: html(body + (frameBody ? '<iframe id="frame" src="https://site.test/frame" style="width:320px;height:200px;border:0"></iframe>' : '')) }));
    await page.route('https://site.test/frame', route => route.fulfill({ contentType: 'text/html', body: html(frameBody ?? '') }));
    await stubExtension(page, { load_settings: {}, get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        is_connected: true, is_iframe_allowed: true, ...answers }, {}, extension);
    await page.goto('https://site.test/');
    for (const frame of page.frames()) {
        for (const script of CONTENT_SCRIPTS) {
            await frame.addScriptTag({ path: `src/${script}` });
        }
        await frame.evaluate(async () => {
            await kpxc.updateDatabaseState();
            kpxc.combinations = [];
            await kpxc.initCredentialFields();
        });
    }
    return page.frames();
};

test('The fill shortcut on a page continuing the tab\'s last fill fills the next part with no list, as the key icon does', async ({ page }) => {
    const [ top ] = await shortcutPage(page, { continue_login: { uuid: '0123456789abcdef0123456789abcdef', login: '', password: 's3cret', name: 'Shop' } },
        '<form><input id="password" type="password" style="STYLE"></form>');

    const acted = await top.evaluate(() => kpxc.openFromShortcut());
    const state = await top.evaluate(() => ({ value: (document.getElementById('password') as HTMLInputElement).value, focused: document.activeElement?.id, sent }));

    expect(acted).toBe(true);
    expect(state.value).toBe('s3cret');
    expect(state.focused).toBe('password');
    expect(state.sent).toContain('continue_login');
    expect(state.sent).not.toContain('list_logins');
});

test('The fill shortcut with nothing left to continue opens the list in the page\'s first login field', async ({ page }) => {
    const [ top ] = await shortcutPage(page, { continue_login: null, list_logins: { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [] } },
        '<form><input id="password" type="password" style="STYLE"></form>');

    const acted = await top.evaluate(() => kpxc.openFromShortcut());

    expect(acted).toBe(true);
    expect(await top.evaluate(() => ({ focused: document.activeElement?.id, sent }))).toEqual(expect.objectContaining({ focused: 'password', sent: expect.arrayContaining([ 'continue_login', 'list_logins' ]) }));
});

test('On a page whose only login is in a frame, the shortcut reaches the frame asking no trust, and a frame keypaste refuses shows nothing', async ({ page }) => {
    for (const [ answer, opens ] of [
        [ { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [] }, true ],
        [ { state: 'frame-refused' }, false ],
        [ { state: 'locked' }, false ],
    ] as const) {
        const [ top, frame ] = await shortcutPage(page, { continue_login: null, list_logins: answer }, '<p>Sign in below</p>',
            '<form><input id="username" autocomplete="username" style="STYLE"><input id="password" type="password" style="STYLE"></form>');

        expect(await top.evaluate(() => kpxc.openFromShortcut())).toBe(false);
        expect(await top.evaluate(() => kpxc.openFromShortcut(true))).toBe(false);
        expect(await frame.evaluate(() => kpxc.openFromShortcut(true))).toBe(opens);

        const listed = await frame.evaluate(() => calls.filter(call => (call as { action: string }).action === 'list_logins').map(call => (call as { args: unknown[] }).args[1]));
        expect(listed).toEqual([ { askTrust: false } ]);
        expect(await frame.evaluate(() => document.activeElement?.id ?? '')).toBe(opens ? 'username' : '');
    }
});

test('The fill shortcut goes to every frame, and with none acting reaches into the top document and then each frame until one does', async ({ page }) => {
    const reached = async (answers: Record<string, boolean>) => {
        await page.goto('about:blank');
        await page.evaluate((answers) => {
            const asked: string[] = [];
            Object.assign(globalThis, { asked, browser: {
                i18n: { getMessage: (key: string) => key },
                runtime: { onMessage: { addListener: () => {} } },
                tabs: {
                    query: async () => [ { id: 7 } ],
                    sendMessage: async (_id: number, m: { reaching: boolean }, { frameId }: { frameId: number }) => {
                        asked.push(`${frameId}${m.reaching ? ' reaching' : ''}`);
                        return answers[`${frameId}${m.reaching ? ' reaching' : ''}`] ?? false;
                    },
                },
                webNavigation: { getAllFrames: async () => [ { frameId: 5 }, { frameId: 0 }, { frameId: 3 } ] },
            } });
        }, answers);
        for (const script of [ 'common/global.js', 'background/init.js' ]) {
            await page.addScriptTag({ path: `src/${script}` });
        }
        // runShortcut is the worker's script-level name, which a page's own script reaches as the worker's console does.
        return page.evaluate('runShortcut("fill_username_password").then(() => asked)');
    };

    expect(await reached({ '3': true })).toEqual([ '0', '3', '5' ]);
    expect(await reached({ '3 reaching': true })).toEqual([ '0', '3', '5', '0 reaching', '3 reaching' ]);
    expect(await reached({})).toEqual([ '0', '3', '5', '0 reaching', '3 reaching', '5 reaching' ]);
});

test('Each state of the page\'s list says what is so and offers the way forward', async ({ page }) => {
    for (const [ state, text, button ] of [
        [ 'unpaired', 'loginListNotPaired', 'loginListPair' ],
        [ 'disconnected', 'errorNotConnected', 'popupReloadButton' ],
        [ 'refused', 'loginListRefused', 'popupReloadButton' ],
        [ 'locked', 'loginListKeypasteLocked', 'loginListUnlock' ],
    ]) {
        const { rows } = await openList(page, { state });
        expect(rows).toEqual([ [ message(text) + message(button), message(button) ] ]);
    }
});

test('A frame keypaste is never asked about, and one it refused, each say so with no way forward', async ({ page }) => {
    for (const [ state, text ] of [
        [ 'frame', 'credentialsBlockedInIframe' ],
        [ 'frame-refused', 'loginListFrameRefused' ],
    ]) {
        const { rows } = await openList(page, { state });
        expect(rows).toEqual([ [ message(text), null ] ]);
    }
});

test('The page\'s list draws a warning as a row, no logins without the site again, and each login on its hue', async ({ page }) => {
    const warned = await openList(page, { state: 'unlocked', site: 'github.com', warning: 'This page\'s connection is not secure.', lockedVaults: [],
        entries: [ { name: 'GitHub', login: 'dan', uuid: '0123456789abcdef0123456789abcdef', vault: '' } ] });
    expect(warned.rows[0]).toEqual([ 'This page\'s connection is not secure.', null ]);
    expect(warned.tiles[0]).toBe(`var(--kp-tile-${tileHue('0123456789abcdef0123456789abcdef')})`);

    const empty = await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [], entries: [] });
    expect(empty.rows).toContainEqual([ message('loginListNoLogins'), null ]);
});

test('The page\'s list stays inside the viewport beside a field at its right edge', async ({ page }) => {
    const { left, right } = await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [],
        entries: [ { name: 'GitHub — personal account with a very long title that keeps going', login: 'dan', uuid: '0123456789abcdef0123456789abcdef', vault: 'Personal' } ] }, 300);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(480 - 8);
});
