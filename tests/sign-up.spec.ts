import { test, expect, Page } from '@playwright/test';
import { afterAnswers, loadSite, message, sentWith, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const SIGN_UP = `<form id="signup" onsubmit="event.preventDefault()">
    <input id="email" type="email" autocomplete="email" ${FIELD}>
    <input id="password" type="password" autocomplete="new-password" minlength="12" maxlength="40" passwordrules="required: lower; required: digit;" ${FIELD}>
    <input id="confirm" type="password" autocomplete="new-password" ${FIELD}>
    <button id="create" type="submit">Create account</button>
</form>`;
const GENERATED = { state: 'done', password: 'vT4r-qe9X-mB2k-Lp7w', generated: 'history-1' };

const values = (page: Page) => page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value));
const iconTypes = (page: Page) => page.evaluate(() => Object.fromEntries([ ...document.querySelectorAll('input') ].map(input => [ input.id, kpxcIcons.iconTypeOf(input) ?? null ])));

test('New-password fields, by their autocomplete, as a confirmation pair or in a sign-up form, carry the key icon for a generated password', async ({ page }) => {
    await loadSite(page, `${SIGN_UP}
        <form id="pair" onsubmit="event.preventDefault()"><input id="pair-user" ${FIELD}><input id="pair-new" type="password" ${FIELD}><input id="pair-again" type="password" ${FIELD}></form>
        <form id="register-form" action="/register"><input id="lone-user" ${FIELD}><input id="lone" type="password" ${FIELD}><button>Register</button></form>
        <form id="signin" action="/session"><input id="user" autocomplete="username" ${FIELD}><input id="current" type="password" autocomplete="current-password" ${FIELD}><button>Sign in</button></form>`);
    const types = await iconTypes(page);
    const NEW_PASSWORD = 1;
    expect([ types.password, types.confirm, types['pair-new'], types['pair-again'], types.lone ]).toEqual(Array(5).fill(NEW_PASSWORD));
    expect(types.current).not.toBe(NEW_PASSWORD);
});

test('Use fills the generated password into the field and its confirmation, masked until then, and keypaste keeps a draft', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED, keep_draft: { state: 'done', written: 'drafted' }, discard_draft: { state: 'done', written: 'discarded' } });
    await page.locator('#email').fill('dana@example.com');
    await page.locator('#password').click();

    const offer = page.locator('.kpxcAutocomplete-offer');
    await expect(page.locator('.kpxcAutocomplete-title')).toHaveText(message('generatorOfferTitle'));
    await expect(offer).toContainText(message('generatorLength', [ GENERATED.password.length ]));
    expect(await page.locator('.kpxcAutocomplete-container').textContent()).not.toContain(GENERATED.password);
    expect(await sentWith(page, 'generate_password')).toEqual([ [ { passwordrules: 'required: lower; required: digit;', minlength: '12', maxlength: '40' } ] ]);

    await settle(page);
    await page.getByText(message('generatorAnother'), { exact: true }).click();
    await expect.poll(async () => (await sentWith(page, 'generate_password')).length).toBe(2);
    await settle(page);
    await page.getByText(message('generatorUse'), { exact: true }).click();

    await expect.poll(() => values(page)).toEqual([ 'dana@example.com', GENERATED.password, GENERATED.password ]);
    expect(await sentWith(page, 'keep_draft')).toEqual([ [ 'dana@example.com', 'history-1' ] ]);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barDraftKept'));

    await settle(page);
    await page.getByRole('button', { name: message('barCancelDraft'), exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.sent.filter(action => action === 'discard_draft').length)).toBe(1);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barDraftRemoved'));
});

test('Enter in the field uses the offered password, once the offer has been shown a moment', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED, keep_draft: { state: 'done', written: 'drafted' } });
    await page.locator('#password').click();
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeVisible();
    await page.keyboard.press('Enter');
    expect(await values(page)).toEqual([ '', '', '' ]);
    await settle(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => values(page)).toEqual([ '', GENERATED.password, GENERATED.password ]);
});

test('The arrow keys go through Use, Another one and Not now', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED });
    await page.locator('#password').click();
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeVisible();
    await settle(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sentWith(page, 'generate_password')).length).toBe(2);
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeVisible();
    await settle(page);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeHidden();
    expect(await values(page)).toEqual([ '', '', '' ]);
});

test('Not now closes the offer, fills nothing and keeps no draft', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED });
    await page.locator('#password').click();
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeVisible();
    await settle(page);
    await page.getByText(message('generatorNotNow'), { exact: true }).click();
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeHidden();
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await sentWith(page, 'keep_draft')).toEqual([]);
});

