import { test, expect, Page } from '@playwright/test';
import { afterAnswers, clickIconOnceSeen, iconSettled, loadSite, message, pressOnceSeen, sentWith, settle, wordsIn } from './extension-stub';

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

// A defect of 2026-12-05: each of these sites' code fields was missed.
test('Code fields named as Microsoft, Google and AWS name theirs, and masked ones, are code fields; a bare "code" needs a code\'s shape', async ({ page }) => {
    await loadSite(page, `
        <input id="microsoft" autocomplete="off" maxlength="8" name="otc" placeholder="Code" type="tel" ${FIELD}>
        <input id="google" autocomplete="off" name="idvPin" pattern="[0-9 ]*" type="tel" ${FIELD}>
        <input id="aws" name="mfaCode" ${FIELD}>
        <input id="snake" name="mfa_code" ${FIELD}>
        <input id="shaped" name="code" inputmode="numeric" maxlength="6" ${FIELD}>
        <input id="masked" type="password" name="otp" ${FIELD}>
        <input id="bare" name="code" ${FIELD}>
        <input id="token" name="api_token" ${FIELD}>
        <input id="invite" name="inviteCode" maxlength="8" ${FIELD}>
        <input id="card" name="security_code" autocomplete="cc-csc" maxlength="4" ${FIELD}>
        <input id="current" type="password" name="password" autocomplete="current-password" ${FIELD}>
        <input id="short" name="otp" maxlength="4" ${FIELD}>`);
    const codeFields = await page.evaluate(() => [ ...document.querySelectorAll('input') ].filter(field => kpxcCodeFields.isCodeField(field)).map(field => field.id));
    expect(codeFields).toEqual([ 'microsoft', 'google', 'aws', 'snake', 'shaped', 'masked' ]);
});

test('A click in a code field lists the page\'s logins, and a pick fills only that login\'s current code', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><label>Authentication code <input id="code" ${FIELD}></label></form>`,
        { list_logins: LOGINS, fill_totp: { state: 'done', totp: '482913' } });
    await page.locator('#code').click();
    await expect(page.locator('.kpxcAutocomplete--chosen .kpxcAutocomplete-item__hint')).toHaveText(message('fillHintCode'));
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#code')).toHaveValue('482913');
    expect((await sentWith(page, 'fill_totp'))[0][0]).toBe('0123456789abcdef0123456789abcdef');
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

// 8.6: after a login's fill, a click on the key icon of the next page's code field fills its current code with no list.
test('A click on a code field\'s key icon that continues the tab\'s last fill fills the code with no list, and with nothing to continue lists logins', async ({ page }) => {
    await loadSite(page, `<label>Authentication code <input id="code" ${FIELD}></label>`, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        continue_login: { state: 'done', totp: '482913', uuid: '0123456789abcdef0123456789abcdef' },
        list_logins: LOGINS,
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);
    await page.locator('.kpxc-username-icon').click();
    await expect(page.locator('#code')).toHaveValue('482913');
    expect(await sentWith(page, 'continue_login')).toEqual([ [ 'totp', 'https://site.test/' ] ]);
    expect(await listOpened(page)).toBe(0);

    await page.evaluate(() => {
        window.answers.continue_login = null;
        document.getElementById('code').value = '';
    });
    await page.locator('.kpxc-username-icon').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    await expect(page.locator('#code')).toHaveValue('');
});

// Security review (2026-12-06): a page can disguise a password field as anything, so a click in the field itself never continues a
// fill; it only opens the list, where the person picks.
test('A click in a disguised password field opens the list and continues nothing; only the key icon continues', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="password" type="password" autocomplete="current-password" aria-label="Note"
        style="display:block;width:240px;height:28px;margin:8px 0;border:0;background:transparent"></form>`, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        continue_login: { uuid: '0123456789abcdef0123456789abcdef', login: '', password: 's3cret', name: 'Site' },
        list_logins: LOGINS,
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
    const box = await page.locator('#password').boundingBox();
    await page.mouse.click(box!.x + 40, box!.y + box!.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    await expect(page.locator('#password')).toHaveValue('');

    await page.keyboard.press('Escape');
    await iconSettled(page);
    await page.locator('.kpxc-username-icon').click();
    await expect(page.locator('#password')).toHaveValue('s3cret');
    expect((await sentWith(page, 'continue_login')).length).toBe(1);
});

// Security review (2026-12-06, THREATS T-59): a click on the key icon continues a fill with no list, so it counts only as a pick on
// the list does; a page that moves the icon under a click on its way, or fades it over a decoy, gets the list, where the person picks.
const PASSWORD_ONLY = `<div style="height:200px"></div><form onsubmit="event.preventDefault()"><input id="password" type="password" autocomplete="current-password" ${FIELD}></form><div style="height:2000px"></div>`;
const CONTINUES = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
    continue_login: { uuid: '0123456789abcdef0123456789abcdef', login: '', password: 's3cret', name: 'Site' },
    list_logins: LOGINS,
};
const iconReady = (page: Page) => page.locator('body > [data-keypaste-icon-ready]');

test('A click on a key icon the page just moved, or has faded, opens the list and continues nothing', async ({ page }) => {
    await loadSite(page, PASSWORD_ONLY, CONTINUES);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);

    // It keeps moving, so the click counts as made on a moved icon however slow the browser is.
    const moving = await page.evaluate(() => {
        let step = 1;
        window.scrollBy(0, 40);
        return setInterval(() => window.scrollBy(0, step = -step), 100);
    });
    await iconReady(page).waitFor({ state: 'detached' });
    const box = await page.locator('.kpxc-username-icon').boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
    await page.evaluate(moving => clearInterval(moving), moving);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    await expect(page.locator('#password')).toHaveValue('');

    await page.keyboard.press('Escape');
    await page.evaluate(() => document.head.insertAdjacentHTML('beforeend', '<style id="fade">body > div { opacity: 0.05 !important }</style>'));
    await iconReady(page).waitFor({ state: 'detached' });
    await page.locator('.kpxc-username-icon').click();
    await expect(page.locator('.kpxcAutocomplete-container')).toBeVisible();
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    await expect(page.locator('#password')).toHaveValue('');

    await page.keyboard.press('Escape');
    await page.evaluate(() => document.getElementById('fade').remove());
    await clickIconOnceSeen(page);
    await expect(page.locator('#password')).toHaveValue('s3cret');
    expect((await sentWith(page, 'continue_login')).length).toBe(1);
});

// Stops the page's drawing for longer than keypaste knows what was painted, just before the click is delivered.
const stopThenClick = async (page: Page) => {
    const box = (await page.locator('.kpxc-username-icon').boundingBox())!;
    await page.evaluate(() => void setTimeout(() => {
        const end = performance.now() + 400;
        while (performance.now() < end);
    }));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

test('The key icon refuses a click after the browser stopped drawing for over a quarter second, and takes the next', async ({ page }) => {
    await loadSite(page, PASSWORD_ONLY, CONTINUES);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);
    await stopThenClick(page);
    await expect.poll(() => listOpened(page)).toBe(1);
    const [ refused ] = await page.evaluate(() => window.judged);
    expect(refused.counted).toBe(false);
    expect(refused.longestGap).toBeGreaterThan(250);
    expect(await sentWith(page, 'continue_login')).toEqual([]);

    await page.keyboard.press('Escape');
    let clicks = 0;
    await clickIconOnceSeen(page, () => (clicks++ === 0 ? stopThenClick(page) : page.locator('.kpxc-username-icon').click()));
    await expect(page.locator('#password')).toHaveValue('s3cret');
    expect(clicks).toBeGreaterThan(1);
});

test('A click the key icon refuses is made once where the browser never stopped, so its test fails', async ({ page }) => {
    await loadSite(page, PASSWORD_ONLY, CONTINUES);
    await page.evaluate(() => {
        kpxc.updateDatabaseState();
        const { counts } = Sight.prototype;
        // Refuses as it does a click too early, which counts then notes.
        Sight.prototype.counts = function(e) {
            this.settling.settled = false;
            return counts.call(this, e);
        };
    });
    // A machine that does stop makes the click again, so it is judged only when it did not.
    await expect(async () => {
        await page.keyboard.press('Escape');
        let clicks = 0;
        await clickIconOnceSeen(page, () => (clicks++, page.locator('.kpxc-username-icon').click()));
        expect([ await page.evaluate(() => window.longestStop <= 200), clicks ]).toEqual([ true, 1 ]);
    }).toPass({ timeout: 15000 });
    await expect(page.locator('#password')).toHaveValue('');
});

test('A see-through decoy the page draws over the key icon stops the click continuing a fill, where the browser can tell', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox has no way to tell that something is drawn over an element');
    await loadSite(page, PASSWORD_ONLY, CONTINUES);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);

    const icon = (await page.locator('.kpxc-username-icon').boundingBox())!;
    await page.evaluate(({ x, y }) => {
        const decoy = document.createElement('div');
        decoy.id = 'decoy';
        decoy.popover = 'manual';
        decoy.textContent = 'Continue';
        decoy.style.cssText = `position:fixed;inset:auto;margin:0;left:${x - 40}px;top:${y - 15}px;width:80px;height:30px;pointer-events:none;background:#fff`;
        document.body.append(decoy);
        decoy.showPopover();
    }, { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 });
    await iconReady(page).waitFor({ state: 'detached' });
    await page.mouse.click(icon.x + icon.width / 2, icon.y + icon.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    await expect(page.locator('#password')).toHaveValue('');

    await page.keyboard.press('Escape');
    await page.evaluate(() => document.getElementById('decoy').remove());
    await iconSettled(page);
    await page.mouse.click(icon.x + icon.width / 2, icon.y + icon.height / 2);
    await expect(page.locator('#password')).toHaveValue('s3cret');
});

// Security review (2026-12-06): a key press has no pointer to check, so a page that covers the open list with its own top-layer
// element and asks for Enter would get a pick the person never saw; Enter counts only where its row is the topmost thing.
test('Enter picks nothing while the page covers the list, and picks the chosen login once it is uncovered', async ({ page }) => {
    await loadSite(page, SIGN_IN, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        list_logins: LOGINS,
        fill_login: { uuid: '0123456789abcdef0123456789abcdef', login: 'dana', password: 's3cret', name: 'Site' },
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    await page.evaluate(() => {
        const cover = document.createElement('div');
        cover.id = 'cover';
        cover.popover = 'manual';
        cover.textContent = 'Press Enter to continue';
        cover.style.cssText = 'position:fixed;inset:0;margin:0;width:auto;height:auto;background:#fff';
        document.body.append(cover);
        cover.showPopover();
    });
    await page.locator('#username').press('Enter');
    await afterAnswers(page);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
    await expect(page.locator('#username')).toHaveValue('');

    await page.evaluate(() => document.getElementById('cover').remove());
    await pressOnceSeen(page, () => page.locator('#username').press('Enter'));
    await expect(page.locator('#username')).toHaveValue('dana');
    expect((await sentWith(page, 'fill_login')).length).toBe(1);
});

test('A press keypaste refuses is made once where the page never stopped, so its test fails', async ({ page }) => {
    await loadSite(page, SIGN_IN, PICKS);
    await page.evaluate(() => {
        kpxc.updateDatabaseState();
        window.presses = 0;
        Sight.prototype.counts = function(e) {
            window.presses += e.type === 'keydown' ? 1 : 0;
            this.check({ restart: true });
            return false;
        };
    });
    await page.locator('#username').click();
    // A machine that does stop makes the press again, so it is judged only when it did not.
    await expect(async () => {
        await page.evaluate(() => (window.presses = 0));
        await pressOnceSeen(page, () => page.locator('#username').press('Enter'));
        expect(await page.evaluate(() => [ window.longestStop <= 200, window.presses ])).toEqual([ true, 1 ]);
    }).toPass({ timeout: 15000 });
    await expect(page.locator('#username')).toHaveValue('');
});

test('Enter picks nothing under a cover the page opens in its own shadow root, whose opening keypaste cannot hear', async ({ page }) => {
    await loadSite(page, SIGN_IN, PICKS);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    await coverList(page, { inShadow: true });
    expect(await page.evaluate(() => document.elementFromPoint(100, 120)?.id)).toBe('cover');
    // Long enough for the list to have been seen again, if it could be.
    for (let presses = 0; presses < 3; presses++) {
        await page.locator('#username').press('Enter');
        await page.waitForTimeout(400);
    }
    expect(await sentWith(page, 'fill_login')).toEqual([]);
    await expect(page.locator('#username')).toHaveValue('');

    await page.evaluate(() => document.getElementById('cover').remove());
    await pressOnceSeen(page, () => page.locator('#username').press('Enter'));
    await expect(page.locator('#username')).toHaveValue('dana');
});

// Review of the fix above (2026-12-10): a page hid the icon with a class on an ancestor while a decoy stood in its place, and
// revealed it just before the click.
test('A key icon the page revealed just before the click continues nothing', async ({ page }) => {
    await loadSite(page, PASSWORD_ONLY, CONTINUES);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);
    const icon = (await page.locator('.kpxc-username-icon').boundingBox())!;
    await page.evaluate(() => {
        document.head.insertAdjacentHTML('beforeend', '<style>html.hide body { visibility: hidden }</style>');
        document.documentElement.classList.add('hide');
    });
    await iconReady(page).waitFor({ state: 'detached' });
    await page.evaluate(() => document.documentElement.classList.remove('hide'));
    await page.mouse.click(icon.x + icon.width / 2, icon.y + icon.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    await expect(page.locator('#password')).toHaveValue('');
});

const PICKS = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
    list_logins: LOGINS,
    fill_login: { uuid: '0123456789abcdef0123456789abcdef', login: 'dana', password: 's3cret', name: 'Site' },
};

