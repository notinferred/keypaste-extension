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
        // As in a browser, where no answer comes before the click that asked is over: that click would call the list off itself.
        window.answers.is_connected = { then: (resolve: (connected: boolean) => void) => setTimeout(resolve, 0, true) };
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

test('After typing, Down and the icon open the list again, and Down stays the page\'s where the box has suggestions of its own', async ({ page }) => {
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
    for (const [ name, value ] of [ [ 'role', 'combobox' ], [ 'list', 'names' ], [ 'aria-autocomplete', 'list' ], [ 'aria-controls', 'names' ], [ 'aria-haspopup', 'listbox' ], [ 'aria-expanded', 'true' ] ]) {
        await page.evaluate(([ name, value ]) => document.getElementById('user').setAttribute(name, value), [ name, value ]);
        await page.keyboard.press('ArrowDown');
        await afterAnswers(page);
        expect((await sentWith(page, 'list_logins')).length, name).toBe(asked);
        await page.evaluate(name => document.getElementById('user').removeAttribute(name), name);
    }

    await page.keyboard.press('ArrowDown');
    await expect(list(page)).toBeVisible();
    await pressOnceSeen(page, () => page.keyboard.press('Enter'));
    await expect(page.locator('#pass')).toHaveValue('s3cret');
});

test('In a comment box a password was made for, Down after typing moves the caret and opens nothing', async ({ page }) => {
    await loadSite(page, '<textarea id="note" rows="4">one\ntwo</textarea>', { generate_password: { state: 'done', password: 'made-up-by-keypaste', generated: 'g' } });
    await page.locator('#note').click({ button: 'right' });
    await page.evaluate(() => window.runtimeListeners.forEach(listener => listener({ action: 'act_from_menu', act: 'make-password' })));
    await expect(list(page)).toBeVisible();
    await page.locator('#note').focus();
    await page.evaluate(() => (document.getElementById('note') as HTMLTextAreaElement).setSelectionRange(0, 0));
    await page.keyboard.type('a');
    await expect(list(page)).toHaveCount(0);

    await page.keyboard.press('ArrowDown');
    await afterAnswers(page);
    await expect(list(page)).toHaveCount(0);
    await page.keyboard.type('b');
    await expect(page.locator('#note')).toHaveValue('aone\ntbwo');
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

test('A press on the bar\'s button counts though a field has come under it', async ({ page }) => {
    await loadSite(page, '');
    await page.evaluate(offer => kpxcSaveBar.offerSave(offer), OFFER);
    await settle(page);
    await page.evaluate(corner => document.body.insertAdjacentHTML('beforeend', corner), CORNER('note'));
    expect(await isCovered(page, 'note')).toBe(true);
    await pressOnceSeen(page, () => page.getByRole('button', { name: message('barNotNow'), exact: true }).click());
    await expect(bar(page)).toHaveCount(0);
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'not-now' ] ]);
});

