import { test, expect, Page } from '@playwright/test';
import { loadSite, message, sentWith, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const BOX = 'style="width:32px;height:40px;margin:0 4px"';
const LOGINS = { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [],
    entries: [ { name: 'Site', login: 'dana', uuid: '0123456789abcdef0123456789abcdef', vault: '' } ] };

const listOpened = (page: Page) => page.evaluate(() => window.sent.filter(action => action === 'list_logins').length);

test('One-time code fields are found by autocomplete, by name or label, and as one box per digit; other fields are not codes', async ({ page }) => {
    await loadSite(page, `
        <input id="marked" autocomplete="one-time-code" ${FIELD}>
        <input id="named" name="otp" ${FIELD}>
        <label>Verification code <input id="labelled" ${FIELD}></label>
        <input id="twofactor" placeholder="2FA code" inputmode="numeric" ${FIELD}>
        <div id="boxes">${Array.from({ length: 6 }, (_, i) => `<input id="box${i}" maxlength="1" inputmode="numeric" ${BOX}>`).join('')}</div>
        <input id="username" autocomplete="username" ${FIELD}>
        <label>Postal code <input id="postal" ${FIELD}></label>
        <input id="initial" maxlength="1" ${BOX}>
        <input id="secret" type="password" ${FIELD}>`);
    const groups = await page.evaluate(() => kpxcCodeFields.find().map(group => group.map(field => field.id)));
    expect(groups).toEqual([ [ 'marked' ], [ 'named' ], [ 'labelled' ], [ 'twofactor' ], [ 'box0', 'box1', 'box2', 'box3', 'box4', 'box5' ] ]);
    expect(await page.evaluate(() => [ 'username', 'postal', 'initial', 'secret' ].map(id => kpxcCodeFields.isCodeField(document.getElementById(id))))).toEqual([ false, false, false, false ]);

    const ONE_TIME_CODE = 2;
    expect(await page.evaluate(() => [ 'marked', 'box5', 'box0' ].map(id => kpxcIcons.iconTypeOf(document.getElementById(id))))).toEqual([ ONE_TIME_CODE, ONE_TIME_CODE, ONE_TIME_CODE ]);
});

test('A click in a code field lists the page\'s logins, and a pick fills only that login\'s current code', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><label>Authentication code <input id="code" ${FIELD}></label></form>`,
        { list_logins: LOGINS, fill_totp: { state: 'done', totp: '482913' } });
    await page.locator('#code').click();
    await expect(page.locator('.kpxcAutocomplete-container')).toContainText(message('codeListNote'));
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#code')).toHaveValue('482913');
    expect((await sentWith(page, 'fill_totp'))[0][0]).toBe('0123456789abcdef0123456789abcdef');
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('A code split into one box per digit fills each box with its digit', async ({ page }) => {
    await loadSite(page, `<div>${Array.from({ length: 6 }, (_, i) => `<input id="box${i}" maxlength="1" inputmode="numeric" ${BOX}>`).join('')}</div>`,
        { list_logins: LOGINS, fill_totp: { state: 'done', totp: '071554' } });
    await page.locator('#box0').click();
    await expect(page.locator('.kpxcAutocomplete-container')).toBeVisible();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => [ ...document.querySelectorAll('input') ].map(box => box.value).join(''))).toBe('071554');
});

test('A code is never filled into a field that is not a code field, nor into boxes it does not fit', async ({ page }) => {
    await loadSite(page, `<input id="username" autocomplete="username" ${FIELD}>
        <div>${Array.from({ length: 6 }, (_, i) => `<input id="box${i}" maxlength="1" ${BOX}>`).join('')}</div>`);
    const filled = await page.evaluate(async () => [
        await kpxcCodeFields.fill([ document.getElementById('username') ], '482913'),
        await kpxcCodeFields.fill(kpxcCodeFields.groupOf(document.getElementById('box0')), '48291'),
        await kpxcCodeFields.fill(kpxcCodeFields.groupOf(document.getElementById('box0')), '48291<'),
    ]);
    expect(filled).toEqual([ false, false, false ]);
    expect(await page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value).join(''))).toBe('');
});

const SIGN_IN = `<form onsubmit="event.preventDefault()"><input id="username" autocomplete="username" ${FIELD}>
    <input id="password" type="password" autocomplete="current-password" ${FIELD}></form>`;

test('The list opens on a person\'s click in a login field, never on focus, autofocus or a script\'s click', async ({ page }) => {
    await loadSite(page, SIGN_IN.replace('id="username"', 'id="username" autofocus'), { list_logins: LOGINS });
    await page.evaluate(() => {
        const field = document.getElementById('username');
        field.focus();
        field.click();
        field.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 30, clientY: 40 }));
        field.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 1, pointerType: 'mouse' }));
    });
    await page.waitForTimeout(300);
    expect(await listOpened(page)).toBe(0);

    await page.locator('#username').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    await expect(page.locator('.kpxcAutocomplete-container')).toBeVisible();
});

test('A click that lands on something the page put over the field opens nothing', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="cover" style="position:absolute;inset:0"></div>'));
    const box = await page.locator('#username').boundingBox();
    await page.mouse.click(box!.x + 60, box!.y + box!.height / 2);
    await page.waitForTimeout(300);
    expect(await listOpened(page)).toBe(0);

    await page.evaluate(() => document.getElementById('cover').remove());
    await page.mouse.click(box!.x + 60, box!.y + box!.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
});