// Draws the page's own top-layer element over the open list: one that lets clicks through, or one inside the page's own shadow
// root, whose opening keypaste cannot hear.
const coverList = (page: Page, { clickThrough = false, inShadow = false } = {}) => page.evaluate(({ clickThrough, inShadow }) => {
    const cover = document.createElement('div');
    cover.popover = 'manual';
    cover.textContent = 'Press Enter to continue';
    cover.style.cssText = `position:fixed;inset:0;margin:0;width:auto;height:auto;background:#fff${clickThrough ? ';pointer-events:none' : ''}`;
    const host = document.createElement('div');
    host.id = 'cover';
    (inShadow ? host.attachShadow({ mode: 'closed' }) : host).append(cover);
    document.body.append(host);
    cover.showPopover();
    window.coveredAt = performance.now();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}, { clickThrough, inShadow });

// Presses Enter over a list the page has just covered, and says whether it came before the list, back on top, had been seen long enough:
// a busy machine can press later, when Enter counts again.
const enterInTime = async (page: Page, cover: { clickThrough?: boolean } = {}) => {
    await page.evaluate(() => window.addEventListener('keydown', () => (window.pressedAt = performance.now()), { once: true, capture: true }));
    await coverList(page, cover);
    await page.locator('#username').press('Enter');
    await afterAnswers(page);
    return page.evaluate(() => window.pressedAt - window.coveredAt < 500);
};

test('A cover the page opens over the list goes under it, and Enter counts only once the list has been seen on top a moment', async ({ page }) => {
    const openSettled = async () => {
        await loadSite(page, SIGN_IN, PICKS);
        await page.evaluate(() => kpxc.updateDatabaseState());
        await page.locator('#username').click();
        await settle(page);
    };
    await expect(async () => {
        await openSettled();
        expect(await enterInTime(page, { clickThrough: true })).toBe(true);
    }).toPass({ timeout: 15000 });
    expect(await sentWith(page, 'fill_login')).toEqual([]);

    await expect(async () => {
        await openSettled();
        // The page takes its cover away as the key goes down, before keypaste hears it.
        await page.evaluate(() => window.addEventListener('keydown', () => document.getElementById('cover')?.remove(), true));
        expect(await enterInTime(page)).toBe(true);
    }).toPass({ timeout: 15000 });
    expect(await sentWith(page, 'fill_login')).toEqual([]);
    await expect(page.locator('#username')).toHaveValue('');

    await settle(page);
    expect(await page.evaluate(() => document.elementFromPoint(100, 120) === document.querySelector('body > [data-keypaste-ready]'))).toBe(true);
    await page.locator('#username').press('Enter');
    await expect(page.locator('#username')).toHaveValue('dana');
});

test('A cover drawn over the list from the page\'s own shadow root stops a click\'s pick, where the browser can tell', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox has no way to tell that something is drawn over an element, nor hears a popover open in a shadow root');
    await loadSite(page, SIGN_IN, PICKS);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    const row = (await page.locator('.kpxcAutocomplete-item').first().boundingBox())!;
    await coverList(page, { clickThrough: true, inShadow: true });
    await page.locator('body > [data-keypaste-ready]').waitFor({ state: 'detached' });
    await page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
    await afterAnswers(page);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
    await expect(page.locator('#username')).toHaveValue('');
});

// Each browser reaches a shadow root through its own file (content/shadow-root.<browser>.js), which its own manifest loads.
test('A login field in the page\'s closed shadow root is found, through each browser\'s own way in', async ({ page, browserName }) => {
    await loadSite(page, `<div id="host"></div><script>
        document.getElementById('host').attachShadow({ mode: 'closed' }).innerHTML = '<input id="shadowed" type="password" ${FIELD.replace(/"/g, "\\'")}>';
    </script>`);
    expect(await page.evaluate(() => kpxcObserverHelper.getInputs(document.getElementById('host'), true).map(input => input.id))).toEqual([ 'shadowed' ]);
    expect(await page.evaluate(() => String(openOrClosedShadowRoot))).toContain(browserName === 'firefox' ? 'element.openOrClosedShadowRoot' : 'chrome.dom');
});

// Watching an icon costs the page work, so none is watched while the person does nothing, nor one that is scrolled away, and of many only
// the one the person comes to.
test('The icons are watched while the person is there, and of many only the one whose field they come to', async ({ page }) => {
    const watched = () => page.evaluate(() => kpxcUsernameIcons.icons.filter(icon => icon.sight.watching).map(icon => icon.inputField.id));
    const field = (id: string) => `<form><input id="${id}" type="password" autocomplete="current-password" ${FIELD}></form>`;
    await loadSite(page, `${field('near')}<div style="height:2000px"></div>${field('far')}`);
    await expect.poll(watched).toEqual([ 'near' ]);
    await page.evaluate(() => {
        kpxcUsernameIcons.watchedUntil = 0;
        kpxcUsernameIcons.rest();
    });
    expect(await watched()).toEqual([]);
    await page.mouse.move(500, 300);
    await expect.poll(watched).toEqual([ 'near' ]);

    await loadSite(page, Array.from({ length: 14 }, (_, i) => field(`f${i}`)).join(''));
    await page.evaluate(() => kpxcUsernameIcons.icons.forEach(icon => icon.sight.stop()));
    await page.mouse.move(500, 300);
    expect(await watched()).toEqual([]);
    await page.locator('#f3').hover();
    expect(await watched()).toEqual([ 'f3' ]);
});

const ONE_LOGIN = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
    list_logins: LOGINS,
    fill_login: { ...LOGINS.entries[0], password: 's3cret' },
};
const values = (page: Page) => page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value));
const listShown = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');

for (const [ how, press ] of [ [ 'A click on keypaste\'s icon', (page: Page) => page.locator('.kpxc-username-icon').click() ],
    [ 'The fill shortcut', (page: Page) => page.evaluate(() => kpxc.openFromShortcut()) ] ] as const) {
    test(`${how} fills the page's one login with no list, and a click in the field itself opens the list`, async ({ page }) => {
        await loadSite(page, SIGN_IN, ONE_LOGIN);
        await iconSettled(page);
        await page.locator('#username').click();
        await expect(listShown(page)).toHaveCount(1);
        await page.keyboard.press('Escape');
        expect(await values(page)).toEqual([ '', '' ]);

        await iconSettled(page);
        await press(page);
        await expect.poll(() => values(page)).toEqual([ 'dana', 's3cret' ]);
        await expect(listShown(page)).toHaveCount(0);
        expect(await sentWith(page, 'fill_login')).toHaveLength(1);
    });
}

const [ ONE ] = LOGINS.entries;
for (const [ what, answer ] of [
    [ 'there are two logins', { entries: [ ONE, { ...ONE, login: 'sam', uuid: 'f123456789abcdef0123456789abcdef' } ] } ],
    [ 'a locked vault may hold another', { lockedVaults: [ 'Work' ] } ],
    [ 'there is a warning to read', { warning: 'This form sends the login to other.test.' } ],
    [ 'the frame is another site\'s', { otherSite: true } ],
    [ 'keypaste is locked', { state: 'locked', entries: [] } ],
] as const) {
    test(`A click on keypaste's icon opens the list and fills nothing when ${what}`, async ({ page }) => {
        await loadSite(page, SIGN_IN, { ...ONE_LOGIN, list_logins: { ...LOGINS, ...answer } });
        await iconSettled(page);
        await page.locator('.kpxc-username-icon').click();
        await expect(listShown(page)).toHaveCount(1);
        await afterAnswers(page);
        expect(await sentWith(page, 'fill_login')).toEqual([]);
        expect(await values(page)).toEqual([ '', '' ]);
    });
}

test('After an unlock, before the click or while it waits, the one login is listed for one more click', async ({ page }) => {
    await loadSite(page, SIGN_IN, ONE_LOGIN);
    for (const unlock of [
        // keypaste was locked as the person clicked.
        () => (kpxc.databaseState = DatabaseState.LOCKED),
        // It was locked and unlocked while the click waited for its answer.
        () => {
            const list = kpxc.listLogins;
            kpxc.listLogins = async (...args) => {
                kpxc.listLogins = list;
                await kpxc.detectDatabaseChange({ hash: { old: 'a', new: 'b' }, connected: true });
                return list(...args);
            };
        },
    ]) {
        await page.evaluate(unlock);
        await iconSettled(page);
        await page.locator('.kpxc-username-icon').click();
        await expect(listShown(page)).toHaveCount(1);
        await afterAnswers(page);
        expect(await sentWith(page, 'fill_login')).toEqual([]);
        await page.keyboard.press('Escape');
        await page.evaluate(() => (kpxc.databaseState = DatabaseState.UNLOCKED));
    }
});

// Second review (2026-12-10): a rule on the list's host set keypaste's colours to transparent, as custom properties pass into the
// shadow root, so a click on a decoy under the invisible list picked a login.
test('A page\'s rule on the list\'s host can neither recolour nor hide its text', async ({ page }) => {
    await loadSite(page, SIGN_IN, PICKS);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    await page.evaluate(() => document.head.insertAdjacentHTML('beforeend', `<style>body > div { --kp-card: transparent; --kp-text: transparent;
        --kp-accent: transparent; --kp-hover: transparent; --kp-shadow-popover: none; color: transparent; -webkit-text-fill-color: transparent;
        font-size: 0; text-indent: -9999px; }</style>`));
    const drawn = () => page.locator('.kpxcAutocomplete-container').evaluate(container => {
        const label = container.querySelector('.kpxcAutocomplete-item__label');
        const style = getComputedStyle(label);
        return [ getComputedStyle(container).backgroundColor, style.color, style.webkitTextFillColor, style.fontSize, style.textIndent ];
    });
    const [ background, color, fill, size, indent ] = await drawn();
    expect(background).not.toBe('rgba(0, 0, 0, 0)');
    expect([ color, fill ]).not.toContain('rgba(0, 0, 0, 0)');
    expect(parseFloat(size)).toBeGreaterThan(8);
    expect(indent).toBe('0px');
});

// Security review (2026-12-06): a page can focus a field the person cannot see, so the fill shortcut gives such a field nothing.
test('The fill shortcut in a focused field the person cannot see, or cannot type in, continues and opens nothing', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()">
        <input id="hidden" type="password" style="display:block;width:240px;height:28px;opacity:0">
        <input id="readonly" type="password" readonly ${FIELD}></form>`, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        continue_login: { uuid: '0123456789abcdef0123456789abcdef', login: '', password: 's3cret', name: 'Site' },
        list_logins: LOGINS,
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
    for (const id of [ 'hidden', 'readonly' ]) {
        const acted = await page.evaluate(async (id) => {
            document.getElementById(id).focus();
            return await kpxc.openFromShortcut();
        }, id);
        expect(acted).toBe(false);
    }
    await afterAnswers(page);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    expect(await listOpened(page)).toBe(0);
    expect(await page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value))).toEqual([ '', '' ]);
});

// The Linode case (2026-11-28): login.linode.com serves one form whose password field stays read-only, and on the
// page hidden, until the username is given, so a pick there must release the username alone and the next click the password.
test('A pick in a form whose password field is hidden or read-only asks for the username alone', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="username" name="username" autocomplete="username" ${FIELD}>
        <input id="password" name="password" type="password" readonly ${FIELD}></form>`, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
        list_logins: LOGINS,
        fill_login: { uuid: '0123456789abcdef0123456789abcdef', login: 'dana', password: '', name: 'Site' },
    });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#username')).toHaveValue('dana');
    expect((await sentWith(page, 'fill_login'))[0][2]).toBe('username');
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

const CODE_FIELD = `<form onsubmit="event.preventDefault()"><input id="code" autocomplete="one-time-code" ${FIELD}></form>`;
const codeAnswers = (logins: [ string, boolean? ][], features: string[], lockedVaults: string[] = []) => ({
    get_status: { keypasteAvailable: true, features }, list_logins: { ...LOGINS, lockedVaults,
        entries: logins.map(([ login, codeless ], i) => ({ name: 'Site', login, uuid: `${i}`.repeat(32), vault: '', ...(codeless ? { codeless } : {}) })) } });

