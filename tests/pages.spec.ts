import { test, expect, Page } from '@playwright/test';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CONTENT_SCRIPTS, message, stubExtension } from './extension-stub';

const STATUS = (status = {}) => ({
    keypasteAvailable: true, configured: true, associated: true, databaseClosed: false, encryptionKeyUnrecognized: false,
    error: undefined, iframeDetected: false, identifier: 'Chrome on MacBook Pro', ...status,
});

const openPopup = async (page: Page, answers: Record<string, unknown>, tabAnswers = {}) => {
    await stubExtension(page, answers, tabAnswers);
    await page.goto(pathToFileURL('src/popups/popup.html').toString());
};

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

test('The popup tells locked, not running and not paired apart', async ({ page }) => {
    for (const [ status, view, heading ] of [
        [ STATUS({ databaseClosed: true }), '#database-not-opened', 'stateLocked' ],
        [ STATUS({ databaseClosed: true, keypasteRunning: false }), '#keypaste-not-running', 'stateNotRunning' ],
        [ STATUS({ databaseClosed: true, configured: false, associated: false, paired: false }), '#not-configured', 'stateNotPaired' ],
        [ STATUS({ configured: false, associated: false, paired: false }), '#not-configured', 'stateNotPaired' ],
    ] as const) {
        await openPopup(page, { get_status: status });
        await expect(page.locator('h1')).toHaveText(message(heading));
        await expect(page.locator(view)).toBeVisible();
        await expect(page.locator('main section:visible')).toHaveCount(1);
    }
    await expect(page.locator('#keypaste-not-running')).toBeHidden();
});

test('While a request waits on an unlock the popup says Waiting for keypaste and asks keypaste nothing, then updates itself', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ unlockWaiting: true }) });
    await expect(page.locator('#unlocking')).toContainText(message('unlockingInKeypaste'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'get_status').map(m => m.args ?? []))).toEqual([ [ true ] ]);

    await page.evaluate(() => {
        window.answers.get_status = { ...window.answers.get_status, unlockWaiting: false };
        window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting: false }));
    });
    await expect(page.locator('h1')).toHaveText(`${message('statePaired')} · Chrome on MacBook Pro`);
});

test('Pairing a locked keypaste is one step: the popup shows Waiting for keypaste, then the code while keypaste asks', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ databaseClosed: true, configured: false, associated: false, paired: false }), begin_pairing: { code: '482 913' }, associate: 'pending' });
    await page.locator('#connect-button').click();
    await page.evaluate(() => {
        window.answers.get_status = { ...window.answers.get_status, unlockWaiting: true };
        window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting: true }));
    });
    await expect(page.locator('#unlocking')).toBeVisible();
    await page.evaluate(() => window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting: false })));
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await expect(page.locator('h1')).toHaveText(message('statePairing'));
});

test('Find login fields again says how many fields every frame found', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 1 });
    await page.locator('#redetect-fields-button').click();
    await expect(page.locator('#redetect-result')).toHaveText(message('popupRedetectFound', [ 2 ]));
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

test('The options page lists the sites set to Never for this site, and Remove takes one off', async ({ page }) => {
    await stubExtension(page, { get_pairing: null, get_never_sites: [ { site: 'app.example.com', added: Date.parse('2026-11-02T10:14:00') } ], remove_never_site: true });
    await page.goto(pathToFileURL('src/options/options.html').toString());
    await expect(page.locator('#never-sites')).toContainText('app.example.com');
    await page.evaluate(() => (window.answers.get_never_sites = []));
    await page.getByRole('button', { name: `${message('optionsNeverRemove')} app.example.com` }).click();
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'remove_never_site').map(m => m.args))).toEqual([ [ 'app.example.com' ] ]);
    await expect(page.locator('#never-sites')).toContainText(message('optionsNeverNone'));
});

test('The options page offers pairing while unpaired', async ({ page }) => {
    await stubExtension(page, { get_pairing: null });
    await page.goto(pathToFileURL('src/options/options.html').toString());
    await expect(page.locator('#not-paired')).toBeVisible();
    await expect(page.locator('#connect-button')).toBeVisible();
});

