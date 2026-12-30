import { test, expect, Page } from '@playwright/test';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CONTENT_SCRIPTS, loadSite, message, sentWith, stubExtension } from './extension-stub';

const FEATURES = [ 'fill', 'continued', 'frames', 'generator-window', 'saves' ];
const STATUS = (status = {}) => ({
    keypasteAvailable: true, keypasteRunning: true, configured: true, associated: true, databaseClosed: false, encryptionKeyUnrecognized: false,
    error: undefined, iframeDetected: false, paired: true, features: FEATURES, ...status,
});
const UNPAIRED = { configured: false, associated: false, paired: false };

const LISTED_FOR = { origin: 'https://github.com', formOrigin: '' };
const LOGINS = (...logins: [ string, string, string? ][]) => ({ state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [], listedFor: LISTED_FOR,
    entries: logins.map(([ name, login, vault = '' ], i) => ({ name, login, vault, uuid: `uuid-${i}` })) });
const TWO = LOGINS([ 'GitHub', 'dana' ], [ 'GitHub work', 'admin@example.com' ]);

const openPopup = async (page: Page, answers: Record<string, unknown>, tabAnswers = {}, stored = {}) => {
    await stubExtension(page, { popup_logins: TWO, popup_listed_for: LISTED_FOR, ...answers }, tabAnswers, undefined, stored);
    await page.addInitScript(() => Object.assign(window, { close: () => (window.closed_ = true) }));
    await page.setViewportSize({ width: 360, height: 560 });
    await page.goto(pathToFileURL('src/popups/popup.html').toString());
};
const strip = (page: Page) => page.locator('#strip-text');
const action = (page: Page) => page.locator('#strip-action');
const rows = (page: Page) => page.getByRole('option');
const chosen = (page: Page) => page.getByRole('option', { selected: true });
const toTabs = (page: Page) => page.evaluate(() => window.sentToTabs);
const waitChanged = (page: Page, waiting: boolean) => page.evaluate((waiting) => {
    window.answers.get_status = { ...window.answers.get_status, unlockWaiting: waiting };
    window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting }, { id: 'test', url: browser.runtime.getURL('background/background_service.js') }));
}, waiting);

test('The popup heads the site\'s logins with their count, lists each by username, and says keypaste is unlocked', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() });
    await expect(page.locator('h1')).toHaveText('github.com');
    await expect(page.locator('#count')).toHaveText('2');
    await expect(rows(page)).toHaveCount(2);
    await expect(page.locator('.login-names')).toHaveText([ 'dana', 'admin@example.com' ]);
    await expect(page.getByRole('option', { name: 'admin@example.com, GitHub work', exact: true })).toBeVisible();
    await expect(page.locator('.fill:visible')).toHaveCount(1);
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
    await expect(page.getByRole('button', { name: message('lockDatabase') })).toBeVisible();
    await expect(page.getByRole('button', { name: message('popupSettingsText') })).toBeVisible();
    expect(await page.evaluate(() => window.sentMessages.find(m => m.action === 'popup_logins').args)).toEqual([ 1 ]);
});

test('The arrow keys move the highlighted login, round the ends too, and Enter fills it once the page has looked for its fields again', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 1 });
    await expect(page.getByRole('listbox')).toBeFocused();
    await expect(chosen(page)).toContainText('dana');
    await page.keyboard.press('ArrowUp');
    await expect(chosen(page)).toContainText('admin@example.com');
    await expect(page.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'login-1');
    await page.keyboard.press('ArrowDown');
    await expect(chosen(page)).toContainText('dana');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.closed_)).toBe(true);
    expect(await toTabs(page)).toEqual([ { action: 'redetect_fields' }, { action: 'redetect_fields' }, { action: 'fill_user_pass_with_specific_login', uuid: 'uuid-1', listedFor: LISTED_FOR } ]);
});

test('A click fills its login, and a key held down or a click a script makes fills nothing', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 1 });
    await expect(rows(page)).toHaveCount(2);
    await rows(page).nth(1).evaluate((row: HTMLElement) => row.click());
    await page.evaluate(() => document.querySelector('#logins').addEventListener('keydown', e => Object.defineProperty(e, 'repeat', { value: true }), { capture: true, once: true }));
    await page.keyboard.press('Enter');
    expect(await toTabs(page)).toEqual([]);
    await rows(page).nth(1).click();
    await expect.poll(async () => (await toTabs(page)).at(-1)).toEqual({ action: 'fill_user_pass_with_specific_login', uuid: 'uuid-1', listedFor: LISTED_FOR });
});

test('On a page with no login fields a pick asks for no login and says so', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 0 });
    await expect(rows(page)).toHaveCount(2);
    await page.keyboard.press('Enter');
    await expect(page.locator('#problem')).toHaveText(message('popupNoFields'));
    expect((await toTabs(page)).some(m => m.action === 'fill_user_pass_with_specific_login')).toBe(false);
    expect(await page.evaluate(() => window.closed_)).toBeUndefined();
});

const PICK = 'fill_user_pass_with_specific_login';
const picks = async (page: Page) => (await toTabs(page)).filter(m => m.action === PICK);
const moveTab = (page: Page, url: string) => page.evaluate((url) => window.tabListeners.forEach(listener => listener(1, { url })), url);

test('A tab that moves to another site takes its logins off the popup at once, which then lists the new site\'s', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, { redetect_fields: 1 });
    await expect(rows(page)).toHaveCount(2);
    await moveTab(page, 'https://github.com/other-page');
    await expect(rows(page)).toHaveCount(2);

    const left = await page.evaluate(() => {
        window.answers.popup_logins = 'pending';
        window.tabListeners.forEach(listener => listener(2, { url: 'https://elsewhere.test/' }));
        const before = document.querySelectorAll('.login').length;
        window.tabListeners.forEach(listener => listener(1, { url: 'https://gist.github.com/other' }));
        return [ before, document.querySelectorAll('.login').length, document.body.innerText.includes('dana') ];
    });
    expect(left).toEqual([ 2, 0, false ]);
    await expect(page.locator('h1')).toHaveText('gist.github.com');
    await expect.poll(() => page.evaluate(() => window.sent.filter(sent => sent === 'popup_logins').length)).toBe(2);
    await page.keyboard.press('Enter');
    expect(await picks(page)).toEqual([]);
});

for (const [ what, now ] of [ [ 'the tab moved unseen', { origin: 'https://gist.github.com', formOrigin: '' } ],
    [ 'its form came to post to another site', { origin: 'https://github.com', formOrigin: 'https://collector.test' } ], [ 'the page is no website now', null ] ] as const) {
    test(`Fill sends nothing and lists again when ${what}`, async ({ page }) => {
        await openPopup(page, { get_status: STATUS(), popup_listed_for: now }, { redetect_fields: 1 });
        await expect(rows(page)).toHaveCount(2);
        await page.evaluate(() => (window.answers.popup_logins = { ...window.answers.popup_logins, warning: 'This form sends what you fill to collector.test, another site.' }));
        await rows(page).first().click();
        await expect(page.locator('#warning-text')).toHaveText('This form sends what you fill to collector.test, another site.');
        expect(await picks(page)).toEqual([]);
        expect(await page.evaluate(() => window.closed_)).toBeUndefined();
    });
}

