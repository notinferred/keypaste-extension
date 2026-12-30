import { test, expect, Page } from '@playwright/test';
import { afterAnswers, applyInKeypaste, clickIconOnceSeen, GENERATOR, loadSite, message, openGenerator, pressOnceSeen, sentWith, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const SIGN_UP = `<form id="signup" onsubmit="event.preventDefault()">
    <input id="email" type="email" autocomplete="email" ${FIELD}>
    <input id="password" type="password" autocomplete="new-password" minlength="12" maxlength="40" passwordrules="required: lower; required: digit;" ${FIELD}>
    <input id="confirm" type="password" autocomplete="new-password" ${FIELD}>
    <button id="create" type="submit">Create account</button>
</form>`;
const RULES = { passwordrules: 'required: lower; required: digit;', minlength: '12', maxlength: '40' };
const MADE = 'vT4r-qe9X-mB2k-Lp7w';

const popup = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const values = (page: Page) => page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value));
const answer = (page: Page, action: string, value: unknown) => page.evaluate(([ action, value ]) => (window.answers[action as string] = value), [ action, value ]);
const pressButton = (page: Page, text: string) => pressOnceSeen(page, () => popup(page).getByRole('button', { name: message(text) }).click());
const asks = async (page: Page) => (await sentWith(page, 'ask_generator')).length;
const askedOn = async (page: Page) => {
    const before = await asks(page);
    await expect.poll(() => asks(page)).toBeGreaterThan(before + 2);
};

test('A page gets no password while keypaste\'s window is open, and gets what the person applies there once, with a draft kept', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...GENERATOR, discard_draft: { state: 'done', written: 'discarded' } });
    await page.locator('#email').fill('dana@example.com');
    await openGenerator(page, page.locator('#password'));

    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    expect(await sentWith(page, 'open_generator')).toEqual([ [ RULES ] ]);
    await askedOn(page);
    expect(await values(page)).toEqual([ 'dana@example.com', '', '' ]);

    await applyInKeypaste(page, MADE);
    await expect.poll(() => values(page)).toEqual([ 'dana@example.com', MADE, MADE ]);
    await expect(page.locator('#password')).toBeFocused();
    await expect.poll(() => sentWith(page, 'keep_draft')).toEqual([ [ 'dana@example.com', 'history-1' ] ]);
    expect(await sentWith(page, 'leave_generator')).toEqual([]);
    const asked = await asks(page);
    await expect(page.locator('.kpxc-bar')).toContainText(message('barDraftKept'));
    expect(await asks(page)).toBe(asked);

    await pressOnceSeen(page, () => page.getByRole('button', { name: message('barCancelDraft'), exact: true }).click());
    await expect.poll(() => sentWith(page, 'discard_draft')).toHaveLength(1);
});

test('A click in the field, which a page can disguise, opens no window, and neither do a page\'s own events', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await page.locator('#password').click();
    await expect(popup(page).getByRole('button', { name: message('generatorOpen') })).toBeVisible();
    await settle(page);
    await page.evaluate(() => {
        const field = document.getElementById('password')!;
        for (const type of [ 'keydown', 'keyup' ]) {
            field.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true }));
        }
        kpxcPasswordOffer.shadowRoot.querySelector('button').click();
        document.querySelector('.kpxc-username-icon')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    await afterAnswers(page);
    expect(await sentWith(page, 'open_generator')).toEqual([]);
});

test('A press on the button counts only once the page has shown it uncovered', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await page.locator('#password').click();
    await popup(page).getByRole('button', { name: message('generatorOpen') }).click();
    await afterAnswers(page);
    expect(await sentWith(page, 'open_generator')).toEqual([]);

    await settle(page);
    await page.evaluate(() => { document.body.style.opacity = '0.2'; });
    await popup(page).getByRole('button', { name: message('generatorOpen') }).click({ force: true });
    await afterAnswers(page);
    expect(await sentWith(page, 'open_generator')).toEqual([]);
});

