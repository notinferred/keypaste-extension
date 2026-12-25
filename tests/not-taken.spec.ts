import { test, expect, Page } from '@playwright/test';
import { iconSettled, loadSite, message, sentWith, settle, wordsIn } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const SIGN_IN = `<form onsubmit="return false"><input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}><button>Sign in</button></form><input id="search" ${FIELD}>`;
const SIGN_UP = `<form onsubmit="return false"><input id="email" type="email" ${FIELD}><input id="new" type="password" autocomplete="new-password" ${FIELD}><input id="confirm" type="password" autocomplete="new-password" ${FIELD}></form>`;
const LOGIN = { name: 'Site', login: 'dana@site.test', uuid: '0123456789abcdef0123456789abcdef', vault: '' };
const ANSWERS = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames', 'generator', 'saves' ] },
    list_logins: { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [], entries: [ LOGIN ] },
    fill_login: { ...LOGIN, password: 's3cret' },
    fill_totp: { state: 'done', totp: '482913' },
    generate_password: { state: 'done', password: 'made-up-by-keypaste', generated: 'g', adjustable: true, bits: 119, limits: '' },
    use_generated: { state: 'done', generated: 'kept' },
    keep_draft: { state: 'done', written: 'drafted' },
    open_keypaste: { state: 'done' },
};
const POPUP = '.kpxcAutocomplete-container--visible';
const icon = (page: Page, i = 0) => page.locator('.kpxc-username-icon').nth(i);
const fillByIcon = async (page: Page) => {
    await iconSettled(page);
    await icon(page).click();
};
// A page's script that answers what is put in a field.
const onInput = (page: Page, id: string, act: string) => page.evaluate(([ id, act ]) => {
    document.getElementById(id)!.addEventListener('input', () => setTimeout(new Function('field', act).bind(null, document.getElementById(id)), 50));
}, [ id, act ]);
const clears = (page: Page, id: string) => onInput(page, id, 'field.value = ""');
const press = async (page: Page, name: string) => {
    await settle(page);
    await page.getByRole('button', { name, exact: true }).click();
};
// Long enough for keypaste to have looked at the fields and said what it had to.
const looked = (page: Page) => page.waitForTimeout(700);

test('A login the site cleared is said beside the field, and Try again fills it', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await page.evaluate(() => {
        let refusals = 2;
        for (const field of document.querySelectorAll<HTMLInputElement>('#user, #pass')) {
            field.addEventListener('change', () => setTimeout(() => refusals-- > 0 && document.querySelectorAll<HTMLInputElement>('form input').forEach(f => (f.value = '')), 50), { once: true });
        }
    });
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillNotTaken'));
    await expect(page.locator(POPUP)).not.toContainText('s3cret');
    await press(page, message('loginListTryAgain'));
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);
});

test('Try again on a form that now sends the login elsewhere shows the list with its warning, and fills nothing unasked', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await clears(page, 'user');
    await clears(page, 'pass');
    await page.evaluate(() => document.getElementById('pass')!.addEventListener('change', () => document.querySelector('form')!.setAttribute('action', 'https://other.test/take')));
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillNotTaken'));
    await page.evaluate(list => (window.answers.list_logins = list), { ...ANSWERS.list_logins, warning: 'This form sends to other.test' });
    await press(page, message('loginListTryAgain'));
    await expect(page.locator(POPUP)).toContainText('This form sends to other.test');
    expect((await sentWith(page, 'fill_login')).map(args => args[1])).toEqual([ 'https://site.test/' ]);
    expect((await sentWith(page, 'list_logins')).map(args => args[0])).toEqual([ 'https://site.test/', 'https://other.test/take' ]);
});

const MARKUP = 'an unlock was cancelled a moment ago <img src=x>';