// The page's list for an answer on a site's page, opened beside a field placed at left, its rows read through a shadow root left open.
const openList = async (page: Page, answer: Record<string, unknown>, left = 40) => {
    const extension = 'https://extension.test/';
    // The shared styles, which carry the list's fonts, arrive after its layout, as they may on a busy page.
    let layoutServed: () => void;
    const layout = new Promise<void>(resolve => layoutServed = resolve);
    await page.route(`${extension}**`, async route => {
        const path = new URL(route.request().url()).pathname.slice(1);
        if (path === 'css/on-page.css') {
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
        // The list is shown and placed once both its stylesheets arrive, when it first takes up room.
        await new Promise(resolve => {
            const placed = () => (root.querySelector('.kpxcAutocomplete-container').getBoundingClientRect().width > 0 ? resolve() : requestAnimationFrame(placed));
            placed();
        });
        const container = root.querySelector('.kpxcAutocomplete-container').getBoundingClientRect();
        return {
            rows: [ ...root.querySelectorAll('.kpxcAutocomplete-status, .kpxcAutocomplete-foot, .kpxcAutocomplete-warning, .kpxcAutocomplete-note') ]
                .map(row => [ row.textContent, row.querySelector('button')?.textContent ?? null ]),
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

        const listed = await frame.evaluate(() => sentMessages.filter(m => m.action === 'list_logins').map(m => m.args[1]));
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

test('The page\'s list draws a warning as a row, no logins without the site again', async ({ page }) => {
    const warned = await openList(page, { state: 'unlocked', site: 'github.com', warning: 'This page\'s connection is not secure.', lockedVaults: [],
        entries: [ { name: 'GitHub', login: 'dan', uuid: '0123456789abcdef0123456789abcdef', vault: '' } ] });
    expect(warned.rows[0]).toEqual([ 'This page\'s connection is not secure.', null ]);

    const empty = await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [], entries: [] });
    expect(empty.rows).toContainEqual([ message('loginListNoLogins'), null ]);
});

test('The page\'s list stays inside the viewport beside a field at its right edge', async ({ page }) => {
    const { left, right } = await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [],
        entries: [ { name: 'GitHub — personal account with a very long title that keeps going', login: 'dan', uuid: '0123456789abcdef0123456789abcdef', vault: 'Personal' } ] }, 300);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(480 - 8);
});

// The field icon drawn beside each input of a site's page in a state, as each input's id and its icon's classes.
const fieldIcons = async (page: Page, body: string, state = 'UNLOCKED') => {
    const extension = 'https://extension.test/';
    await page.route(`${extension}**`, route => route.fulfill({ path: `src/${new URL(route.request().url()).pathname.slice(1)}` }));
    await page.route('https://site.test/', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${body}</body>` }));
    await stubExtension(page, { load_settings: {}, get_status: { keypasteAvailable: true } }, {}, extension);
    await page.goto('https://site.test/');
    for (const script of CONTENT_SCRIPTS) {
        await page.addScriptTag({ path: `src/${script}` });
    }
    await page.evaluate((state) => {
        for (const field of document.querySelectorAll('input')) {
            kpxcUsernameIcons.newIcon(field, DatabaseState[state]);
        }
    }, state);
    return readFieldIcons(page);
};

const readFieldIcons = (page: Page) => page.evaluate(() => Object.fromEntries(
    kpxcUsernameIcons.icons.map(icon => [ icon.inputField.id, [ ...icon.icon.classList ].filter(c => [ 'on-dark', 'inactive' ].includes(c)) ])));

const FIELD = 'style="width:200px;height:24px"';

test('The field icon takes the inverse mark on a dark field, its own background or the first opaque one behind it', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const icons = await fieldIcons(page, `
        <input id="white" ${FIELD.replace('"', '"background:#fff;')}>
        <input id="dark" ${FIELD.replace('"', '"background:rgb(40, 40, 40);')}>
        <div style="background:#1D1E22"><div style="background:rgba(255, 255, 255, 0.2)"><input id="on-dark" ${FIELD.replace('"', '"background:transparent;')}></div></div>
        <div style="background:#F2F2F0"><input id="on-light" ${FIELD.replace('"', '"background:transparent;')}></div>`);
    expect(icons).toEqual({ 'white': [], 'dark': [ 'on-dark' ], 'on-dark': [ 'on-dark' ], 'on-light': [] });
});

test('With no opaque background behind a field, the field icon follows the system\'s scheme', async ({ page }) => {
    for (const [ colorScheme, classes ] of [ [ 'light', [] ], [ 'dark', [ 'on-dark' ] ] ] as const) {
        await page.emulateMedia({ colorScheme });
        const icons = await fieldIcons(page, `<input id="bare" ${FIELD.replace('"', '"background:transparent;')}>`);
        expect(icons).toEqual({ bare: classes });
    }
});

test('The field icon decides again when the field\'s own background changes', async ({ page }) => {
    await fieldIcons(page, `<style>.night { background: #000 }</style><input id="field" ${FIELD.replace('"', '"background:#fff;')}>`);
    await page.evaluate(() => document.getElementById('field').style.background = '#000');
    expect(await readFieldIcons(page)).toEqual({ field: [ 'on-dark' ] });
    await page.evaluate(() => document.getElementById('field').style.background = '');
    expect(await readFieldIcons(page)).toEqual({ field: [] });
    await page.evaluate(() => document.getElementById('field').classList.add('night'));
    expect(await readFieldIcons(page)).toEqual({ field: [ 'on-dark' ] });
});

test('The field icon is greyed while keypaste is locked or out of reach', async ({ page }) => {
    expect(await fieldIcons(page, `<input id="field" ${FIELD}>`, 'LOCKED')).toEqual({ field: [ 'inactive' ] });
    for (const [ state, classes ] of [ [ 'UNLOCKED', [] ], [ 'DISCONNECTED', [ 'inactive' ] ], [ 'LOCKED', [ 'inactive' ] ] ] as const) {
        await page.evaluate((state) => kpxcUsernameIcons.switchIcon(DatabaseState[state]), state);
        expect(await readFieldIcons(page)).toEqual({ field: classes });
    }
});

test('The popup\'s Unlock asks through the pairing and keeps the popup open to say it is waiting', async ({ page }) => {
    await openPopup(page, { get_status: { keypasteAvailable: true, databaseClosed: true, paired: true }, unlock_keypaste: 'unlocked' });
    await page.locator('#reopen-database-button').click();
    await expect.poll(() => page.evaluate(() => window.sent.includes('unlock_keypaste'))).toBe(true);
    expect(await page.evaluate(() => window.sentMessages.filter(m => (m.args ?? []).length > 1))).toEqual([]);
});

for (const popup of [ 'popup', 'popup_login' ]) {
    test(`Unlock in ${popup}.html asks for the tab it opened over`, async ({ page }) => {
        await stubExtension(page, { get_status: STATUS({ associated: false, databaseClosed: true }), get_login_list: [], unlock_keypaste: 'pending' });
        await page.goto(pathToFileURL(`src/popups/${popup}.html`).toString());
        await page.evaluate(() => (document.querySelector('#reopen-database-button') as HTMLElement).click());
        await expect.poll(() => page.evaluate(() => window.sentMessages.find(sent => sent.action === 'unlock_keypaste')?.args)).toEqual([ 1 ]);
    });
}

test('The toolbar\'s ink follows the scheme a page reports and is kept for the next start', async ({ page }) => {
    await page.goto('about:blank');
    await page.evaluate(() => {
        const icons = [];
        const stored = {};
        Object.assign(window, { icons, stored, page: { popupData: {} }, keepass: { isConfigured: async () => true, isAssociated: () => true, associated: { hash: 'h' } },
            logError: () => {}, getCurrentTab: async () => ({ id: 1 }), tabs: { getTabFromId: () => undefined },
            browser: { action: { setIcon: ({ path }) => icons.push(path[16]), setPopup: () => {}, setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
                storage: { local: { get: async (d) => ({ ...d, ...stored }), set: async (items) => Object.assign(stored, items) } } } });
    });
    await page.addScriptTag({ path: 'src/background/browserAction.js' });
    const shown = await page.evaluate(async () => {
        await browserAction.restoreInk();
        await browserAction.showDefault();
        for (const dark of [ true, true, false ]) {
            await browserAction.useScheme({}, [ dark ]);
        }
        keepass.isKeypasteAvailable = keepass.isDatabaseClosed = true;
        await browserAction.showDefault();
        return { icons: window.icons, stored: window.stored, missing: browserAction.iconPaths('cross')[32] };
    });
    expect(shown).toEqual({ icons: [ '/icons/keypaste-16.png', '/icons/toolbar-light-16.png', '/icons/toolbar-dark-16.png', '/icons/toolbar-dark-locked-16.png' ],
        stored: { toolbarInk: 'dark' }, missing: '/icons/toolbar-dark-disconnected-32.png' });
    for (const ink of [ 'light', 'dark' ]) {
        for (const state of [ '', '-locked', '-disconnected', '-unpaired' ]) {
            for (const size of [ 16, 32 ]) {
                expect(fs.existsSync(`src/icons/toolbar-${ink}${state}-${size}.png`)).toBe(true);
            }
        }
    }
});
