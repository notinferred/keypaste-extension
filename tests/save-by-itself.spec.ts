import { test, expect, BrowserContext, Page } from '@playwright/test';
import { loadSite, message, pressWhole, sentWith, settle, showing } from './extension-stub';
import { F, Keypaste, signIn, Site, start } from './save-offers-harness';

const HOME = 'https://site.test';
const SIGN_OUT = '<a href="/out">Sign out</a>';
const WELCOME = `<h1>Your orders</h1><p>Nothing here yet.</p>${SIGN_OUT}`;
const DONE: Site = { body: WELCOME };
const FORM = signIn();
const staying = (html: string) => html.replace('<form', '<form onsubmit="event.preventDefault()"');
// A sign-in whose script answers in place after a moment, as shows does.
const inPlace = (shows: string, ms = 300) => `<main id="main">${staying(FORM)}</main><script>document.getElementById('go').addEventListener('click', () => setTimeout(() => {
    ${shows} }, ${ms}))</script>`;
const replaceMain = (html: string) => `document.getElementById('main').innerHTML = ${JSON.stringify(html)};`;

type Run = Awaited<ReturnType<typeof start>>;
const send = async (r: Run) => {
    await r.typeIn();
    await r.tab.locator('#go').click();
};
const begin = async (context: BrowserContext, body: string, pages: Record<string, Site> = {}, keypaste: Keypaste = {}) => {
    const r = await start(context, { [`${HOME}/`]: { body }, [`${HOME}/welcome`]: DONE, ...pages }, { features: [ 'saves' ], ...keypaste });
    await r.open(`${HOME}/`);
    return r;
};
const run = async (...args: Parameters<typeof begin>) => {
    const r = await begin(...args);
    await send(r);
    return r;
};
const bar = (r: { tab: Page }) => r.tab.locator('.kpxc-bar--visible');
// The bar's own drawing of a username or a vault, which no text of it holds.
const names = (r: { tab: Page }, text: string) => expect(bar(r).getByRole('img', { name: text, exact: true })).toBeVisible();
const says = (r: { tab: Page }, key: string) => expect(bar(r)).toContainText(message(key), { timeout: 15000 });
const written = (r: Run) => r.bg.evaluate(() => window.written.map(([ , url, , fields ]) => `${fields.answer} ${fields.login}|${fields.password} on ${url}`));
const SAVED = [ `automatic dana|made-up-1 on ${HOME}/` ];

test('A login keypaste does not have is saved by itself once the site shows the person signed in, and the notice names it', async ({ context }) => {
    const r = await begin(context, FORM);
    await r.bg.evaluate(() => {
        const write = keepass.writeLogin;
        keepass.writeLogin = async (...args) => ({ ...await write(...args), vault: 'Personal' });
    });
    await send(r);
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
    await names(r, 'dana');
    await names(r, message('barInVault', [ 'site.test', 'Personal' ]));
    expect(await bar(r).locator('button').allTextContents()).toEqual([ message('barEdit'), message('barUndo'), message('notificationDismiss') ]);
    expect(r.received.join()).not.toContain('made-up-1');
    expect(await r.held()).toBe(false);
});

test('A site that swaps its form for the signed-in page in place is a clear sign too', async ({ context }) => {
    const r = await run(context, inPlace(replaceMain(WELCOME)));
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
});

test('A sign-in on a site of keypaste\'s never-save list is neither saved nor asked about, and is asked about when keypaste cannot read the list', async ({ context }) => {
    for (const [ answer, asks ] of [ [ { state: 'done', written: 'none', uuid: '', vault: '' }, false ], [ { state: 'refused' }, true ] ] as const) {
        const r = await begin(context, FORM);
        await r.bg.evaluate(answer => { keepass.writeLogin = async (_tab, args) => (window.written.push(args), answer); }, answer);
        await send(r);
        await expect.poll(() => written(r), { timeout: 15000 }).toEqual(SAVED);
        if (asks) {
            await says(r, 'barSaveTitle');
        } else {
            await expect.poll(() => r.held()).toBe(false);
            await r.tab.waitForTimeout(500);
            await expect(bar(r)).toHaveCount(0);
        }
    }
});

// What each site shows for a wrong password, by the page the form leads to.
const REJECTIONS = {
    'the form again': `<p>Wrong password</p>${FORM}`,
    'its first step again': `<form><label>Email <input type="email" name="email" ${F}></label><button>Next</button></form>`,
    'a refusal and nothing else': '<h1>Incorrect username or password</h1><a href="/">Go back</a>',
    'a refusal only its style tells, in any language': '<div class="login-error">Falsches Kennwort</div>',
    'a page with a link to sign in': '<h1>Site</h1><p>News for everyone</p><a href="/">Log in</a>',
    'a page that keeps its sign-in out of sight': `<h1>Site</h1><p>News for everyone</p><div style="display:none">${FORM}</div>`,
    'the form in a shadow root': '<h1>Site</h1><div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = "<form><input type=password></form>"</script>',
    'the form in a frame': `<h1>Site</h1><iframe srcdoc='<input type="password" ${F}>'></iframe>`,
};
for (const [ what, body ] of Object.entries(REJECTIONS)) {
    test(`A failed sign-in answered with ${what} is asked about, never saved by itself`, async ({ context }) => {
        const r = await run(context, FORM, { [`${HOME}/welcome`]: { body } });
        await says(r, 'barSaveTitle');
        // Nor once the person goes on to a page that shows none of it.
        await r.tab.goto(`${HOME}/home`).catch(() => {});
        await r.tab.waitForTimeout(500);
        expect(await written(r)).toEqual([]);
    });
}