test('A press on the notification\'s button closes it though a field has come under it', async ({ page }) => {
    await loadSite(page, '');
    await page.evaluate(() => kpxcUI.createNotification('warning', 'keypaste did not fill this login.'));
    await expect(notice(page)).toBeVisible();
    await page.evaluate(corner => document.body.insertAdjacentHTML('beforeend', corner), CORNER('under', 'top:24px;left:500px'));
    expect(await isCovered(page, 'under')).toBe(true);
    await page.getByRole('button', { name: message('notificationDismiss') }).click();
    await expect(notice(page)).toHaveCount(0, { timeout: 2000 });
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

// RubyGems' sign-up as its page writes it, in a window so low that the password popup stands above its field.
const LONG_SIGN_UP = `<form method="get" action="/welcome">
    <label for="user_full_name">Full name</label><input type="text" name="user[full_name]" id="user_full_name" ${FIELD}>
    <label for="user_email">Email address</label><input required type="email" name="user[email]" id="user_email" ${FIELD}>
    <label for="user_handle">Username</label><input required type="text" name="user[handle]" id="user_handle" ${FIELD}>
    <label for="user_password">Password</label><input autocomplete="new-password" required type="password" name="user[password]" id="user_password" ${FIELD}>
    <button id="go">Sign up</button></form>`;
const MADE = 'made-up-by-keypaste';
// keypaste's part as its app does it: a login saved is the site's draft where that has the same username or none, and else a second login,
// which it does not save by itself.
const signingUp = async (context: BrowserContext) => {
    const r = await start(context, { 'https://site.test/join': { body: LONG_SIGN_UP }, 'https://site.test/welcome': { body: '<h1>Account created</h1><a href="/out">Sign out</a>' } }, { features: [ 'saves', 'email' ] });
    await r.bg.evaluate(password => {
        window.vault = [];
        keepass.generatePassword = async () => ({ state: 'done', password, generated: 'history-1' });
        keepass.writeLogin = async (_tab, [ action, , , { login, email, answer } ]) => {
            const draft = window.vault.find(kept => kept.isDraft && [ '', login ].includes(kept.username));
            if (action === kpActions.KEEP_DRAFT) {
                window.vault.push({ username: login, isDraft: true });
                window.draft = login;
                return { state: 'done', written: 'drafted', uuid: 'd1' };
            }
            if (answer === 'automatic' && !draft && window.vault.length > 0) {
                return { state: 'refused' };
            }
            window.vault = [ ...window.vault.filter(kept => kept !== draft), { username: login, email, answer } ];
            return { state: 'done', written: 'saved', uuid: 'n1' };
        };
    }, MADE);
    await r.tab.setViewportSize({ width: 800, height: 420 });
    await r.open('https://site.test/join');
    for (const [ id, typed ] of [ [ 'user_full_name', 'Dana Example' ], [ 'user_email', 'dana@site.test' ], [ 'user_handle', 'dana' ] ]) {
        await r.tab.locator(`#${id}`).click();
        await r.tab.keyboard.type(typed);
    }
    const apply = async () => {
        await r.tab.locator('#user_password').click();
        await expect(r.tab.locator('.kpxcPopup-value')).toBeVisible();
        await settle(r.tab);
        expect(await isCovered(r.tab, 'user_handle')).toBe(true);
        await pressOnceSeen(r.tab, () => r.tab.getByRole('button', { name: message('generatorApply') }).click());
        await expect(r.tab.locator('#user_password')).toHaveValue(MADE);
        await expect(bar(r.tab)).toContainText(message('barDraftKept'));
    };
    const send = async () => {
        await r.tab.locator('#go').click();
        await expect(bar(r.tab)).toContainText(message('barSaved'));
        return r.bg.evaluate(() => window.vault);
    };
    return { ...r, apply, send, draft: () => r.bg.evaluate(() => window.draft) };
};
const ONE_LOGIN = [ { username: 'dana', email: 'dana@site.test', answer: 'automatic' } ];

test('A sign-up whose username is under the password popup keeps its draft with that username, and is saved by itself as one login', async ({ context }) => {
    const r = await signingUp(context);
    await r.apply();
    expect(await r.draft()).toBe('dana');
    expect(await r.send()).toEqual(ONE_LOGIN);
});

test('Where the page covers the username typed, the draft has none, and the sign-up is still saved as one login', async ({ context }) => {
    const r = await signingUp(context);
    await r.tab.evaluate(() => {
        const { left, top, width, height } = document.getElementById('user_handle')!.getBoundingClientRect();
        const cover = Object.assign(document.createElement('div'), { id: 'cover' });
        cover.style.cssText = `position:fixed;background:#fff;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
        document.body.append(cover);
    });
    await r.apply();
    expect(await r.draft()).toBe('');
    await r.tab.evaluate(() => document.getElementById('cover')!.remove());
    expect(await r.send()).toEqual(ONE_LOGIN);
});