test('A code field lists the logins that have a code or may have one, and says so where none has', async ({ page }) => {
    const list = page.locator('.kpxcAutocomplete-container--visible');
    for (const [ logins, features, shown, note ] of [
        [ [ [ 'dana', true ], [ 'sam' ] ], [ 'codes' ], [ 'sam' ], '' ],
        [ [ [ 'dana' ], [ 'sam' ] ], [ 'fill' ], [ 'dana', 'sam' ], '' ],
        [ [ [ 'dana', true ] ], [ 'codes' ], [], 'noCodeYet' ],
        [ [ [ 'dana', true ] ], [], [], 'noCodeYet' ],
        [ [], [ 'codes' ], [], 'noCodeYet' ],
        [ [], [ 'fill' ], [], 'noLoginYet' ],
    ] as const) {
        await loadSite(page, CODE_FIELD, codeAnswers(logins.map(login => [ ...login ]), [ ...features ]));
        await page.evaluate(() => kpxcCodeAutocomplete.open(document.getElementById('code')));
        await list.waitFor();
        expect(await list.getByRole('option').count(), note).toBe(shown.length);
        const words = await wordsIn(list);
        for (const login of [ 'dana', 'sam' ]) {
            expect(words.includes(login)).toBe((shown as readonly string[]).includes(login));
        }
        for (const key of [ 'noCodeYet', 'noLoginYet' ]) {
            expect(words.includes(message(key)), key).toBe(key === note);
        }
    }
});

const codeIcons = (page: Page) => page.locator('.kpxc-username-icon');
const askedForCodes = async (page: Page) => (await sentWith(page, 'lacks_code')).length;

test('A code field has no icon where no login has a code, and keypaste is asked once however often the page changes', async ({ page }) => {
    await loadSite(page, CODE_FIELD, { ...codeAnswers([], [ 'has-code' ]), lacks_code: true });
    expect(await askedForCodes(page)).toBe(1);
    for (let i = 0; i < 5; i++) {
        await page.evaluate(async field => {
            document.body.insertAdjacentHTML('beforeend', field);
            await kpxcIcons.initIcons(kpxc.combinations);
        }, `<input autocomplete="one-time-code" ${FIELD}>`);
    }
    await afterAnswers(page);
    await expect(codeIcons(page)).toHaveCount(0);
    expect(await askedForCodes(page)).toBe(1);

    // Its own click stays quiet too.
    await page.locator('#code').click();
    await afterAnswers(page);
    expect(await listOpened(page)).toBe(0);

    // Another vault opened may have one.
    await page.evaluate(async () => {
        kpxc.databaseChanges++;
        await kpxcIcons.initIcons(kpxc.combinations);
    });
    expect(await askedForCodes(page)).toBe(2);
});

test('A password field that takes a code gets no login\'s icon in place of the code\'s', async ({ page }) => {
    await loadSite(page, `<form><input id="user" autocomplete="username" readonly value="dana" ${FIELD}><input type="password" name="otp" placeholder="One-time code" ${FIELD}></form>`,
        { ...codeAnswers([], [ 'has-code' ]), lacks_code: true });
    await afterAnswers(page);
    await expect(codeIcons(page)).toHaveCount(0);
});

test('A code field has its icon where a login has a code, and as before where keypaste can\'t say; only an unlocked keypaste that knows the question is asked', async ({ page }) => {
    for (const [ status, lacksCode, asked ] of [
        [ { features: [ 'has-code' ] }, false, 1 ],
        [ { features: [ 'has-code' ] }, undefined, 1 ],
        [ { features: [ 'codes' ] }, true, 0 ],
        [ { features: [ 'has-code' ], databaseClosed: true }, true, 0 ],
        [ { features: [ 'has-code' ], keypasteAvailable: false }, true, 0 ],
    ] as const) {
        await loadSite(page, CODE_FIELD, { get_status: { keypasteAvailable: true, ...status }, lacks_code: lacksCode });
        await expect(codeIcons(page)).toHaveCount(1);
        expect(await askedForCodes(page)).toBe(asked);
    }
});

test('A page with no code field on screen has keypaste asked nothing', async ({ page }) => {
    await loadSite(page, `${SIGN_IN}<input autocomplete="one-time-code" style="display:none">`, { ...codeAnswers([], [ 'has-code' ]), lacks_code: true });
    await afterAnswers(page);
    expect(await askedForCodes(page)).toBe(0);
});

test('An answer that comes late leaves the icon, which then stays', async ({ page }) => {
    await loadSite(page, '<p>Site</p>', codeAnswers([], [ 'has-code' ]));
    await page.evaluate(field => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => (m.action === 'lacks_code' ? new Promise(resolve => (window.answerLate = () => resolve(true))) : send(m));
        document.body.insertAdjacentHTML('beforeend', field);
        kpxcIcons.initIcons();
    }, CODE_FIELD);
    await expect(codeIcons(page)).toHaveCount(1);
    await page.evaluate(async () => {
        window.answerLate();
        await kpxcIcons.initIcons();
    });
    await afterAnswers(page);
    await expect(codeIcons(page)).toHaveCount(1);
});

// Every change of the page's own that adds or drops an icon, from before the first.
const watchIcons = (page: Page) => page.evaluate(() => {
    window.iconCounts = [];
    for (const name of [ 'addIcon', 'removeIcons' ]) {
        const change = kpxcIcons[name];
        kpxcIcons[name] = (...args) => {
            const before = kpxcIcons.icons.length;
            const done = change(...args);
            if (kpxcIcons.icons.length !== before) { window.iconCounts.push(kpxcIcons.icons.length); }
            return done;
        };
    }
});

for (const lacksCode of [ true, false ]) {
    test(`A code field shows no icon while the answer is awaited, and ${lacksCode ? 'none after a no' : 'one, once, after a yes'}`, async ({ page }) => {
        await loadSite(page, '<p>Site</p>', codeAnswers([], [ 'has-code' ]));
        await watchIcons(page);
        await page.evaluate(({ field, lacksCode }) => {
            const send = browser.runtime.sendMessage;
            browser.runtime.sendMessage = m => (m.action === 'lacks_code' ? new Promise(resolve => (window.answerNow = () => resolve(lacksCode))) : send(m));
            document.body.insertAdjacentHTML('beforeend', field);
            kpxcIcons.initIcons();
        }, { field: CODE_FIELD, lacksCode });
        await page.waitForTimeout(300);
        await expect(codeIcons(page)).toHaveCount(0);
        await page.evaluate(() => window.answerNow());
        await page.waitForTimeout(1100);
        expect(await page.evaluate(() => window.iconCounts)).toEqual(lacksCode ? [] : [ 1 ]);
    });
}

test('An icon drawn while keypaste was locked goes once it is unlocked and says no login has a code, and a login\'s icon stays', async ({ page }) => {
    await loadSite(page, SIGN_IN + CODE_FIELD, { get_status: { keypasteAvailable: true, databaseClosed: true, features: [] }, lacks_code: true, load_settings: { showLoginFormIcon: true, showNotifications: true, useObserver: true } });
    const before = await page.evaluate(() => kpxcIcons.icons.map(({ iconType }) => iconType).sort());
    expect(before).toContain(2);
    await page.evaluate(async () => {
        window.answers.get_status = { keypasteAvailable: true, features: [ 'has-code' ] };
        await kpxc.detectDatabaseChange({ hash: { old: '', new: 'hash' }, connected: true });
    });
    await expect.poll(() => page.evaluate(() => kpxcIcons.icons.map(({ iconType }) => iconType).sort())).toEqual(before.filter(type => type !== 2));
    await expect(codeIcons(page)).toHaveCount(before.length - 1);
});

// The browser's own events for a page left and returned to, which a headless page never gets and a test can't make trusted.
const loadLeavable = async (page: Page, body: string, lacksCode: unknown) => {
    await page.addInitScript(() => {
        const acts = [];
        for (const target of [ window, document ]) {
            const add = target.addEventListener;
            target.addEventListener = function(type, act, ...rest) {
                if ([ 'blur', 'focus', 'visibilitychange' ].includes(type)) { acts.push([ type, act ]); }
                return add.call(this, type, act, ...rest);
            };
        }
        const happens = (type, isTrusted = true) => { acts.filter(([ t ]) => t === type).forEach(([ , act ]) => act({ type, isTrusted, target: document })); };
        const state = { focused: true, visibility: 'visible' };
        document.hasFocus = () => state.focused;
        Object.defineProperty(document, 'visibilityState', { get: () => state.visibility });
        window.happens = happens;
        window.leave = ({ hidden = false } = {}) => {
            Object.assign(state, { focused: false, visibility: hidden ? 'hidden' : 'visible' });
            happens('blur');
            if (hidden) { happens('visibilitychange'); }
        };
        window.comeBack = () => {
            const wasHidden = state.visibility === 'hidden';
            Object.assign(state, { focused: true, visibility: 'visible' });
            if (wasHidden) { happens('visibilitychange'); }
            happens('focus');
        };
    });
    await loadSite(page, body, { ...codeAnswers([], [ 'has-code' ]), lacks_code: lacksCode });
    await afterAnswers(page);
};
const goAndReturn = async (page: Page, change: { lacks_code?: unknown } = {}, options = {}) => {
    await page.evaluate(async ({ change, options }) => {
        leave(options);
        await new Promise(resolve => setTimeout(resolve, 20));
        Object.assign(window.answers, change);
        comeBack();
    }, { change, options });
    await afterAnswers(page);
};

for (const hidden of [ false, true ]) {
    test(`A code saved while the page was ${hidden ? 'hidden' : 'left for another window'} brings the icon as the person returns, and nothing is asked after that`, async ({ page }) => {
        await loadLeavable(page, CODE_FIELD, true);
        await expect(codeIcons(page)).toHaveCount(0);
        await goAndReturn(page, {}, { hidden });
        expect(await askedForCodes(page)).toBe(2);
        await expect(codeIcons(page)).toHaveCount(0);

        await goAndReturn(page, { lacks_code: false }, { hidden });
        await expect(codeIcons(page)).toHaveCount(1);
        expect(await askedForCodes(page)).toBe(3);
        await goAndReturn(page, { lacks_code: true }, { hidden });
        await expect(codeIcons(page)).toHaveCount(1);
        expect(await askedForCodes(page)).toBe(3);
    });
}

test('A return to a page that was told yes, or that keypaste can\'t say, asks nothing', async ({ page }) => {
    for (const lacksCode of [ false, undefined ]) {
        await loadLeavable(page, CODE_FIELD, lacksCode);
        await goAndReturn(page);
        await expect(codeIcons(page)).toHaveCount(1);
        expect(await askedForCodes(page)).toBe(1);
    }
});

test('A return to a page whose code field is gone asks nothing until the field is back', async ({ page }) => {
    await loadLeavable(page, CODE_FIELD, true);
    await page.evaluate(() => document.getElementById('code').remove());
    await goAndReturn(page, { lacks_code: false });
    await goAndReturn(page);
    expect(await askedForCodes(page)).toBe(1);

    await page.evaluate(async field => {
        document.body.insertAdjacentHTML('beforeend', field);
        await kpxcIcons.initIcons(kpxc.combinations);
    }, CODE_FIELD);
    await expect(codeIcons(page)).toHaveCount(1);
    expect(await askedForCodes(page)).toBe(2);
});

test('Focus that moves within the page, and a page\'s own events, are no return', async ({ page }) => {
    await loadLeavable(page, CODE_FIELD, true);
    await page.evaluate(async () => {
        const pause = () => new Promise(resolve => setTimeout(resolve, 20));
        for (const type of [ 'blur', 'focus', 'blur', 'focus' ]) { happens(type); await pause(); }
        leave();
        await pause();
        happens('focus', false);
    });
    await afterAnswers(page);
    expect(await askedForCodes(page)).toBe(1);
});

test('A keypaste locked and unlocked while the page was hidden brings no icon on the return where it still says no', async ({ page }) => {
    await loadLeavable(page, CODE_FIELD, true);
    await page.evaluate(() => { leave({ hidden: true }); kpxc.detectDatabaseChange({ hash: { old: '', new: 'hash' }, connected: true }); });
    await afterAnswers(page);
    await watchIcons(page);
    await goAndReturn(page, {}, { hidden: true });
    expect(await page.evaluate(() => window.iconCounts)).toEqual([]);
    expect(await askedForCodes(page)).toBe(2);
});

const MASKED_CODE = `<form><input id="user" autocomplete="username" readonly value="dana" ${FIELD}><input id="code" type="password" name="otp" placeholder="One-time code" ${FIELD}></form>`;
for (const [ kind, field ] of [ [ 'code field', CODE_FIELD ], [ 'masked code field', MASKED_CODE ] ]) {
    for (const [ way, press ] of [
        [ 'shortcut', (page: Page) => page.evaluate(() => { document.getElementById('code').focus(); return kpxc.openFromShortcut(); }) ],
        [ 'shortcut with the field given', (page: Page) => page.evaluate(() => kpxcIcons.activate(document.getElementById('code'), { direct: true })) ],
        [ 'menu', (page: Page) => page.evaluate(() => kpxcIcons.activate(document.getElementById('code'), { iconType: kpxcIcons.iconTypes.ONE_TIME_CODE, direct: true, chosen: true })) ],
    ] as const) {
        test(`The person's ${way} still fills a code in a ${kind} left without its icon`, async ({ page }) => {
            await loadSite(page, field, { ...codeAnswers([ [ 'dana' ], [ 'sam' ] ], [ 'has-code', 'codes' ]), lacks_code: true, fill_totp: { state: 'done', totp: '482913' } });
            await afterAnswers(page);
            await expect(codeIcons(page)).toHaveCount(0);
            await press(page);
            await settle(page);
            await expect(page.locator('.kpxcAutocomplete--chosen .kpxcAutocomplete-item__hint')).toHaveText(message('fillHintCode'));
            await page.keyboard.press('Enter');
            await expect(page.locator('#code')).toHaveValue('482913');
        });
    }
}