const PLACES = {
    'leaves the form': '',
    'leaves the form and says why': 'document.getElementById("main").insertAdjacentHTML("beforeend", "<p role=alert>Wrong password</p>");',
    'puts the form back after a pause': `${replaceMain('<p>Signing you in…</p>')} setTimeout(() => { ${replaceMain(FORM)} }, 3000);`,
    'puts the form back after a pause that says nothing': `${replaceMain('')} setTimeout(() => { ${replaceMain(FORM)} }, 3000);`,
    'says only that it failed': replaceMain('<p>That did not work.</p>'),
};
for (const [ what, shows ] of Object.entries(PLACES)) {
    test(`A failed sign-in on a page that ${what} is asked about, never saved by itself`, async ({ context }) => {
        const r = await run(context, inPlace(shows));
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

test('A failed sign-in the person walks away from at once, by a link or a key, is never saved by itself', async ({ context }) => {
    const r = await begin(context, `${inPlace('')}<a id="home" href="/welcome">Home</a>`);
    for (const leave of [ () => r.tab.locator('#home').click(), async () => {
        await r.tab.evaluate(() => document.getElementById('home').focus());
        await r.tab.keyboard.press('Enter');
    } ]) {
        await send(r);
        await r.tab.waitForTimeout(400);
        await leave();
        await r.tab.waitForURL('**/welcome');
        await says(r, 'barSaveTitle');
        await r.tab.waitForTimeout(2500);
        expect(await written(r)).toEqual([]);
        await r.open(`${HOME}/`);
    }
});

test('A sign-in corrected and sent again saves only the last one', async ({ context }) => {
    const r = await run(context, inPlace(`if (document.getElementById('pass').value === 'made-up-2') { ${replaceMain(WELCOME)} }`));
    await says(r, 'barSaveTitle');
    await r.typeIn('dana', 'made-up-2');
    await r.tab.locator('#go').click();
    await says(r, 'barSaved');
    expect(await written(r)).toEqual([ `automatic dana|made-up-2 on ${HOME}/` ]);
});

test('A sign-in that asks for a one-time code waits quietly until the code is past', async ({ context }) => {
    const code = `<form action="/welcome"><p>Enter the code we sent you</p><input id="code" autocomplete="one-time-code" name="code" ${F}><button id="verify">Verify</button></form>`;
    const r = await run(context, signIn('/code'), { [`${HOME}/code`]: { body: code } });
    await r.tab.waitForTimeout(3500);
    await expect(bar(r)).toHaveCount(0);
    expect(await written(r)).toEqual([]);
    expect(await r.held()).toBe(true);
    await r.tab.locator('#code').fill('482913');
    await r.tab.locator('#verify').click();
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
});

const passing = (to: string, ms: number) => ({ body: `<p>Signing you in…</p><script>setTimeout(() => location.replace(${JSON.stringify(to)}), ${ms})</script>` });
test('A sign-in through pages that only pass it on is judged where it arrives, on other addresses of the site too', async ({ context }) => {
    const pages = { [`${HOME}/passing`]: passing('https://sso.site.test/', 2500), 'https://sso.site.test/': passing('https://www.site.test/', 100), 'https://www.site.test/': DONE };
    const r = await run(context, signIn('/passing'), pages);
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
    expect(r.tab.url()).toBe('https://www.site.test/');
});

test('A failed sign-in through a page that passes it back to the form is asked about', async ({ context }) => {
    const r = await run(context, signIn('/passing'), { [`${HOME}/passing`]: passing('/', 2500) });
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

test('A slow site shows no question on the page being left', async ({ context }) => {
    const r = await begin(context, FORM, { [`${HOME}/welcome`]: { ...DONE, delay: 5000 } });
    await r.typeIn();
    await r.tab.locator('#go').click({ noWaitAfter: true });
    await r.tab.waitForTimeout(4000);
    await expect(bar(r)).toHaveCount(0);
    await says(r, 'barSaved');
});

test('A page in a background tab is judged once the person sees it', async ({ context }) => {
    const r = await begin(context, FORM);
    await r.tab.addInitScript(() => {
        window.seen = false;
        Object.defineProperty(document, 'hidden', { get: () => !window.seen });
    });
    await send(r);
    await r.tab.waitForTimeout(4000);
    expect(await written(r)).toEqual([]);
    await r.tab.evaluate(() => (window.seen = true));
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
});

const asksWith: [ string, Keypaste, string, ((r: Run) => Promise<unknown>)? ][] = [
    [ 'the setting is off', {}, 'barSaveTitle', r => r.bg.evaluate(() => page.setSavesByItself({}, [ false ])) ],
    [ 'keypaste does not know of it', { features: [] }, 'barSaveTitle' ],
    [ 'keypaste refuses it', {}, 'barSaveTitle', r => r.bg.evaluate(() => {
        const write = keepass.writeLogin;
        keepass.writeLogin = async (tab, args) => args[3].answer === 'automatic' ? { state: 'refused' } : write(tab, args);
    }) ],
];
for (const [ when, keypaste, asks, before ] of asksWith) {
    test(`A new login is asked about when ${when}, and Save saves it`, async ({ context }) => {
        const r = await begin(context, FORM, {}, keypaste);
        await before?.(r);
        await send(r);
        await says(r, asks);
        expect(await written(r)).toEqual([]);
        await r.answer(message('barSave'));
        await says(r, 'barSaved');
        expect(await written(r)).toEqual([ `save dana|made-up-1 on ${HOME}/` ]);
    });
}

test('A login with no username, or a sign-up for one keypaste has, is never saved by itself', async ({ context }) => {
    const r = await begin(context, FORM.replace('Sign in', 'Create account').replace('id="f"', 'id="signup"'), {}, { logins: [ 'dana' ] });
    await send(r);
    await says(r, 'barUpdateTitle');
    await r.answer(message('barNotNow'));
    await r.open(`${HOME}/`);
    await r.tab.locator('#pass').fill('made-up-1');
    await r.tab.locator('#go').click();
    await expect(bar(r)).toBeVisible();
    await r.tab.waitForTimeout(2500);
    expect(await written(r)).toEqual([]);
});

test('After Undo the notice says the login is removed, and Never save on this site keeps the site out', async ({ context }) => {
    const r = await run(context, FORM);
    await says(r, 'barSaved');
    await r.answer(message('barUndo'));
    await says(r, 'barRemoved');
    await r.answer(message('barNever'));
    await expect.poll(() => r.bg.evaluate(async () => (await neverSites.list()).sites.map(entry => entry.site))).toEqual([ 'site.test' ]);
    await r.open(`${HOME}/`);
    await send(r);
    await r.tab.waitForTimeout(3500);
    await expect(bar(r)).toHaveCount(0);
});

test('Edit opens the saved login in keypaste, for the page it was saved for', async ({ context }) => {
    const r = await run(context, FORM);
    await says(r, 'barSaved');
    await r.bg.evaluate(() => (keepass.ask = async (action, tab, data) => (window.asked = data, { message: {} })));
    await r.answer(message('barEdit'));
    await expect(bar(r)).toHaveCount(0);
    expect(await r.bg.evaluate(() => window.asked)).toEqual({ action: 'open-keypaste', what: 'login', url: `${HOME}/`, uuid: 'n1' });
});

test('The notice of a login saved by itself follows to the page the site goes on to, until it is dismissed', async ({ context }) => {
    const r = await run(context, FORM);
    await says(r, 'barSaved');
    await r.open(`${HOME}/welcome`);
    await says(r, 'barSaved');
    await r.answer(message('notificationDismiss'));
    await r.open(`${HOME}/welcome`);
    expect(await r.barAfter(1000)).toBeNull();
});

const SIGN_UP = `<form id="signup" action="/welcome"><input id="user" autocomplete="username" ${F}><input id="pass" type="password" autocomplete="new-password" ${F}><button id="go">Create account</button></form>`;

test('A sign-up while keypaste is locked waits for the unlock, and unlocking saves it', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'locked' });
    await says(r, 'barLocked');
    await names(r, 'dana');
    await r.bg.evaluate(() => (kpxcEvent.messageHandlers.unlock_keypaste = async () => {
        keepass.isDatabaseClosed = false;
        keepass.testAssociation = async () => true;
        page.forgetSiteAnswers();
        return 'unlocked';
    }));
    await r.answer(message('popupUnlock'));
    await says(r, 'barSaved');
    expect(await written(r)).toEqual([ `save dana|made-up-1 on ${HOME}/` ]);
});

test('Unlocking for a sign-up whose username keypaste turns out to have asks before it replaces anything', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'locked', logins: [ 'dana' ] });
    await says(r, 'barLocked');
    await r.bg.evaluate(() => (kpxcEvent.messageHandlers.unlock_keypaste = async () => {
        keepass.isDatabaseClosed = false;
        keepass.testAssociation = async () => true;
        page.forgetSiteAnswers();
    }));
    await r.answer(message('popupUnlock'));
    await says(r, 'barUpdateTitle');
    expect(await written(r)).toEqual([]);
});

// A keypaste that opens, and is unlocked, for the request the person's press sends.
const opens = (r: Run, features: string[] = []) => r.bg.evaluate(features => (page.unlockForTab = kpxcEvent.messageHandlers.unlock_keypaste = async () => {
    window.opened = (window.opened ?? 0) + 1;
    Object.assign(keepass, { features, isKeypasteRunning: true, isDatabaseClosed: false, testAssociation: async () => true });
    page.forgetSiteAnswers();
    return 'unlocked';
}), features);
const opened = (r: Run) => r.bg.evaluate(() => window.opened ?? 0);

test('A sign-up while keypaste is closed offers to open it, and saves the login once it is unlocked', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'not-running', logins: [ 'someone' ] });
    await says(r, 'barNotSavedYet');
    await says(r, 'barOpenToSave');
    expect(await bar(r).locator('button').allTextContents()).toEqual([ message('loginListOpenKeypaste'), message('barNotNow') ]);
    await opens(r);
    expect(await opened(r)).toBe(0);
    await r.answer(message('loginListOpenKeypaste'));
    await says(r, 'barSaved');
    expect(await opened(r)).toBe(1);
    expect(await written(r)).toEqual([ `save dana|made-up-1 on ${HOME}/` ]);
});

test('Opening keypaste for a sign-up whose username it has asks before it replaces anything', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'not-running', logins: [ 'dana' ] });
    await says(r, 'barOpenToSave');
    await opens(r);
    await r.answer(message('loginListOpenKeypaste'));
    await says(r, 'barUpdateTitle');
    expect(await written(r)).toEqual([]);
});