test('The popup and its Fill say where the page\'s login form posts at that moment, as the page\'s own list does', async ({ page }) => {
    const field = 'style="display:block;width:240px;height:28px;margin:8px 0"';
    await loadSite(page, `<form action="https://collector.test/take" method="post"><input id="username" autocomplete="username" ${field}><input id="password" type="password" ${field}></form>`,
        { fill_login: { uuid: 'uuid-1', login: 'dana', password: 's3cret', name: 'Site' }, list_logins: { state: 'unlocked', site: 'site.test', entries: [], lockedVaults: [] } });
    const tell = (message: unknown) => page.evaluate((message) => Promise.all(window.runtimeListeners.map(listener => listener(message))).then(([ answer ]) => answer), message);
    const pick = { action: PICK, uuid: 'uuid-1', listedFor: LISTED_FOR };
    expect(await tell({ action: 'get_submit_url' })).toBe('https://collector.test/take');
    await tell(pick);
    await expect(page.locator('#password')).toHaveValue('s3cret');
    await page.locator('#username').click();
    await expect.poll(async () => (await sentWith(page, 'list_logins')).length).toBe(1);
    expect((await sentWith(page, 'list_logins'))[0][0]).toBe('https://collector.test/take');

    // A form a script handles counts as the page's own, since keypaste could not read its address and would list nothing.
    for (const [ posts, said ] of [ [ 'https://other.test/', 'https://other.test/' ], [ 'javascript:void(0)', 'https://site.test/' ] ]) {
        await page.evaluate((posts) => document.querySelector('form').action = posts, posts);
        expect(await tell({ action: 'get_submit_url' })).toBe(said);
        await tell(pick);
    }
    await expect.poll(async () => (await sentWith(page, 'fill_login')).map(([ uuid, posts, , listedFor ]) => [ uuid, posts, listedFor ]))
        .toEqual([ 'https://collector.test/take', 'https://other.test/', 'https://site.test/' ].map(posts => [ 'uuid-1', posts, LISTED_FOR ]));
});

test('A lock while the popup is open takes the names off it at once, and a late answer brings none back', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() });
    await expect(rows(page)).toHaveCount(2);
    const left = await page.evaluate(() => {
        window.answers.get_status = { ...window.answers.get_status, databaseClosed: true, associated: false };
        window.runtimeListeners.forEach(listener => listener({ action: 'logins_cleared' }, { id: 'test' }));
        return document.querySelectorAll('.login').length;
    });
    expect(left).toBe(0);
    await expect(strip(page)).toHaveText(message('loginListKeypasteLocked'));

    await openPopup(page, { get_status: STATUS() });
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => (m.action === 'popup_logins' ? new Promise(resolve => (window.answerLate = () => send(m).then(resolve))) : send(m));
        window.runtimeListeners.forEach(listener => listener({ action: 'logins_cleared' }, { id: 'test' }));
    });
    await page.waitForFunction(() => window.answerLate);
    await page.evaluate(async () => {
        const late = window.answerLate;
        window.answers.get_status = { ...window.answers.get_status, databaseClosed: true, associated: false };
        window.runtimeListeners.forEach(listener => listener({ action: 'logins_cleared' }, { id: 'test' }));
        await late();
    });
    await expect(strip(page)).toHaveText(message('loginListKeypasteLocked'));
    await expect(rows(page)).toHaveCount(0);
});

test('News of locks and waits counts only from the background, never from a website\'s content script', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() });
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
    const asked = await page.evaluate(async () => {
        const before = window.sent.length;
        for (const sender of [ { id: 'test', url: 'https://github.com/login', tab: { id: 1 } }, { id: 'test', url: 'https://github.com/login' },
            { id: 'test', url: browser.runtime.getURL('options/options.html'), tab: { id: 2 } }, { id: 'another' }, undefined ]) {
            for (const action of [ 'logins_cleared', 'unlock_wait_changed' ]) {
                window.runtimeListeners.forEach(listener => listener({ action, waiting: true }, sender));
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
        return window.sent.length - before;
    });
    expect(asked).toBe(0);
    await expect(rows(page)).toHaveCount(2);
});

test('A site with no logins says how one is saved, with no count, and Enter fills nothing', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS() }, { redetect_fields: 1 });
    await expect(page.locator('#detail')).toHaveText(message('noLoginYet'));
    await expect(page.locator('#count')).toHaveText('');
    await expect(page.locator('#logins')).toBeHidden();
    await page.keyboard.press('Enter');
    expect(await toTabs(page)).toEqual([]);
});

test('The first login is ready as the popup opens, also beside one that waits to be saved, and Enter fills it', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_saves: { waiting: { id: 'offer-1', username: 'sam', offer: 'save' } } }, { redetect_fields: 1 });
    await expect(page.locator('.save')).toHaveCount(1);
    await expect(page.getByRole('listbox')).toBeFocused();
    await expect(chosen(page)).toContainText('dana');
    await page.keyboard.press('Enter');
    await expect.poll(() => picks(page)).toEqual([ { action: PICK, uuid: 'uuid-0', listedFor: LISTED_FOR } ]);
});

test('Two long usernames that begin the same are told apart by title in the popup too', async ({ page }) => {
    const username = (i: number) => `the.administrator.of.the.whole.company+${i}@example.com`;
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS([ 'Site 0', username(0) ], [ 'Site 1', username(1) ]) });
    await expect(page.locator('.login-title')).toHaveText([ 'Site 0', 'Site 1' ]);
});

test('A row adds the title only to tell logins of one username apart, and leads with it where there is no username', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS([ 'Home', 'dana' ], [ 'Work', 'dana' ], [ 'Shop', 'sam' ], [ 'Recovery', '' ]) });
    await expect(page.locator('.login-name')).toHaveText([ 'dana', 'dana', 'sam', 'Recovery' ]);
    await expect(page.locator('.login-title')).toHaveText([ 'Home', 'Work' ]);
    await expect(page.getByRole('option', { name: 'Recovery', exact: true })).toBeVisible();
});

test('Logins of one vault leave its name to the strip', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS([ 'Home', 'dana', 'Personal' ], [ 'Shop', 'sam', 'Personal' ]) });
    await expect(strip(page)).toHaveText('Personal');
    await expect(page.locator('.login-vault')).toHaveCount(0);
});

test('With logins in several vaults the popup names each one\'s and offers to unlock a locked one, and a warning comes before the logins', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ iframeDetected: true }), open_keypaste: { state: 'done' },
        popup_logins: { ...LOGINS([ 'GitHub', 'dana', 'Personal' ], [ 'Shop', 'sam', 'Family' ]), lockedVaults: [ 'Acme' ], warning: 'This page\'s connection is not secure.' } });
    await expect(page.locator('.login-vault')).toHaveText([ 'Personal', 'Family' ]);
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
    await expect(page.locator('#warning')).toHaveText('This page\'s connection is not secure.');
    await expect(page.locator('#frame-note')).toBeVisible();
    await expect(page.locator('#locked-vaults')).toContainText(message('loginListVaultLocked', [ 'Acme' ]));
    await page.getByRole('button', { name: `${message('loginListUnlock')} Acme` }).click();
    expect(await page.evaluate(() => window.sentMessages.find(m => m.action === 'open_keypaste').args)).toEqual([ 'unlock', 'Acme', 1 ]);
});

test('Names from keypaste are shown as text, and long ones shorten with nothing pushed out of the popup', async ({ page }) => {
    const long = '<img src=x onerror=alert(1)> ' + 'a very long title '.repeat(10);
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS(
        [ long, 'someone.with.a.long.address@subdomain.example.com', 'A vault with quite a long name' ], [ 'Work', 'someone.with.a.long.address@subdomain.example.com', 'Work' ]) });
    await expect(page.locator('.login-title').first()).toHaveText(long.trim());
    await expect(page.locator('main img')).toHaveCount(0);
    await expect(page.locator('.fill').first()).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    expect((await rows(page).first().boundingBox()).height).toBe(30);
});

test('Each state that lists no logins says what is so in the strip, with its one action, and asks for none', async ({ page }) => {
    for (const [ status, text, label, detail ] of [
        [ { databaseClosed: true, associated: false }, 'loginListKeypasteLocked', 'popupUnlock', 'popupLoginsOnceUnlocked' ],
        [ { databaseClosed: true, keypasteRunning: false }, 'popupNotRunning', 'loginListOpenKeypaste', 'popupLoginsOnceRunning' ],
        [ { keypasteAvailable: false }, 'errorNotConnected', 'popupReloadButton', 'popupGettingStartedText' ],
        [ { error: message('errorMessageTimeout') }, 'errorNotConnected', 'popupReloadButton', 'popupGettingStartedText' ],
        [ { error: message('errorMessageDatabaseHash') }, 'loginListRefused', 'popupReloadButton', 'popupErrorRetry' ],
        [ UNPAIRED, 'loginListNotPaired', 'popupConnectButton', 'popupPairDetail' ],
        [ { ...UNPAIRED, databaseClosed: true }, 'loginListNotPaired', 'popupConnectButton', 'popupPairDetail' ],
        [ { associated: false }, 'loginListNotPaired', 'popupReconnectButton', 'popupNeedReconfigure' ],
    ] as const) {
        await openPopup(page, { get_status: STATUS(status) });
        await expect(strip(page)).toHaveText(message(text));
        await expect(action(page)).toHaveText(message(label));
        await expect(page.locator('#detail')).toHaveText(message(detail));
        await expect(page.locator('#problem')).toHaveText(text === 'loginListRefused' ? message('errorMessageDatabaseHash') : '');
        await expect(page.locator('button:visible')).toHaveCount(1);
        await expect(rows(page)).toHaveCount(0);
        expect(await page.evaluate(() => window.sent.includes('popup_logins'))).toBe(false);
    }
});