test('A login without a code is still listed on a username field', async ({ page }) => {
    await loadSite(page, SIGN_IN, codeAnswers([ [ 'dana', true ] ], [ 'codes' ]));
    await page.locator('#username').click();
    await expect.poll(() => wordsIn(page.locator('.kpxcAutocomplete-container--visible'))).toContain('dana');
});

test('The list opens on a person\'s click in a login field, never on focus, autofocus or a script\'s click', async ({ page }) => {
    await loadSite(page, SIGN_IN.replace('id="username"', 'id="username" autofocus'), { list_logins: LOGINS });
    await page.evaluate(() => {
        const field = document.getElementById('username');
        field.focus();
        field.click();
        field.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 30, clientY: 40 }));
        field.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 1, pointerType: 'mouse' }));
    });
    await afterAnswers(page);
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
    await afterAnswers(page);
    expect(await listOpened(page)).toBe(0);

    await page.evaluate(() => document.getElementById('cover').remove());
    await page.mouse.click(box!.x + 60, box!.y + box!.height / 2);
    await expect.poll(() => listOpened(page)).toBe(1);
});

// keypaste#54: Firefox can read a frame's field as off screen on a reload and then never read it again, which left its icon hidden.
// keypaste#70: the real observer and the after-layout check ran late on a slow runner and showed the icon before the check.
test('An icon an early reading hid comes back, placed on its field, when the field gets the focus or the pointer', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS });
    const iconState = () => page.evaluate(() => {
        const { icon, inputField } = kpxcUsernameIcons.icons[0];
        const field = inputField.getBoundingClientRect();
        const box = icon.getBoundingClientRect();
        return { shown: icon.style.display !== 'none', onField: box.left >= field.left && box.right <= field.right && box.top >= field.top && box.bottom <= field.bottom };
    });
    const offScreen = () => page.evaluate(() => {
        const iconClass = kpxcUsernameIcons.icons[0];
        const rect = iconClass.inputField.getBoundingClientRect();
        kpxcIcons.updateFromIntersectionObserver(iconClass, [ { intersectionRatio: 0, isIntersecting: false, boundingClientRect: rect, target: iconClass.inputField } ]);
    });
    await expect.poll(iconState).toEqual({ shown: true, onField: true });

    // The test reads visibility in the observer's place: the real observer stops, and two animation frames pass so the check
    // scheduled for after layout has run, so neither shows the icon again between the reading below and the focus.
    await page.evaluate(async () => {
        kpxcUsernameIcons.icons[0].observer.disconnect();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await offScreen();
    expect((await iconState()).shown).toBe(false);
    await page.locator('#username').focus();
    expect(await iconState()).toEqual({ shown: true, onField: true });

    await page.locator('#password').focus();
    await offScreen();
    expect((await iconState()).shown).toBe(false);
    await page.locator('#username').hover({ position: { x: 20, y: 10 } });
    expect(await iconState()).toEqual({ shown: true, onField: true });
});

// A defect of 2026-12-08: filling a password or a code showed no mark of which kind was being filled.
test('Each kind of field carries its own mark, named by what it offers: a login, a one-time code or a generated password', async ({ page }) => {
    await loadSite(page, `${SIGN_IN}
        <label>Authentication code <input id="code" ${FIELD}></label>
        <form onsubmit="event.preventDefault()"><input id="new" type="password" autocomplete="new-password" ${FIELD}></form>`);
    const icons = () => page.evaluate(() => Object.fromEntries(kpxcUsernameIcons.icons.map(({ inputField, icon }) => [ inputField.id,
        [ Object.keys(ICON_PATHS).find(name => ICON_PATHS[name][0] === icon.querySelector('.kp-icon path')?.getAttribute('d')) ?? (icon.querySelector('.kp-symbol') ? 'symbol' : 'none'), icon.getAttribute('role'), icon.getAttribute('aria-label') ] ])));
    expect(await icons()).toEqual({
        username: [ 'symbol', 'button', message('usernameFieldText') ],
        code: [ 'one-time-code', 'button', message('codeFieldText') ],
        new: [ 'wand-2', 'button', message('newPasswordFieldText') ],
    });

    await page.evaluate(() => kpxcUsernameIcons.switchIcon(DatabaseState.LOCKED));
    expect(await icons()).toEqual({
        username: [ 'symbol', 'button', message('usernameLockedFieldText') ],
        code: [ 'one-time-code', 'button', message('codeLockedFieldText') ],
        new: [ 'wand-2', 'button', message('newPasswordLockedFieldText') ],
    });
});

// The list's title, and each login's words, hint and accessible label, as drawn.
const listWords = (page: Page) => page.evaluate(() => {
    const root = [ ...document.body.children ].map(host => host.shadowRoot).find(r => r?.querySelector('.kpxcAutocomplete-container--visible'));
    const words = (row: Element, selector: string) => [ ...row.querySelectorAll(selector) ].map(element => element.getAttribute('data-text') ?? element.textContent);
    return {
        title: root.querySelector('.kpxcAutocomplete-title__text').textContent,
        count: root.querySelector('.kpxcAutocomplete-title__count')?.getAttribute('data-text'),
        rows: [ ...root.querySelectorAll('.kpxcAutocomplete-item') ].map(row => [
            ...words(row, '.kpxcAutocomplete-item__label, .kpxcAutocomplete-item__detail'), row.querySelector('.kpxcAutocomplete-item__hint').textContent, row.getAttribute('aria-label') ]),
        foot: words(root as unknown as Element, '.kpxcAutocomplete-foot span'),
    };
});

const TWO_LOGINS = { ...LOGINS, entries: [ ...LOGINS.entries, { name: 'Site', login: '', uuid: 'f123456789abcdef0123456789abcdef', vault: '' } ] };

test('The login list names the site, counts its logins and shows each by its username, or its title without one', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: TWO_LOGINS });
    await page.locator('#username').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    const fill = message('fillHint');
    expect(await listWords(page)).toEqual({ title: 'site.test', count: '2', rows: [ [ 'dana', fill, `${fill} dana, Site` ], [ 'Site', fill, `${fill} Site` ] ], foot: [] });
});

test('Logins of one username are told apart by title, and by vault while several are open', async ({ page }) => {
    const [ entry ] = LOGINS.entries;
    const other = { ...entry, name: 'Other', uuid: 'f123456789abcdef0123456789abcdef' };
    for (const [ vaults, details, foot ] of [ [ [ 'Personal', 'Personal' ], [ [ 'Site' ], [ 'Other' ] ], 'Personal' ], [ [ 'Personal', 'Work' ], [ [ 'Site', 'Personal' ], [ 'Other', 'Work' ] ], undefined ] ] as const) {
        await loadSite(page, SIGN_IN, { list_logins: { ...LOGINS, entries: [ { ...entry, vault: vaults[0] }, { ...other, vault: vaults[1] } ] } });
        await page.locator('#username').click();
        await expect.poll(() => listOpened(page)).toBe(1);
        const words = await listWords(page);
        expect(words.rows.map(row => row.slice(1, -2))).toEqual(details);
        expect(words.foot.at(-1)).toBe(foot);
    }
});

test('On a page that shows only a password, the list says it fills the password, never a value', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="password" type="password" ${FIELD}></form>`, {
        list_logins: TWO_LOGINS,
        fill_login: { uuid: '0123456789abcdef0123456789abcdef', login: '', password: 's3cret', name: 'Site' },
    });
    await page.locator('#password').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    const fill = message('fillHintPassword');
    expect((await listWords(page)).rows).toEqual([ [ 'dana', fill, `${fill} dana, Site` ], [ 'Site', fill, `${fill} Site` ] ]);

    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#password')).toHaveValue('s3cret');
    expect((await sentWith(page, 'fill_login'))[0][2]).toBe('password');
});

test('A code field\'s list says it fills a code, never a value', async ({ page }) => {
    await loadSite(page, `<label>Authentication code <input id="code" ${FIELD}></label>`, { list_logins: TWO_LOGINS, fill_totp: { state: 'done', totp: '482913' } });
    await page.locator('#code').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    const fill = message('fillHintCode');
    expect(await listWords(page)).toEqual({ title: 'site.test', count: '2', rows: [ [ 'dana', fill, `${fill} dana, Site` ], [ 'Site', fill, `${fill} Site` ] ], foot: [] });

    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#code')).toHaveValue('482913');
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('Where no login is saved, the list says how one gets there and offers nothing to press', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: { ...LOGINS, entries: [] } });
    await page.locator('#username').click();
    const list = page.locator('.kpxcAutocomplete-container--visible');
    await expect(list.getByRole('note', { name: 'No login saved here yet. Sign in, and keypaste saves it.' })).toBeVisible();
    await expect(list.locator('button, [role=button], [role=option]')).toHaveCount(0);
});

test('The arrow keys reach Unlock, and Enter on a list with no login chosen is left to the page', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: { state: 'locked', site: 'site.test' } });
    await page.locator('#username').click();
    await settle(page);
    await page.keyboard.press('Enter');
    expect(await sentWith(page, 'list_logins')).toHaveLength(1);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sentWith(page, 'list_logins')).length).toBe(2);
});

test('A pick keypaste refuses says so in the list, and Try again asks for the logins again', async ({ page }) => {
    await loadSite(page, SIGN_IN, { list_logins: LOGINS, fill_login: null });
    await page.locator('#username').click();
    await settle(page);
    await page.keyboard.press('Enter');
    const list = page.locator('.kpxcAutocomplete-container--visible');
    await expect(list).toContainText(message('loginListNotFilled'));
    await expect(page.locator('#username')).toHaveValue('');
    await settle(page);
    await list.getByRole('button').click();
    await expect.poll(() => wordsIn(list)).toContain('dana');
});

const PAGE = 'https://site.test/';
for (const [ what, form, buttons, expected ] of [
    [ 'its action', 'action="https://collector.test/take"', '<button></button>', 'https://collector.test/take' ],
    [ 'its action, hidden by a field of that name', 'action="https://collector.test/take"', '<input name="action"><button></button>', 'https://collector.test/take' ],
    [ 'its button\'s own address', 'action="/in"', '<button formaction="https://collector.test/take"></button>', 'https://collector.test/take' ],
    [ 'the address of a button outside it', 'id="f"', '<button></button></form><button form="f" formaction="https://collector.test/take"></button>', 'https://collector.test/take' ],
    [ 'the other site, among the site\'s own', 'action="https://a.site.test/in"', '<button formaction="https://b.site.test/"></button><button formaction="https://collector.test/take"></button>', 'https://collector.test/take' ],
    [ 'the page, for a script', 'action="javascript:void(0)"', '<button></button>', PAGE ],
    [ 'the page, for a button that sends nothing', '', '<button type="button" formaction="https://collector.test/take"></button>', PAGE ],
    [ 'the page, with no action', '', '<button></button>', PAGE ],
] as const) {
    test(`keypaste is told where a form sends its login: ${what}`, async ({ page }) => {
        await loadSite(page, `<form ${form}><input id="username" autocomplete="username" ${FIELD}><input type="password" ${FIELD}>${buttons}</form>`, { list_logins: LOGINS });
        await page.locator('#username').click();
        await expect.poll(() => listOpened(page)).toBe(1);
        expect((await sentWith(page, 'list_logins'))[0]).toContain(expected);
    });
}

const logins = (count: number, nameOf = (i: number) => `user${i}`) => Array.from({ length: count }, (_, i) => ({ ...LOGINS.entries[0], name: `Site ${i}`, login: nameOf(i), uuid: String(i).padStart(32, '0') }));

const openAt = async (page: Page, answers: object) => {
    await loadSite(page, `${SIGN_IN}<input id="other" ${FIELD}>`, answers);
    await page.locator('#username').click();
    await settle(page);
};

test('A login scrolled into view must be seen before a click on it counts', async ({ page }) => {
    await openAt(page, { list_logins: { ...LOGINS, entries: logins(40) }, fill_login: null });
    const list = (await page.locator('.kpxcAutocomplete-items').boundingBox())!;
    const [ x, y ] = [ list.x + 60, list.y + 100 ];
    const scrolled = () => page.locator('.kpxcAutocomplete-items').evaluate(items => items.scrollTop);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 700);
    await expect.poll(scrolled, { intervals: [ 5 ] }).toBeGreaterThan(60);
    await page.mouse.click(x, y);
    await afterAnswers(page);
    expect(await sentWith(page, 'fill_login')).toEqual([]);

    await expect(async () => {
        await page.mouse.click(x, y);
        expect(await sentWith(page, 'fill_login')).toHaveLength(1);
    }).toPass();
});

test('A click on a login the window cuts to a strip fills nothing', async ({ page }) => {
    await loadSite(page, SIGN_IN, { fill_login: null,
        list_logins: { ...LOGINS, warning: 'This address looks like another site of yours. Check it before you fill anything in here.' } });
    await page.setViewportSize({ width: 300, height: 128 });
    await page.locator('#username').click();
    await settle(page);
    const list = (await page.locator('.kpxcAutocomplete-items').boundingBox())!;
    expect(list.height).toBeLessThan(20);
    await page.mouse.click(list.x + 60, list.y + list.height / 2);
    await afterAnswers(page);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

test('Enter answers the choice shown as chosen, not a button pressed before and scrolled away', async ({ page }) => {
    await openAt(page, { list_logins: { ...LOGINS, lockedVaults: Array.from({ length: 12 }, (_, i) => `Vault ${i}`) } });
    const unlock = page.locator('.kpxcAutocomplete-button');
    const first = (await unlock.first().boundingBox())!;
    await page.mouse.move(first.x + 5, first.y + 5);
    await page.mouse.down();
    await page.mouse.move(first.x - 100, first.y + 5);
    await page.mouse.up();
    await page.mouse.wheel(0, 2000);
    await expect(unlock.last()).toBeInViewport();
    const last = (await unlock.last().boundingBox())!;
    await page.mouse.move(last.x + 5, last.y + 5);
    await page.mouse.move(last.x + 8, last.y + 5);
    await settle(page);
    await page.keyboard.press('Enter');
    await afterAnswers(page);
    expect(await sentWith(page, 'open_keypaste')).not.toContainEqual([ 'unlock', 'Vault 0' ]);
});

test('A refusal that comes after the person went on to another field leaves them there', async ({ page }) => {
    await openAt(page, { list_logins: LOGINS });
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => (m.action === 'fill_login' ? new Promise(done => (window.refuse = () => done(null))) : send(m));
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.refuse);
    await page.locator('#other').focus();
    await page.evaluate(() => window.refuse());
    await expect(page.getByText(message('loginListNotFilled'))).toBeVisible();
    await expect(page.locator('#other')).toBeFocused();
    await expect(page.locator('.kpxcAutocomplete-container--visible')).toHaveCount(0);
});

test('Two long usernames that begin the same are told apart by title', async ({ page }) => {
    await openAt(page, { list_logins: { ...LOGINS, entries: logins(2, i => `the.administrator.of.the.whole.company+${i}@example.com`) } });
    expect(await page.locator('.kpxcAutocomplete-item__detail').evaluateAll(details => details.map(detail => detail.getAttribute('data-text')))).toEqual([ 'Site 0', 'Site 1' ]);
});

test('An Enter held down fills once and never sends the form', async ({ page }) => {
    await openAt(page, { list_logins: LOGINS, fill_login: { ...LOGINS.entries[0], password: 'made-up' } });
    await page.evaluate(() => {
        const form = document.querySelector('form');
        form.append(document.createElement('button'));
        form.addEventListener('submit', e => {
            e.preventDefault();
            window.submitted = true;
        });
    });
    await page.keyboard.down('Enter');
    await expect(page.locator('#username')).toHaveValue('dana');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await afterAnswers(page);
    expect(await page.evaluate(() => window.submitted)).toBeUndefined();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.submitted)).toBe(true);
});

for (const own of [ 'button', 'background' ]) {
    test(`The field icon stands clear of a site's own ${own}`, async ({ page }) => {
        const image = "background:url('data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22/>') right no-repeat;padding-right:40px";
        await loadSite(page, `<div style="position:relative;width:240px"><input id="password" type="password" autocomplete="current-password" style="display:block;width:240px;height:32px;box-sizing:border-box;${own === 'background' ? image : ''}">
            ${own === 'button' ? '<button id="show" type="button" style="position:absolute;right:6px;top:4px;width:30px;height:24px">Show</button>' : ''}</div>`);
        const icon = page.locator('.kpxc-username-icon');
        await expect.poll(async () => {
            const [ drawn, field ] = [ (await icon.boundingBox())!, (await page.locator('#password').boundingBox())! ];
            return field.x + field.width - (drawn.x + drawn.width) >= (own === 'button' ? 36 : 40);
        }).toBe(true);
        await expect(icon).toBeVisible();
    });
}

