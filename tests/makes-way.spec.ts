import { test, expect, BrowserContext, Locator, Page } from '@playwright/test';
import { afterAnswers, loadSite, message, pressOnceSeen, sentWith, settle } from './extension-stub';
import { signIn, start } from './save-offers-harness';

// What keypaste draws over a page gives way to the field the person goes to next. Each click is a press at the field's own place in the
// window, which lands on whatever is drawn there, and what is typed then must reach the field.
const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const SIGN_IN = `<form onsubmit="event.preventDefault()"><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}><button>Sign in</button></form>`;
const SIGN_UP = `<form onsubmit="event.preventDefault()"><input id="new" type="password" autocomplete="new-password" ${FIELD}><input id="again" type="password" autocomplete="new-password" ${FIELD}><button>Create account</button></form>`;
const LOGINS = { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [ { name: 'Site', login: 'dana', uuid: 'u0', vault: '' } ] };
const OFFER = { id: 'offer-1', site: 'site.test', username: 'dana', offer: 'save', count: 0, state: 'unlocked', until: Date.now() + 3600000 };

const list = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const bar = (page: Page) => page.locator('.kpxc-bar--visible');
const notice = (page: Page) => page.locator('.kpxc-notification');
const placeOf = async (field: Locator) => {
    const { x, y, width, height } = (await field.boundingBox())!;
    return { x: x + width / 2, y: y + height / 2 };
};
const isCovered = async (page: Page, id: string) => {
    const at = await placeOf(page.locator(`#${id}`));
    return page.evaluate(({ id, at }) => document.elementFromPoint(at.x, at.y)?.id !== id, { id, at });
};
const clickAt = async (page: Page, id: string) => {
    const { x, y } = await placeOf(page.locator(`#${id}`));
    await page.mouse.click(x, y);
};

test('Typing closes the list, so the next click reaches the password box that was under it', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    await clickAt(page, 'user');
    await settle(page);
    expect(await isCovered(page, 'pass')).toBe(true);

    await page.keyboard.type('dana-typed');
    await clickAt(page, 'pass');
    await page.keyboard.type('made-up-1');
    await expect(page.locator('#pass')).toHaveValue('made-up-1');
    await expect(page.locator('#user')).toHaveValue('dana-typed');
    await expect(list(page)).toHaveCount(0);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('Typing while keypaste is still being asked keeps the list from opening over the next box', async ({ page }) => {
    await loadSite(page, SIGN_IN);
    await page.evaluate(logins => {
        window.answers.list_logins = new Promise(resolve => (window.answerNow = () => resolve(logins)));
    }, LOGINS);
    await clickAt(page, 'user');
    await expect.poll(async () => (await sentWith(page, 'list_logins')).length).toBe(1);
    await page.keyboard.type('d');
    await page.evaluate(() => window.answerNow());
    await afterAnswers(page);
    // Before a click elsewhere, which would close it, and before its styles are in, which show it.
    expect(await page.evaluate(() => kpxcUserAutocomplete.isOpen())).toBe(false);
    await clickAt(page, 'pass');
    await page.keyboard.type('made-up-1');
    await expect(page.locator('#pass')).toHaveValue('made-up-1');
    await expect(list(page)).toHaveCount(0);
});

test('Typing closes the password popup too, so the confirmation under it takes the click', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: { state: 'done', password: 'made-up-by-keypaste', generated: 'g' } });
    await clickAt(page, 'new');
    await expect(page.locator('.kpxcPopup-value')).toBeVisible();
    await settle(page);
    expect(await isCovered(page, 'again')).toBe(true);

    await page.keyboard.type('made-up-2');
    await clickAt(page, 'again');
    await page.keyboard.type('made-up-2');
    await expect(page.locator('#again')).toHaveValue('made-up-2');
    await expect(page.locator('#new')).toHaveValue('made-up-2');
});

test('After typing, Down and the icon open the list again, and Down stays the page\'s where it has a list of its own open', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS, fill_login: { uuid: 'u0', login: 'dana', password: 's3cret', name: 'Site' } });
    // A field keypaste was not asked in keeps its Down.
    await page.locator('#user').focus();
    await page.keyboard.press('ArrowDown');
    await afterAnswers(page);
    expect(await sentWith(page, 'list_logins')).toEqual([]);

    await clickAt(page, 'user');
    await expect(list(page)).toBeVisible();
    await page.keyboard.type('d');
    await expect(list(page)).toHaveCount(0);
    await page.locator('.kpxc-username-icon').click();
    await expect(list(page)).toBeVisible();
    await page.keyboard.type('a');
    await expect(list(page)).toHaveCount(0);

    const asked = (await sentWith(page, 'list_logins')).length;
    await page.evaluate(() => document.getElementById('user').setAttribute('aria-expanded', 'true'));
    await page.keyboard.press('ArrowDown');
    await afterAnswers(page);
    expect((await sentWith(page, 'list_logins')).length).toBe(asked);

    await page.evaluate(() => document.getElementById('user').removeAttribute('aria-expanded'));
    await page.keyboard.press('ArrowDown');
    await expect(list(page)).toBeVisible();
    await pressOnceSeen(page, () => page.keyboard.press('Enter'));
    await expect(page.locator('#pass')).toHaveValue('s3cret');
});

