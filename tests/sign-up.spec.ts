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

const HELD = { ...GENERATED, password: 'vT4r-qe9X-mB2k-Lp7wZ', generated: 'held-1', adjustable: true, bits: 119, limits: '' };
const KEEPS = { use_generated: { state: 'done', generated: 'history-1' }, keep_draft: { state: 'done', written: 'drafted' } };
const popup = (page: Page) => page.getByRole('dialog', { name: message('generatorTitle') });
// The password on screen, which is drawn from attributes so that no page can search it.
const shown = (page: Page) => page.locator('.kpxcPopup-run').evaluateAll(runs => runs.map(run => run.getAttribute('data-run')).join(''));
const press = (page: Page, text: string) => page.locator('.kpxcAutocomplete-container--popup').getByText(message(text), { exact: true }).click();
const answer = (page: Page, action: string, value: unknown) => page.evaluate(([ action, value ]) => (window.answers[action as string] = value), [ action, value ]);
const ask = 'password length=20 upper lower digits symbols';

test('Apply has keypaste keep the password on screen, fills it into the field and its confirmation, and keeps a draft', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD, discard_draft: { state: 'done', written: 'discarded' } });
    await page.locator('#email').fill('dana@example.com');
    await page.locator('#password').click();

    await expect.poll(() => shown(page)).toBe(HELD.password);
    expect(await sentWith(page, 'generate_password')).toEqual([ [ { passwordrules: 'required: lower; required: digit;', minlength: '12', maxlength: '40' }, ask ] ]);

    await settle(page);
    await answer(page, 'generate_password', { ...HELD, password: 'another-Made-up-1', generated: 'held-2' });
    await page.getByRole('button', { name: message('generatorAnother') }).click();
    await expect.poll(() => shown(page)).toBe('another-Made-up-1');
    await settle(page);
    await press(page, 'generatorApply');

    await expect.poll(() => values(page)).toEqual([ 'dana@example.com', 'another-Made-up-1', 'another-Made-up-1' ]);
    expect(await sentWith(page, 'use_generated')).toEqual([ [ 'held-2' ] ]);
    await expect.poll(() => sentWith(page, 'keep_draft')).toEqual([ [ 'dana@example.com', 'history-1' ] ]);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barDraftKept'));

    await settle(page);
    await page.getByRole('button', { name: message('barCancelDraft'), exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.sent.filter(action => action === 'discard_draft').length)).toBe(1);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barDraftRemoved'));
});

test('A password keypaste could not keep is not filled, and Apply can be pressed again', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD, use_generated: { state: 'refused' } });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await settle(page);
    await press(page, 'generatorApply');
    await expect(popup(page)).toContainText(message('generatorNotKept'));
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await sentWith(page, 'keep_draft')).toEqual([]);

    await answer(page, 'use_generated', KEEPS.use_generated);
    await settle(page);
    await press(page, 'generatorApply');
    await expect.poll(() => values(page)).toEqual([ '', HELD.password, HELD.password ]);
});

test('Enter in the field applies the password, once the popup has been shown a moment', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await page.keyboard.press('Enter');
    expect(await values(page)).toEqual([ '', '', '' ]);
    await settle(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => values(page)).toEqual([ '', HELD.password, HELD.password ]);
});

test('An older keypaste offers the password it kept already, with no settings to change', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: GENERATED });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await expect(page.getByText(message('generatorChange'))).toHaveCount(0);
    await settle(page);
    await press(page, 'generatorApply');
    await expect.poll(() => values(page)).toEqual([ '', GENERATED.password, GENERATED.password ]);
    expect(await sentWith(page, 'use_generated')).toEqual([]);
    await expect.poll(() => sentWith(page, 'keep_draft')).toEqual([ [ '', 'history-1' ] ]);
});