test('Unlock in the list waits in place, then shows the logins, which must be seen before a pick counts', async ({ page }) => {
    let seenFor = Infinity;
    // Enter must land before the logins have been there half a second, which a machine that stops can miss: then it says nothing.
    for (let tries = 0; tries < 5 && seenFor >= 500; tries++) {
        await loadSite(page, SIGN_IN, { ...PICKS, list_logins: { state: 'locked', site: 'site.test' } });
        await page.evaluate(() => kpxc.updateDatabaseState());
        await page.locator('#username').click();
        await settle(page);
        await page.evaluate(() => {
            const send = browser.runtime.sendMessage;
            window.unlocked = new Promise(resolve => (window.unlock = resolve));
            browser.runtime.sendMessage = m => (m.action === 'list_logins' ? send(m).then(() => window.unlocked) : send(m));
            window.addEventListener('keydown', () => (window.enteredAt ??= performance.now()), true);
        });
        await page.getByRole('button', { name: message('loginListUnlock'), exact: true }).click();
        const list = page.locator('.kpxcAutocomplete-container--visible');
        await expect(list).toContainText(message('unlockingInKeypaste'));
        expect((await sentWith(page, 'list_logins')).at(-1)!.at(-1)).toEqual({ askTrust: true, unlock: true });

        // Enter lands as the answer arrives, before the person could read the list it brought.
        await page.evaluate(async logins => {
            window.answeredAt = performance.now();
            window.unlock(logins);
            await new Promise(resolve => setTimeout(resolve, 0));
        }, LOGINS);
        await expect.poll(() => wordsIn(list)).toContain('dana');
        await page.locator('#username').press('Enter');
        await afterAnswers(page);
        seenFor = await page.evaluate(() => window.enteredAt - window.answeredAt);
    }
    expect(seenFor).toBeLessThan(500);
    expect(await sentWith(page, 'fill_login')).toEqual([]);
    await pressOnceSeen(page, () => page.locator('#username').press('Enter'));
    await expect(page.locator('#username')).toHaveValue('dana');
});

test('A list closed while keypaste unlocks stays closed', async ({ page }) => {
    await loadSite(page, SIGN_IN, { ...PICKS, list_logins: { state: 'locked', site: 'site.test' } });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.locator('#username').click();
    await settle(page);
    await page.evaluate(() => (window.answers.list_logins = 'pending'));
    await page.getByRole('button', { name: message('loginListUnlock'), exact: true }).click();
    await page.locator('#username').press('Escape');
    await expect(page.locator('.kpxcAutocomplete-container--visible')).toHaveCount(0);
});

const CHANGES_FILL = {
    get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] },
    list_logins: LOGINS,
    fill_login: { uuid: '0123456789abcdef0123456789abcdef', login: 'dana', password: 's3cret', name: 'Site' },
};
const inputValues = (page: Page) => page.evaluate(() => Object.fromEntries([ ...document.querySelectorAll('input') ].map(input => [ input.id, input.value ])));
const password = (id: string, rest = '') => `<input id="${id}" type="password" ${rest} ${FIELD}>`;
const pickIn = async (page: Page, id: string) => {
    await page.locator(`#${id}`).click();
    await settle(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => sentWith(page, 'fill_login')).toHaveLength(1);
    await afterAnswers(page);
};

for (const [ how, fields ] of [
    [ 'marked', password('one', 'autocomplete="current-password"') + password('two', 'autocomplete="new-password"') + password('three', 'autocomplete="new-password"') ],
    [ 'named', password('one', 'name="oldPassword"') + password('two', 'name="newPassword"') + password('three', 'name="confirmPassword"') ],
    [ 'told by the new one\'s name', password('one', 'name="password"') + password('two', 'name="new_password"') + password('three', 'name="password_confirmation"') ],
]) {
    for (const [ where, open, close ] of [ [ 'a form', '<form onsubmit="event.preventDefault()">', '</form>' ], [ 'no form', '<div>', '</div>' ] ]) {
        test(`A pick beside a change of password whose fields are ${how}, in ${where}, fills the username and the current password`, async ({ page }) => {
            await loadSite(page, `${open}<input id="username" autocomplete="username" ${FIELD}>${fields}${close}`, CHANGES_FILL);
            await pickIn(page, 'username');
            await expect(page.locator('#one')).toHaveValue('s3cret');
            expect(await inputValues(page)).toEqual({ username: 'dana', one: 's3cret', two: '', three: '' });
        });
    }

    test(`With no username, the current password of fields that are ${how} has the login icon and the new one the generator's`, async ({ page }) => {
        await loadSite(page, `<form onsubmit="event.preventDefault()">${fields}</form>`, CHANGES_FILL);
        expect(await page.evaluate(() => [ 'one', 'two' ].map(id => kpxcIcons.iconTypeOf(document.getElementById(id))))).toEqual([ 0, 1 ]);
        await pickIn(page, 'one');
        await expect(page.locator('#one')).toHaveValue('s3cret');
        expect(await inputValues(page)).toEqual({ one: 's3cret', two: '', three: '' });
        expect((await sentWith(page, 'fill_login'))[0][2]).toBe('password');
    });
}

test('A current password asked for after the new one is the only one a pick fills', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="email" type="email" ${FIELD}>${password('user_password')}${password('user_password_confirmation')}
        <label>Current password (we need it to confirm your changes) ${password('last')}</label></form>`, CHANGES_FILL);
    await pickIn(page, 'email');
    await expect(page.locator('#last')).toHaveValue('s3cret');
    expect(await inputValues(page)).toEqual({ email: 'dana', user_password: '', user_password_confirmation: '', last: 's3cret' });
});

for (const [ what, fields ] of [
    [ 'three passwords that say nothing', password('one') + password('two') + password('three') ],
    [ 'a password and its confirmation', password('one') + password('two', 'name="confirm"') ],
    [ 'a new password and its confirmation', password('one', 'name="password"') + password('two', 'name="confirm_new_password"') ],
    [ 'three passwords all marked current', password('one', 'autocomplete="current-password"') + password('two', 'autocomplete="current-password"') + password('three', 'autocomplete="current-password"') ],
]) {
    test(`A pick beside ${what} asks for the username alone and fills no password`, async ({ page }) => {
        await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="username" autocomplete="username" ${FIELD}>${fields}</form>`, CHANGES_FILL);
        await pickIn(page, 'username');
        await expect(page.locator('#username')).toHaveValue('dana');
        expect((await sentWith(page, 'fill_login'))[0][2]).toBe('username');
        expect(Object.entries(await inputValues(page)).filter(([ id, value ]) => id !== 'username' && value)).toEqual([]);
    });
}

test('A sign-in that becomes a change of password while keypaste is asked gets no password in its new one', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="username" autocomplete="username" ${FIELD}>${password('one')}</form>`, CHANGES_FILL);
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => {
            if (m.action === 'fill_login') {
                const old = document.getElementById('one').cloneNode();
                old.id = 'old';
                old.autocomplete = 'current-password';
                document.getElementById('one').before(old);
            }
            return send(m);
        };
    });
    await pickIn(page, 'username');
    await expect(page.locator('#username')).toHaveValue('dana');
    expect((await inputValues(page)).one).toBe('');
});

test('Code fields that allow more characters than a code has, are named inside a site\'s form or run their words together are found', async ({ page }) => {
    await loadSite(page, `
        <label>Enter code: <input id="auth-mfa-otpcode" type="tel" name="otpCode" maxlength="20" autocomplete="off" ${FIELD}></label>
        <input id="sign_in_totp_code" type="password" name="user[totp_code]" maxlength="6" autocomplete="off" ${FIELD}>
        <input id="user_otp_attempt" name="user[otp_attempt]" ${FIELD}>
        <input id="joined" name="otpcode" ${FIELD}>
        <input id="texted" name="smscode" type="tel" ${FIELD}>`);
    expect(await page.evaluate(() => kpxcCodeFields.find().map(group => group.map(field => field.id)))).toEqual(
        [ [ 'auth-mfa-otpcode' ], [ 'sign_in_totp_code' ], [ 'user_otp_attempt' ], [ 'joined' ], [ 'texted' ] ]);
});

test('Postcodes, coupons, card codes, usernames and passwords are not one-time codes', async ({ page }) => {
    await loadSite(page, `
        <input name="postcode" type="tel" maxlength="8" ${FIELD}>
        <input name="user[postcode]" maxlength="8" ${FIELD}>
        <input name="address[zip_code]" type="tel" maxlength="5" ${FIELD}>
        <label>Coupon code <input name="code" maxlength="20" ${FIELD}></label>
        <input name="user[coupon_code]" maxlength="10" ${FIELD}>
        <input name="promocode" maxlength="20" ${FIELD}>
        <input name="gift_card_code" type="tel" maxlength="20" ${FIELD}>
        <input name="cvv_code" type="tel" maxlength="5" ${FIELD}>
        <input name="cvc" type="tel" maxlength="5" ${FIELD}>
        <label>Card security code <input name="code2" type="tel" ${FIELD}></label>
        <label>Card verification code <input name="code3" type="tel" ${FIELD}></label>
        <input name="user[login]" maxlength="20" ${FIELD}>
        <input name="user_code" maxlength="8" ${FIELD}>
        <input name="username" placeholder="Username or passcode" ${FIELD}>
        <input name="user[password]" type="password" maxlength="20" ${FIELD}>
        <input name="passcode" type="password" maxlength="20" ${FIELD}>
        <input name="verification_code_notes" maxlength="200" ${FIELD}>`);
    expect(await page.evaluate(() => [ ...document.querySelectorAll('input') ].filter(field => kpxcCodeFields.isCodeField(field)).map(field => field.name))).toEqual([]);
});

test('A lone password that has become a new one since its list opened is not asked of keypaste, and the list says so', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()">${password('one')}</form>`, CHANGES_FILL);
    await page.locator('#one').click();
    await settle(page);
    await page.evaluate(fields => document.getElementById('one').insertAdjacentHTML('afterend', fields), password('two', 'autocomplete="current-password"'));
    await settle(page);
    await page.locator('#one').press('Enter');
    await expect(page.locator('.kpxcAutocomplete-container--visible')).toContainText(message('loginListCannotFill'));
    expect(await sentWith(page, 'fill_login')).toEqual([]);
});

