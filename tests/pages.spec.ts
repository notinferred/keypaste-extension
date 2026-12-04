import { test, expect, Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { tileHue, tileLetter } from '../src/common/global.js';
import { CONTENT_SCRIPTS, message, stubExtension } from './extension-stub';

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

test('While a request waits on an unlock the popup says Unlocking in keypaste and asks keypaste nothing, then updates itself', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ unlockWaiting: true }) });
    await expect(page.locator('#unlocking')).toContainText(message('unlockingInKeypaste'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'get_status').map(m => m.args ?? []))).toEqual([ [ true ] ]);

    await page.evaluate(() => {
        window.answers.get_status = { ...window.answers.get_status, unlockWaiting: false };
        window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting: false }));
    });
    await expect(page.locator('h1')).toHaveText(`${message('statePaired')} · Chrome on MacBook Pro`);
});

test('Pairing a locked keypaste is one step: the popup shows Unlocking in keypaste, then the code while keypaste asks', async ({ page }) => {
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