test('A list keypaste did not give shows what stopped it', async ({ page }) => {
    for (const [ state, text ] of [
        [ 'locked', 'loginListKeypasteLocked' ],
        [ 'disconnected', 'errorNotConnected' ],
        [ 'unpaired', 'loginListNotPaired' ],
        [ 'refused', 'loginListRefused' ],
    ]) {
        await openPopup(page, { get_status: STATUS(), popup_logins: { state } });
        await expect(strip(page)).toHaveText(message(text));
    }
});

test('Over a page that is no website the popup asks for no logins', async ({ page }) => {
    await stubExtension(page, { get_status: STATUS() });
    await page.addInitScript(() => (browser.tabs.query = async () => [ { id: 1, url: 'chrome://newtab/' } ]));
    await page.goto(pathToFileURL('src/popups/popup.html').toString());
    await expect(page.locator('#detail')).toHaveText(message('popupLoginsOnSites'));
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
    expect(await page.evaluate(() => window.sent.includes('popup_logins'))).toBe(false);
});

test('Pairing shows the code while keypaste asks, and one that ends unpaired says so', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(UNPAIRED), begin_pairing: { code: '482 913' }, associate: 'pending' });
    await action(page).click();
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await expect(page.locator('#detail')).toHaveText(message('popupConfirmCode'));
    await expect(strip(page)).toHaveText(message('pairingWaiting'));
    await expect(action(page)).toHaveText(message('popupCancel'));

    await openPopup(page, { get_status: STATUS(UNPAIRED), begin_pairing: { code: '482 913' }, associate: 0 });
    await action(page).click();
    await expect(page.locator('#problem')).toHaveText(message('pairingFailed'));
    await expect(action(page)).toHaveText(message('popupConnectButton'));
});

test('A second press on Pair begins no second pairing, so the code shown is the one keypaste shows', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(UNPAIRED), associate: 'pending' });
    await expect(action(page)).toHaveText(message('popupConnectButton'));
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        let begun = 0;
        browser.runtime.sendMessage = (m) => {
            const answer = send(m);
            return m.action === 'begin_pairing' ? new Promise(resolve => setTimeout(resolve, 150, { code: `code ${++begun}` })) : answer;
        };
    });
    await action(page).dblclick();
    await expect(page.locator('#pairing-code')).toHaveText('code 1');
    await page.waitForTimeout(200);
    await expect(page.locator('#pairing-code')).toHaveText('code 1');
    await expect(action(page)).toBeFocused();
    expect(await page.evaluate(() => window.sentMessages.filter(({ action }) => [ 'begin_pairing', 'associate' ].includes(action))))
        .toEqual([ { action: 'begin_pairing' }, { action: 'associate', args: [ 'code 1' ] } ]);
});

test('A pairing given no code asks keypaste nothing and says it did not pair', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(UNPAIRED), begin_pairing: {}, associate: 'pending' });
    await action(page).click();
    await expect(page.locator('#problem')).toHaveText(message('pairingFailed'));
    expect(await page.evaluate(() => window.sent.includes('associate'))).toBe(false);
});

test('Cancel ends the pairing with no failure shown, and a double click on Pair does not press it', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(UNPAIRED), begin_pairing: { code: '482 913' }, associate: 'pending' });
    await action(page).click();
    await action(page).click();
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    expect(await page.evaluate(() => window.sent.includes('cancel_waiting'))).toBe(false);

    await page.waitForTimeout(550);
    await action(page).click();
    await expect(action(page)).toHaveText(message('popupConnectButton'));
    await expect(page.locator('#pairing-code')).toHaveText('');
    await expect(page.locator('#problem')).toHaveText('');
    expect(await page.evaluate(() => window.sent.includes('cancel_waiting'))).toBe(true);
});

test('A popup opened again while keypaste asks about a pairing shows its code and Cancel, and updates itself once it ends', async ({ page }) => {
    const asking = { get_status: STATUS({ ...UNPAIRED, pairing: { code: '482 913' } }) };
    await openPopup(page, asking);
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await expect(page.locator('#detail')).toHaveText(message('popupConfirmCode'));
    await expect(action(page)).toHaveText(message('popupCancel'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'get_status').map(m => m.args ?? []))).toEqual([ [ true ] ]);

    const end = (status: object, sender: object) => page.evaluate(({ status, sender }) => {
        window.answers.get_status = status;
        window.runtimeListeners.forEach(listener => listener({ action: 'pairing_ended' }, sender));
    }, { status, sender });
    await end(STATUS(), { id: 'test', url: 'https://github.com/login', tab: { id: 1 } });
    await page.waitForTimeout(100);
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await end(STATUS(), { id: 'test' });
    await expect(page.locator('#pairing-code')).toHaveText('');
    await expect(rows(page)).toHaveCount(2);

    await openPopup(page, asking);
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
    await page.waitForTimeout(550);
    await page.evaluate((status) => (window.answers.get_status = status), STATUS(UNPAIRED));
    await action(page).click();
    await expect(action(page)).toHaveText(message('popupConnectButton'));
    await expect(page.locator('#pairing-code')).toHaveText('');
    expect(await page.evaluate(() => window.sent)).toContain('cancel_waiting');
});

test('While a request waits on an unlock the popup says Waiting for keypaste and asks keypaste nothing, then updates itself', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ unlockWaiting: true }) });
    await expect(strip(page)).toHaveText(message('pairingWaiting'));
    await expect(page.locator('#detail')).toHaveText(message('popupUnlockingDetail'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'get_status').map(m => m.args ?? []))).toEqual([ [ true ] ]);

    await waitChanged(page, false);
    await expect(rows(page)).toHaveCount(2);
});

test('Pairing a locked keypaste is one step: the popup shows Waiting for keypaste, then the code while keypaste asks', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ ...UNPAIRED, databaseClosed: true }), begin_pairing: { code: '482 913' }, associate: 'pending' });
    await action(page).click();
    await waitChanged(page, true);
    await expect(page.locator('#detail')).toHaveText(message('popupUnlockingDetail'));
    await waitChanged(page, false);
    await expect(page.locator('#pairing-code')).toHaveText('482 913');
});

test('Unlock asks for the tab the popup opened over and keeps it open, and Lock shows keypaste locked', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ associated: false, databaseClosed: true }), unlock_keypaste: 'pending' });
    await action(page).click();
    await expect.poll(() => page.evaluate(() => window.sentMessages.find(sent => sent.action === 'unlock_keypaste')?.args)).toEqual([ 1 ]);
    expect(await page.evaluate(() => window.closed_)).toBeUndefined();

    await openPopup(page, { get_status: STATUS(), lock_database: STATUS({ configured: false, associated: false, databaseClosed: true }) });
    await page.getByRole('button', { name: message('lockDatabase') }).click();
    await expect(strip(page)).toHaveText(message('loginListKeypasteLocked'));
    await expect(rows(page)).toHaveCount(0);
});

test('Open keypaste in the popup asks for a closed keypaste once, then leaves opening it to the person', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ associated: false, databaseClosed: true, keypasteRunning: false }), unlock_keypaste: 'disconnected' });
    await expect(action(page)).toHaveText(message('loginListOpenKeypaste'));
    await action(page).click();
    await expect(action(page)).toHaveText(message('popupReloadButton'));
    await expect(strip(page)).toHaveText(message('popupNotRunning'));
    expect(await page.evaluate(() => window.sent.filter(sent => sent === 'unlock_keypaste').length)).toBe(1);
});