test('A login the site did not take opens in keypaste, where keypaste can', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await clears(page, 'user');
    await clears(page, 'pass');
    await fillByIcon(page);
    await press(page, message('fillOpenLogin'));
    expect(await sentWith(page, 'open_keypaste')).toEqual([ [ 'login', LOGIN.uuid ] ]);
    await expect(page.locator(POPUP)).toHaveCount(0);

    await loadSite(page, SIGN_IN, { ...ANSWERS, open_keypaste: { state: 'refused', reason: '' } });
    await clears(page, 'user');
    await clears(page, 'pass');
    await fillByIcon(page);
    await press(page, message('fillOpenLogin'));
    await expect.poll(() => wordsIn(page.locator(POPUP))).toContain(message('fillLoginNotOpened'));

    await loadSite(page, SIGN_IN, { ...ANSWERS, open_keypaste: { state: 'refused', reason: MARKUP } });
    await clears(page, 'user');
    await clears(page, 'pass');
    await fillByIcon(page);
    await press(page, message('fillOpenLogin'));
    await expect.poll(() => wordsIn(page.locator(POPUP))).toContain(message('keypasteSays', [ MARKUP ]));
    await expect(page.locator(`${POPUP} img`)).toHaveCount(0);

    await loadSite(page, SIGN_IN, { ...ANSWERS, get_status: { keypasteAvailable: true, features: [ 'fill', 'continued' ] } });
    await clears(page, 'user');
    await clears(page, 'pass');
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillNotTaken'));
    await expect(page.getByRole('button', { name: message('fillOpenLogin') })).toHaveCount(0);
});

test('Unlock… of one vault in the list says beside the field why keypaste did not come', async ({ page }) => {
    await loadSite(page, SIGN_IN, { ...ANSWERS, list_logins: { ...ANSWERS.list_logins, lockedVaults: [ 'Acme' ] }, open_keypaste: { state: 'refused', reason: MARKUP } });
    await page.locator('#user').click();
    await press(page, message('loginListUnlock'));
    expect(await sentWith(page, 'open_keypaste')).toEqual([ [ 'unlock', 'Acme' ] ]);
    await expect.poll(() => wordsIn(page.locator(POPUP))).toContain(message('keypasteSays', [ MARKUP ]));
    await expect(page.locator(`${POPUP} img`)).toHaveCount(0);

    await page.evaluate(() => (window.answers.open_keypaste = { state: 'locked', reason: '' }));
    await page.keyboard.press('Escape');
    await page.locator('#user').click();
    await press(page, message('loginListUnlock'));
    await expect.poll(() => wordsIn(page.locator(POPUP))).toContain(message('loginListKeypasteLocked'));
});

test('Where only the email was filled, Fill password asks for and fills the password alone', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await page.evaluate(() => {
        const pass = document.getElementById('pass') as HTMLInputElement;
        pass.addEventListener('change', () => setTimeout(() => (pass.value = ''), 50), { once: true });
    });
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillOnlyName', [ message('fillEmail') ]));
    await press(page, message('fillPassword'));
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    expect((await sentWith(page, 'fill_login')).map(args => args[2])).toEqual([ 'both', 'password' ]);
});

test('Where only the password was filled, the notice says so', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await clears(page, 'user');
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillOnlyPassword'));
});