// The background tells the page to ask again a moment after a login was sent, when the bar may already be up.
const tellAgain = async (r: Run) => {
    const asked = r.received.length;
    await r.bg.evaluate(() => page.showOffer(7));
    await expect.poll(() => r.received.length).toBeGreaterThan(asked);
    await r.tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
for (const [ state, text, button ] of [ [ 'not-running', 'barOpenToSave', 'loginListOpenKeypaste' ], [ 'locked', 'barLocked', 'popupUnlock' ], [ 'disconnected', 'barNotRunning', 'loginListTryAgain' ] ] as const) {
    test(`A bar told again of the offer it shows, with keypaste ${state}, stays as it is and takes a press at once`, async ({ context }) => {
        const r = await run(context, SIGN_UP, {}, { state });
        await says(r, text);
        // Past the background's own word.
        await r.tab.waitForTimeout(1000);
        await settle(r.tab);
        const [ head, seen ] = [ await bar(r).locator('.kpxc-bar__head').elementHandle(), await showing(r.tab) ];
        await tellAgain(r);
        expect([ await head.evaluate(element => element.isConnected), await showing(r.tab) ]).toEqual([ true, seen ]);

        // What the press begins stays too, until it is answered.
        const pressed = { 'not-running': 'openingKeypaste', 'locked': 'unlockingInKeypaste', 'disconnected': 'unlockingInKeypaste' }[state];
        await r.bg.evaluate(() => (kpxcEvent.messageHandlers.unlock_keypaste = kpxcEvent.messageHandlers.reconnect = () => new Promise(() => {})));
        await r.answer(message(button));
        await says(r, pressed);
        await tellAgain(r);
        await expect(bar(r)).toContainText(message(pressed));
    });
}

test('A bar told again shows what has changed: keypaste unlocked meanwhile, or another login sent', async ({ context }) => {
    const r = await run(context, `${SIGN_UP}<script>document.getElementById('signup').onsubmit = e => e.preventDefault();</script>`, {}, { state: 'locked' });
    await says(r, 'barLocked');
    await names(r, 'dana');
    // A second sending within a second and a half is taken for the first.
    await r.tab.waitForTimeout(1500);
    await r.typeIn('robin', 'made-up-2');
    await r.tab.locator('#go').click();
    await names(r, 'robin');
    await says(r, 'barLocked');
    await r.bg.evaluate(() => {
        Object.assign(keepass, { isDatabaseClosed: false, testAssociation: async () => true });
        page.forgetSiteAnswers();
    });
    await tellAgain(r);
    await says(r, 'barSaveTitle');
    await names(r, 'robin');
});

test('A keypaste the question to save could not open is left to the person, with Try again', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'not-running' });
    await says(r, 'barOpenToSave');
    await r.bg.evaluate(() => (kpxcEvent.messageHandlers.unlock_keypaste = async () => 'locked'));
    await r.answer(message('loginListOpenKeypaste'));
    await says(r, 'barNotRunning');
    expect(await bar(r).locator('button').allTextContents()).toEqual([ message('loginListTryAgain'), message('barNotNow') ]);
    expect(await r.held()).toBe(true);
    expect(await written(r)).toEqual([]);
});

test('A sign-in offered before keypaste closed is asked about once it opens with that username', async ({ context }) => {
    const r = await run(context, FORM, { [`${HOME}/welcome`]: { body: '<h1>Orders</h1>' } });
    await says(r, 'barSaveTitle');
    await r.bg.evaluate(() => {
        Object.assign(keepass, { isKeypasteRunning: false, isDatabaseClosed: true, testAssociation: async () => false });
        keepass.ask = async () => ({ message: { site: 'site.test', entries: [ { login: 'dana', name: 'Site', uuid: 'u0', password: '' } ] } });
        page.forgetSiteAnswers();
    });
    await r.open(`${HOME}/welcome`);
    await says(r, 'barOpenToSave');
    await opens(r, [ 'saves' ]);
    await r.answer(message('loginListOpenKeypaste'));
    await says(r, 'barUpdateTitle');
    expect(await written(r)).toEqual([]);
});

for (const [ logins, then ] of [ [ [], 'saves it' ], [ [ 'dana' ], 'asks first, as keypaste has its username' ] ] as const) {
    test(`Save in the toolbar's popup for a login offered while keypaste was closed opens it and ${then}`, async ({ context }) => {
        const r = await run(context, SIGN_UP, {}, { state: 'not-running', logins: [ ...logins ] });
        await says(r, 'barOpenToSave');
        await opens(r);
        const { state, waiting } = await r.bg.evaluate(async () => {
            const popup = { url: browser.runtime.getURL('popups/popup.html') };
            browser.tabs.get = async (id) => ({ id, url: 'https://site.test/welcome' });
            const { waiting } = await page.popupSaves({}, [ 7 ], popup);
            const { state } = await page.answerFromPopup({}, [ 7, waiting.id, 'save' ], popup);
            return { state, waiting: (await page.popupSaves({}, [ 7 ], popup)).waiting?.offer };
        });
        expect([ state, waiting ]).toEqual(logins.length > 0 ? [ 'ask', 'update' ] : [ 'done', undefined ]);
        expect(await written(r)).toEqual(logins.length > 0 ? [] : [ `save dana|made-up-1 on ${HOME}/` ]);
        if (logins.length > 0) {
            await says(r, 'barUpdateTitle');
        } else {
            await expect(bar(r)).toHaveCount(0);
        }
    });
}

test('Not now on the page\'s bar drops the login while Save in the popup waits for the unlock', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'not-running' });
    await says(r, 'barOpenToSave');
    await opens(r);
    await r.bg.evaluate(async () => {
        const unlock = page.unlockForTab;
        page.unlockForTab = () => new Promise(resolve => (window.unlockNow = () => resolve(unlock())));
        const popup = { url: browser.runtime.getURL('popups/popup.html') };
        browser.tabs.get = async (id) => ({ id, url: 'https://site.test/welcome' });
        const { waiting } = await page.popupSaves({}, [ 7 ], popup);
        window.saving = page.answerFromPopup({}, [ 7, waiting.id, 'save' ], popup);
    });
    await r.answer(message('barNotNow'));
    await expect.poll(() => r.held()).toBe(false);
    await r.bg.evaluate(async () => (window.unlockNow(), await window.saving));
    expect(await written(r)).toEqual([]);
});

test('A sign-up while keypaste can\'t be reached is held, and Try again offers it once keypaste runs', async ({ context }) => {
    const r = await run(context, SIGN_UP, {}, { state: 'disconnected' });
    await says(r, 'barNotSavedYet');
    await says(r, 'barNotRunning');
    for (let i = 0; i < 4; i++) {
        await r.bg.evaluate(() => (kpxcEvent.messageHandlers.reconnect = async () => ({})));
        await r.answer(message('loginListTryAgain'));
        await says(r, 'barNotSavedYet');
    }
    await r.bg.evaluate(() => (kpxcEvent.messageHandlers.reconnect = async () => {
        Object.assign(keepass, { isKeypasteAvailable: true, isConnected: true, isDatabaseClosed: false, testAssociation: async () => true });
    }));
    await r.answer(message('loginListTryAgain'));
    await says(r, 'barSaveTitle');
    await r.answer(message('barSave'));
    await says(r, 'barSaved');
});