test('The settings open in the popup, and each choice asks keypaste for a password made with it', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    const last = async () => (await sentWith(page, 'generate_password')).at(-1)?.[1];
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    await expect(page.locator('.kpxcPopup-strength')).toHaveCount(0);

    await answer(page, 'generate_password', { ...HELD, password: 'ab3dEf-9kLmn_4qrsTuv' });
    await page.getByRole('checkbox', { name: message('generatorSymbols') }).click();
    await expect.poll(last).toBe('password length=20 upper lower digits');
    // The site can't do without the symbol keypaste put in, so the popup says so.
    await expect(popup(page)).toContainText(message('generatorNeeds', [ message('generatorSymbolsSaid') ]));
    await expect(page.getByRole('checkbox', { name: message('generatorSymbols') })).toBeChecked();

    await answer(page, 'generate_password', { ...HELD, password: 'k7hQv9xm-Tz4pLw8d-X2vb-Rt6y-Mn' });
    await page.getByRole('spinbutton', { name: message('generatorLengthLabel') }).fill('30');
    await page.keyboard.press('Tab');
    await expect.poll(last).toBe('password length=30 upper lower digits symbols');

    await press(page, 'generatorMore');
    await expect(popup(page)).toContainText(message('generatorQuality', [ message('generatorStrong') ]));
    await expect(popup(page)).toContainText(message('generatorBits', [ 119 ]));
    await page.getByRole('checkbox', { name: message('generatorNoLookalikes') }).check();
    await expect.poll(last).toBe('password length=30 upper lower digits symbols no-lookalikes');

    await answer(page, 'generate_password', { ...HELD, password: 'maple_orbit_candle_fern_river_stone', bits: 77 });
    await page.getByRole('radio', { name: message('generatorPassphrase') }).click();
    await expect.poll(last).toBe('passphrase words=6 separator=.');
    await page.getByRole('radio', { name: message('generatorLine') }).click();
    await page.getByRole('checkbox', { name: message('generatorCapitals') }).check();
    await page.getByRole('checkbox', { name: message('generatorNumber') }).check();
    await expect.poll(last).toBe('passphrase words=6 separator=_ capitals number');
    await expect(popup(page)).toContainText(message('generatorQuality', [ message('generatorGood') ]));
    expect(await sentWith(page, 'use_generated')).toEqual([]);
});

test('The length slider keeps the pointer while new passwords arrive, and asks only where it rests', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    const slider = page.getByRole('slider', { name: message('generatorLengthLabel') });
    const box = (await slider.boundingBox())!;
    const at = (part: number) => [ box.x + box.width * part, box.y + box.height / 2 ] as const;
    const asked = async () => (await sentWith(page, 'generate_password')).length;
    await page.mouse.move(...at(0.22));
    await page.mouse.down();
    await page.mouse.move(...at(0.5), { steps: 12 });
    const before = await asked();
    await expect.poll(asked).toBeGreaterThan(before);
    await page.mouse.move(...at(0.9), { steps: 12 });
    expect(Number(await slider.inputValue())).toBeGreaterThan(50);
    await page.mouse.up();
    expect((await slider.boundingBox())!.y).toBe(box.y);
    await expect.poll(async () => Number(/length=(\d+)/.exec(String((await sentWith(page, 'generate_password')).at(-1)?.[1]))![1])).toBeGreaterThan(50);
    expect(await asked()).toBeLessThan(12);
});

test('What the site takes is said, and what it refuses cannot be chosen', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: { ...HELD, password: 'k7hQv9xmTz4pLw8d', limits: 'min=8 max=16 upper lower digits' } });
    await page.locator('#password').click();
    await expect(popup(page)).toContainText('This site takes 8 to 16 letters and numbers.');
    await press(page, 'generatorChange');
    await expect(page.getByRole('checkbox', { name: message('generatorSymbols') })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: message('generatorSymbols') })).not.toBeChecked();
    await expect(page.getByRole('spinbutton', { name: message('generatorLengthLabel') })).toHaveValue('16');
    await expect(page.getByRole('slider', { name: message('generatorLengthLabel') })).toHaveAttribute('max', '16');
});