// What the page makes of the login it was given, without having refused it.
for (const [ what, id, act, login ] of [
    [ 'writes the address in capitals', 'user', 'field.value = field.value.toUpperCase()' ],
    [ 'hides the username for the next step', 'user', 'field.value = ""; field.style.display = "none"' ],
    [ 'takes the form away', 'pass', 'field.form.remove()' ],
    [ 'closes the field while it signs in', 'pass', 'field.value = ""; field.disabled = true' ],
    [ 'puts the country\'s code before a number', 'user', 'field.value = "+44 7911 123456"', '07911 123456' ],
    [ 'puts another country\'s code before a number', 'user', 'field.value = "07911 123456"', '+44 7911 123456' ],
    [ 'puts separators in an id with letters', 'user', 'field.value = "AB-123-456"', 'ab123456' ],
    [ 'hides most of the username', 'user', 'field.value = "d•••@site.test"' ],
    [ 'leaves the domain out of an address', 'user', 'field.value = "dana"' ],
    [ 'adds the domain to a username', 'user', 'field.value = "dana@site.test"', 'dana' ],
    [ 'shows stars for the password', 'pass', 'field.value = "******"' ],
    [ 'empties the password once a hidden field has it', 'pass', 'field.insertAdjacentHTML("afterend", "<input type=hidden>"); field.nextSibling.value = field.value; field.value = ""' ],
    [ 'shows the password as text and empties it', 'pass', 'field.type = "text"; field.value = ""' ],
    [ 'asks for the next step in the same field', 'user', 'field.name = "code"; field.placeholder = "Code from your phone"; field.value = ""' ],
    [ 'sends the form by itself and clears it', 'pass', 'field.form.requestSubmit(); field.form.reset()' ],
    [ 'draws the field again with its value', 'pass', 'const again = field.cloneNode(); again.value = field.value; field.replaceWith(again)' ],
] as [ string, string, string, string? ][]) {
    test(`A page that ${what} has taken the login`, async ({ page }) => {
        await loadSite(page, SIGN_IN, { ...ANSWERS, fill_login: { ...LOGIN, password: 's3cret', ...(login ? { login } : {}) } });
        await onInput(page, id, act);
        await fillByIcon(page);
        await expect.poll(async () => (await sentWith(page, 'fill_login')).length).toBe(1);
        await looked(page);
        await expect(page.locator(POPUP)).toHaveCount(0);
        await expect(page.locator('.kpxc-notification')).toHaveCount(0);
    });
}

test('A phone number the page writes its own way is taken', async ({ page }) => {
    await loadSite(page, SIGN_IN, { ...ANSWERS, fill_login: { ...LOGIN, login: '+1 415 555 0134', password: 's3cret' } });
    await onInput(page, 'user', 'field.value = "(415) 555-0134"');
    await fillByIcon(page);
    await expect(page.locator('#user')).toHaveValue('(415) 555-0134');
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);
});

test('A field drawn again empty did not take the password, and the notice stands beside the new one', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await onInput(page, 'pass', 'field.isConnected && field.replaceWith(Object.assign(field.cloneNode(), { value: "" }))');
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('fillOnlyName', [ message('fillEmail') ]));
});

test('What the person types or sends after a fill is not held against the page', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await page.evaluate(() => document.querySelector('form')!.addEventListener('submit', () => ((document.getElementById('pass') as HTMLInputElement).value = '')));
    await fillByIcon(page);
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);

    await fillByIcon(page);
    await expect(page.locator('#pass')).toHaveValue('s3cret');
    await page.locator('#pass').press('Backspace');
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);
});

test('Once the person has gone to another field, the notice leaves them the keyboard', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    await clears(page, 'pass');
    await fillByIcon(page);
    await expect.poll(async () => (await sentWith(page, 'fill_login')).length).toBe(1);
    await expect(page.locator('#pass')).toHaveValue('');
    await page.locator('#search').click();
    await expect(page.locator('.kpxc-notification')).toContainText(message('fillOnlyName', [ message('fillEmail') ]));
    await expect(page.locator('#search')).toBeFocused();
});

test('A one-time code the site cleared is said, and Try again fills it', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, ANSWERS);
    await page.evaluate(() => {
        const code = document.getElementById('code') as HTMLInputElement;
        code.addEventListener('change', () => setTimeout(() => (code.value = ''), 50), { once: true });
    });
    await icon(page).click();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator(POPUP)).toContainText(message('codeNotTaken'));
    await press(page, message('loginListTryAgain'));
    await expect(page.locator('#code')).toHaveValue('482913');
});

const APPLY = `${message('generatorApply')}, ${message('generatorFillsBoth')}`;

