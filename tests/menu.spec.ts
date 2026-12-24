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
        const { offerFrom } = kpxcSaveBar;
        kpxcSaveBar.offerFrom = (field: Element) => (window.savedFrom = field.id, offerFrom.call(kpxcSaveBar, field));
    }, FIELD);
    await choose(page, '#inner', 'save-login');
    expect(await page.evaluate(() => window.savedFrom)).toBe('inner');
    await expect(page.locator('.kpxc-bar')).toContainText(message('barNoPassword'));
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

const TWO = `<form><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form><form><input id="other" ${FIELD}><input id="new" type="password" autocomplete="new-password" ${FIELD}></form>`;
const values = (page: Page) => page.locator('input').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));
const act = (page: Page, act: string) => page.evaluate(act => window.runtimeListeners.forEach(listener => listener({ action: 'act_from_menu', act })), act);

for (const steered of [ 'other', 'new' ]) {
    test(`A page that keeps the press from other listeners and moves the focus can't choose the field the menu fills: ${steered}`, async ({ page }) => {
        await loadSite(page, `<script>window.addEventListener('contextmenu', e => { e.stopImmediatePropagation(); setTimeout(() => document.getElementById('${steered}').focus(), 50); }, true)</script>${TWO}`, ANSWERS);
        await page.locator('#pass').click({ button: 'right' });
        await expect(page.locator(`#${steered}`)).toBeFocused();
        await act(page, 'fill-login');
        await expect(page.locator('#pass')).toHaveValue('s3cret');
        expect(await values(page)).toEqual([ 'dana', 's3cret', '', '' ]);
    });
}

test('Once the page has taken the clicked field away, or with no press seen, a choice in the menu fills nothing and says so', async ({ page }) => {
    await loadSite(page, TWO, ANSWERS);
    await page.locator('#pass').click({ button: 'right' });
    await page.evaluate(() => {
        document.getElementById('pass')!.remove();
        document.getElementById('new')!.focus();
    });
    for (const job of [ 'fill-login', 'fill-code', 'make-password' ]) {
        await act(page, job);
        await expect(page.locator('.kpxc-notification').first()).toContainText(message('menuFieldUnknown'));
    }
    await expect(popup(page)).toHaveCount(0);
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect([ ...await sentWith(page, 'list_logins'), ...await sentWith(page, 'fill_login') ]).toEqual([]);
});

test('A press on a field counts for one choice', async ({ page }) => {
    await loadSite(page, TWO, ANSWERS);
    await page.evaluate(() => (kpxcSaveBar.offerFrom = (field: Element) => (window.savedFrom = field.id)));
    await choose(page, '#pass', 'save-login');
    expect(await page.evaluate(() => window.savedFrom)).toBe('pass');
    await act(page, 'fill-login');
    await expect(page.locator('.kpxc-notification')).toContainText(message('menuFieldUnknown'));
    expect(await values(page)).toEqual([ '', '', '', '' ]);
});

test('A field too faint to see gets no login: right-clicked, faded under the open list, or reached from a comment box', async ({ page }) => {
    const fade = () => page.evaluate(() => document.head.insertAdjacentHTML('beforeend', '<style>.faint { opacity: 0.05 }</style>'));
    await loadSite(page, `<div class="faint"><input id="field" type="password" ${FIELD}></div>`, ANSWERS);
    await fade();
    await choose(page, '#field', 'fill-login');
    await expect(popup(page)).toContainText(message('loginListCannotFill'));

    await loadSite(page, `<div class="faint"><input id="field" type="password" autocomplete="new-password" ${FIELD}></div>`,
        { ...ANSWERS, list_logins: { ...ANSWERS.list_logins, entries: [ LOGIN, { ...LOGIN, login: 'sam', uuid: 'f'.repeat(32) } ] } });
    await choose(page, '#field', 'fill-login');
    await expect(popup(page).getByRole('option')).toHaveCount(2);
    await fade();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(popup(page)).toContainText(message('loginListCannotFill'));

    await loadSite(page, `<textarea id="note"></textarea><form class="faint"><input id="user" autocomplete="username" ${FIELD}><input id="field" type="password" autocomplete="current-password" ${FIELD}></form>`, ANSWERS);
    await fade();
    await choose(page, '#note', 'fill-login');
    await expect(popup(page)).toContainText(message('loginListCannotFill'));
    expect(await values(page)).toEqual([ '', '' ]);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('A field whose menu was dismissed is forgotten with the next press', async ({ page }) => {
    await loadSite(page, TWO, ANSWERS);
    await page.locator('#pass').click({ button: 'right' });
    await page.locator('#other').click();
    await act(page, 'fill-login');
    await expect(page.locator('.kpxc-notification')).toContainText(message('menuFieldUnknown'));
    expect(await values(page)).toEqual([ '', '', '', '' ]);
});

test('A menu opened by the keyboard acts on the field that has the focus', async ({ page }) => {
    await loadSite(page, TWO, ANSWERS);
    await page.locator('#pass').click();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.addEventListener('contextmenu', () => (window.menuOpened = true)));
    await page.keyboard.press('ContextMenu');
    test.skip(!await page.evaluate(() => window.menuOpened === true), 'This browser opens no menu by the key here');
    await act(page, 'fill-login');
    await expect(page.locator('#pass')).toHaveValue('s3cret');
});