test('Settings that make no password say why and give nothing to apply or copy', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    await answer(page, 'generate_password', { ...HELD, password: 'abcdefghijklmnopqrst' });
    for (const kind of [ 'generatorUpper', 'generatorDigits', 'generatorSymbols', 'generatorLower' ]) {
        await page.getByRole('checkbox', { name: message(kind) }).click();
    }
    await expect(popup(page)).toContainText(message('generatorNoKinds'));
    await page.getByRole('button', { name: message('generatorApply') }).click({ force: true });
    await page.locator('#password').press('Enter');
    await afterAnswers(page);
    expect(await sentWith(page, 'use_generated')).toEqual([]);
    expect(await values(page)).toEqual([ '', '', '' ]);

    await page.getByRole('checkbox', { name: message('generatorLower') }).click();
    await press(page, 'generatorMore');
    await answer(page, 'generate_password', { state: 'refused' });
    await page.getByRole('radio', { name: message('generatorPassphrase') }).click();
    await expect(popup(page)).toContainText(message('generatorPassphraseRefused'));
    await answer(page, 'generate_password', HELD);
    await page.getByRole('radio', { name: message('generatorPassword'), exact: true }).click();
    await expect.poll(() => shown(page)).toBe(HELD.password);
});

test('The keyboard goes round the popup and Escape gives it back to the field, filling and keeping nothing', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.evaluate(() => {
        window.pageKeys = [];
        document.addEventListener('keydown', e => window.pageKeys.push(e.key));
    });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: message('generatorApply') })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByText(message('generatorChange'))).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('slider', { name: message('generatorLengthLabel') })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await sentWith(page, 'generate_password')).at(-1)?.[1]).toBe('password length=21 upper lower digits symbols');
    await expect(page.getByRole('slider', { name: message('generatorLengthLabel') })).toBeFocused();
    expect(await page.evaluate(() => window.pageKeys)).not.toContain('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(popup(page)).toBeHidden();
    await expect(page.locator('#password')).toBeFocused();
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await sentWith(page, 'use_generated')).toEqual([]);
});

test('Close drops the password from the page, fills nothing and keeps no draft', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await settle(page);
    await press(page, 'generatorClose');
    await expect(popup(page)).toBeHidden();
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await page.evaluate(() => kpxcPasswordOffer.container.innerHTML + JSON.stringify(kpxcPasswordOffer.offer))).not.toContain(HELD.password);
    expect([ await sentWith(page, 'use_generated'), await sentWith(page, 'keep_draft') ]).toEqual([ [], [] ]);
});

test('A page can neither search nor select the password the popup shows', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await expect.poll(() => shown(page)).toBe(HELD.password);
    const found = await page.evaluate(words => words.filter(word => {
        getSelection().removeAllRanges();
        return window.find(word, false, false, true);
    }), [ 'vT', '4', '7', 'X', 'wZ' ]);
    expect(found).toEqual([]);
    // Nor is it anywhere as text, which a browser's search may come to read.
    expect(await page.evaluate(() => kpxcPasswordOffer.container.textContent)).not.toMatch(/vT|wZ/);
});

test('A length being typed is taken before Apply counts, and closing on one asks for no password', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    const number = page.getByRole('spinbutton', { name: message('generatorLengthLabel') });
    await settle(page);
    const longer = `${HELD.password.slice(0, 20)}-longer-30`;
    await answer(page, 'generate_password', { ...HELD, password: longer, generated: 'held-30' });
    await number.fill('3');
    await expect(page.getByRole('button', { name: message('generatorApply') })).toHaveAttribute('aria-disabled', 'true');
    await number.fill('30');
    await expect.poll(() => shown(page)).toBe(longer);
    await expect(number).toBeFocused();
    await settle(page);
    await press(page, 'generatorApply');
    await expect.poll(() => values(page)).toEqual([ '', longer, longer ]);
    expect(await sentWith(page, 'use_generated')).toEqual([ [ 'held-30' ] ]);

    await page.locator('#password').fill('');
    await page.locator('#confirm').fill('');
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    await number.fill('5');
    const asked = (await sentWith(page, 'generate_password')).length;
    await page.keyboard.press('Escape');
    await afterAnswers(page);
    expect((await sentWith(page, 'generate_password')).length).toBe(asked);
    expect(await page.evaluate(() => kpxcPasswordOffer.container.innerHTML)).not.toContain('data-run');
});