// Edit after a save, and Open keypaste beside a login that could not be saved: each answered only once answerNow runs.
const ASKS_TO_OPEN = {
    Edit: async (context: BrowserContext) => {
        const r = await run(context, FORM);
        await says(r, 'barSaved');
        return { r, button: 'barEdit', says: 'barNotOpened' };
    },
    'Open keypaste': async (context: BrowserContext) => {
        const r = await begin(context, FORM);
        await r.bg.evaluate(() => (keepass.writeLogin = async () => ({ state: 'refused' })));
        await send(r);
        await says(r, 'barSaveTitle');
        await r.answer(message('barSave'));
        await says(r, 'barNotTaken');
        return { r, button: 'loginListOpenKeypaste', says: 'barNotSaved' };
    },
};
for (const [ what, reach ] of Object.entries(ASKS_TO_OPEN)) {
    for (const then of [ 'was dismissed', 'shows another login' ]) {
        test(`A refusal that comes late to ${what} leaves alone a bar that ${then}`, async ({ context }) => {
            const { r, button } = await reach(context);
            await r.bg.evaluate(() => (keepass.openKeypaste = () => new Promise(resolve => (window.answerNow = () => resolve({ state: 'refused', reason: 'too late' })))));
            await r.answer(message(button));
            await r.bg.waitForFunction(() => Boolean(window.answerNow));
            if (then === 'was dismissed') {
                await r.answer(message('notificationDismiss'));
                await expect(bar(r)).toHaveCount(0);
            } else {
                await r.tab.evaluate(() => kpxcSaveBar.offerSave({ id: 'newer', until: Date.now() + 60000, state: 'unlocked', offer: 'save', kind: 'new', site: 'site.test', username: 'robin', count: 0 }));
            }
            await r.bg.evaluate(() => window.answerNow());
            await r.tab.waitForTimeout(500);
            if (then === 'was dismissed') {
                await expect(bar(r)).toHaveCount(0);
            } else {
                await says(r, 'barSaveTitle');
                await names(r, 'robin');
            }
        });
    }

    test(`${what} says that keypaste didn't answer when the extension's background has gone`, async ({ context }) => {
        const { r, button, says: title } = await reach(context);
        await r.tab.evaluate(() => {
            const send = browser.runtime.sendMessage;
            browser.runtime.sendMessage = m => m.action === 'open_keypaste' ? Promise.reject(new Error('gone')) : send(m);
        });
        await r.answer(message(button));
        await says(r, title);
        await says(r, 'loginListRefused');
    });
}

test('A sign-up with an email and a username saves both by itself', async ({ context }) => {
    const r = await begin(context, SIGN_UP.replace('<input id="user"', `<label>Email <input id="mail" type="email" autocomplete="email" ${F}></label><input id="user"`),
        { [`${HOME}/welcome`]: { body: `<p>Check your email</p>${WELCOME}` } }, { features: [ 'saves', 'email' ] });
    await r.tab.locator('#mail').fill('dana@site.test');
    await send(r);
    await says(r, 'barSaved');
    await names(r, 'dana');
    expect(await r.bg.evaluate(() => window.written.map(([ , , , { login, email, answer } ]) => [ answer, login, email ]))).toEqual([ [ 'automatic', 'dana', 'dana@site.test' ] ]);
    expect(r.received.join()).not.toContain('dana@site.test');
});

for (const [ what, user, pass, why ] of [ [ 'username', '{USERNAME}', 'made-up-1', 'barRefused' ], [ 'password', 'dana', '{ref:p@t:Bank}', 'barRefused' ],
    [ 'password with a character no vault stores', 'dana', 'made\uFFFEup', 'barNotStorable' ] ]) {
    for (const state of [ 'unlocked', 'locked' ] as const) {
        test(`A ${what} keypaste refuses to save is said not to be saved while keypaste is ${state}, and never sent`, async ({ context }) => {
            const r = await begin(context, SIGN_UP, {}, { state });
            await r.typeIn(user, pass);
            await r.tab.locator('#go').click();
            await says(r, 'barNotSaved');
            await says(r, why);
            expect(await bar(r).locator('button').allTextContents()).toEqual([ message('notificationDismiss') ]);
            expect(r.received.join()).not.toContain(pass);
            await r.answer(message('notificationDismiss'));
            await expect(bar(r)).toHaveCount(0);
            await expect.poll(() => r.held()).toBe(false);
            expect(await written(r)).toEqual([]);
        });
    }
}

test('A login keypaste could not write is kept, said so, and Try again saves it', async ({ context }) => {
    const r = await begin(context, FORM);
    await r.bg.evaluate(() => {
        window.write = keepass.writeLogin;
        keepass.writeLogin = async () => ({ state: 'refused' });
    });
    await send(r);
    await says(r, 'barSaveTitle');
    await r.answer(message('barSave'));
    await says(r, 'barNotTaken');
    expect(await r.held()).toBe(true);
    const reason = 'an unlock was cancelled a moment ago <img src=x>';
    await r.bg.evaluate(reason => (keepass.openKeypaste = async () => ({ state: 'refused', reason })), reason);
    await r.answer(message('loginListOpenKeypaste'));
    await expect(bar(r)).toContainText(message('keypasteSays', [ reason ]));
    await expect(bar(r).locator('img')).toHaveCount(0);
    expect(await r.held()).toBe(true);
    await r.bg.evaluate(() => (keepass.writeLogin = window.write));
    await r.answer(message('loginListTryAgain'));
    await says(r, 'barSaved');
    expect(await written(r)).toEqual([ `save dana|made-up-1 on ${HOME}/` ]);
});

// Has the background count a submitted login as sent this long ago.
const sentAgo = (r: Run, ms: number) => r.bg.evaluate(ms => {
    const remember = page.rememberSubmittedLogin;
    kpxcEvent.messageHandlers.remember_submitted_login = async (tab, args, sender) => {
        const held = await remember(tab, args, sender);
        page.submittedLogins.get(tab.id).at -= ms;
        return held;
    };
}, ms);

test('A question still open as the two minutes end says the login was not saved', async ({ context }) => {
    const r = await begin(context, inPlace(''));
    await sentAgo(r, 112000);
    await send(r);
    await says(r, 'barSaveTitle');
    await says(r, 'barExpired');
    expect(await bar(r).locator('button').allTextContents()).toEqual([ message('notificationDismiss') ]);
    expect(await written(r)).toEqual([]);
});

