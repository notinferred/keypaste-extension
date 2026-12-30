import { test, expect, Page } from '@playwright/test';
import { GENERATOR, afterAnswers, iconSettled, loadSite, message, sentWith, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const SIGN_IN = `<form onsubmit="return false"><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>`;
const SIGN_UP = `<form onsubmit="return false"><input id="new" type="password" autocomplete="new-password" ${FIELD}></form>`;
const LOGIN = { name: 'Site', login: 'dana', uuid: '0123456789abcdef0123456789abcdef', vault: '' };
const LOGINS = { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [ LOGIN ] };
const popup = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const answer = (page: Page, action: string, value: unknown) => page.evaluate(([ action, value ]) => (window.answers[action as string] = value), [ action, value ]);
const press = async (page: Page, name: string) => {
    await settle(page);
    await page.getByRole('button', { name, exact: true }).click();
};
// Loads the page with a clock the test moves on, so the seconds keypaste has to answer pass at once.
const slow = (page: Page, body: string, answers: Record<string, unknown>) => page.clock.install().then(() => loadSite(page, body, answers));
// Asked outside the click's own event, as in a browser, whose messages always take longer than it.
const ask = (page: Page) => page.evaluate(() => void kpxcIcons.activate(document.getElementById('user')));

test('A keypaste that gives no answer in five seconds is said not to answer, and Try again asks again', async ({ page }) => {
    await slow(page, SIGN_IN, { list_logins: 'pending' });
    await ask(page);
    await page.clock.runFor(4900);
    await expect(popup(page)).toHaveCount(0);
    await page.clock.runFor(200);
    await expect(popup(page)).toContainText(message('loginListNotAnswering'));
    await answer(page, 'list_logins', LOGINS);
    await page.clock.runFor(1000);
    await page.getByRole('button', { name: message('loginListTryAgain') }).click();
    await expect(popup(page).getByRole('option')).toHaveCount(1);
});

test('While the person is asked to unlock, the list waits and shows the logins as they come', async ({ page }) => {
    await slow(page, SIGN_IN, { get_status: { keypasteAvailable: true, unlockWaiting: true }, list_logins: 'pending' });
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = (m: { action: string }) => m.action === 'list_logins' ? new Promise(resolve => (window.answerList = resolve)) : send(m);
    });
    await ask(page);
    await page.clock.runFor(5100);
    await expect(popup(page)).toContainText(message('unlockingInKeypaste'));
    await expect(popup(page).getByRole('button')).toHaveCount(0);
    await page.evaluate(logins => window.answerList(logins), LOGINS);
    await expect(popup(page).getByRole('option')).toHaveCount(1);
});

test('A pick and a password keypaste does not answer are said too', async ({ page }) => {
    await slow(page, SIGN_IN, { list_logins: LOGINS, fill_login: 'pending' });
    await page.locator('#user').click();
    await page.clock.runFor(700);
    await page.keyboard.press('Enter');
    await afterAnswers(page).catch(() => {});
    await page.clock.runFor(5100);
    await expect(popup(page)).toContainText(message('loginListNotAnswering'));

    await loadSite(page, SIGN_UP, { open_generator: 'pending' });
    await page.locator('#new').click();
    await page.clock.runFor(700);
    await page.keyboard.press('Enter');
    await page.clock.runFor(5100);
    await expect(popup(page)).toContainText(message('loginListNotAnswering'));
    await expect(popup(page).getByRole('button', { name: message('loginListTryAgain') })).toBeVisible();
});

test('A one-time code keypaste refuses is said in the list, with Try again', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, { list_logins: LOGINS, fill_totp: { state: 'refused' } });
    await page.locator('#code').click();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(popup(page)).toContainText(message('codeNotFilled'));
    await press(page, message('loginListTryAgain'));
    await expect(popup(page).getByRole('option')).toHaveCount(1);
});

test('A closed keypaste that Open keypaste could not open is left to the person, with Try again', async ({ page }) => {
    const closed = { state: 'not-running', site: 'site.test' };
    for (const [ body, field, action, args ] of [ [ SIGN_IN, '#user', 'list_logins', { askTrust: true, unlock: true } ], [ SIGN_UP, '#new', 'open_generator', { unlock: true } ] ] as const) {
        await loadSite(page, body, { [action]: closed });
        await page.locator(field).click();
        if (action === 'open_generator') {
            await press(page, message('generatorOpen'));
        }
        await expect(popup(page)).toContainText(message('popupNotRunning'));
        await press(page, message('loginListOpenKeypaste'));
        await expect(popup(page)).toContainText(message('loginListNotRunning'));
        await expect(popup(page).getByRole('button', { name: message('loginListTryAgain') })).toBeVisible();
        expect((await sentWith(page, action)).map(sent => sent.at(-1))).toContainEqual(args);
    }
});

test('An unlock the person called off fills nothing and says so, and Try again asks for it again', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: { state: 'locked', site: 'site.test' } });
    await page.locator('#user').click();
    await press(page, message('loginListUnlock'));
    await expect(popup(page)).toContainText(message('loginListNotFilled'));
    await answer(page, 'list_logins', LOGINS);
    await press(page, message('loginListTryAgain'));
    await expect(popup(page).getByRole('option')).toHaveCount(1);
    expect((await sentWith(page, 'list_logins')).map(([ , options ]) => (options as { unlock?: boolean }).unlock ?? false)).toEqual([ false, true, true ]);
});