test('A password the site cleared is said without being shown, keeps no draft and offers no save', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'The test driver gives Firefox no clipboard permission');
    await page.context().grantPermissions([ 'clipboard-read', 'clipboard-write' ]);
    await loadSite(page, SIGN_UP, ANSWERS);
    await clears(page, 'new');
    await page.locator('#new').click();
    await press(page, APPLY);
    const popup = page.locator(POPUP);
    await expect(popup).toContainText(message('generatorNotTaken'));
    expect(await popup.innerHTML()).not.toContain('made-up-by-keypaste');
    expect(await sentWith(page, 'keep_draft')).toEqual([]);
    await press(page, message('generatorCopyPassword'));
    await expect(popup).toContainText(message('generatorCopied'));
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('made-up-by-keypaste');
    expect(await sentWith(page, 'use_generated')).toEqual([ [ 'g' ] ]);
    await page.locator('#confirm').press('Enter');
    await looked(page);
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);
    await expect(page.locator('.kpxc-bar')).toHaveCount(0);
});

test('Where the page has no clipboard, Open keypaste closes the password popup, or says there why keypaste did not come', async ({ page }) => {
    await loadSite(page, SIGN_UP, { ...ANSWERS, open_keypaste: { state: 'refused', reason: MARKUP } });
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await clears(page, 'new');
    await page.locator('#new').click();
    await press(page, APPLY);
    const popup = page.locator(POPUP);
    await press(page, message('loginListOpenKeypaste'));
    // The one line that says where the password is stays.
    await expect(popup).toContainText(`${message('generatorInHistory')} ${message('keypasteSays', [ MARKUP ])}`);
    await expect(popup.locator('img')).toHaveCount(0);

    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => m.action === 'open_keypaste' && !window.answers.back ? Promise.reject(new Error('gone')) : send(m);
    });
    await press(page, message('loginListOpenKeypaste'));
    await expect(popup).toContainText(`${message('generatorInHistory')} ${message('loginListRefused')}`);

    await page.evaluate(() => Object.assign(window.answers, { back: true, open_keypaste: { state: 'done' } }));
    await press(page, message('loginListOpenKeypaste'));
    await expect(popup).toHaveCount(0);
});

test('Try again puts the same password in, and only then is its draft kept', async ({ page }) => {
    await loadSite(page, SIGN_UP, ANSWERS);
    await page.evaluate(() => {
        const field = document.getElementById('new') as HTMLInputElement;
        field.addEventListener('change', () => setTimeout(() => (field.value = ''), 50), { once: true });
    });
    await page.locator('#new').click();
    await press(page, APPLY);
    await expect(page.locator(POPUP)).toContainText(message('generatorNotTaken'));
    await press(page, message('loginListTryAgain'));
    await expect(page.locator('#new')).toHaveValue('made-up-by-keypaste');
    await expect.poll(() => sentWith(page, 'keep_draft')).toEqual([ [ '', 'kept' ] ]);
    expect(await sentWith(page, 'generate_password')).toHaveLength(1);
});

for (const [ when, fade ] of [
    [ 'while keypaste was asked', 'const send = browser.runtime.sendMessage; browser.runtime.sendMessage = m => (m.action === "fill_login" && hide(), send(m))' ],
    [ 'as the fill focused it', 'document.getElementById("pass").addEventListener("focus", hide)' ],
]) {
    test(`A password whose field the page hid ${when} is said not to be filled`, async ({ page }) => {
        await loadSite(page, SIGN_IN, ANSWERS);
        await page.evaluate(fade => new Function('hide', fade)(() => (document.getElementById('pass')!.style.opacity = '0')), fade);
        await fillByIcon(page);
        await expect(page.locator(POPUP)).toContainText(message('fillOnlyName', [ message('fillEmail') ]));
        await expect(page.locator('#user')).toHaveValue(LOGIN.login);
        await expect(page.locator('#pass')).toHaveValue('');
    });
}

test('An older keypaste\'s password, given with a username asked for alone, is not said to be missing', async ({ page }) => {
    await loadSite(page, SIGN_IN.replace('id="pass"', 'id="pass" readonly'), ANSWERS);
    await fillByIcon(page);
    await expect(page.locator('#user')).toHaveValue(LOGIN.login);
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);
});