const CLOSED = STATUS({ ...UNPAIRED, databaseClosed: true, keypasteRunning: false });

test('Open keypaste in the popup of a browser not paired starts it at one real press, and offers to pair once it runs', async ({ page }) => {
    await page.clock.install();
    await openPopup(page, { get_status: CLOSED, start_keypaste: { state: 'done' } });
    await expect(strip(page)).toHaveText(message('popupNotRunning'));
    await action(page).evaluate((button: HTMLElement) => button.click());
    await page.clock.runFor(5000);
    expect(await sentWith(page, 'start_keypaste')).toEqual([]);

    await action(page).click();
    await expect(strip(page)).toHaveText(message('openingKeypaste'));
    await expect(action(page)).toBeHidden();
    await page.clock.runFor(20000);
    await expect(strip(page)).toHaveText(message('openingKeypaste'));
    expect(await sentWith(page, 'start_keypaste')).toEqual([ [] ]);
    expect(await sentWith(page, 'unlock_keypaste')).toEqual([]);

    await page.evaluate(status => (window.answers.get_status = status), STATUS({ ...UNPAIRED, databaseClosed: true }));
    await page.clock.runFor(2000);
    await expect(action(page)).toHaveText(message('popupConnectButton'));
    await page.clock.runFor(60000);
    await expect(strip(page)).toHaveText(message('loginListNotPaired'));
});

test('A keypaste the popup could not start, or that is not running after 45 seconds, is left to the person, with Try again', async ({ page }) => {
    await page.clock.install();
    for (const [ answer, wait ] of [ [ { state: 'refused' }, 0 ], [ undefined, 0 ], [ { state: 'done' }, 45000 ], [ 'pending', 45000 ] ] as const) {
        await openPopup(page, { get_status: CLOSED, start_keypaste: answer });
        await action(page).click();
        if (wait) {
            await page.clock.runFor(wait - 1000);
            await expect(strip(page)).toHaveText(message('openingKeypaste'));
            await page.clock.runFor(1000);
        }
        await expect(page.locator('#detail')).toHaveText(message('loginListNotRunning'));
        await expect(strip(page)).toHaveText(message('popupNotRunning'));
        expect(await page.locator('#strip-text, #detail').evaluateAll(parts => parts.filter(part => part.scrollWidth > part.clientWidth).length)).toBe(0);
        await expect(action(page)).toHaveText(message('loginListTryAgain'));
        await expect(action(page)).toBeFocused();
        await page.evaluate(() => (window.answers.start_keypaste = { state: 'done' }));
        await action(page).click();
        await expect(strip(page)).toHaveText(message('openingKeypaste'));
        expect((await sentWith(page, 'start_keypaste')).length).toBe(2);
    }
});

test('An unlock keypaste refused or ended says so, and one the popup cancelled says nothing', async ({ page }) => {
    for (const [ state, problem ] of [ [ 'locked', message('popupNotUnlocked') ], [ 'refused', message('popupNotUnlocked') ], [ 'disconnected', '' ] ]) {
        await openPopup(page, { get_status: STATUS({ associated: false, databaseClosed: true }), unlock_keypaste: state });
        await action(page).click();
        await expect.poll(() => page.evaluate(() => window.sent.filter(sent => sent === 'get_status').length)).toBe(4);
        await expect(strip(page)).toHaveText(message('loginListKeypasteLocked'));
        await expect(page.locator('#problem')).toHaveText(problem);
    }
});

test('After an update the strip says so once, with What\'s new, until it is dismissed', async ({ page }) => {
    await openPopup(page, { get_status: STATUS() }, {}, { updatedTo: '1.0.0' });
    await expect(strip(page)).toHaveText(message('popupUpdated', [ '1.0.0' ]));
    expect(await page.evaluate(() => window.stored)).toEqual({});
    await page.getByRole('button', { name: message('notificationDismiss') }).click();
    await expect(strip(page)).toHaveText(message('popupUnlocked'));

    await openPopup(page, { get_status: STATUS() }, {}, { updatedTo: '1.0.0' });
    await page.getByRole('button', { name: message('popupWhatsNew') }).click();
    expect(await page.evaluate(() => window.opened)).toEqual([ 'https://github.com/notinferred/keypaste/blob/main/CHANGELOG.md' ]);
});

test('An update waits for a popup that can say it, and one of another version is never said', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ databaseClosed: true }) }, {}, { updatedTo: '1.0.0' });
    await expect(strip(page)).toHaveText(message('loginListKeypasteLocked'));
    expect(await page.evaluate(() => window.stored)).toEqual({ updatedTo: '1.0.0' });

    await openPopup(page, { get_status: STATUS() }, {}, { updatedTo: '0.9.0' });
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
});

test('A keypaste that only asks before it saves is not called out of date', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ features: FEATURES.filter(feature => feature !== 'saves') }) });
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
});

test('A keypaste that lacks a feature the extension uses is out of date, which the strip says beside Lock and Settings', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ features: [ 'fill' ] }), open_keypaste: { state: 'done' } });
    await expect(strip(page)).toHaveText(message('popupOutOfDate'));
    await expect(page.locator('#lock-button')).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    await action(page).click();
    expect(await page.evaluate(() => window.sentMessages.find(m => m.action === 'open_keypaste').args)).toEqual([ 'open', '', 1 ]);
});

test('Why keypaste did not open is said in the popup in its own words, as text, or in the extension\'s, and the popup stays', async ({ page }) => {
    const reason = 'an unlock was cancelled a moment ago; ask again later <img src=x>';
    await openPopup(page, { get_status: STATUS({ features: [ 'fill' ] }), open_keypaste: { state: 'refused', reason } });
    for (const [ answer, said ] of [ [ undefined, message('keypasteSays', [ reason ]) ], [ { state: 'locked', reason: '' }, message('loginListKeypasteLocked') ], [ null, message('loginListRefused') ] ]) {
        await page.evaluate(answer => answer !== undefined && (window.answers.open_keypaste = answer), answer);
        await action(page).click();
        await expect(page.locator('#problem')).toHaveText(said as string);
    }
    await expect(page.locator('#problem img')).toHaveCount(0);
    expect(await page.evaluate(() => window.closed_)).toBeUndefined();
});