test('The password popup on a locked keypaste offers Unlock, and unlocks only when asked', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...GENERATOR, open_generator: { state: 'locked' } });
    await page.locator('#new').click();
    await press(page, message('generatorOpen'));
    await expect(popup(page)).toContainText(message('loginListKeypasteLocked'));
    await expect(popup(page).getByRole('button')).toHaveText([ message('loginListUnlock') ]);
    expect((await sentWith(page, 'open_generator'))[0]).toHaveLength(1);
    await answer(page, 'open_generator', GENERATOR.open_generator);
    await press(page, message('loginListUnlock'));
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    expect((await sentWith(page, 'open_generator'))[1][1]).toEqual({ unlock: true });
});

test('After the extension was updated under a page, a click on its icon offers to reload the page, and a click in the field does nothing', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    await iconSettled(page);
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    await page.evaluate(() => {
        const gone = () => {
            throw new Error('Extension context invalidated.');
        };
        Object.assign(browser.runtime, { id: undefined, getURL: gone, sendMessage: gone });
        browser.i18n.getMessage = gone;
        window.stillHere = true;
    });
    await page.locator('#user').click();
    await afterAnswers(page);
    await expect(popup(page)).toHaveCount(0);

    const icon = page.locator('.kpxc-username-icon').first();
    await icon.click();
    await expect(popup(page)).toContainText('Reload this page to use keypaste');
    await press(page, 'Later');
    await expect(popup(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.stillHere)).toBe(true);

    await icon.click();
    await settle(page);
    await Promise.all([ page.waitForEvent('load'), page.getByRole('button', { name: 'Reload' }).click() ]);
    expect(await page.evaluate(() => window.stillHere)).toBeUndefined();
    expect(errors).toEqual([]);
});

const CONTINUES = { get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] }, list_logins: LOGINS };
const LAST = { uuid: LOGIN.uuid, login: '', password: 's3cret', name: 'Site' };
// The password page after the username's, with keypaste's word on what continues there still to come.
const askToContinue = async (page: Page) => {
    await slow(page, `<input id="search" ${FIELD}><form><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>`, CONTINUES);
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = (m: { action: string }) => m.action === 'continue_login' ? new Promise(resolve => (window.answerContinued = resolve)) : send(m);
        kpxc.features = [ 'continued' ];
        void kpxcIcons.activate(document.getElementById('pass'), { direct: true });
    });
    await page.waitForFunction(() => window.answerContinued);
};

test('A fill that continues the last one says after five seconds that keypaste doesn\'t answer, and an answer after that fills nothing', async ({ page }) => {
    await askToContinue(page);
    await page.clock.runFor(5100);
    await expect(popup(page)).toContainText(message('loginListNotAnswering'));
    await page.evaluate(last => window.answerContinued(last), LAST);
    await page.clock.runFor(1000);
    await expect(page.locator('#pass')).toHaveValue('');
});

test('An answer that comes once the person has gone on continues no fill', async ({ page }) => {
    await askToContinue(page);
    await page.locator('#search').click();
    await page.evaluate(last => window.answerContinued(last), LAST);
    await page.clock.runFor(1000);
    await expect(page.locator('#pass')).toHaveValue('');
    await expect(popup(page)).toHaveCount(0);
    await expect(page.locator('#search')).toBeFocused();
});

test('A second click on the icon while its fill is under way asks for no other', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    await page.evaluate(login => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = (m: { action: string }) => {
            const sent = send(m);
            return m.action === 'fill_login' ? new Promise(resolve => (window.answerFill = () => resolve({ ...login, password: 's3cret' }))) : sent;
        };
    }, LOGIN);
    await iconSettled(page);
    await page.locator('.kpxc-username-icon').click();
    await page.waitForFunction(() => window.answerFill);
    await page.locator('.kpxc-username-icon').click();
    await afterAnswers(page);
    expect(await sentWith(page, 'list_logins')).toHaveLength(1);
    await page.evaluate(() => window.answerFill());
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    expect(await sentWith(page, 'fill_login')).toHaveLength(1);
    await expect(popup(page)).toHaveCount(0);
});

test('While one fill waits, another field\'s icon still answers, and the fill it left is called off', async ({ page }) => {
    await loadSite(page, `<form><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>${SIGN_UP}`,
        { ...CONTINUES, ...GENERATOR });
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = (m: { action: string }) => m.action === 'continue_login' ? new Promise(resolve => (window.answerContinued = resolve)) : send(m);
        // The icon's click on a fill that waits, however long the icon was seen.
        void kpxcIcons.activate(document.getElementById('pass'), { direct: true });
    });
    await page.waitForFunction(() => window.answerContinued);
    await page.locator('.kpxc-username-icon').nth(await page.evaluate(() => kpxcUsernameIcons.icons.findIndex(icon => icon.inputField.id === 'new'))).click();
    await expect(popup(page)).toContainText(message('generatorTitle'));
    await page.evaluate(last => window.answerContinued(last), LAST);
    await afterAnswers(page);
    await expect(page.locator('#pass')).toHaveValue('');
});