test('A button pressed while a password is on its way still counts, and Close gives the field its keyboard', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await press(page, 'generatorChange');
    const number = page.getByRole('spinbutton', { name: message('generatorLengthLabel') });
    const asked = async () => (await sentWith(page, 'generate_password')).map(([ , settings ]) => settings);
    const hold = async (part: string) => {
        await page.locator(`[data-part="${part}"]`).hover();
        await page.mouse.down();
        await page.waitForTimeout(100);
        await page.mouse.up();
    };
    await settle(page);
    await number.fill('5');
    await hold('symbols');
    await expect.poll(async () => (await asked()).at(-1)).toBe('password length=8 upper lower digits');

    await number.fill('5');
    const before = (await asked()).length;
    await hold('close');
    await expect(popup(page)).toBeHidden();
    await expect(page.locator('#password')).toBeFocused();
    expect((await asked()).length).toBe(before);
});

test('A password that comes once the page took the keyboard leaves it there', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.locator('#password').click();
    await expect.poll(() => shown(page)).toBe(HELD.password);
    await settle(page);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: message('generatorApply') })).toBeFocused();
    await page.evaluate(() => {
        kpxcPasswordOffer.shadowRoot.activeElement.blur();
        document.getElementById('email').focus();
        kpxcPasswordOffer.draw();
    });
    await expect(page.locator('#email')).toBeFocused();
});

test('A page that keeps the focus in its own dialog leaves the popup its keyboard, and Try again gives it back', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: { state: 'disconnected' } });
    await page.evaluate(() => document.addEventListener('focusin', e => document.getElementById('signup').contains(e.target as Node) || document.getElementById('password').focus()));
    await page.locator('#password').click();
    await expect(popup(page)).toContainText(message('errorNotConnected'));
    await settle(page);
    await answer(page, 'generate_password', HELD);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(() => shown(page)).toBe(HELD.password);
    await expect(page.getByRole('button', { name: message('generatorApply') })).toBeFocused();
});

test('A keypaste that stops answering leaves Apply ready to press again, in this popup and the next', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD, use_generated: 'pending' });
    const apply = page.getByRole('button', { name: message('generatorApply') });
    await page.locator('#password').click();
    await settle(page);
    await press(page, 'generatorApply');
    await expect(apply).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await page.locator('#password').click();
    await expect(apply).toHaveAttribute('aria-disabled', 'false');
});

test('Copy keeps the password once and says it was copied, and Apply then keeps it no second time', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...KEEPS, generate_password: HELD });
    await page.evaluate(() => {
        window.copied = [];
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => void window.copied.push(text) } });
    });
    await page.locator('#password').click();
    await expect(popup(page)).toBeVisible();
    await settle(page);
    await page.getByRole('button', { name: message('generatorCopy') }).click();
    await expect(popup(page)).toContainText(message('generatorCopied'));
    expect(await page.evaluate(() => window.copied)).toEqual([ HELD.password ]);
    await settle(page);
    await press(page, 'generatorApply');
    await expect.poll(() => values(page)).toEqual([ '', HELD.password, HELD.password ]);
    expect(await sentWith(page, 'use_generated')).toEqual([ [ 'held-1' ] ]);
    await expect.poll(() => sentWith(page, 'keep_draft')).toEqual([ [ '', 'history-1' ] ]);
});

test('Once Unlock is pressed the popup says it is waiting for keypaste until the password comes', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: { state: 'locked' } });
    await page.locator('#password').click();
    await settle(page);
    await answer(page, 'generate_password', 'pending');
    await press(page, 'loginListUnlock');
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