test('While keypaste is locked the offer says it is waiting for keypaste until the password comes', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: 'pending' });
    await page.evaluate(() => (kpxc.databaseState = DatabaseState.LOCKED));
    await page.locator('#password').click();
    await expect(page.locator('.kpxcAutocomplete-container')).toContainText(message('unlockingInKeypaste'));
});

test('A sent sign-up hands the background its username, new password and kind, and a confirmation that differs sends nothing', async ({ page }) => {
    await loadSite(page, SIGN_UP);
    await page.locator('#email').fill('dana@example.com');
    await page.locator('#password').fill('typed-password-1');
    await page.locator('#confirm').fill('typed-password-2');
    await page.locator('#create').click();
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);

    // The send the mismatch refused was not counted, so this one is not taken for its repeat.
    await page.locator('#confirm').fill('typed-password-1');
    await page.locator('#create').click();
    const [ [ submitted ] ] = await sentWith(page, 'remember_submitted_login');
    expect(submitted).toMatchObject({ username: 'dana@example.com', password: 'typed-password-1', kind: 'new' });
});

test('A submit the page makes, by its own event, requestSubmit or a password it filled, asks keypaste nothing', async ({ page }) => {
    await loadSite(page, SIGN_UP);
    await page.evaluate(() => {
        for (const [ id, value ] of [ [ 'email', 'dana@example.com' ], [ 'password', 'page-chosen-1' ], [ 'confirm', 'page-chosen-1' ] ]) {
            document.getElementById(id).value = value;
        }
        const form = document.getElementById('signup');
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        form.requestSubmit();
    });
    await afterAnswers(page);
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);

    // A person's click on the button still sends nothing while the password is one the page put there.
    await page.locator('#create').click();
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);

    await page.evaluate(() => document.getElementById('signup').requestSubmit());
    await page.locator('#password').fill('typed-password-1');
    await page.locator('#confirm').fill('typed-password-1');
    await page.evaluate(() => document.getElementById('signup').requestSubmit());
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);
    await page.locator('#confirm').press('Enter');
    expect((await sentWith(page, 'remember_submitted_login')).length).toBe(1);
});

test('Use checks the form again and fills nothing into fields that are no longer the new password and its confirmation', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED, keep_draft: { state: 'done', written: 'drafted' } });
    await page.locator('#password').click();
    await expect(page.locator('.kpxcAutocomplete-offer')).toBeVisible();
    await page.evaluate(() => document.getElementById('confirm').setAttribute('type', 'text'));
    await settle(page);
    await page.getByText(message('generatorUse'), { exact: true }).click();
    await afterAnswers(page);
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await sentWith(page, 'keep_draft')).toEqual([]);
});

test('A change-password form is sent as a change, and a sign-in keypaste filled is not offered again', async ({ page }) => {
    await loadSite(page, `
        <form id="change" onsubmit="event.preventDefault()"><input id="old" type="password" autocomplete="current-password" ${FIELD}>
            <input id="new" type="password" autocomplete="new-password" ${FIELD}><input id="again" type="password" autocomplete="new-password" ${FIELD}><button id="save">Change password</button></form>`);
    await page.locator('#old').fill('old-password');
    await page.locator('#new').fill('new-password-9');
    await page.locator('#again').fill('new-password-9');
    await page.locator('#save').click();
    const [ [ change ] ] = await sentWith(page, 'remember_submitted_login');
    expect(change).toMatchObject({ password: 'new-password-9', kind: 'change' });

    await loadSite(page, `<form id="signin" onsubmit="event.preventDefault()"><input id="user" autocomplete="username" ${FIELD}>
        <input id="current" type="password" autocomplete="current-password" ${FIELD}><button id="go">Sign in</button></form>`);
    await page.evaluate(async () => {
        await kpxcFill.setValueWithChange(document.getElementById('user'), 'dana');
        await kpxcFill.setValueWithChange(document.getElementById('current'), 'filled-by-keypaste');
    });
    await page.locator('#go').click();
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);

    await page.locator('#current').fill('typed-instead');
    await page.locator('#go').click();
    const [ [ typed ] ] = await sentWith(page, 'remember_submitted_login');
    expect(typed).toMatchObject({ username: 'dana', password: 'typed-instead', kind: 'login' });
});

