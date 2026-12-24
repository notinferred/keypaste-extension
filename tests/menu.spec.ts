import { test, expect, Page } from '@playwright/test';
import { afterAnswers, loadSite, message, sentWith, settle, settleAfter, showing } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const LOGIN = { name: 'Site', login: 'dana', uuid: '0123456789abcdef0123456789abcdef', vault: '' };
const ANSWERS = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames', 'generator' ] },
    list_logins: { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [ LOGIN ] },
    fill_login: { ...LOGIN, password: 's3cret' },
    fill_totp: { state: 'done', totp: '482913' },
    generate_password: { state: 'done', password: 'made-up-by-keypaste', generated: 'g', adjustable: true, bits: 119, limits: '' },
    use_generated: { state: 'done', generated: 'kept' },
    keep_draft: { state: 'done', written: 'drafted' },
};

// A choice in the browser's menu, which the browser sends to the frame and not to the field it was opened on.
const choose = async (page: Page, selector: string, act: string) => {
    await page.locator(selector).click({ button: 'right' });
    await page.evaluate(act => window.runtimeListeners.forEach(listener => listener({ action: 'act_from_menu', act })), act);
};
const popup = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const press = async (page: Page, name: string) => {
    await settle(page);
    await page.getByRole('button', { name, exact: true }).click();
};

// Each a field keypaste takes for something else, or for nothing.
for (const [ what, field, filled ] of [
    [ 'a text field keypaste sees nothing in', `<input id="field" ${FIELD}>`, 'dana' ],
    [ 'a field it takes for a code\'s', `<input id="field" name="otp" ${FIELD}>`, 'dana' ],
    [ 'the new password of a change', `<input type="password" autocomplete="current-password" ${FIELD}><input id="field" type="password" autocomplete="new-password" ${FIELD}>`, 's3cret' ],
] as const) {
    test(`Fill login fills the login picked into the field that was right-clicked: ${what}`, async ({ page }) => {
        await loadSite(page, field, ANSWERS);
        await choose(page, '#field', 'fill-login');
        await expect(popup(page)).toHaveCount(1);
        await settle(page);
        await page.keyboard.press('Enter');
        await expect(page.locator('#field')).toHaveValue(filled);
    });
}

test('Fill login in a sign-in keypaste knows fills its one login at once', async ({ page }) => {
    await loadSite(page, `<form><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>`, ANSWERS);
    await choose(page, '#pass', 'fill-login');
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    await expect(page.locator('#user')).toHaveValue('dana');
});

test('Fill login in a comment box goes to the page\'s login field, and with none says what to do', async ({ page }) => {
    await loadSite(page, `<textarea id="note"></textarea><form><input id="user" autocomplete="username" ${FIELD}></form>`, ANSWERS);
    await choose(page, '#note', 'fill-login');
    await expect(page.locator('#user')).toHaveValue('dana');
    await expect(page.locator('#note')).toHaveValue('');

    await loadSite(page, '<div id="note" contenteditable style="height:60px">Note</div>', ANSWERS);
    await choose(page, '#note', 'fill-login');
    await expect(popup(page)).toContainText(message('loginListCannotFill'));
    await page.keyboard.press('Escape');
    await choose(page, '#note', 'fill-code');
    await expect(popup(page)).toContainText(message('loginListNoCodeField'));
    expect(await sentWith(page, 'list_logins')).toEqual([]);
});

test('Fill one-time code fills the code picked into the field that was right-clicked, whatever it looks like', async ({ page }) => {
    await loadSite(page, `<input id="field" ${FIELD}><input id="other" name="otp" ${FIELD}>`, ANSWERS);
    await choose(page, '#field', 'fill-code');
    await expect(popup(page)).toHaveCount(1);
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#field')).toHaveValue('482913');
    await expect(page.locator('#other')).toHaveValue('');
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('Make a password fills any password field at once, and no field of its form with it', async ({ page }) => {
    await loadSite(page, `<form><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>`, ANSWERS);
    await choose(page, '#pass', 'make-password');
    await press(page, `${message('generatorApply')}, ${message('generatorFillsOne')}`);
    await expect(page.locator('#pass')).toHaveValue('made-up-by-keypaste');
    await expect(page.locator('#user')).toHaveValue('');
});

test('Make a password in a field that shows what is typed asks first, and a field that starts to show it gets none', async ({ page }) => {
    await loadSite(page, `<input id="field" ${FIELD}><input id="pass" type="password" ${FIELD}>`, ANSWERS);
    await choose(page, '#field', 'make-password');
    await expect(popup(page)).toContainText(message('generatorReadable'));
    expect(await sentWith(page, 'generate_password')).toEqual([]);
    await settle(page);
    const asked = await showing(page);
    await press(page, message('contextMenuMakePassword'));
    await settleAfter(page, asked);
    await press(page, `${message('generatorApply')}, ${message('generatorFillsOne')}`);
    await expect(page.locator('#field')).toHaveValue('made-up-by-keypaste');

    await choose(page, '#pass', 'make-password');
    await expect(page.locator('[data-part="apply"]')).toBeVisible();
    await page.evaluate(() => ((document.getElementById('pass') as HTMLInputElement).type = 'text'));
    await press(page, `${message('generatorApply')}, ${message('generatorFillsOne')}`);
    await afterAnswers(page);
    await expect(page.locator('#pass')).toHaveValue('');
});

test('Make a password where nothing can be filled gives it to copy instead', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'The test driver gives Firefox no clipboard permission');
    await page.context().grantPermissions([ 'clipboard-read', 'clipboard-write' ]);
    await loadSite(page, '<textarea id="note"></textarea>', ANSWERS);
    await choose(page, '#note', 'make-password');
    await expect(page.locator('[data-part="copy"]')).toHaveText(message('generatorCopyShort'));
    await expect(page.locator('[data-part="apply"]')).toHaveCount(0);
    await press(page, message('generatorCopy'));
    await expect(popup(page)).toContainText(message('generatorCopied'));
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('made-up-by-keypaste');
    await expect(page.locator('#note')).toHaveValue('');
});

test('Save this login is asked of the field that was right-clicked, in the page\'s own shadow root too', async ({ page }) => {
    await loadSite(page, '<div id="host"></div>', ANSWERS);
    await page.evaluate(FIELD => {
        document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = `<input id="inner" ${FIELD}>`;
        kpxcSaveBar.offerFrom = (field: Element) => (window.savedFrom = field.id);
    }, FIELD);
    await choose(page, '#inner', 'save-login');
    expect(await page.evaluate(() => window.savedFrom)).toBe('inner');
});

test('A menu a page\'s script opens chooses no field', async ({ page }) => {
    await loadSite(page, `<input id="field" ${FIELD}><input id="other" ${FIELD}>`, ANSWERS);
    await page.evaluate(() => (kpxcSaveBar.offerFrom = (field: Element) => (window.savedFrom = field.id)));
    await page.locator('#field').click({ button: 'right' });
    await page.evaluate(() => {
        document.getElementById('other')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true }));
        window.runtimeListeners.forEach(listener => listener({ action: 'act_from_menu', act: 'save-login' }));
    });
    expect(await page.evaluate(() => window.savedFrom)).toBe('field');
});