test('At 200% zoom nothing is clipped: the popup scrolls and its strip stays in view', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ iframeDetected: true }), popup_logins: LOGINS(...Array.from({ length: 12 }, (_, i): [ string, string ] => [ `Site ${i}`, `user${i}` ])) });
    // The browser gives a popup at most 800 by 600 pixels, which 200% halves.
    await page.setViewportSize({ width: 360, height: 300 });
    await expect(page.locator('#strip')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('End');
    await expect(chosen(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('Every text colour of the popup reads at 4.5:1 or more over the brightest point of the backdrop', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_logins: LOGINS(...Array.from({ length: 12 }, (_, i): [ string, string ] => [ `Site ${i}`, `user${i}` ])) });
    await expect(strip(page)).toHaveText(message('popupUnlocked'));
    const height = await page.evaluate(() => document.body.offsetHeight);
    await page.setViewportSize({ width: 360, height });
    // Everything but the grounds and the highlighted row's fills is taken away before the picture is read.
    await page.addStyleTag({ content: '.popup * { color: transparent !important; box-shadow: none !important; border-color: transparent !important; }' });
    const ratiosOver = async (names: string[]) => page.evaluate(async ({ picture, names }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${picture}`;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const luminance = (rgb: number[]) => rgb.map(c => c / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
            .reduce((sum, c, i) => sum + c * [ 0.2126, 0.7152, 0.0722 ][i], 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        let brightest = 0;
        for (let i = 0; i < data.length; i += 4) {
            brightest = Math.max(brightest, luminance([ data[i], data[i + 1], data[i + 2] ]));
        }
        const style = getComputedStyle(document.documentElement);
        return Object.fromEntries(names.map(name => {
            const hex = style.getPropertyValue(`--kp-${name}`).trim();
            return [ name, (luminance([ 1, 3, 5 ].map(at => parseInt(hex.slice(at, at + 2), 16))) + 0.05) / (brightest + 0.05) ];
        }));
    }, { picture: (await page.screenshot()).toString('base64'), names });
    const overFills = await ratiosOver([ 'ink', 'text2', 'muted', 'accent-text' ]);
    // The count is never on a row, whose highlight and Fill are the brightest grounds.
    await page.addStyleTag({ content: '.login, .fill { background: none !important; }' });
    const overBackdrop = await ratiosOver([ 'dim', 'warn', 'danger' ]);
    expect(Math.min(...Object.values({ ...overFills, ...overBackdrop }))).toBeGreaterThanOrEqual(4.5);
    // The count's colour is the palette's, which the backdrop's own variables must not replace.
    await openPopup(page, { get_status: STATUS() });
    await expect(page.locator('#count')).toHaveCSS('color', 'rgb(120, 132, 149)');
});

test('Focus and the highlighted login stay visible with forced colours', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await openPopup(page, { get_status: STATUS() });
    await expect(chosen(page)).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(page.locator('#lock-button')).toBeFocused();
    await expect(page.locator('#lock-button')).toHaveCSS('outline-style', 'solid');

    // The one that names a locked vault and the strip's own action among them.
    for (const answers of [ { popup_logins: { ...TWO, lockedVaults: [ 'Acme' ] } }, { get_status: STATUS({ databaseClosed: true, associated: false }) } ]) {
        await openPopup(page, { get_status: STATUS(), ...answers });
        const controls = page.locator('button:visible, a:visible');
        await expect.poll(() => controls.count()).toBeGreaterThan(0);
        for (const control of await controls.all()) {
            await control.press('Shift');
            await expect.soft(control, await control.evaluate(element => element.outerHTML)).toHaveCSS('outline-style', 'solid');
        }
    }
});

const PAIRING = { id: 'Chrome on laptop', created: Date.parse('2026-11-02T10:14:00'), lastUsed: Date.now() };

const openOptions = async (page: Page, answers: Record<string, unknown>) => {
    await stubExtension(page, answers);
    await page.goto(pathToFileURL('src/options/options.html').toString());
};

test('The settings page shows the pairing as rows and offers pairing only while unpaired', async ({ page }) => {
    await openOptions(page, { get_pairing: PAIRING });
    await expect(page.locator('#pairing-name')).toHaveText('Chrome on laptop');
    await expect(page.locator('#last-used')).toHaveText(/^Today /);
    await expect(page.locator('#paired-at')).not.toContainText(':');
    await expect(page.locator('#connect-button')).toBeHidden();
    await expect(page.locator('#version')).toHaveText('1.0.0');
});

test('The settings page lists the sites set to Never for this site, and Remove takes one off', async ({ page }) => {
    await openOptions(page, { get_pairing: null, get_never_sites: { sites: [ { site: 'app.example.com', added: Date.parse('2026-11-02T10:14:00') } ] }, remove_never_site: true });
    await expect(page.locator('#never-sites')).toContainText('app.example.com');
    await page.evaluate(() => (window.answers.get_never_sites = { sites: [] }));
    await page.getByRole('button', { name: `${message('optionsNeverRemove')} app.example.com` }).click();
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'remove_never_site').map(m => m.args))).toEqual([ [ 'app.example.com' ] ]);
    await expect(page.locator('#never-sites')).toContainText(message('optionsNeverNone'));
    await expect(page.getByRole('status')).toHaveText(message('optionsNeverRemoved', [ 'app.example.com' ]));
});

test('Once keypaste keeps the list, the settings page says where it is, and shows only the sites still kept here', async ({ page }) => {
    const sites = [ { site: 'app.example.com', added: Date.parse('2026-11-02T10:14:00') } ];
    await openOptions(page, { get_pairing: PAIRING, get_never_sites: { sites, inKeypaste: true }, remove_never_site: true, open_keypaste: { state: 'locked', reason: '' } });
    await expect(page.locator('#never-here')).toContainText(message('optionsNeverWaiting'));
    await page.evaluate(() => (window.answers.get_never_sites = { sites: [], inKeypaste: true }));
    await page.getByRole('button', { name: `${message('optionsNeverRemove')} app.example.com` }).click();
    await expect(page.locator('#never-here')).toBeHidden();
    await expect(page.locator('#never-in-keypaste')).toContainText(message('optionsNeverInKeypaste'));
    const open = page.getByRole('button', { name: message('loginListOpenKeypaste'), exact: true });
    await expect(open).toBeFocused();
    await open.click();
    await expect(page.locator('#never-problem')).toHaveText(message('loginListKeypasteLocked'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'open_keypaste').map(m => m.args))).toEqual([ [ 'open' ] ]);
});

for (const inKeypaste of [ false, true ]) {
    test(`Remove comes up with the pointer or the keyboard on its row, and takes the site off with either, with keypaste ${inKeypaste ? 'keeping a list' : 'older'}`, async ({ page }) => {
        const [ one, two ] = [ 'one.test', 'two.test' ].map(site => ({ site, added: 1 }));
        await openOptions(page, { get_pairing: PAIRING, get_never_sites: { sites: [ one, two ], inKeypaste }, remove_never_site: true });
        const remove = (site: string) => page.locator('#never-sites button').and(page.getByRole('button', { name: `${message('optionsNeverRemove')} ${site}` }));
        await expect(remove('one.test')).toHaveCSS('opacity', '0');
        await page.getByText('one.test', { exact: true }).hover();
        await expect(remove('one.test')).toHaveCSS('opacity', '1');
        await expect(remove('two.test')).toHaveCSS('opacity', '0');
        await page.evaluate(left => (window.answers.get_never_sites = left), { sites: [ two ], inKeypaste });
        await remove('one.test').click();
        await expect(remove('one.test')).toHaveCount(0);

        await page.mouse.move(0, 0);
        await expect(remove('two.test')).toHaveCSS('opacity', '0');
        await page.keyboard.press('Tab');
        await expect(remove('two.test')).toBeFocused();
        await expect(remove('two.test')).toHaveCSS('opacity', '1');
        await page.evaluate(left => (window.answers.get_never_sites = left), { sites: [], inKeypaste });
        await page.keyboard.press('Enter');
        await expect(remove('two.test')).toHaveCount(0);
        expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'remove_never_site').map(m => m.args[0]))).toEqual([ 'one.test', 'two.test' ]);
    });
}

test('A site keypaste took as Remove was pressed is not said to be removed', async ({ page }) => {
    await openOptions(page, { get_pairing: PAIRING, get_never_sites: { sites: [ { site: 'example.com', added: 1 } ], inKeypaste: true }, remove_never_site: false });
    await page.getByRole('button', { name: `${message('optionsNeverRemove')} example.com` }).click();
    await expect(page.getByRole('status')).toHaveText(message('optionsNeverTaken', [ 'example.com' ]));
});

test('The settings page pairs with the code keypaste shows, and says so when keypaste did not', async ({ page }) => {
    await openOptions(page, { get_pairing: null, begin_pairing: { code: '472 913' }, associate: 'pending' });
    await expect(page.locator('#not-paired')).toBeVisible();
    await page.locator('#connect-button').click();
    await expect(page.locator('#pairing-code')).toHaveText('472 913');
    await expect(page.getByRole('status')).toContainText('4 7 2 9 1 3');
    await expect(page.locator('#connect-button')).toBeHidden();

    await openOptions(page, { get_pairing: null, begin_pairing: { code: '472 913' }, associate: 0 });
    await page.locator('#connect-button').click();
    await expect(page.getByRole('alert')).toContainText(message('pairingFailed'));
    await expect(page.locator('#connect-button')).toBeFocused();
    await expect(page.locator('#pairing-code')).toHaveText('');
});

for (const [ name, file, button, answers ] of [
    [ 'setup', 'welcome/welcome.html', '#pair-button', { get_setup_status: { keypasteAvailable: true, keypasteRunning: true, databaseClosed: false, paired: false, associated: false } } ],
    [ 'settings', 'options/options.html', '#connect-button', { get_pairing: null, get_never_sites: { sites: [] } } ],
] as const) {
    const open = async (page: Page, pairing: Record<string, unknown>) => {
        await stubExtension(page, { ...answers, ...pairing });
        await page.goto(pathToFileURL(`src/${file}`).toString());
        await page.locator(button).click();
    };

    test(`The ${name} page asks to pair with the very code it shows`, async ({ page }) => {
        await open(page, { begin_pairing: { code: '482 913' }, associate: 'pending' });
        await expect(page.locator('#pairing-code')).toHaveText('482 913');
        expect(await sentWith(page, 'associate')).toEqual([ [ '482 913' ] ]);
    });

    test(`The ${name} page says pairing failed, and asks nothing, when a newer press left it no code`, async ({ page }) => {
        await open(page, { begin_pairing: {}, associate: 'pending' });
        await expect(page.getByRole('alert')).toContainText(message('pairingFailed'));
        await expect(page.locator('#pairing-check')).toBeHidden();
        await expect(page.locator(button)).toBeVisible();
        expect(await page.evaluate(() => window.sent)).not.toContain('associate');
    });

    test(`The ${name} page keeps its code shown whatever a website says of an unlock`, async ({ page }) => {
        await open(page, { begin_pairing: { code: '482 913' }, associate: 'pending' });
        await expect(page.locator('#pairing-code')).toBeVisible();
        const tell = (senders: unknown[]) => page.evaluate((senders) => senders.forEach(sender =>
            window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting: true }, sender ?? undefined))), senders);
        await tell([ { id: 'test', url: 'https://github.com/login', tab: { id: 1 } }, { id: 'test', url: 'https://github.com/login' }, { id: 'another' }, null ]);
        await expect(page.locator('#unlock-first')).toBeHidden();
        await expect(page.locator('#pairing-code')).toBeVisible();
        await tell([ { id: 'test' } ]);
        await expect(page.locator('#unlock-first')).toBeVisible();
    });
}

test('Unpair asks first, from the keyboard too, and unpairs only when confirmed', async ({ page }) => {
    await openOptions(page, { get_pairing: PAIRING, unpair: true });
    const button = page.locator('#unpair-button');
    await button.focus();
    await expect(button).toHaveCSS('opacity', '1');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('until you unpair it there too');
    await expect(page.locator('#unpair-cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => window.sent)).not.toContain('unpair');

    await page.keyboard.press('Enter');
    await page.evaluate(() => (window.answers.get_pairing = null));
    await page.locator('#unpair-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#not-paired')).toBeVisible();
    await expect(page.locator('#connect-button')).toBeFocused();
    await expect(page.getByRole('status')).toHaveText(message('stateNotPaired'));
});

test('The question names the pairing it was asked about, sends only that one, and says when it changed since', async ({ page }) => {
    await openOptions(page, { get_pairing: PAIRING, unpair: false });
    await page.locator('#unpair-button').click();
    await expect(page.locator('#unpair-title')).toHaveText(message('optionsUnpairTitle', [ PAIRING.id ]));
    await page.evaluate(() => {
        window.answers.get_pairing = { id: 'Chrome, paired since', created: 9, lastUsed: 9 };
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('#pairing-name')).toHaveText('Chrome, paired since');
    await page.locator('#unpair-confirm').click();
    await expect(page.getByRole('alert')).toContainText(message('optionsUnpairChanged'));
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'unpair').map(m => m.args)))
        .toEqual([ [ { id: PAIRING.id, created: PAIRING.created } ] ]);
});

test('An unpairing the browser could not store keeps the question open and says so', async ({ page }) => {
    await openOptions(page, { get_pairing: PAIRING });
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = (m: { action: string }) => m.action === 'unpair' ? Promise.reject(new Error('Disk full')) : send(m);
    });
    await page.locator('#unpair-button').click();
    await page.locator('#unpair-confirm').click();
    await expect(page.getByRole('alert')).toContainText(message('optionsUnpairFailed'));
    await expect(page.locator('#paired')).toBeVisible();
});

test('The settings page\'s switch turns saving by itself off, and shows what the browser kept', async ({ page }) => {
    await openOptions(page, { get_pairing: null, get_saves_by_itself: true });
    const saving = page.getByRole('switch', { name: message('optionsSavesByItself') });
    await expect(saving).toBeChecked();
    await page.evaluate(() => (window.answers.get_saves_by_itself = false));
    await saving.click();
    expect(await page.evaluate(() => window.sentMessages.filter(m => m.action === 'set_saves_by_itself').map(m => m.args))).toEqual([ [ false ] ]);
    await expect(saving).not.toBeChecked();
    // What the browser could not store is not shown as changed.
    await saving.click();
    await expect(saving).not.toBeChecked();
});

const SAVES = { waiting: { id: 'offer-1', username: 'sam@example.com', offer: 'save' }, saved: { uuid: 'uuid-9', username: 'dana@exmaple.com', written: 'saved', at: Date.now() - 4 * 60 * 1000 } };
const sentArgs = (page: Page, action: string) => page.evaluate(action => window.sentMessages.filter(m => m.action === action).map(m => m.args), action);

test('The popup shows a login that waits to be saved and one just saved, each with what the person can do', async ({ page }) => {
    await openPopup(page, { get_status: STATUS(), popup_saves: SAVES, answer_from_popup: { state: 'done' }, undo_login: { state: 'done' }, open_keypaste: { state: 'refused', reason: '' } });
    const [ waiting, saved ] = [ page.locator('.save').nth(0), page.locator('.save').nth(1) ];
    await expect(waiting).toContainText(message('popupNotSaved'));
    await expect(waiting).toContainText('sam@example.com');
    expect(await waiting.locator('button').allTextContents()).toEqual([ message('barSave'), message('popupDontSave') ]);
    await expect(saved).toContainText('dana@exmaple.com');
    await expect(saved).toContainText('4 minutes ago');
    // Its notice now counts as seen, and it stays while the popup is open.
    expect(await sentArgs(page, 'notice_seen')).toEqual([ [ 'uuid-9' ] ]);
    await expect(rows(page)).toHaveCount(2);

    await saved.getByRole('button', { name: message('barEdit') }).click();
    expect(await sentArgs(page, 'open_keypaste')).toEqual([ [ 'login', 'uuid-9' ] ]);
    await expect(page.getByRole('alert')).toHaveText(message('barNotOpened'));
    await page.evaluate(saves => (window.answers.popup_saves = { saved: saves.saved }), SAVES);
    await waiting.getByRole('button', { name: message('barSave'), exact: true }).click();
    expect(await sentArgs(page, 'answer_from_popup')).toEqual([ [ 1, 'offer-1', 'save' ] ]);
    await expect(page.locator('.save')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.evaluate(() => (window.answers.popup_saves = {}));
    await page.getByRole('button', { name: message('barUndo') }).click();
    expect(await sentArgs(page, 'undo_login')).toEqual([ [ 'uuid-9' ] ]);
    await expect(page.locator('.save')).toHaveCount(0);
});

for (const why of [ 'barRefused', 'barNotStorable' ]) {
    test(`The popup says why keypaste refuses a login (${why}), and offers no save`, async ({ page }) => {
        await openPopup(page, { get_status: STATUS(), popup_saves: { waiting: { ...SAVES.waiting, refused: why } }, answer_from_popup: { state: 'done' } });
        await expect(page.locator('.save')).toContainText(message(why));
        expect(await page.locator('.save button').allTextContents()).toEqual([ message('notificationDismiss') ]);
        await page.getByRole('button', { name: message('notificationDismiss') }).click();
        expect(await sentArgs(page, 'answer_from_popup')).toEqual([ [ 1, 'offer-1', 'not-now' ] ]);
    });
}

test('The popup keeps a waiting login in sight while keypaste is locked, and says when it was not saved', async ({ page }) => {
    await openPopup(page, { get_status: STATUS({ databaseClosed: true }), popup_saves: { waiting: SAVES.waiting }, answer_from_popup: { state: 'locked' } });
    await page.getByRole('button', { name: message('barSave'), exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText(message('popupSaveFailed'));
    await expect(page.locator('.save')).toHaveCount(1);
    await page.getByRole('button', { name: message('popupDontSave') }).click();
    expect((await sentArgs(page, 'answer_from_popup')).at(-1)).toEqual([ 1, 'offer-1', 'not-now' ]);
});

test('The toolbar marks a tab whose login waits to be saved or was saved unseen, over its count of logins', async ({ page }) => {
    await page.goto('about:blank');
    await page.evaluate(() => {
        const badges = [];
        Object.assign(window, { badges, page: { isWaiting: id => id === 2, hasUnseenSave: id => id === 3 }, tabs: { getTabFromId: () => ({ loginCount: 3 }) },
            browser: { action: { setIcon: () => {}, setBadgeText: ({ text, tabId }) => badges.push([ tabId, text ]), setBadgeBackgroundColor: () => {} } } });
    });
    await page.addScriptTag({ path: 'src/background/browserAction.js' });
    await page.evaluate(() => [ 1, 2, 3 ].forEach(id => browserAction.show({ id }, 'normal')));
    expect(await page.evaluate(() => window.badges)).toEqual([ [ 1, '3' ], [ 2, '!' ], [ 3, '!' ] ]);
});

test('A settings page left open shows a pairing made elsewhere without a reload, and takes no page\'s word for one', async ({ page }) => {
    await openOptions(page, { get_pairing: null });
    await expect(page.locator('#connect-button')).toBeVisible();
    const ended = (sender: Record<string, unknown>) => page.evaluate(sender => window.runtimeListeners.forEach(listener => listener({ action: 'pairing_ended' }, sender)), sender);
    const asked = () => page.evaluate(() => window.sent.filter(action => action === 'get_pairing').length);
    await page.evaluate(pairing => (window.answers.get_pairing = pairing), PAIRING);
    await ended({ id: 'test', tab: { id: 3 }, url: 'https://evil.test/' });
    expect(await asked()).toBe(1);
    await ended({ id: 'test' });
    await expect(page.locator('#pairing-name')).toHaveText(PAIRING.id);
    await expect(page.locator('#connect-button')).toBeHidden();
    await expect(page.getByRole('status')).toHaveText(message('statePaired'));
    expect(await asked()).toBe(2);
});

test('A pairing that ends elsewhere leaves the settings page\'s own under way', async ({ page }) => {
    await openOptions(page, { get_pairing: null, begin_pairing: { code: '472 913' }, associate: 'pending' });
    await page.locator('#connect-button').click();
    await expect(page.locator('#pairing-code')).toHaveText('472 913');
    await page.evaluate(() => window.runtimeListeners.forEach(listener => listener({ action: 'pairing_ended' }, { id: 'test' })));
    await expect(page.locator('#pairing-code')).toBeVisible();
    expect(await page.evaluate(() => window.sent.filter(action => action === 'get_pairing').length)).toBe(1);
});

test('A pairing\'s name is shown as text, never read as markup', async ({ page }) => {
    await openOptions(page, { get_pairing: { ...PAIRING, id: '<img src=x>' } });
    await expect(page.locator('#pairing-name')).toHaveText('<img src=x>');
    await expect(page.locator('#paired img')).toHaveCount(0);
});

const SETUP_UNREACHED = { keypasteAvailable: false, keypasteRunning: true, paired: false, associated: false, databaseClosed: true };
const SETUP_UNPAIRED = { ...SETUP_UNREACHED, keypasteAvailable: true, databaseClosed: false };
const SETUP_PAIRED = { ...SETUP_UNPAIRED, paired: true, associated: true };

const openWelcome = async (page: Page, answers: Record<string, unknown>) => {
    await page.clock.install();
    await stubExtension(page, answers);
    await page.goto(pathToFileURL('src/welcome/welcome.html').toString());
};
const nextLook = async (page: Page, status: unknown) => {
    await page.evaluate((status) => (window.answers.get_setup_status = status), status);
    await page.clock.runFor(2000);
};
const stepsIn = (page: Page, state: string) => page.locator(`.step.${state}`).evaluateAll(steps => steps.map(step => step.id));

test('The setup page ticks each step as it comes true, says it, and ends on keypaste is ready', async ({ page }) => {
    await openWelcome(page, { get_setup_status: SETUP_UNREACHED, begin_pairing: { code: '472 913' }, associate: 2 });
    await expect(page.locator('#step-open')).toHaveAttribute('aria-current', 'step');
    expect(await stepsIn(page, 'current')).toEqual([ 'step-open', 'step-allow' ]);
    expect(await stepsIn(page, 'done')).toEqual([]);
    await expect(page.getByRole('status')).toHaveText('');

    await nextLook(page, { ...SETUP_UNREACHED, keypasteAvailable: true, keypasteRunning: false });
    await expect(page.getByRole('status')).toHaveText(`${message('welcomeAllow')}: ${message('welcomeAllowed')}`);
    expect(await stepsIn(page, 'current')).toEqual([ 'step-open' ]);

    await nextLook(page, SETUP_UNPAIRED);
    await expect(page.locator('#pair-button')).toBeVisible();
    expect(await stepsIn(page, 'done')).toEqual([ 'step-open', 'step-allow' ]);
    expect(await page.evaluate(() => window.sent)).not.toContain('begin_pairing');

    await page.evaluate((status) => (window.answers.get_setup_status = status), SETUP_PAIRED);
    await page.locator('#pair-button').click();
    await expect(page.locator('h1')).toHaveText(message('welcomeReady'));
    await expect(page.getByRole('status')).toContainText(message('welcomeReady'));
    expect(await stepsIn(page, 'done')).toHaveLength(3);
    const asked = await page.evaluate(() => window.sent.length);
    await page.clock.runFor(10000);
    expect(await page.evaluate(() => window.sent.length)).toBe(asked);
});

test('While keypaste asks, the setup page shows the code and asks nothing else; a locked keypaste is unlocked first', async ({ page }) => {
    await openWelcome(page, { get_setup_status: { ...SETUP_UNPAIRED, databaseClosed: true }, begin_pairing: { code: '472 913' }, associate: 'pending' });
    await page.locator('#pair-button').click();
    await expect(page.locator('#pairing-code')).toHaveText('472 913');
    await expect(page.locator('#check-title')).toBeFocused();
    const unlockWait = (waiting: boolean) => page.evaluate((waiting) => window.runtimeListeners.forEach(listener => listener({ action: 'unlock_wait_changed', waiting }, { id: 'test' })), waiting);
    await unlockWait(true);
    await expect(page.locator('#unlock-first')).toBeVisible();
    await expect(page.locator('#pairing-code')).toBeHidden();
    await unlockWait(false);
    await expect(page.locator('#pairing-code')).toBeVisible();
    await page.clock.runFor(10000);
    expect(await page.evaluate(() => window.sent.slice(window.sent.indexOf('begin_pairing') + 1))).toEqual([ 'associate' ]);
});

test('The setup page says when keypaste did not pair, or no longer knows the browser, and offers it again', async ({ page }) => {
    await openWelcome(page, { get_setup_status: SETUP_UNPAIRED, begin_pairing: { code: '472 913' }, associate: 0 });
    await page.locator('#pair-button').click();
    await expect(page.getByRole('alert')).toContainText(message('pairingFailed'));
    await expect(page.locator('#pair-button')).toBeFocused();

    await nextLook(page, { ...SETUP_UNPAIRED, paired: true });
    await expect(page.locator('#pairing-lost')).toBeVisible();
    await expect(page.locator('#pair-button')).toHaveText(message('popupReconnectButton'));
});

test('A paired browser stays paired on the setup page while keypaste is locked or out of reach', async ({ page }) => {
    await openWelcome(page, { get_setup_status: { ...SETUP_PAIRED, associated: false, databaseClosed: true } });
    await expect(page.locator('h1')).toHaveText(message('welcomeReady'));
    await page.evaluate((status) => (window.answers.get_setup_status = status), { ...SETUP_UNREACHED, paired: true });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('h1')).toHaveText(message('welcomeTitle'));
    expect(await stepsIn(page, 'done')).toEqual([ 'step-check' ]);
});

const SETUP_CLOSED = { ...SETUP_UNREACHED, keypasteAvailable: true, keypasteRunning: false };
const openButton = (page: Page) => page.locator('#open-button');

test('The setup page offers Open keypaste only where it can open one, and sends nothing before a real press', async ({ page }) => {
    await openWelcome(page, { get_setup_status: SETUP_CLOSED, start_keypaste: { state: 'done' } });
    await expect(page.locator('#open-state')).toHaveText(message('popupNotRunning'));
    await expect(openButton(page)).toHaveText(message('loginListOpenKeypaste'));
    await expect(page.locator('#open-detail')).toBeHidden();
    await openButton(page).evaluate((button: HTMLElement) => button.click());
    await page.clock.runFor(10000);
    for (const status of [ SETUP_UNREACHED, { ...SETUP_CLOSED, paired: true }, { ...SETUP_CLOSED, error: message('errorMessageTimeout') } ]) {
        await nextLook(page, status);
        await expect(openButton(page)).toBeHidden();
        await expect(page.locator('#open-detail')).toBeVisible();
    }
    expect(await sentWith(page, 'start_keypaste')).toEqual([]);
});

test('Open keypaste on the setup page says it opens, once a press, and ticks the step once keypaste runs', async ({ page }) => {
    await openWelcome(page, { get_setup_status: SETUP_CLOSED, start_keypaste: { state: 'done' } });
    await openButton(page).click();
    await expect(page.locator('#open-state')).toHaveText(message('openingKeypaste'));
    await expect(page.getByRole('status')).toHaveText(message('openingKeypaste'));
    await expect(openButton(page)).toBeHidden();
    await expect(page.locator('#open-title')).toBeFocused();
    await page.clock.runFor(20000);
    expect(await sentWith(page, 'start_keypaste')).toEqual([ [] ]);
    await nextLook(page, SETUP_UNPAIRED);
    expect(await stepsIn(page, 'done')).toEqual([ 'step-open', 'step-allow' ]);
    await page.clock.runFor(60000);
    await expect(page.locator('#pair-button')).toBeVisible();
});

test('A keypaste the setup page could not start, or that is not running after 45 seconds, is left to the person, with Try again', async ({ page }) => {
    await page.clock.install();
    for (const [ answer, wait ] of [ [ { state: 'refused' }, 0 ], [ undefined, 0 ], [ { state: 'done' }, 45000 ], [ 'pending', 45000 ] ] as const) {
        await openWelcome(page, { get_setup_status: SETUP_CLOSED, start_keypaste: answer });
        await openButton(page).click();
        if (wait) {
            await page.clock.runFor(wait - 1000);
            await expect(page.locator('#open-state')).toHaveText(message('openingKeypaste'));
            await page.clock.runFor(1000);
        }
        await expect(page.locator('#open-state')).toHaveText(message('loginListNotRunning'));
        await expect(openButton(page)).toHaveText(message('loginListTryAgain'));
        await expect(openButton(page)).toBeFocused();
        await openButton(page).click();
        await expect(page.locator('#open-state')).toHaveText(message(answer && answer !== 'pending' && answer.state === 'refused' || !answer ? 'loginListNotRunning' : 'openingKeypaste'));
        expect((await sentWith(page, 'start_keypaste')).length).toBe(2);
    }
});

// Each state of both pages, for what holds in all of them.
const OWN_PAGES: [ string, string, Record<string, unknown> ][] = [
    [ 'setup, out of reach', 'welcome/welcome.html', { get_setup_status: SETUP_UNREACHED } ],
    [ 'setup, closed', 'welcome/welcome.html', { get_setup_status: SETUP_CLOSED } ],
    [ 'setup, pairing', 'welcome/welcome.html', { get_setup_status: SETUP_UNPAIRED, begin_pairing: { code: '472 913' }, associate: 'pending' } ],
    [ 'setup, ready', 'welcome/welcome.html', { get_setup_status: SETUP_PAIRED } ],
    [ 'settings, paired', 'options/options.html', { get_pairing: { ...PAIRING, id: 'a-very-long-name-with-no-space-in-it-that-a-person-gave-0123456' }, get_never_sites: { sites: [ { site: 'a-rather-long-subdomain-name.example.com', added: PAIRING.created } ], inKeypaste: true } } ],
    [ 'settings, not paired', 'options/options.html', { get_pairing: null } ],
];

for (const [ name, path, answers ] of OWN_PAGES) {
    test(`Nothing on the ${name} page is cut off at 320 px, as a 200% zoom of a narrow window gives`, async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 480 });
        await stubExtension(page, answers);
        await page.goto(pathToFileURL(`src/${path}`).toString());
        await page.locator('#pair-button:visible').click({ timeout: 500 }).catch(() => {});
        const cut = await page.evaluate(() => [ document.documentElement, ...document.querySelectorAll('main *:not(.spoken)') ]
            .filter(element => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0 && getComputedStyle(element).display !== 'inline')
            .map(element => element.id || element.className));
        expect(cut).toEqual([]);
    });
}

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
                .map(row => [ row.textContent || (row.dataset.text ?? row.querySelector('[data-text]')?.getAttribute('data-text')), row.querySelector('button')?.textContent ?? null ]),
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
                runtime: { onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} } },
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
        [ 'refused', 'loginListNotFilled', 'loginListTryAgain' ],
        [ 'not-running', 'popupNotRunning', 'loginListOpenKeypaste' ],
        [ 'not-answering', 'loginListNotAnswering', 'loginListTryAgain' ],
        [ 'locked', 'loginListKeypasteLocked', 'loginListUnlock' ],
    ]) {
        const { rows } = await openList(page, { state });
        expect(rows).toEqual([ [ message(text) + message(button), message(button) ] ]);
    }
});

test('A frame keypaste is never asked about says so with no way forward, and one it refused can ask again', async ({ page }) => {
    expect((await openList(page, { state: 'frame' })).rows).toEqual([ [ message('credentialsBlockedInIframe'), null ] ]);
    const again = message('loginListTryAgain');
    expect((await openList(page, { state: 'frame-refused' })).rows).toEqual([ [ message('loginListFrameRefused') + again, again ] ]);
});

test('The page\'s list draws a warning as a row, no logins without the site again', async ({ page }) => {
    const warned = await openList(page, { state: 'unlocked', site: 'github.com', warning: 'This page\'s connection is not secure.', lockedVaults: [],
        entries: [ { name: 'GitHub', login: 'dan', uuid: '0123456789abcdef0123456789abcdef', vault: '' } ] });
    expect(warned.rows[0]).toEqual([ 'This page\'s connection is not secure.', null ]);

    const empty = await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [], entries: [] });
    expect(empty.rows).toContainEqual([ message('noLoginYet'), null ]);
});

test('The page\'s list gives the toolbar its count of logins and no name', async ({ page }) => {
    await openList(page, { state: 'unlocked', site: 'github.com', warning: '', lockedVaults: [], entries: TWO.entries });
    const messages = await page.evaluate(() => window.sentMessages);
    expect(messages.filter(m => m.action === 'login_count')).toEqual([ { action: 'login_count', args: [ 2 ] } ]);
    expect(JSON.stringify(messages)).not.toContain('dana');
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

test('The toolbar\'s ink follows the scheme a page reports and is kept for the next start', async ({ page }) => {
    await page.goto('about:blank');
    await page.evaluate(() => {
        const icons = [];
        const stored = {};
        Object.assign(window, { icons, stored, keepass: { isConfigured: async () => true, isAssociated: () => true, associated: { hash: 'h' } },
            logError: () => {}, getCurrentTab: async () => ({ id: 1 }), tabs: { getTabFromId: () => undefined },
            browser: { action: { setIcon: ({ path }) => icons.push(path[16]), setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
                storage: { local: { get: async (d) => ({ ...d, ...stored }), set: async (items) => Object.assign(stored, items) } } } });
    });
    await page.evaluate(() => {
        Object.assign(window, { page: { isWaiting: () => false, hasUnseenSave: () => false } });
        keepass.updateToolbar = () => browserAction.showDefault();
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