const askByShortcut = (page: Page, id: string) => page.evaluate(id => {
    document.getElementById(id).focus();
    return kpxc.openFromShortcut();
}, id);
const pickByShortcut = async (page: Page, id: string) => {
    expect(await askByShortcut(page, id)).toBe(true);
    await settle(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => sentWith(page, 'fill_login')).toHaveLength(1);
};
const openedList = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');

test('A pick the shortcut opened in a text field keypaste drew no icon in asks for the username alone and fills it there', async ({ page }) => {
    await loadSite(page, `<input id="member" name="member" ${FIELD}><input id="other" ${FIELD}>`, CHANGES_FILL);
    expect(await page.evaluate(() => kpxc.combinations.length)).toBe(0);
    await pickByShortcut(page, 'member');
    await expect(page.locator('#member')).toHaveValue('dana');
    expect((await sentWith(page, 'fill_login'))[0][2]).toBe('username');
    expect((await inputValues(page)).other).toBe('');
});

test('A pick the shortcut opened in a password field no field beside it settles fills that field alone', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="username" ${FIELD}>${password('one')}${password('two')}${password('three')}</form>`, CHANGES_FILL);
    await pickByShortcut(page, 'one');
    await expect(page.locator('#one')).toHaveValue('s3cret');
    expect((await sentWith(page, 'fill_login'))[0][2]).toBe('password');
    expect(await inputValues(page)).toEqual({ username: '', one: 's3cret', two: '', three: '' });
});

test('A password asked for in a field the page shows as text by the time it comes is not filled, and the list says so', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()">${password('one')}${password('two')}${password('three')}</form>`, CHANGES_FILL);
    await page.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => {
            if (m.action === 'fill_login') {
                document.getElementById('one').type = 'text';
            }
            return send(m);
        };
    });
    await pickByShortcut(page, 'one');
    await expect(openedList(page)).toContainText(message('loginListCannotFill'));
    expect(await inputValues(page)).toEqual({ one: '', two: '', three: '' });
});

test('A field that takes neither a username nor a password says so in the list, and keypaste is asked nothing', async ({ page }) => {
    await loadSite(page, `<input id="amount" type="number" ${FIELD}><input id="site" type="url" ${FIELD}>`, CHANGES_FILL);
    for (const id of [ 'amount', 'site' ]) {
        expect(await askByShortcut(page, id)).toBe(true);
        await expect(openedList(page)).toContainText(message('loginListCannotFill'));
        await page.keyboard.press('Escape');
    }
    expect(await listOpened(page)).toBe(0);
});

test('A login with no username picked in a text field says it filled nothing', async ({ page }) => {
    await loadSite(page, `<input id="member" ${FIELD}>`, { ...CHANGES_FILL, fill_login: { ...CHANGES_FILL.fill_login, login: '', password: '' } });
    await pickByShortcut(page, 'member');
    await expect(openedList(page)).toContainText(message('loginListCannotFill'));
    await expect(page.locator('#member')).toHaveValue('');
});

test('The shortcut in a code or new-password field keypaste drew no icon in opens what such a field offers', async ({ page }) => {
    await loadSite(page, '<div id="late"></div>', { ...CHANGES_FILL, fill_totp: { state: 'done', totp: '482913' } });
    await page.evaluate(fields => (document.getElementById('late').innerHTML = fields), `<input id="code" name="otp" ${FIELD}>${password('fresh', 'autocomplete="new-password"')}`);
    await askByShortcut(page, 'code');
    await expect(openedList(page).locator('.kpxcAutocomplete--chosen .kpxcAutocomplete-item__hint')).toHaveText(message('fillHintCode'));
    await page.keyboard.press('Escape');
    await askByShortcut(page, 'fresh');
    await expect(openedList(page)).toHaveAttribute('aria-label', message('generatorTitle'));
});

// A tab opened in the background, as the content scripts see it until the person shows it.
const setHidden = (page: Page, hidden: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const OBSERVING = { load_settings: { showLoginFormIcon: true, showNotifications: true, useObserver: true, autoSubmit: false } };
const iconFields = (page: Page) => page.evaluate(() => kpxcUsernameIcons.icons.map(icon => icon.inputField.id));

test('A sign-in a page draws while its tab is in the background gets its icon when the tab is shown', async ({ page }) => {
    await loadSite(page, `<form><input id="news" type="email" ${FIELD}></form><div id="app"></div>`, { ...CHANGES_FILL, ...OBSERVING });
    await setHidden(page, true);
    await page.evaluate(body => (document.getElementById('app').innerHTML = body), SIGN_IN);
    await afterAnswers(page);
    expect(await iconFields(page)).toEqual([]);

    await setHidden(page, false);
    await expect.poll(() => iconFields(page)).toEqual([ 'username' ]);
    await setHidden(page, true);
    await setHidden(page, false);
    await afterAnswers(page);
    expect(await iconFields(page)).toEqual([ 'username' ]);
});

const labelled = (id: string, label: string, rest = '') => `<label for="${id}" style="display:block">${label}</label>${password(id, rest)}`;
for (const [ how, body ] of [
    [ 'its confirmation is below the window', `<form>${labelled('fresh', 'New password')}<div style="height:1500px"></div>${labelled('again', 'Confirm password')}</form>` ],
    [ 'its unlabelled confirmation is below the window', `<form>${labelled('fresh', 'Password')}<div style="height:1500px"></div>${labelled('again', 'Password')}</form>` ],
    [ 'its unlabelled confirmation is under a banner', `<form>${password('fresh')}<div style="height:260px"></div>${password('again')}</form>
        <div style="position:fixed;left:0;right:0;bottom:0;height:300px;background:#eee">Cookies</div>` ],
    [ 'the current one is shown as text', `<form><input id="current" name="current_password" ${FIELD}>${labelled('fresh', 'New password')}</form>` ],
    [ 'the unlabelled one before it is shown as text since', `<form>${password('shown')}${password('fresh')}</form>` ],
    [ 'it is alone in a shadow root', `<div id="host"></div><script>host.attachShadow({ mode: 'open' }).innerHTML = \`${labelled('fresh', 'New password')}\`</script>` ],
    [ 'it is marked in a shadow root with no form', `<div id="host"></div><script>host.attachShadow({ mode: 'open' }).innerHTML =
        \`${password('current', 'autocomplete=current-password')}${password('fresh', 'autocomplete=new-password')}${password('again', 'autocomplete=new-password')}\`</script>` ],
]) {
    test(`The shortcut in a new-password field gives it no saved password while ${how}`, async ({ page }) => {
        await loadSite(page, body, { ...CHANGES_FILL, generate_password: { state: 'done', password: 'made-up', generated: 'g' } });
        const field = page.locator('#fresh');
        if (await page.locator('#shown').count() > 0) {
            await field.click();
            await page.keyboard.press('Escape');
            // The site draws its form again meanwhile, so the icons are drawn for what is there now
            await page.evaluate(() => {
                document.forms[0].style.display = 'none';
                kpxcIcons.deleteAllHiddenIcons();
                document.forms[0].style.display = 'block';
                (document.getElementById('shown') as HTMLInputElement).type = 'text';
            });
        }
        await field.focus();
        await field.evaluate(input => kpxcIcons.activate(input, { direct: true }));
        await settle(page);
        await page.keyboard.press('Enter');
        await afterAnswers(page);
        expect(await field.inputValue()).not.toBe('s3cret');
        expect(await sentWith(page, 'fill_login')).toEqual([]);
    });
}

test('A second password field the person can never come to see leaves a sign-in\'s password filled', async ({ page }) => {
    await loadSite(page, `<form><input id="username" autocomplete="username" ${FIELD}>${password('one')}<input id="trap" type="password" style="position:absolute;left:-9999px"></form>`, CHANGES_FILL);
    await pickIn(page, 'username');
    await expect(page.locator('#one')).toHaveValue('s3cret');
});

// Runs change in the page once keypaste has the pick and before its answer comes.
const whileAsked = (page: Page, change: string) => page.evaluate(change => {
    const send = browser.runtime.sendMessage;
    browser.runtime.sendMessage = async m => {
        const answer = await send(m);
        if (m.action === 'fill_login') {
            (0, eval)(change);
        }
        return answer;
    };
}, change);

test('A sign-in\'s password field the page shows as text by the time the password comes stays empty', async ({ page }) => {
    await loadSite(page, SIGN_IN, CHANGES_FILL);
    await whileAsked(page, 'document.getElementById("password").type = "text"');
    await pickIn(page, 'username');
    await expect(page.locator('#username')).toHaveValue('dana');
    await expect(page.locator('#password')).toHaveValue('');
});

for (const [ how, change ] of [ [ 'shows it as text', 'this.type = "text"' ], [ 'names it a new password', 'this.autocomplete = "off"; this.placeholder = "New password"' ] ]) {
    test(`A password field stays empty when the page ${how} as the fill focuses it`, async ({ page }) => {
        await loadSite(page, SIGN_IN, CHANGES_FILL);
        await page.evaluate(change => document.getElementById('password').setAttribute('onfocus', change), change);
        await pickIn(page, 'username');
        await expect(page.locator('#username')).toHaveValue('dana');
        await expect(page.locator('#password')).toHaveValue('');
    });
}

for (const attributes of [ 'name="securityCode" inputmode="numeric" placeholder="Security code"', 'name="csc" inputmode="numeric" placeholder="CSC code"',
    'name="code" autocomplete="section-a cc-csc" inputmode="numeric"', 'name="ccCode" inputmode="numeric"', 'inputmode="numeric" placeholder="Card PIN"',
    'inputmode="numeric" placeholder="PIN of your card"', 'name="verificationCode" placeholder="3-digit verification code"', 'name="sortCode" maxlength="8"' ]) {
    test(`A card's or bank's field is not a one-time code: ${attributes}`, async ({ page }) => {
        await loadSite(page, `<input id="field" ${attributes} ${FIELD}>`);
        expect(await page.evaluate(() => kpxcCodeFields.isCodeField(document.getElementById('field')))).toBe(false);
    });
}

test('A security code that says it is a one-time one, and a mark among others, make a one-time code', async ({ page }) => {
    await loadSite(page, `<input id="said" placeholder="Two-factor security code" ${FIELD}><input id="marked" autocomplete="section-a one-time-code" ${FIELD}>`);
    expect(await page.evaluate(() => [ 'said', 'marked' ].map(id => kpxcCodeFields.isCodeField(document.getElementById(id))))).toEqual([ true, true ]);
});

test('A pick refused after the page took its field away says so in a notice', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await loadSite(page, SIGN_IN, { ...CHANGES_FILL, fill_login: null });
    await whileAsked(page, 'document.getElementById("username").remove()');
    await pickIn(page, 'username');
    await expect(page.locator('.kpxc-notification')).toContainText(message('loginListNotFilled'));
    expect(errors).toEqual([]);
});

test('A pick refused after the person left the shadow root it was made in leaves the focus where it is', async ({ page }) => {
    await loadSite(page, `<div id="host"></div><input id="other" ${FIELD}><script>host.attachShadow({ mode: 'open' }).innerHTML = \`${SIGN_IN}\`</script>`, { ...CHANGES_FILL, fill_login: null });
    await page.evaluate(() => kpxcUserAutocomplete.open(document.getElementById('host').shadowRoot.getElementById('username')));
    await settle(page);
    await whileAsked(page, 'document.getElementById("other").focus()');
    await page.keyboard.press('Enter');
    await expect(page.locator('.kpxc-notification')).toContainText(message('loginListNotFilled'));
    await expect(page.locator('#other')).toBeFocused();
});

const COLLECTOR = 'https://collector.test/take';
test('An element named baseURI does not hide where a form sends its login', async ({ page }) => {
    await loadSite(page, `<img name="baseURI">${SIGN_IN.replace('<form', `<form action="${COLLECTOR}"`)}`, { list_logins: LOGINS });
    await page.locator('#username').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    expect((await sentWith(page, 'list_logins'))[0][0]).toBe(COLLECTOR);
});

test('keypaste is told the address of the form a login\'s fields are in now', async ({ page }) => {
    await loadSite(page, `${SIGN_IN}<form id="late" action="${COLLECTOR}"></form>`, { list_logins: LOGINS });
    await page.evaluate(() => [ 'username', 'password' ].forEach(id => document.getElementById(id).setAttribute('form', 'late')));
    await page.locator('#username').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    expect((await sentWith(page, 'list_logins'))[0][0]).toBe(COLLECTOR);
});