test('A code that continues the last fill and that the site cleared is said, and Try again fills it', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, { ...ANSWERS, continue_login: { state: 'done', uuid: LOGIN.uuid, totp: '482913' } });
    await page.evaluate(() => {
        const code = document.getElementById('code') as HTMLInputElement;
        code.addEventListener('change', () => setTimeout(() => (code.value = ''), 50), { once: true });
    });
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('codeNotTaken'));
    await press(page, message('loginListTryAgain'));
    await expect(page.locator('#code')).toHaveValue('482913');
    expect((await sentWith(page, 'fill_totp')).map(([ uuid ]) => uuid)).toEqual([ LOGIN.uuid ]);
});

test('A password alone that the page hid before it went in fills nothing, which is said with no Try again', async ({ page }) => {
    await loadSite(page, `<form onsubmit="return false"><input id="pass" type="password" autocomplete="current-password" ${FIELD}></form>`,
        { ...ANSWERS, continue_login: { ...LOGIN, login: '', password: 's3cret' } });
    await page.evaluate(() => document.getElementById('pass')!.addEventListener('focus', () => ((document.getElementById('pass') as HTMLInputElement).type = 'text')));
    await fillByIcon(page);
    await expect(page.locator(POPUP)).toContainText(message('loginListCannotFill'));
    await expect(page.locator(POPUP).getByRole('button')).toHaveCount(0);
    await expect(page.locator('#pass')).toHaveValue('');
});

test('A double click on the icon fills a code once and opens no list', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, { ...ANSWERS, continue_login: { state: 'done', uuid: LOGIN.uuid, totp: '482913' } });
    await iconSettled(page);
    await icon(page).dblclick();
    await expect(page.locator('#code')).toHaveValue('482913');
    await looked(page);
    expect(await sentWith(page, 'continue_login')).toHaveLength(1);
    await expect(page.locator(POPUP)).toHaveCount(0);
});

test('A click on the icon right after one beside it, on the same spot, still fills', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, { ...ANSWERS, continue_login: { state: 'done', uuid: LOGIN.uuid, totp: '482913' } });
    await iconSettled(page);
    const { x, y, width, height } = (await icon(page).boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    // The browser counts this press with one the page took on the same spot, as when the icon has just come under the pointer.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(page.locator('#code')).toHaveValue('482913');
});

test('A fill that ends leaves one begun since to hold back a second click on its icon', async ({ page }) => {
    await loadSite(page, SIGN_IN, ANSWERS);
    const held = await page.evaluate(async () => {
        const [ user, search ] = [ 'user', 'search' ].map(id => document.getElementById(id) as HTMLInputElement);
        const ends: (() => void)[] = [];
        const begin = (field: HTMLInputElement) => kpxcFill.during(field, 0, async (letGo: () => void) => {
            await new Promise<void>(resolve => ends.push(resolve));
            await kpxcFill.notTaken([], letGo);
        });
        const first = begin(search);
        const second = begin(user);
        ends[0]();
        await first;
        const other = kpxcFill.underWay?.field === user;
        ends[1]();
        // Let go as soon as it is in, before the page's fields are looked at.
        await new Promise(resolve => setTimeout(resolve, 50));
        const own = kpxcFill.underWay === undefined;
        await second;
        return [ other, own ];
    });
    expect(held).toEqual([ true, true ]);
});

test('A double click fills once also when the page has the icon drawn anew in between', async ({ page }) => {
    await loadSite(page, `<input id="code" autocomplete="one-time-code" ${FIELD}>`, { ...ANSWERS, continue_login: { state: 'done', uuid: LOGIN.uuid, totp: '482913' } });
    await iconSettled(page);
    const { x, y, width, height } = (await icon(page).boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    await expect(page.locator('#code')).toHaveValue('482913');
    await page.evaluate(() => {
        kpxcUsernameIcons.icons.splice(0).forEach((one: { removeIcon(): void }) => one.removeIcon());
        kpxcUsernameIcons.newIcon(document.getElementById('code'), kpxc.databaseState, kpxcIcons.iconTypes.ONE_TIME_CODE);
    });
    await page.waitForFunction(([ x, y ]) => document.elementFromPoint(x, y)?.id !== 'code', [ x + width / 2, y + height / 2 ]);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await looked(page);
    await expect(page.locator(POPUP)).toHaveCount(0);
});