test('The icon and Enter open the window', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="password" type="password" autocomplete="new-password" ${FIELD}></form>`, GENERATOR);
    await clickIconOnceSeen(page);
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    await page.keyboard.press('Escape');
    await expect(popup(page)).toHaveCount(0);

    await page.locator('#password').click();
    await pressOnceSeen(page, () => page.keyboard.press('Enter'));
    await expect.poll(() => sentWith(page, 'open_generator')).toHaveLength(2);
});

test('keypaste\'s window closed without Apply closes the popup and fills nothing', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await openGenerator(page, page.locator('#password'));
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    await answer(page, 'ask_generator', { state: 'closed' });
    await expect(popup(page)).toHaveCount(0);
    await expect(page.locator('#password')).toBeFocused();
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect([ await sentWith(page, 'keep_draft'), await sentWith(page, 'leave_generator') ]).toEqual([ [], [] ]);
});

for (const [ how, leave ] of [
    [ 'its Close', (page: Page) => pressButton(page, 'generatorClose') ],
    [ 'Escape', (page: Page) => page.keyboard.press('Escape') ],
    [ 'a click elsewhere', (page: Page) => page.mouse.click(700, 500) ],
    [ 'the field going', (page: Page) => page.evaluate(() => document.getElementById('password')!.remove()) ],
    [ 'the field showing what is typed', (page: Page) => page.evaluate(() => document.getElementById('password')!.setAttribute('type', 'text')) ],
    [ 'the page being left', (page: Page) => page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); }) ],
] as const) {
    test(`${how} ends the wait, and what is applied then fills nothing`, async ({ page }) => {
        await loadSite(page, SIGN_UP, GENERATOR);
        await openGenerator(page, page.locator('#password'));
        await expect(popup(page)).toContainText(message('generatorIsOpen'));
        await leave(page);
        await expect.poll(() => sentWith(page, 'leave_generator')).toEqual([ [ 'w1' ] ]);
        await applyInKeypaste(page, MADE);
        await expect(popup(page)).toHaveCount(0);
        await page.waitForTimeout(100);
        expect(await values(page)).not.toContain(MADE);
        expect(await sentWith(page, 'keep_draft')).toEqual([]);
    });
}

test('A second field that asks takes the window, and what is applied goes there alone', async ({ page }) => {
    await loadSite(page, `${SIGN_UP}<form onsubmit="event.preventDefault()"><input id="other" type="password" autocomplete="new-password" ${FIELD}></form>`, GENERATOR);
    await openGenerator(page, page.locator('#password'));
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    await answer(page, 'open_generator', { state: 'open', window: 'w2' });
    await openGenerator(page, page.locator('#other'));
    await expect.poll(async () => (await sentWith(page, 'ask_generator')).at(-1)).toEqual([ 'w2' ]);
    expect(await sentWith(page, 'leave_generator')).toEqual([ [ 'w1' ] ]);
    await applyInKeypaste(page, MADE);
    await expect.poll(() => values(page)).toEqual([ '', '', '', MADE ]);
});

test('A window that comes up once the person has gone is told nobody waits', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await page.evaluate(() => { window.answers.open_generator = new Promise(resolve => (window.openLate = resolve)); });
    await openGenerator(page, page.locator('#password'));
    await expect(popup(page)).toContainText(message('generatorAsking'));
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.openLate({ state: 'open', window: 'late' }));
    await expect.poll(() => sentWith(page, 'leave_generator')).toEqual([ [ 'late' ] ]);
    expect(await sentWith(page, 'ask_generator')).toEqual([]);
});

test('A password is filled only where the form still is the one it was asked for', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await openGenerator(page, page.locator('#password'));
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    await page.evaluate(() => document.getElementById('confirm')!.setAttribute('type', 'text'));
    await applyInKeypaste(page, MADE);
    await expect(popup(page)).toContainText(message('generatorPageChanged'));
    expect(await values(page)).toEqual([ '', '', '' ]);
    expect(await popup(page).innerHTML()).not.toContain(MADE);
    expect(await sentWith(page, 'keep_draft')).toEqual([]);
});

for (const [ state, words, button ] of [
    [ 'outdated', 'generatorOutdated', 'loginListOpenKeypaste' ],
    [ 'not-running', 'popupNotRunning', 'loginListOpenKeypaste' ],
    [ 'locked', 'loginListKeypasteLocked', 'loginListUnlock' ],
    [ 'unpaired', 'loginListNotPaired', 'loginListPair' ],
    [ 'refused', 'generatorNoneMade', 'loginListTryAgain' ],
]) {
    test(`A keypaste that is ${state} gets one plain line with the way on, and no password is made in the page`, async ({ page }) => {
        await loadSite(page, SIGN_UP, { open_generator: { state } });
        await openGenerator(page, page.locator('#password'));
        await expect(popup(page)).toContainText(message(words));
        await expect(popup(page).getByRole('button')).toHaveText([ message(button) ]);
        expect([ await values(page), await sentWith(page, 'ask_generator') ]).toEqual([ [ '', '', '' ], [] ]);
    });
}

test('A vault that locks while the window is open says so, and Unlock opens it again', async ({ page }) => {
    await loadSite(page, SIGN_UP, GENERATOR);
    await openGenerator(page, page.locator('#password'));
    await expect(popup(page)).toContainText(message('generatorIsOpen'));
    await answer(page, 'ask_generator', { state: 'locked' });
    await expect(popup(page)).toContainText(message('loginListKeypasteLocked'));
    await answer(page, 'open_generator', 'pending');
    await pressButton(page, 'loginListUnlock');
    await expect(popup(page)).toContainText(message('unlockingInKeypaste'));
    expect((await sentWith(page, 'open_generator')).at(-1)).toEqual([ RULES, { unlock: true } ]);
});

for (const width of [ 160, 240, 420 ]) {
    test(`The popup keeps one width and one left edge whatever it says, lined up with a field ${width} pixels wide`, async ({ page }) => {
        await loadSite(page, SIGN_UP.replaceAll('width:240px', `width:${width}px;box-sizing:border-box`), GENERATOR);
        await page.locator('#password').click();
        await expect(popup(page).getByRole('button', { name: message('generatorOpen') })).toBeVisible();
        const field = (await page.locator('#password').boundingBox())!;
        const place = async () => (({ x, width }) => ({ x, width }))((await popup(page).boundingBox())!);
        const lined = { x: field.x, width: Math.max(width, 260) };
        await expect.poll(place).toEqual(lined);
        for (const state of [ 'open', 'outdated', 'locked', 'unpaired', 'refused', 'readable', 'not-taken' ]) {
            await page.evaluate(state => kpxcPasswordOffer.show({ state }), state);
            await expect.poll(place, state).toEqual(lined);
            expect(await popup(page).evaluate(popup => [ ...popup.querySelectorAll('span, button, div') ].every(part => part.getBoundingClientRect().right <= popup.getBoundingClientRect().right)), state).toBe(true);
        }
    });
}