test('A value a script or a fill puts in the field is no typing, and leaves the list open', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    await clickAt(page, 'user');
    await expect(list(page)).toBeVisible();
    await page.evaluate(async () => {
        const user = document.getElementById('user');
        user.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: 'x' }));
        await kpxcFill.setValueWithChange(user, 'dana');
    });
    await afterAnswers(page);
    await expect(page.locator('#user')).toHaveValue('dana');
    await expect(list(page)).toBeVisible();
});

const CORNER = (id: string, place = 'top:40px;right:40px') => `<input id="${id}" style="position:absolute;${place};width:240px;height:28px">`;

test('The bar stands clear of a field in its corner, which takes the click, and still answers', async ({ page }) => {
    await loadSite(page, CORNER('note'));
    await page.evaluate(offer => kpxcSaveBar.offerSave(offer), OFFER);
    await expect(bar(page)).toBeVisible();
    await settle(page);
    await clickAt(page, 'note');
    await page.keyboard.type('typed');
    await expect(page.locator('#note')).toHaveValue('typed');
    await expect(bar(page)).toBeVisible();

    await pressOnceSeen(page, () => page.getByRole('button', { name: message('barNotNow'), exact: true }).click());
    await expect(bar(page)).toHaveCount(0);
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'not-now' ] ]);
});

test('The bar makes way for a form that comes under it once the person is in the page\'s fields', async ({ page }) => {
    await loadSite(page, `<input id="first" ${FIELD}>`);
    await page.evaluate(offer => kpxcSaveBar.offerSave(offer), OFFER);
    await settle(page);
    const before = await bar(page).boundingBox();
    await page.evaluate(corner => document.body.insertAdjacentHTML('beforeend', corner), CORNER('note'));
    expect(await isCovered(page, 'note')).toBe(true);

    await clickAt(page, 'first');
    await page.keyboard.type('a');
    await clickAt(page, 'note');
    await page.keyboard.type('typed');
    await expect(page.locator('#note')).toHaveValue('typed');
    expect((await bar(page).boundingBox())!.y).toBeGreaterThan(before!.y);
});

test('Where a field lies at both its places, the bar keeps its corner, and with no field there it never leaves it', async ({ page }) => {
    await loadSite(page, `<div id="both">${CORNER('note')}${CORNER('other', 'bottom:40px;right:40px')}</div>`);
    await page.evaluate(offer => kpxcSaveBar.offerSave(offer), OFFER);
    await settle(page);
    expect((await bar(page).boundingBox())!.y).toBe(10);
    await page.evaluate(() => document.getElementById('both').remove());
    await page.evaluate(offer => {
        kpxcSaveBar.hide();
        kpxcSaveBar.offerSave(offer);
    }, OFFER);
    await settle(page);
    expect((await bar(page).boundingBox())!.y).toBe(10);
});

test('The notification stands clear of a field under it, which takes the click', async ({ page }) => {
    await loadSite(page, CORNER('note', 'top:24px;left:280px'));
    await page.evaluate(() => kpxcUI.createNotification('warning', 'keypaste did not fill this login.'));
    await expect(notice(page)).toBeVisible();
    await clickAt(page, 'note');
    await page.keyboard.type('typed');
    await expect(page.locator('#note')).toHaveValue('typed');
    await expect(notice(page)).toBeVisible();
});

const HOME = 'https://site.test/login';
const filled = async (context: BrowserContext) => {
    const r = await start(context, { [HOME]: { body: signIn('/login') } });
    await r.bg.evaluate(() => (keepass.ask = async () => ({ message: { site: 'site.test', entries: [ { login: 'dana', name: 'Site', uuid: 'u0', password: 'made-up-1' } ] } })));
    const fill = async () => {
        await expect(r.tab.locator('.kpxc-username-icon')).toBeVisible();
        await r.tab.locator('#user').click();
        await expect(list(r.tab)).toBeVisible();
        await pressOnceSeen(r.tab, () => r.tab.keyboard.press('Enter'));
        await expect(r.tab.locator('#pass')).toHaveValue('made-up-1');
    };
    await r.open(HOME);
    await fill();
    return { ...r, fill };
};

test('After a fill, the same address loaded again has keypaste\'s icon and fills', async ({ context }) => {
    const r = await filled(context);
    await r.open(HOME);
    await r.fill();
});

test('After a fill, a form the page draws anew has keypaste\'s icon and fills', async ({ context }) => {
    const r = await filled(context);
    await r.tab.evaluate(form => (document.body.innerHTML = form), signIn('/login'));
    await r.fill();
});