// A defect of 2026-12-05: a code typed into a masked code field was sent as
// the sign-in's password, which the bar then offered to save.
test('A one-time code typed into a masked code field is never sent as a password to save', async ({ page }) => {
    await loadSite(page, `<form id="verify" onsubmit="event.preventDefault()"><input id="user" autocomplete="username" value="dana" ${FIELD}>
        <input id="otp" type="password" name="otp" autocomplete="off" ${FIELD}><button id="go">Verify</button></form>`);
    await page.locator('#otp').fill('482913');
    await page.locator('#go').click();
    await page.locator('#otp').press('Enter');
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);
    expect(await iconTypes(page)).toMatchObject({ otp: 2 });
});

const SAVE_OFFER = { id: 'offer-1', site: 'app.example.com', username: 'dana@example.com', offer: 'save', count: 0 };
const barButtons = (page: Page) => page.locator('.kpxc-bar__button').allTextContents();

test('keypaste\'s bar offers Save, Not now and Never for this site for a new login, and a click as it appears counts for nothing', async ({ page }) => {
    await loadSite(page, '', { take_save_offer: SAVE_OFFER, answer_save_offer: { state: 'done', written: 'saved', uuid: 'login-1' }, undo_login: { state: 'done', written: 'undone' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    const bar = page.locator('.kpxc-bar');
    await expect(bar).toContainText(message('barSaveTitle', [ 'app.example.com' ]));
    await expect(bar).toContainText('dana@example.com');
    expect(await barButtons(page)).toEqual([ message('barSave'), message('barNotNow'), message('barNever') ]);

    await page.getByRole('button', { name: message('barSave'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([]);

    await settle(page);
    await page.getByRole('button', { name: message('barSave'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'save' ] ]);
    await expect(bar).toContainText(message('barSaved'));

    await settle(page);
    await page.getByRole('button', { name: message('barUndo'), exact: true }).click();
    expect(await sentWith(page, 'undo_login')).toEqual([ [ 'login-1' ] ]);
    await expect(bar).toContainText(message('barUndone'));
});

test('The bar\'s buttons take the keyboard: Tab from the page reaches them and Enter answers', async ({ page }) => {
    await loadSite(page, '<a id="end" href="#">End of page</a>', { take_save_offer: SAVE_OFFER, answer_save_offer: { state: 'done', written: 'saved', uuid: 'login-1' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await expect(page.locator('.kpxc-bar')).toBeVisible();
    await settle(page);
    await page.evaluate(() => document.getElementById('end').focus());
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'save' ] ]);
});

test('The bar offers Update and Not now for a changed password of one login, and Choose in keypaste when several match', async ({ page }) => {
    await loadSite(page, '', { take_save_offer: { ...SAVE_OFFER, offer: 'update', count: 1 }, answer_save_offer: { state: 'done', written: 'updated', uuid: 'login-1' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await expect(page.locator('.kpxc-bar')).toContainText(message('barUpdateTitle', [ 'dana@example.com', 'app.example.com' ]));
    expect(await barButtons(page)).toEqual([ message('barUpdate'), message('barNotNow') ]);
    await settle(page);
    await page.getByRole('button', { name: message('barUpdate'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'update' ] ]);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barUpdated'));
    await expect(page.getByRole('button', { name: message('barUndo'), exact: true })).toBeVisible();

    await loadSite(page, '', { take_save_offer: { ...SAVE_OFFER, offer: 'choose', count: 3 }, answer_save_offer: { state: 'done', written: 'none' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await expect(page.locator('.kpxc-bar')).toContainText(message('barChooseDetail', [ 3 ]));
    expect(await barButtons(page)).toEqual([ message('barChoose'), message('barNotNow') ]);
    await settle(page);
    await page.getByRole('button', { name: message('barChoose'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'choose' ] ]);
    await expect(page.locator('.kpxc-bar')).toBeHidden();
});

test('Never for this site answers never and closes the bar', async ({ page }) => {
    await loadSite(page, '', { take_save_offer: SAVE_OFFER, answer_save_offer: { state: 'done', written: 'none' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await settle(page);
    await page.getByRole('button', { name: message('barNever'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([ [ 'offer-1', 'never' ] ]);
    await expect(page.locator('.kpxc-bar')).toBeHidden();
});

test('A bar the page has faded takes no answer', async ({ page }) => {
    await loadSite(page, '', { take_save_offer: SAVE_OFFER });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await page.evaluate(() => (document.body.style.opacity = '0.9'));
    await page.waitForTimeout(700);
    await expect(page.locator('body > [data-keypaste-ready]')).toHaveCount(0);
    await page.getByRole('button', { name: message('barSave'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([]);
});