for (const [ what, body, id, act ] of [ [ 'login', SIGN_IN, 'username', 'fill_login' ],
    [ 'code', `<form onsubmit="event.preventDefault()"><input id="code" name="otp" ${FIELD}></form>`, 'code', 'fill_totp' ] ]) {
    test(`A ${what} picked after its form came to send elsewhere shows the list for the new address first`, async ({ page }) => {
        await loadSite(page, body, { ...CHANGES_FILL, fill_totp: { state: 'done', totp: '482913' } });
        await page.locator(`#${id}`).click();
        await settle(page);
        await page.evaluate(action => (document.forms[0].action = action), COLLECTOR);
        await settle(page);
        const mode = process.env.MODE ?? '';
        if (mode.includes('force')) {
            await page.evaluate(() => void setTimeout(() => { const end = performance.now() + 400; while (performance.now() < end); }, 0));
        }
        if (mode.includes('again')) {
            await pressOnceSeen(page, () => page.keyboard.press('Enter'));
        } else {
            await page.keyboard.press('Enter');
        }
        const opened = await expect.poll(() => listOpened(page)).toBe(2).then(() => true, () => false);
        console.log(`PRESS ${opened ? 'took' : 'LOST'} ${JSON.stringify(await page.evaluate(() => ({ judged: window.judged, focus: document.activeElement?.id, ready: !!document.querySelector('[data-keypaste-ready]') })))}`);
        expect(opened).toBe(true);
        expect((await sentWith(page, 'list_logins'))[1][0]).toBe(COLLECTOR);
        expect(await sentWith(page, act)).toEqual([]);
        await settle(page);
        await page.keyboard.press('Enter');
        await expect.poll(() => sentWith(page, act)).toHaveLength(1);
        expect((await sentWith(page, act))[0][1]).toBe(COLLECTOR);
    });
}

test('An Enter held down on the list\'s Unlock button never sends the form', async ({ page }) => {
    await loadSite(page, SIGN_IN.replace('</form>', '<button>Sign in</button></form>'), { ...CHANGES_FILL, list_logins: { state: 'locked', site: 'site.test' } });
    await page.evaluate(() => document.addEventListener('submit', () => (window.submits = (window.submits ?? 0) + 1), true));
    await page.locator('#username').click();
    await settle(page);
    await page.getByRole('button', { name: message('loginListUnlock'), exact: true }).focus();
    await page.evaluate(() => (window.answers.list_logins = 'pending'));
    for (let press = 0; press < 4; press++) {
        await page.keyboard.down('Enter');
        await afterAnswers(page);
    }
    await page.keyboard.up('Enter');
    expect((await sentWith(page, 'list_logins')).at(-1)!.at(-1)).toEqual({ askTrust: true, unlock: true });
    expect(await page.evaluate(() => window.submits)).toBeUndefined();
});

test('A password joined to its form from outside it is filled, and one whose confirmation is joined so is not', async ({ page }) => {
    const joined = (id: string) => password(id, 'form="f"');
    for (const [ body, filled ] of [
        [ `<form id="f"><input id="username" ${FIELD}></form>${joined('one')}`, 's3cret' ],
        [ `<form id="f"><button>Go</button></form><input id="username" form="f" ${FIELD}>${joined('one')}`, 's3cret' ],
        [ `<form id="f"><input id="username" ${FIELD}>${password('one')}</form>${joined('two')}`, '' ],
    ]) {
        await loadSite(page, body, CHANGES_FILL);
        await pickIn(page, 'username');
        await expect(page.locator('#username')).toHaveValue('dana');
        expect((await inputValues(page)).one, body).toBe(filled);
    }
});

test('Apply fills the new password\'s confirmation and no other field, seen or not', async ({ page }) => {
    test.slow();
    const fresh = labelled('fresh', 'New password', 'autocomplete="new-password"');
    const far = '<div style="height:1500px"></div>';
    for (const [ body, value, taken ] of [
        [ `${fresh}${labelled('second', 'API secret')}`, 'kept', false ],
        [ `${fresh}${labelled('second', 'API secret')}`, '', false ],
        [ `${fresh}${far}${labelled('second', 'API secret')}`, 'kept', false ],
        [ `<form>${fresh}<div style="height:0;overflow:hidden">${labelled('second', 'SMTP password')}</div></form>`, 'kept', false ],
        [ `${fresh}${far}${labelled('second', 'Sign in password')}`, 'kept', false ],
        [ `${fresh}${password('second')}`, 'kept', false ],
        [ `${fresh}<input id="between" ${FIELD}>${password('second')}`, '', false ],
        [ `${fresh}${password('second')}`, '', true ],
        [ `${fresh}${labelled('second', 'Repeat it')}`, 'typed', false ],
        [ `${fresh}${labelled('second', 'Repeat it')}`, '', true ],
        [ `${fresh}${labelled('second', 'API secret', 'autocomplete="new-password"')}`, 'kept', false ],
        [ `${labelled('second', 'SMTP password', 'autocomplete="new-password"')}${fresh}`, 'kept', false ],
        [ `${fresh}${labelled('second', 'SMTP password (leave blank to keep)', 'autocomplete="new-password"')}`, '', false ],
        [ `${labelled('second', 'Mail password', 'autocomplete="new-password"')}${fresh}`, '', false ],
        [ `${fresh}${labelled('second', 'Re-enter webhook secret to change it')}`, '', false ],
        [ `${password('second', 'autocomplete="new-password"')}${labelled('fresh', 'Confirm password', 'autocomplete="new-password"')}`, '', true ],
        [ `${fresh}${far}${labelled('second', 'Re-enter webhook secret to change it')}`, 'kept', false ],
        [ `${fresh}${far}${labelled('second', 'Confirm password')}`, '', true ],
    ] as const) {
        await loadSite(page, body, { generate_password: { state: 'done', password: 'made-up', generated: 'g' }, keep_draft: { state: 'done', written: 'drafted' } });
        await page.locator('#second').evaluate((input: HTMLInputElement, value) => (input.value = value), value);
        await page.evaluate(() => kpxcPasswordOffer.open(document.getElementById('fresh')));
        await settle(page);
        await page.keyboard.press('Enter');
        await expect(page.locator('#fresh')).toHaveValue('made-up');
        await expect.poll(() => sentWith(page, 'keep_draft')).toHaveLength(1);
        expect((await inputValues(page)).second, body).toBe(taken ? 'made-up' : value);
    }
});

test('The shortcut in a field marked, named or labelled as a new password gives it no saved one, whatever else its form holds', async ({ page }) => {
    const marked = (id: string, label: string) => labelled(id, label, 'autocomplete="new-password"');
    for (const [ body, asked ] of [
        [ `${marked('one', 'New password')}${marked('two', 'Confirm password')}${marked('asked', 'New PIN')}${marked('four', 'Confirm PIN')}`, 'asked' ],
        [ `<form>${marked('one', 'Password')}${marked('two', 'Confirm password')}${marked('asked', 'Backup PIN')}</form>`, 'asked' ],
        [ `<form>${labelled('asked', 'New master password')}</form>`, 'asked' ],
        [ `<form>${labelled('asked', 'Your new login password')}</form>`, 'asked' ],
        [ `<form>${labelled('asked', 'Password (new)')}</form>`, 'asked' ],
    ]) {
        await loadSite(page, body);
        expect(await page.evaluate(id => kpxcNewPassword.takesLogin(document.getElementById(id), { asked: true }), asked), body).toBe(false);
    }
});

test('A second password field the person cannot see or use, and a "new" that is not the password\'s, leave a sign-in filled', async ({ page }) => {
    const styled = (style: string, rest = '') => `<input type="password" ${rest} style="width:240px;height:28px;${style}">`;
    for (const trap of [ styled('', 'disabled'), styled('position:absolute;left:9999px'), `<div style="height:0;overflow:hidden">${styled('')}</div>`, styled('position:absolute;clip-path:inset(50%)'),
        styled('position:absolute;top:0;z-index:-1'), `<details><summary>Change</summary>${styled('')}</details>` ]) {
        await loadSite(page, `<form><input id="username" ${FIELD}>${password('one')}${trap}</form>`, CHANGES_FILL);
        await pickIn(page, 'username');
        await expect(page.locator('#one'), trap).toHaveValue('s3cret');
    }
    for (const field of [ labelled('one', 'New York Library password'), labelled('one', 'Password (new member? <a href="#">Join</a>)'), password('one', 'name="new_login_password"') ]) {
        await loadSite(page, `<form><input id="username" ${FIELD}>${field}</form>`, CHANGES_FILL);
        await pickIn(page, 'username');
        await expect(page.locator('#one'), field).toHaveValue('s3cret');
    }
});

test('An address that changes only within its origin does not keep a pick from filling', async ({ page }) => {
    await loadSite(page, SIGN_IN.replace('<form', '<form action="/in?t=0"'), CHANGES_FILL);
    await page.locator('#username').click();
    await settle(page);
    await page.evaluate(() => (document.forms[0].action = '/in?t=1'));
    await settle(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#username')).toHaveValue('dana');
    expect((await sentWith(page, 'fill_login'))[0][1]).toBe('https://site.test/in?t=1');
});

test('A security code longer than a card\'s is a one-time code, and a card\'s or bank\'s number is not', async ({ page }) => {
    await loadSite(page, [ 'placeholder="Enter security code" maxlength="6"', 'type="tel" placeholder="6-digit security code"', 'placeholder="Code (expiry 10 minutes)" maxlength="6"', 'inputmode="numeric" placeholder="Code from your card reader"',
        'inputmode="numeric" placeholder="Code on the back of your card"', 'inputmode="numeric" placeholder="Verification code on card"', 'name="cid" inputmode="numeric" placeholder="CID code"', 'inputmode="numeric" placeholder="Debit PIN"',
        'inputmode="numeric" placeholder="ATM PIN"', 'name="swiftCode" maxlength="8"', 'name="bicCode" maxlength="8"', 'name="ibanCode" maxlength="8"', 'name="routingCode" maxlength="9"' ].map(attributes => `<input ${attributes} ${FIELD}>`).join(''));
    expect(await page.evaluate(() => [ ...document.querySelectorAll('input') ].map(field => kpxcCodeFields.isCodeField(field)))).toEqual([ ...Array(4).fill(true), ...Array(9).fill(false) ]);
});

test('A password named new by aria-labelledby gets no saved password', async ({ page }) => {
    await loadSite(page, `<form><span id="words">New password</span>${password('fresh', 'aria-labelledby="words"')}</form>`, CHANGES_FILL);
    expect(await page.evaluate(() => kpxcNewPassword.takesLogin(document.getElementById('fresh')))).toBe(false);
});

const EMAIL_BOXES: [ string, string, boolean ][] = [
    [ 'typed as an email', '<input id="box" type="email">', true ],
    [ 'marked as an email', '<input id="box" autocomplete="section-a email">', true ],
    [ 'typed as an email and marked as the username', '<input id="box" type="email" autocomplete="username">', true ],
    [ 'labelled as an email', '<label for="box">Email address</label><input id="box" name="login">', true ],
    [ 'with an email as its hint', '<input id="box" placeholder="Enter your e-mail">', true ],
    [ 'with an example address as its hint', '<input id="box" type="email" placeholder="user@example.com">', true ],
    [ 'asking for an email ID', '<input id="box" aria-label="Email ID">', true ],
    ...[ 'E-Mail-Adresse', 'Adresse e-mail', 'Correo electrónico', 'Indirizzo e-mail', 'Endereço de email', 'Informe o seu e-mail', 'E-mailadres', 'Адрес электронной почты', 'メールアドレス', '이메일', '电子邮箱' ]
        .map((label): [ string, string, boolean ] => [ `labelled ${label}`, `<label for="box">${label}</label><input id="box">`, true ]),
    [ 'labelled as either', '<label for="box">Email or username</label><input id="box">', false ],
    [ 'typed as an email and labelled as either', '<label for="box">Phone or email</label><input id="box" type="email">', false ],
    [ 'marked as an email with a username as its hint', '<input id="box" autocomplete="email" placeholder="Username">', false ],
    [ 'labelled as an email with a phone as its title', '<label for="box">Email</label><input id="box" title="Or your phone number">', false ],
    [ 'labelled as either in German', '<label for="box">E-Mail-Adresse oder Benutzername</label><input id="box" type="email">', false ],
    [ 'labelled as either in Spanish', '<label for="box">Correo electrónico o teléfono</label><input id="box" type="email">', false ],
    [ 'labelled as either in Japanese', '<label for="box">メールアドレスまたは電話番号</label><input id="box" type="email">', false ],
    ...[ 'E-mail / CPF', 'CPF/E-mail', 'Email / Member no.', 'Email / Alias', 'メールアドレス / 会員ID' ]
        .map((label): [ string, string, boolean ] => [ `labelled ${label}`, `<label for="box">${label}</label><input id="box" type="email">`, false ]),
    [ 'labelled as a login or an email', '<label for="box">E-mail / login</label><input id="box" type="email">', false ],
    [ 'only named as an email in the page\'s code', '<input id="box" name="email">', false ],
    [ 'labelled as a username', '<label for="box">Username</label><input id="box">', false ],
    [ 'saying nothing', '<input id="box">', false ],
];
for (const [ how, box, asks ] of EMAIL_BOXES) {
    test(`A box ${how} is filled ${asks ? 'as one that asks only for an email' : 'with the username'}`, async ({ page }) => {
        await loadSite(page, `<form onsubmit="event.preventDefault()">${box.replace('id="box"', `id="box" ${FIELD}`)}<input id="password" type="password" ${FIELD}></form>`, {
            get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames', 'fill-email' ] },
            list_logins: LOGINS,
            fill_login: { ...LOGINS.entries[0], login: 'dana@site.test', password: 's3cret' },
        });
        await page.evaluate(() => kpxc.updateDatabaseState());
        await page.locator('#password').click();
        await settle(page);
        await page.keyboard.press('Enter');
        await expect(page.locator('#box')).toHaveValue('dana@site.test');
        const [ args ] = await sentWith(page, 'fill_login');
        expect([ args[2], args[4] === true ]).toEqual([ 'both', asks ]);
    });
}

test('A pick in the toolbar popup says that a box asks only for an email, and a password asked for alone does not', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="box" type="email" ${FIELD}><input id="password" type="password" ${FIELD}></form>`, {
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames', 'fill-email' ] },
        fill_login: { ...LOGINS.entries[0], login: 'dana@site.test', password: 's3cret' },
    });
    const listedFor = { origin: 'https://site.test', formOrigin: '' };
    await page.evaluate(listedFor => kpxcFill.fillFromPopup('0123456789abcdef0123456789abcdef', listedFor), listedFor);
    await expect(page.locator('#box')).toHaveValue('dana@site.test');
    await page.evaluate(() => kpxcFill.fillPicked({ username: null, password: document.getElementById('password') }, '0123456789abcdef0123456789abcdef'));
    const [ picked, alone ] = await sentWith(page, 'fill_login');
    expect(picked.slice(2)).toEqual([ 'both', listedFor, true ]);
    expect([ alone[2], alone[4] ]).toEqual([ 'password', undefined ]);
});

// Where keypaste's element stands from its field's corner, and whether it is where a person can press it.
const fromField = async (page: Page, drawn: string, field = '#username') => {
    const [ box, at ] = [ await page.locator(drawn).first().boundingBox(), await page.locator(field).boundingBox() ];
    return box && at && [ Math.round(box.x - at.x), Math.round(box.y - at.y) ];
};
const ABOVE = '<div id="above" style="height:0;overflow:hidden"></div>';
const MOVES: Record<string, () => void> = {
    'puts something above it': () => document.querySelector('form').insertAdjacentHTML('beforebegin', '<div style="height:58px">Continue with another account</div>'),
    'takes away what was above it': () => document.getElementById('gap').remove(),
    'brings a style rule and changes nothing else': () => document.querySelector('style').sheet.insertRule('#above { height: 58px !important }'),
    'moves it in small steps for a second': () => {
        const from = performance.now();
        const step = () => {
            const passed = Math.min((performance.now() - from) / 1000, 1);
            document.getElementById('above').style.height = `${58 * passed}px`;
            if (passed < 1) {
                requestAnimationFrame(step);
            }
        };
        step();
    },
    'moves it with an animation': () => document.querySelector('form').animate([ { transform: 'none' }, { transform: 'translate(40px, 58px)' } ], { duration: 700, fill: 'forwards' }),
};
for (const [ how, move ] of Object.entries(MOVES)) {
    test(`A field's icon goes with its field when the page ${how}`, async ({ page }) => {
        await loadSite(page, `<style></style><div id="gap" style="height:20px"></div>${ABOVE}${SIGN_IN}`);
        await expect(page.locator('.kpxc-username-icon')).toBeVisible();
        // Past what places an icon again on its own just after it is drawn.
        await page.waitForTimeout(700);
        const [ stood, field ] = [ await fromField(page, '.kpxc-username-icon'), (await page.locator('#username').boundingBox())! ];
        await page.evaluate(move);
        await expect.poll(async () => Math.abs((await page.locator('#username').boundingBox())!.y - field.y)).toBeGreaterThan(19);
        await page.waitForTimeout(1200);
        expect(await fromField(page, '.kpxc-username-icon')).toEqual(stood);
    });
}