test('A code page still open near the end of the two minutes asks, so the login is not lost unsaid', async ({ context }) => {
    const r = await begin(context, signIn('/code'), { [`${HOME}/code`]: { body: `<input autocomplete="one-time-code" ${F}>` } });
    await sentAgo(r, 88000);
    await send(r);
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

// Applies keypaste's password in a sign-up as its popup does, whose sending keypaste then does not see.
const apply = (r: Run) => r.tab.evaluate(async () => {
    const field = document.getElementById('pass') as HTMLInputElement;
    await kpxcFill.setValueWithChange(field, 'made-up-generated');
    kpxcForm.chosenByPerson.add(field);
    kpxcForm.noteFilled(field);
    kpxcSaveBar.showDraft(true);
});
const UNSEEN = `<div id="main"><input id="user" autocomplete="username" ${F}><input id="pass" type="password" autocomplete="new-password" ${F}><span id="go">Join us</span></div>`;
for (const [ how, script ] of [ [ 'on a new page', 'location.href = "/welcome"' ], [ 'in place', replaceMain(WELCOME) ] ]) {
    test(`A password keypaste made whose form was not seen sent is asked about once the site moves on ${how}`, async ({ context }) => {
        const r = await begin(context, `${UNSEEN}<script>document.getElementById('go').addEventListener('click', () => { ${script} })</script>`);
        await apply(r);
        await r.tab.locator('#user').fill('dana');
        await r.tab.waitForTimeout(3500);
        await expect(bar(r)).toContainText(message('barDraftKept'));
        await r.tab.locator('#go').click();
        await says(r, 'barFinishedTitle');
        expect(await written(r)).toEqual([]);
        await r.answer(message('barSaveLogin'));
        await says(r, 'barSaved');
        expect(await written(r)).toEqual([ `save dana|made-up-generated on ${HOME}/` ]);
    });
}

test('Not yet leaves the made password to keypaste\'s draft and asks no more', async ({ context }) => {
    const r = await begin(context, UNSEEN);
    await apply(r);
    await expect.poll(() => r.held()).toBe(true);
    await r.open(`${HOME}/welcome`);
    await says(r, 'barFinishedTitle');
    await r.answer(message('barNotYet'));
    await r.open(`${HOME}/welcome`);
    expect(await r.barAfter(3000)).toBeNull();
    expect(await written(r)).toEqual([]);
});

const offerFrom = (r: Run, id: string) => r.tab.evaluate(id => kpxcSaveBar.offerFrom(document.getElementById(id)), id);
test('Save this login shows what will be saved, without the password, and saves what the person typed', async ({ context }) => {
    const r = await begin(context, UNSEEN);
    await r.typeIn('dana', 'made-up-1');
    await offerFrom(r, 'user');
    await says(r, 'barSaveTitle');
    await expect(bar(r)).toContainText(message('barPasswordLength', [ 'site.test', 9 ]));
    await names(r, 'dana');
    expect(await bar(r).textContent()).not.toContain('made-up-1');
    expect(await bar(r).locator('button').allTextContents()).toEqual([ message('barSave'), message('barNotNow') ]);
    expect(await written(r)).toEqual([]);
    await r.answer(message('barSave'));
    await says(r, 'barSaved');
    expect(await written(r)).toEqual([ `save dana|made-up-1 on ${HOME}/` ]);
});

test('Save this login says what is missing, and never takes a password the page put there', async ({ context }) => {
    const r = await begin(context, UNSEEN);
    await r.tab.locator('#user').fill('dana');
    await offerFrom(r, 'pass');
    await says(r, 'barNoPassword');
    await r.tab.evaluate(() => ((document.getElementById('pass') as HTMLInputElement).value = 'page-chosen-1'));
    await offerFrom(r, 'pass');
    await says(r, 'barPasswordNotTyped');
    expect(await r.held()).toBe(false);
});

test('A page that hides its form and claims success by its own events saves nothing the person did not send', async ({ page }) => {
    await loadSite(page, FORM, { take_save_offer: null });
    await page.locator('#user').fill('dana');
    await page.locator('#pass').fill('made-up-1');
    await page.evaluate(() => {
        document.getElementById('go').click();
        document.getElementById('f').dispatchEvent(new Event('submit'));
        document.body.innerHTML = '<h1>Welcome</h1>';
    });
    await page.waitForTimeout(500);
    expect(await sentWith(page, 'remember_submitted_login')).toEqual([]);
    expect(await sentWith(page, 'answer_save_offer')).toEqual([]);
});

const inShadow = (html: string, mode = 'open') => `<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(html)}</script>`;
const WELCOME_TO = '<h1>Welcome to Shop</h1><p>Offers today</p>';
// Pages that show no clear sign, or a sign beside something that still asks: neither says that the login was right.
const UNCLEAR = {
    'a locked account': '<h1>Your account has been locked</h1><p>Contact support to unlock it.</p>',
    'no account of that name': '<h1>No account for dana</h1><a href="/">Back</a>',
    'the username': '<h1>Home</h1><p>dana</p>',
    'a greeting to the username': '<h1>Hello, dana!</h1>',
    'a button that also says to leave': '<h1>Los datos no coinciden</h1><button>Salir</button>',
    'the username in a sentence': '<p>We couldn\'t find dana.</p><p>Check the spelling.</p>',
    'a refusal in another language': '<h1>Falsches Kennwort</h1><a href="/">Zurück</a>',
    'a refusal beside a way out': `<p>Incorrect password</p>${SIGN_OUT}`,
    'a refusal in another language beside a way out': `<p>Das Kennwort ist falsch.</p>${SIGN_OUT}`,
    'a refusal in a picture': `<img alt="Wrong password" width="200" height="40">${SIGN_OUT}`,
    'a refusal in a shadow root': `${SIGN_OUT}${inShadow('<p>Incorrect password</p>')}`,
    'a refusal in a frame of its own': `${SIGN_OUT}<iframe width="400" height="300" srcdoc="<p>Incorrect password</p>"></iframe>`,
    'a link to sign in, by its picture\'s name': `${SIGN_OUT}<a href="/" aria-label="Sign in"><svg width="24" height="24"></svg></a>`,
    'a link to sign in, by its address': `${SIGN_OUT}<a href="/login"><svg width="24" height="24"></svg></a>`,
    'a link that says more than sign in': `${SIGN_OUT}<a href="/">Log in / Register</a>`,
    'a link to sign in, in another language': `${SIGN_OUT}<a href="/">Iniciar sesión</a>`,
    'a button to sign in, in a shadow root': `${SIGN_OUT}${inShadow('<button>Sign in</button>')}`,
    'a form in a frame of another site': `${SIGN_OUT}<iframe width="400" height="300" src="https://other.test/form"></iframe>`,
    'a newsletter\'s words around its first step': `<h1>Daily News</h1><form><p>Not a subscriber yet?</p><label>Email <input type="email" name="email" ${F}></label><button>Continue</button></form>`,
    'a sign that is out of sight': `<h1>Home</h1><div style="display:none">${SIGN_OUT}</div><div style="opacity:0">${SIGN_OUT}</div>`,
    'the site\'s own welcome': WELCOME_TO,
    'an account link, as guests get too': '<header><a href="/account">My account</a></header><h1>Sorry, that did not work</h1>',
    'an account button by its label': '<button aria-label="Account"><svg width="24" height="24"></svg></button><h1>Shop</h1>',
    'the username and a check that it is them': '<h2>dana</h2><p>We need to check it is really you. Call our helpdesk.</p>',
    'a way out of someone else\'s account': `<header>sam ${SIGN_OUT}</header><h1>Shop</h1>`,
    'a way out beside another address': `<p>sam@site.test</p>${SIGN_OUT}`,
    'a way out off the screen': `<nav style="position:fixed;left:-400px;width:300px">${SIGN_OUT}</nav><h1>Shop</h1>`,
    'a way out in a closed menu': `<nav style="height:0;overflow:hidden">${SIGN_OUT}</nav><h1>Shop</h1>`,
    'a way out clipped to a pixel': `<div style="position:absolute;width:1px;height:1px;overflow:hidden">${SIGN_OUT}</div><h1>Shop</h1>`,
};
for (const [ what, body ] of Object.entries(UNCLEAR)) {
    test(`A page that shows ${what} gives no clear sign, so the login is asked about`, async ({ context }) => {
        const r = await run(context, FORM, { [`${HOME}/welcome`]: { body }, 'https://other.test/form': { body: FORM } });
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

const SIGNS = {
    'a way to sign out in another language': '<h1>Übersicht</h1><button>Abmelden</button>',
    'a way to sign out by its address': '<h1>Home</h1><a href="/logout"><svg width="24" height="24"></svg></a>',
    'a way out by the address of a button that says to leave': '<h1>Inicio</h1><a href="/logout">Salir</a>',
    'a way to sign out in a shadow root': `<h1>Home</h1>${inShadow('<button>Log out</button>')}`,
    'a way out below the screen': `<h1>Home</h1><div style="height:3000px"></div>${SIGN_OUT}`,
    'a way out beside other links': `<nav><a href="/orders">Orders</a> ${SIGN_OUT}</nav><h1>Home</h1>`,
    'a way out and builds that failed': `<h1>Builds</h1><p>3 failed builds</p>${'<p>Nightly build of the main branch, finished in two minutes.</p>'.repeat(8)}${SIGN_OUT}`,
    'a way out and a newsletter': `<h1>Home</h1>${SIGN_OUT}<form><label>Newsletter email <input type="email" ${F}></label><button>Subscribe</button></form>`,
    'a way out and a password form out of sight': `<h1>Home</h1>${SIGN_OUT}<div style="display:none"><input type="password"></div>`,
};
for (const [ what, body ] of Object.entries(SIGNS)) {
    test(`A page that shows ${what} after a sign-in is a clear sign, so the login is saved by itself`, async ({ context }) => {
        const r = await run(context, FORM, { [`${HOME}/welcome`]: { body } });
        await says(r, 'barSaved');
        expect(await written(r)).toEqual(SAVED);
    });
}

test('What the page with the form already showed is no sign on the page after it', async ({ context }) => {
    const header = SIGN_OUT;
    const r = await run(context, header + FORM, { [`${HOME}/welcome`]: { body: `${header}<h1>Offers</h1>` } });
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

const CREATE = signIn('/welcome', '<button id="go">Create account</button>');
for (const words of [ 'Check your email', 'Please verify your email', 'Your account has been created' ]) {
    test(`"${words}" is a clear sign after a sign-up, and none after a sign-in`, async ({ context }) => {
        const pages = { [`${HOME}/welcome`]: { body: `<h1>${words}</h1><p>See you soon.</p>` }, [`${HOME}/in`]: { body: FORM } };
        const r = await begin(context, CREATE, pages);
        await send(r);
        await says(r, 'barSaved');
        expect(await written(r)).toEqual(SAVED);
        await r.bg.evaluate(() => page.lastWrites.clear());
        await r.open(`${HOME}/in`);
        await send(r);
        await says(r, 'barSaveTitle');
        expect((await written(r)).length).toBe(1);
    });
}

const NOT_TAKEN = {
    'a greeting': '<h1>Welcome back!</h1><p>We are open by invitation only for now.</p>',
    'a greeting to a site not open there': '<p>Hi, we are not in your country yet.</p>',
    'a check of the address': '<h1>Please check your email address</h1>',
    'a check of the address and password': '<h1>Check your email and password</h1>',
    'a check of the address\'s spelling': '<h1>Check your email</h1><p>It looks misspelt.</p>',
    'a check that the address is right': '<h1>Check your email is correct</h1>',
    'word that they already have an account': '<h1>Check your email</h1><p>It looks like you already have an account with us.</p>',
};
for (const [ what, body ] of Object.entries(NOT_TAKEN)) {
    test(`A sign-up answered with ${what} is asked about`, async ({ context }) => {
        const r = await run(context, CREATE, { [`${HOME}/welcome`]: { body } });
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

// What the site then shows is a sign, so only how the person left the code page can have keypaste ask.
const CODE_FORM = `<form action="/welcome"><input id="code" autocomplete="one-time-code" name="code" ${F}><button id="verify">Verify</button></form>`;
const LEFT_CODE = {
    'a link': (r: Run) => r.tab.locator('#home').click(),
    'the address bar': (r: Run) => r.tab.goto(`${HOME}/welcome`),
    'a link once a code was typed': async (r: Run) => {
        await r.tab.locator('#code').pressSequentially('48');
        await r.tab.locator('#home').click();
    },
};
for (const [ how, leave ] of Object.entries(LEFT_CODE)) {
    test(`A code page left by ${how} is asked about, whatever the site then shows`, async ({ context }) => {
        const r = await run(context, signIn('/code'), { [`${HOME}/code`]: { body: `${CODE_FORM}<a id="home" href="/welcome">Cancel</a>` } });
        await r.tab.waitForURL('**/code*');
        await r.tab.waitForTimeout(2500);
        await leave(r);
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

test('Going back to a page that shows a way to sign out is asked about', async ({ context }) => {
    const r = await begin(context, FORM, { [`${HOME}/code`]: { body: CODE_FORM } });
    await r.open(`${HOME}/welcome`);
    await r.open(`${HOME}/`);
    await r.tab.evaluate(() => (document.getElementById('f') as HTMLFormElement).action = '/code');
    await send(r);
    await r.tab.waitForURL('**/code*');
    await r.tab.waitForTimeout(1500);
    await r.tab.evaluate(() => history.go(-2));
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

const LEFT = {
    'closes the failed dialog with Escape': [ `<h1>Shop</h1><dialog id="d">${staying(FORM)}<p id="said"></p></dialog><script>d.showModal(); d.addEventListener('close', () => { d.remove(); document.body.insertAdjacentHTML('beforeend', '${SIGN_OUT}'); });
        document.getElementById('go').addEventListener('click', () => setTimeout(() => (said.textContent = 'Nope'), 200))</script>`, (r: Run) => r.tab.keyboard.press('Escape') ],
    'goes back within the page': [ `<script>history.pushState(1, '', '/#in'); addEventListener('popstate', () => { ${replaceMain(WELCOME_TO)} })</script>${inPlace('document.getElementById("main").insertAdjacentHTML("beforeend", "<p role=alert>Nope</p>");')}`,
        (r: Run) => r.tab.evaluate(() => history.back()) ],
    'cancels the code it asks for': [ inPlace(replaceMain(`<p>Enter the code</p><input autocomplete="one-time-code" ${F}><button id="cancel" onclick="document.getElementById('main').innerHTML = '<button>Sign out</button>'">Cancel</button>`)),
        (r: Run) => r.tab.locator('#cancel').click() ],
} as const;
for (const [ how, [ body, leave ] ] of Object.entries(LEFT)) {
    test(`A sign-in the person leaves unanswered, as one ${how}, is asked about`, async ({ context }) => {
        const r = await run(context, body);
        await r.tab.waitForTimeout(1000);
        await leave(r);
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

test('A refusal that comes late is still in time, as a page with no clear sign saves nothing', async ({ context }) => {
    const r = await run(context, FORM, { [`${HOME}/welcome`]: { body: '<h1>Site</h1><p>Hello</p><div id="m"></div><script>setTimeout(() => (m.innerHTML = "<p role=alert>Wrong password</p>"), 3000)</script>' } });
    await r.tab.waitForTimeout(5000);
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

test('A slow site is waited for while its form stands as it was sent', async ({ context }) => {
    const r = await run(context, inPlace(replaceMain(WELCOME), 5000));
    await r.tab.waitForTimeout(4000);
    await expect(bar(r)).toHaveCount(0);
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
});

const MOVES = {
    'a code page that is sent on': [ signIn('/code'), `<form action="/welcome"><input id="code" autocomplete="one-time-code" name="code" ${F}><button id="verify">Verify</button></form>` ],
    'a page that posts itself on': [ signIn('/code'), '<form id="x" action="/welcome"></form><script>x.submit()</script>' ],
};
for (const [ what, [ body, code ] ] of Object.entries(MOVES)) {
    test(`A good sign-in through ${what} is saved by itself`, async ({ context }) => {
        const r = await run(context, body, { [`${HOME}/code`]: { body: code } });
        if (code.includes('verify')) {
            await r.tab.locator('#code').fill('482913');
            await r.tab.locator('#verify').click();
        }
        await says(r, 'barSaved');
        expect(await written(r)).toEqual(SAVED);
    });
}

test('A good sign-in whose site loads its page again is saved by itself', async ({ context }) => {
    const r = await run(context, `${inPlace('sessionStorage.in = 1; location.reload();')}<script>if (sessionStorage.in) { ${replaceMain(WELCOME)} }</script>`);
    await says(r, 'barSaved');
    expect(await written(r)).toEqual(SAVED);
});

test('A username the page filled in and the person never touched is asked about', async ({ context }) => {
    const r = await begin(context, FORM.replace('id="user"', 'id="user" value="mallory"'));
    await r.tab.locator('#pass').fill('made-up-1');
    await r.tab.locator('#go').click();
    await says(r, 'barSaveTitle');
    expect(await written(r)).toEqual([]);
});

const FIRST = `<input id="email" type="email" name="email" autocomplete="username" ${F}>`;
const SECOND = `<input id="pass" type="password" ${F}><button id="go">Sign in</button>`;
const stepInPlace = (shows: string, says = '') => `<main id="main"><form onsubmit="event.preventDefault()">${says}${FIRST}<button id="next">Next</button></form></main>
    <script>document.getElementById('next').addEventListener('click', () => setTimeout(() => { ${replaceMain(shows)} }, 100))</script>`;
const STEPS = {
    'on two pages': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, `<form action="/welcome"><p>dana@site.test</p>${SECOND}</form>` ],
    'on two pages, the second naming it': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, `<form action="/welcome"><input autocomplete="username" value="dana@site.test" ${F}>${SECOND}</form>` ],
    'in place': [ `<form action="/welcome"><div id="a">${FIRST}<button type="button" id="next">Next</button></div><div id="b" style="display:none"><p>dana@site.test</p>${SECOND}</div></form>
        <script>next.onclick = () => { a.style.display = 'none'; b.style.display = ''; }</script>`, '' ],
    'in a form put in its place': [ stepInPlace(`<form action="/welcome"><p>dana@site.test</p>${SECOND}</form>`), '' ],
};
for (const [ how, [ first, second ] ] of Object.entries(STEPS)) {
    test(`A sign-in that asks for the username first, ${how}, is saved with it`, async ({ context }) => {
        const r = await begin(context, first, { [`${HOME}/password`]: { body: second } });
        await r.tab.locator('#email').fill('dana@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await says(r, 'barSaved');
        expect((await written(r)).map(line => line.split(' on ')[0])).toEqual([ 'automatic dana@site.test|made-up-1' ]);
    });
}

for (const [ state, logins, then ] of [ [ 'locked', [], 'barSaveTitle' ], [ 'disconnected', [], 'barSaveTitle' ], [ 'locked', [ 'dana' ], '' ] ] as const) {
    test(`A sign-in typed while keypaste is ${state} says nothing, and once it is unlocked is ${then ? 'asked about' : 'left alone, as keypaste has it'}`, async ({ context }) => {
        const r = await run(context, FORM, {}, { state, logins: [ ...logins ] });
        await r.tab.waitForTimeout(3500);
        await expect(bar(r)).toHaveCount(0);
        expect(await r.held()).toBe(true);
        await r.bg.evaluate(() => {
            keepass.testAssociation = async () => {
                Object.assign(keepass, { isKeypasteAvailable: true, isConnected: true, isDatabaseClosed: false, features: [ 'saves' ] });
                return true;
            };
            keepassClient.onNativeMessage({ action: 'database-unlocked' });
        });
        if (then) {
            await says(r, then);
            await r.tab.waitForTimeout(2500);
            expect(await written(r)).toEqual([]);
        } else {
            await expect.poll(() => r.held()).toBe(false);
            await expect(bar(r)).toHaveCount(0);
        }
    });
}

test('A press the page was given whole is made once, and one it was given only the end of is made again', async ({ page }) => {
    await loadSite(page, '<button id="next" type="button" onclick="window.clicks = (window.clicks ?? 0) + 1">Next</button>');
    const button = page.locator('#next');
    let presses = 0;
    await pressWhole(page, { click: async () => (presses++, button.click()) });
    expect([ presses, await page.evaluate(() => window.clicks) ]).toEqual([ 1, 1 ]);

    await pressWhole(page, { click: async () => (presses++ === 1 ? page.mouse.up() : button.click()) });
    expect([ presses, await page.evaluate(() => window.clicks) ]).toEqual([ 3, 2 ]);
});

test('A whole press that leads nowhere is made once, so the test that waits for what it leads to fails', async ({ page }) => {
    await loadSite(page, '<button id="next" type="button">Next</button><input id="pass" type="password" style="display:none">');
    await page.evaluate(() => {
        window.presses = 0;
        document.getElementById('next').addEventListener('click', () => window.presses++);
    });
    await pressWhole(page, page.locator('#next'));
    await expect(expect(page.locator('#pass')).toBeVisible({ timeout: 1000 })).rejects.toThrow('toBeVisible');
    expect(await page.evaluate(() => window.presses)).toBe(1);
});

const PASSWORD_PAGE = (shows = '') => `<form action="/welcome">${shows}${SECOND}</form>`;
const OTHER_NAMES = {
    'does not name it': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, PASSWORD_PAGE() ],
    'offers it only as a link': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, PASSWORD_PAGE('<h2>sam@site.test</h2><a href="/">Use dana@site.test</a>') ],
    'names it in a button': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, PASSWORD_PAGE('<button type="button">dana@site.test</button>') ],
    'offers a choice of names': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, PASSWORD_PAGE('<p>dana@site.test</p><label><input type="radio">Someone else</label>') ],
    'names another in place': [ stepInPlace(PASSWORD_PAGE('<p>sam@site.test</p>')), '' ],
    'names another beside a field sent for something else': [ `<form onsubmit="event.preventDefault()"><p>Stay in touch</p>${FIRST}<button id="next">Send</button></form>${PASSWORD_PAGE('<p>Unlock for sam@site.test</p>')}`, '' ],
    'keeps it out of sight': [ `<form action="/welcome"><div id="a">${FIRST}<button type="button" id="next">Next</button></div><div id="b" style="display:none">${SECOND}</div></form>
        <script>next.onclick = () => { a.style.display = 'none'; b.style.display = ''; }</script>`, '' ],
    'names another': [ `<form action="/password">${FIRST}<button id="next">Next</button></form>`, PASSWORD_PAGE('<p>sam@site.test</p>') ],
    'came after a newsletter\'s form': [ `<form action="/password"><p>Newsletter</p>${FIRST}<button id="next">Subscribe</button></form>`, PASSWORD_PAGE('<p>dana@site.test</p>') ],
};
for (const [ what, [ first, second ] ] of Object.entries(OTHER_NAMES)) {
    test(`A password page that ${what} leaves the username of the step before to be asked about`, async ({ context }) => {
        const r = await begin(context, first, { [`${HOME}/password`]: { body: second } });
        await r.tab.locator('#email').fill('dana@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        if (second) {
            await r.tab.waitForURL('**/password*');
        }
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await says(r, 'barSaveTitle');
        expect(await written(r)).toEqual([]);
    });
}

// The account chosen on the page after another was typed: in a heading, a button, several, or none.
const ASKED_NAMES = {
    'heads the password with another': [ '<h2>sam@site.test</h2><a href="/">Use another account</a>', 'sam@site.test' ],
    'heads the password with another and offers the one typed': [ '<h2>sam@site.test</h2><a href="/">Use dana@site.test</a>', '' ],
    'names another only in a button': [ '<button type="button">sam@site.test</button>', 'sam@site.test' ],
    'offers only the one typed': [ '<button type="button">dana@site.test</button>', 'dana@site.test' ],
    'offers several': [ '<button type="button">sam@site.test</button><button type="button">dana@site.test</button>', '' ],
    'names none but its help below': [ '', 'dana@site.test', '<p>Help: sam@site.test</p>' ],
    'gives its own address above': [ '<p>Help: support@site.test</p>', 'dana@site.test' ],
    'names the one typed among others': [ '<p>dana@site.test</p><p>Invited by sam@site.test</p>', 'dana@site.test' ],
};
for (const [ what, [ above, name, below = '' ] ] of Object.entries(ASKED_NAMES)) {
    test(`A password page that ${what} is asked about by the account it shows`, async ({ context }) => {
        const r = await begin(context, `<form action="/password">${FIRST}<button id="next">Next</button></form>`, { [`${HOME}/password`]: { body: PASSWORD_PAGE(above) + below } });
        await r.tab.locator('#email').fill('dana@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        await r.tab.waitForURL('**/password*');
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await says(r, 'barSaveTitle');
        await names(r, name || message('credentialsNoUsername'));
        expect(await written(r)).toEqual([]);
    });
}

// A page that only offers accounts does not say which one the password is for, so none is named where there are two.
for (const [ where, above, name ] of [
    [ 'in its words', '<p>info@site.test</p><p>Invited by sam@site.test</p>', 'info@site.test' ],
    [ 'in a button', '<button type="button">info@site.test</button><button type="button">help@site.test</button>', 'info@site.test' ],
    [ 'in a button beside another account', '<button type="button">sam@site.test</button><button type="button">info@site.test</button>', '' ],
    [ 'in a button below another account\'s name', '<p>Invited by sam@site.test</p><button type="button">info@site.test</button>', '' ],
]) {
    test(`A typed address of a kind sites give for themselves is not taken for the site's own ${where}`, async ({ context }) => {
        const r = await begin(context, `<form action="/password">${FIRST}<button id="next">Next</button></form>`, { [`${HOME}/password`]: { body: PASSWORD_PAGE(above) } });
        await r.tab.locator('#email').fill('info@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        await r.tab.waitForURL('**/password*');
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await says(r, 'barSaveTitle');
        await names(r, name || message('credentialsNoUsername'));
    });
}

test('Accounts a page offers are asked about beside another login of the site, and not when keypaste has one of them', async ({ context }) => {
    for (const [ logins, asks ] of [ [ [ 'old@site.test' ], true ], [ [ 'sam@site.test' ], false ] ] as const) {
        const page = await context.browser()!.newContext();
        const r = await begin(page, `<form action="/password">${FIRST}<button id="next">Next</button></form>`,
            { [`${HOME}/password`]: { body: PASSWORD_PAGE('<button type="button">sam@site.test</button><button type="button">dana@site.test</button>') } }, { logins: [ ...logins ] });
        await r.tab.locator('#email').fill('dana@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        await r.tab.waitForURL('**/password*');
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        if (asks) {
            await says(r, 'barSaveTitle');
            await names(r, message('credentialsNoUsername'));
        } else {
            await r.tab.waitForTimeout(4000);
            await expect(bar(r)).toHaveCount(0);
        }
        expect(await written(r)).toEqual([]);
        await page.close();
    }
});

// The page names the one typed, in parts or beside what the person doesn't see.
for (const [ what, above, below ] of [
    [ 'in parts', '<p>da<b>na@site.test</b></p>', '' ],
    [ 'below, with another in a closed part above', '<details><summary>More</summary><p>sam@site.test</p></details>', '<p>dana@site.test</p>' ],
    [ 'below, with another in a text box above', '<textarea>sam@site.test</textarea>', '<p>dana@site.test</p>' ],
]) {
    test(`A login saved by itself has the username typed, which its password page names ${what}`, async ({ context }) => {
        const r = await begin(context, `<form action="/password">${FIRST}<button id="next">Next</button></form>`, { [`${HOME}/password`]: { body: PASSWORD_PAGE(above) + below } });
        await r.tab.locator('#email').fill('dana@site.test');
        await pressWhole(r.tab, r.tab.locator('#next'));
        await r.tab.waitForURL('**/password*');
        await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await says(r, 'barSaved');
        expect(await written(r)).toEqual([ expect.stringContaining('automatic dana@site.test|made-up-1 on ') ]);
    });
}

test('A page that keeps resetting the bar\'s style does not freeze, and the bar gives way to the toolbar\'s mark', async ({ context }) => {
    const r = await run(context, FORM, { [`${HOME}/welcome`]: { body: `${WELCOME}<script>new MutationObserver(() => {
        window.turns = (window.turns ?? 0) + 1;
        for (const child of document.documentElement.children) {
            if (child !== document.body && child !== document.head && child.style.display !== 'none' && window.turns < 5000) { child.style.setProperty('display', 'none', 'important'); }
        }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true })</script>` } });
    await expect.poll(() => r.bg.evaluate(() => page.hasUnseenSave(7)), { timeout: 15000 }).toBe(true);
    await expect(bar(r)).toHaveCount(0);
    expect(await r.tab.evaluate(() => window.turns)).toBeLessThan(500);
});

test('A page cannot hide the notice by hiding its body', async ({ context }) => {
    const r = await run(context, FORM, { [`${HOME}/welcome`]: { body: `${WELCOME}<script>setTimeout(() => {
        document.body.style.display = 'none';
        document.documentElement.append(Object.assign(document.createElement('div'), { innerHTML: '<h1>Home</h1><a href="/out">Sign out</a>' }));
    }, 1000)</script>` } });
    await says(r, 'barSaved');
    await expect(bar(r)).toBeVisible();
    await expect.poll(() => r.bg.evaluate(() => page.hasUnseenSave(7))).toBe(false);
});

test('A save whose notice was not seen marks the toolbar, and the popup shows it on any site until it was', async ({ context }) => {
    const r = await run(context, FORM, { [`${HOME}/welcome`]: { body: `${WELCOME}<script>new MutationObserver(() => {
        if (document.querySelector('html > div')) { location.href = 'https://other.test/'; }
    }).observe(document.documentElement, { childList: true })</script>` }, 'https://other.test/': { body: '<h1>Elsewhere</h1>' } });
    await r.tab.waitForURL('https://other.test/');
    const popup = (uuid?: string) => r.bg.evaluate(async uuid => {
        browser.tabs.get = async () => ({ id: 7, url: 'https://other.test/' });
        return [ page.hasUnseenSave(7), (await page.popupSaves({}, [ 7, uuid ], { url: browser.runtime.getURL('popups/popup.html') })).saved ];
    }, uuid);
    const saved = { uuid: 'n1', username: 'dana', site: 'site.test', written: 'saved', at: expect.any(Number) };
    expect(await popup()).toEqual([ true, saved ]);
    await r.bg.evaluate(() => page.noteNoticeSeen({}, [ 'n1' ]));
    expect(await popup('n1')).toEqual([ false, saved ]);
    expect(await popup()).toEqual([ false, undefined ]);
});

test('The page\'s own search finds neither the username nor the vault on the bar, which names them to assistive technology', async ({ context }) => {
    const r = await begin(context, FORM.replaceAll('dana', ''));
    await r.bg.evaluate(() => {
        const write = keepass.writeLogin;
        keepass.writeLogin = async (...args) => ({ ...await write(...args), vault: 'Family papers' });
    });
    await r.typeIn('quietname', 'made-up-1');
    await r.tab.locator('#go').click();
    await says(r, 'barSaved');
    expect(await r.tab.evaluate(() => [ 'quietname', 'Family papers', 'keypaste' ].map(text => window.find(text, false, false, true)))).toEqual([ false, false, true ]);
    await expect(bar(r).getByRole('img', { name: 'quietname' })).toBeVisible();
});

test('The page is read again only after it changed, and seldom while a code is awaited', async ({ context }) => {
    const r = await run(context, signIn('/code'), { [`${HOME}/code`]: { body: `<input autocomplete="one-time-code" ${F}><p id="clock"></p>` } });
    await r.tab.waitForTimeout(1500);
    const looks = (ticking: boolean) => r.tab.evaluate(async ticking => {
        const { read } = kpxcAnswer;
        let count = 0;
        kpxcAnswer.read = (...args) => (count++, read(...args));
        const clock = setInterval(() => ticking && (document.getElementById('clock').textContent = String(Math.random())), 50);
        await new Promise(resolve => setTimeout(resolve, 3000));
        clearInterval(clock);
        kpxcAnswer.read = read;
        return count;
    }, ticking);
    expect(await looks(false)).toBe(0);
    expect(await looks(true)).toBeLessThanOrEqual(4);
});

const EMAIL_BOX = `<input id="email" type="email" autocomplete="username" ${F}>`;
const EMAIL_SIGN_INS = {
    'on one page': [ `<form action="/welcome">${EMAIL_BOX}${SECOND}</form>`, '' ],
    'on two pages': [ `<form action="/password">${EMAIL_BOX}<button id="next">Next</button></form>`, `<form action="/welcome"><p>dana@site.test</p>${SECOND}</form>` ],
};
for (const [ how, [ first, second ] ] of Object.entries(EMAIL_SIGN_INS)) {
    test(`A sign-in ${how} with the email keypaste filled and a typed password is known as the login it was filled from`, async ({ context }) => {
        const r = await begin(context, first, second ? { [`${HOME}/password`]: { body: second } } : {}, { features: [ 'saves', 'fill', 'continued', 'fill-email' ], logins: [ 'dana' ] });
        await r.bg.evaluate(() => { keepass.getLogin = async (_tab, [ , , uuid, { emailOnly } ]) => ({ uuid, login: emailOnly ? 'dana@site.test' : 'dana', password: '', name: 'Site' }); });
        await r.tab.locator('#email').click();
        await settle(r.tab);
        await r.tab.keyboard.press('Enter');
        await expect(r.tab.locator('#email')).toHaveValue('dana@site.test');
        expect(await r.tab.evaluate(() => [ ...document.querySelectorAll('*') ].some(({ attributes }) => [ ...attributes ].some(({ value }) => value.includes('dana@'))))).toBe(false);
        if (second) {
            await pressWhole(r.tab, r.tab.locator('#next'));
            await r.tab.waitForURL('**/password*');
            await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        }
        await r.tab.locator('#pass').fill('made-up-1');
        await r.tab.locator('#go').click();
        await r.tab.waitForURL('**/welcome*');
        await expect.poll(() => r.held(), { timeout: 15000 }).toBe(false);
        await expect(bar(r)).toHaveCount(0);
        expect(await written(r)).toEqual([]);
    });
}