test('Apply checks the form again and fills nothing into fields that are no longer the new password and its confirmation', async ({ page }) => {
    await loadSite(page, SIGN_UP, { generate_password: GENERATED, keep_draft: { state: 'done', written: 'drafted' } });
    await page.locator('#password').click();
    await expect(page.locator('.kpxcPopup-value')).toBeVisible();
    await page.evaluate(() => document.getElementById('confirm').setAttribute('type', 'text'));
    await settle(page);
    await page.getByText(message('generatorApply'), { exact: true }).click();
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

const SAVE_OFFER = { id: 'offer-1', site: 'app.example.com', username: 'dana@example.com', offer: 'save', count: 0, state: 'unlocked', until: Date.now() + 3600000 };
const barButtons = (page: Page) => page.locator('.kpxc-bar__button').allTextContents();

test('keypaste\'s bar offers Save, Not now and Never for this site for a new login, and a click as it appears counts for nothing', async ({ page }) => {
    await loadSite(page, '', { take_save_offer: SAVE_OFFER, answer_save_offer: { state: 'done', written: 'saved', uuid: 'login-1' }, undo_login: { state: 'done', written: 'undone' } });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    const bar = page.locator('.kpxc-bar');
    await expect(bar).toContainText(message('barSaveTitle', [ 'app.example.com' ]));
    await expect(bar.locator('.kpxc-bar__name')).toHaveAccessibleName('dana@example.com');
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
    await expect(bar).toContainText(message('barRemoved'));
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
    await page.evaluate(() => (document.documentElement.style.opacity = '0.9'));
    await page.waitForTimeout(700);
    await expect(page.locator('html > [data-keypaste-ready]')).toHaveCount(0);
    await page.getByRole('button', { name: message('barSave'), exact: true }).click();
    expect(await sentWith(page, 'answer_save_offer')).toEqual([]);
});

const ACCOUNT = (rest = '', button = 'Continue') => `<h1>Your account</h1><form onsubmit="return false"><input id="user" type="email" ${FIELD}><input id="lone" type="password" ${rest} ${FIELD}><button>${button}</button></form>`;
const drawnOn = (page: Page, id: string) => page.evaluate(id => kpxcUsernameIcons.icons.filter(icon => icon.inputField.id === id).map(icon => icon.iconType).sort(), id);

for (const [ what, body, icons ] of [
    [ 'nothing that tells which', ACCOUNT(), [ 0, 1 ] ],
    [ 'a mark for the password in use', ACCOUNT('autocomplete="current-password"'), [] ],
    [ 'a mark for a new password', ACCOUNT('autocomplete="new-password"'), [ 1 ] ],
    [ 'a button that signs in', ACCOUNT('', 'Sign in'), [] ],
    [ 'a button that registers', ACCOUNT('', 'Create account'), [ 1 ] ],
    [ 'a link for a forgotten password', `${ACCOUNT()}<a href="#">Forgot your password?</a>`, [] ],
    [ 'a heading that signs in', `<h2>Log in to Site</h2>${ACCOUNT()}`, [] ],
    [ 'a second password field', ACCOUNT().replace('<button>', `<input type="password" ${FIELD}><button>`), [ 1 ] ],
] as const) {
    test(`A password field with ${what} has the icons for what it can be`, async ({ page }) => {
        await loadSite(page, body, { generate_password: HELD, ...KEEPS });
        expect(await drawnOn(page, 'lone')).toEqual(icons);
    });
}

test('Of the two icons in a field that could be either, each does its one job, and a click in the field lists the logins', async ({ page }) => {
    const entry = { name: 'Site', login: 'dana', uuid: '0123456789abcdef0123456789abcdef', vault: '' };
    await loadSite(page, ACCOUNT(), { generate_password: HELD, ...KEEPS, list_logins: { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [ entry, { ...entry, login: 'sam', uuid: 'f' } ] } });
    const icon = (pair: string) => page.locator(`.kpxc-username-icon[pair="${pair}"]`);
    const [ field, symbol, wand ] = await Promise.all([ page.locator('#lone'), icon('symbol'), icon('wand') ].map(async drawn => (await drawn.boundingBox())!));
    expect(symbol.x + symbol.width).toBeLessThan(wand.x);
    expect(wand.x + wand.width).toBeLessThan(field.x + field.width);

    const list = page.locator('.kpxcAutocomplete-container--visible').getByRole('listbox');
    await icon('symbol').click();
    await expect(list.getByRole('option')).toHaveCount(2);
    await icon('wand').click();
    await expect(popup(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('#lone').click({ position: { x: 20, y: 10 } });
    await expect(list.getByRole('option')).toHaveCount(2);
    await expect(popup(page)).toBeHidden();

    await icon('wand').click();
    await settle(page);
    await page.locator('[data-part="apply"]').click();
    await expect(page.locator('#lone')).not.toHaveValue('');
    await expect.poll(() => sentWith(page, 'keep_draft')).toHaveLength(1);
});

test('A field with room for one icon keeps keypaste\'s symbol alone', async ({ page }) => {
    await loadSite(page, ACCOUNT().replaceAll('width:240px', 'width:80px'));
    await expect(page.locator('.kpxc-username-icon[pair="symbol"]')).toBeVisible();
    await expect(page.locator('.kpxc-username-icon[pair="wand"]')).toBeHidden();
});