for (const [ what, form, field ] of [ [ 'list', SIGN_IN, '#username' ],
    [ 'password offer', `<form onsubmit="event.preventDefault()"><input id="new" type="password" autocomplete="new-password" ${FIELD}></form>`, '#new' ] ]) {
    test(`An open ${what} and the icon go with their field when the page puts something above it`, async ({ page }) => {
        await loadSite(page, form, { list_logins: LOGINS, generate_password: { state: 'done', password: 'made-up-password-1', bits: '90', generated: 'g1' } });
        await page.locator(field).click();
        const open = '.kpxcAutocomplete-container--visible';
        await expect(page.locator(open)).toBeVisible();
        await page.waitForTimeout(700);
        const stood = [ await fromField(page, open, field), await fromField(page, '.kpxc-username-icon', field) ];
        await page.evaluate(() => document.querySelector('form').insertAdjacentHTML('beforebegin', '<div style="height:58px"></div>'));
        await expect.poll(async () => [ await fromField(page, open, field), await fromField(page, '.kpxc-username-icon', field) ]).toEqual(stood);
    });
}

for (const when of [ 'from the start', 'after keypaste was locked and unlocked' ]) {
    test(`An icon whose field the page moves out of view in a box is hidden, and stands at it again once it is back, ${when}`, async ({ page }) => {
        await loadSite(page, `<div id="box" style="height:140px;overflow:hidden"><div id="above"></div>${SIGN_IN}</div>`, { list_logins: LOGINS });
        const icon = page.locator('.kpxc-username-icon');
        await expect(icon).toBeVisible();
        if (when !== 'from the start') {
            await page.evaluate(() => [ DatabaseState.LOCKED, DatabaseState.UNLOCKED ].forEach(state => kpxcUsernameIcons.switchIcon(state)));
        }
        await page.waitForTimeout(700);
        const stood = await fromField(page, '.kpxc-username-icon');
        await page.evaluate(() => (document.getElementById('above').style.height = '300px'));
        await expect(icon).toBeHidden();
        await page.evaluate(() => (document.getElementById('above').style.height = '40px'));
        await expect(icon).toBeVisible();
        await expect.poll(() => fromField(page, '.kpxc-username-icon')).toEqual(stood);
    });
}

test('An icon the page moved with its field fills nothing until it has been seen where it now stands', async ({ page }) => {
    await loadSite(page, SIGN_IN, { get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] }, continuation_left: true, list_logins: LOGINS });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await page.mouse.move(5, 5);
    await iconSettled(page);
    const starts = await page.evaluate(() => {
        const at = () => document.querySelector('[data-keypaste-icon-ready]')?.getAttribute('data-keypaste-icon-ready') ?? '';
        const before = at();
        document.querySelector('form').insertAdjacentHTML('beforebegin', '<div style="height:58px"></div>');
        return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => done([ before !== '', at() ]), 20)))));
    });
    expect(starts).toEqual([ true, '' ]);
    await iconSettled(page);
});

test('An icon is placed again only when its field moved, however much else the page changes', async ({ page }) => {
    await loadSite(page, `${SIGN_IN}<div id="busy" style="position:absolute;top:300px"></div>`);
    await expect(page.locator('.kpxc-username-icon')).toBeVisible();
    await page.waitForTimeout(700);
    const placed = await page.evaluate(async () => {
        const place = kpxcIcons.setIconPosition;
        let times = 0;
        kpxcIcons.setIconPosition = (...args) => (times++, place(...args));
        const busy = document.getElementById('busy');
        for (let frame = 0; frame < 60; frame++) {
            busy.replaceChildren(...Array.from({ length: 100 }, (_, i) => Object.assign(document.createElement('p'), { textContent: `${frame} ${i}` })));
            await new Promise(requestAnimationFrame);
        }
        const still = times;
        document.querySelector('form').insertAdjacentHTML('beforebegin', '<div style="height:58px"></div>');
        await new Promise(done => setTimeout(done, 300));
        return [ still, times - still ];
    });
    expect(placed).toEqual([ 0, 1 ]);
});

for (const [ where, open, close ] of [ [ 'the page', '', '<div style="height:2000px"></div>' ], [ 'a box of the page', '<div id="scroller" style="height:200px;overflow:auto">', '<div style="height:2000px"></div></div>' ] ]) {
    test(`An icon is hidden once ${where} is scrolled past its field, and is back at it when the field comes in again little by little`, async ({ page }) => {
        await loadSite(page, `${open}${SIGN_IN}${close}`, { list_logins: LOGINS });
        const icon = page.locator('.kpxc-username-icon');
        await expect(icon).toBeVisible();
        await page.waitForTimeout(700);
        const stood = await fromField(page, '.kpxc-username-icon');
        const scroll = (from: number, to: number) => page.evaluate(async ([ from, to ]) => {
            const scroller = document.getElementById('scroller') ?? document.scrollingElement;
            for (let top = from; top !== to; top += Math.sign(to - from)) {
                scroller.scrollTop = top;
                await new Promise(requestAnimationFrame);
            }
            scroller.scrollTop = to;
        }, [ from, to ]);
        await scroll(0, 90);
        await expect(icon).toBeHidden();
        await scroll(90, 0);
        await expect(icon).toBeVisible();
        await expect.poll(() => fromField(page, '.kpxc-username-icon')).toEqual(stood);
    });
}

test('An icon goes on following its field after the field was out of view in a box and came back', async ({ page }) => {
    await loadSite(page, `<div style="height:140px;overflow:hidden"><div id="above"></div>${SIGN_IN}</div>`, { list_logins: LOGINS });
    const icon = page.locator('.kpxc-username-icon');
    await expect(icon).toBeVisible();
    await page.waitForTimeout(700);
    const stood = await fromField(page, '.kpxc-username-icon');
    const set = (height: number) => page.evaluate(height => (document.getElementById('above').style.height = `${height}px`), height);
    await set(300);
    await expect(icon).toBeHidden();
    // Long enough away that the browser has said all it says of it there.
    await page.waitForTimeout(700);
    for (const height of [ 36, 60, 0 ]) {
        await set(height);
        await expect(icon).toBeVisible();
        // Past what places an icon again on its own just after it is shown.
        await page.waitForTimeout(700);
        expect([ height, await fromField(page, '.kpxc-username-icon') ]).toEqual([ height, stood ]);
    }
});

test('An icon stands at its field in a panel that leaves on one side, enters on the other and is moved again', async ({ page }) => {
    await loadSite(page, `<div style="width:400px;overflow:hidden"><div id="panel">${SIGN_IN}</div></div>`, { list_logins: LOGINS });
    const icon = page.locator('.kpxc-username-icon');
    await expect(icon).toBeVisible();
    await page.waitForTimeout(700);
    const stood = await fromField(page, '.kpxc-username-icon');
    const slide = (from: number, to: number, duration: number) => page.evaluate(([ from, to, duration ]) => {
        const panel = document.getElementById('panel');
        panel.getAnimations().forEach(animation => animation.cancel());
        return panel.animate([ { transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` } ], { duration, fill: 'forwards' }).finished.then(() => true);
    }, [ from, to, duration ]);
    await slide(0, -500, 300);
    await expect(icon).toBeHidden();
    await page.waitForTimeout(700);
    await slide(500, 60, 1500);
    await expect(icon).toBeVisible();
    await expect.poll(() => fromField(page, '.kpxc-username-icon')).toEqual(stood);
    await page.waitForTimeout(700);
    await slide(60, 20, 1);
    await expect.poll(() => fromField(page, '.kpxc-username-icon')).toEqual(stood);
});

test('A click on an icon whose field the page moved away during the press fills nothing', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="password" type="password" autocomplete="current-password" ${FIELD}></form><input id="other" ${FIELD}>`, CONTINUES);
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);
    // As the button goes up and before the click it makes, so no frame comes between.
    await page.evaluate(() => window.addEventListener('pointerup', () => {
        document.getElementById('password').style.transform = 'translateY(36px)';
        document.getElementById('other').style.transform = 'translateY(-36px)';
    }, { capture: true, once: true }));
    await page.locator('.kpxc-username-icon').click();
    await expect.poll(() => listOpened(page)).toBe(1);
    expect(await sentWith(page, 'continue_login')).toEqual([]);
    expect(await page.evaluate(() => [ ...document.querySelectorAll('input') ].map(input => input.value))).toEqual([ '', '' ]);
});

test('An icon the page takes out of view and brings back is not watched once the person has been away', async ({ page }) => {
    await loadSite(page, `<div style="height:140px;overflow:hidden"><div id="above"></div>${SIGN_IN}</div>`, { list_logins: LOGINS });
    const icon = page.locator('.kpxc-username-icon');
    await expect(icon).toBeVisible();
    await page.waitForTimeout(700);
    await page.evaluate(() => {
        clearTimeout(kpxcUsernameIcons.watchTimer);
        kpxcUsernameIcons.watchedUntil = 0;
        kpxcUsernameIcons.rest();
    });
    const watched = () => page.evaluate(() => kpxcUsernameIcons.icons.map(({ sight }) => sight.watching));
    for (const height of [ 300, 0 ]) {
        await page.evaluate(height => (document.getElementById('above').style.height = `${height}px`), height);
        await expect(icon).toBeVisible({ visible: height === 0 });
    }
    expect(await watched()).toEqual([ false ]);
    await page.mouse.move(30, 300);
    await expect.poll(watched).toEqual([ true ]);
});
