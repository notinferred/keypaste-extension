import { test, expect, BrowserContext } from '@playwright/test';
import { afterAnswers, loadSite, message, sentWith, settle } from './extension-stub';
import { F, Keypaste, signIn, Site, start } from './save-offers-harness';

const SAVE = message('barSave');
const HOME = 'https://site.test';
const DONE: Site = { body: '<h1>Welcome</h1>' };
const staying = (html: string) => html.replace('<form', '<form onsubmit="event.preventDefault()"');
const REMEMBERED = 'remember_submitted_login';

type Run = Awaited<ReturnType<typeof start>>;

// A sign-in on the site's first page, sent by its button unless act sends it, over the named pages; bar is what is offered at the end.
const run = async (context: BrowserContext, body: string, { pages = {}, keypaste = {}, act, wait }: { pages?: Record<string, Site>, keypaste?: Keypaste, act?: (r: Run) => Promise<void>, wait?: number } = {}) => {
    const r = await start(context, { [`${HOME}/`]: { body }, [`${HOME}/welcome`]: DONE, ...pages }, keypaste);
    await r.open(`${HOME}/`);
    if (act) {
        await act(r);
    } else {
        await r.typeIn();
        await r.tab.locator('#go').click();
    }
    return { ...r, bar: await r.barAfter(wait) };
};
const lookups = (r: Run) => r.bg.evaluate(() => window.lookups);

test('A sign-in is offered on the page it leads to', async ({ context }) => {
    expect((await run(context, signIn())).bar).toBe(SAVE);
});

test('A sign-in that stays on its page is offered there, though the page removes its password field at once', async ({ context }) => {
    expect((await run(context, `${staying(signIn())}<script>document.getElementById('go').addEventListener('click', () => document.getElementById('pass').remove())</script>`)).bar).toBe(SAVE);
});

test('A sign-in in a frame of the page\'s origin is offered in the top frame', async ({ context }) => {
    const r = await run(context, '<iframe id="i" src="/frame" width="400" height="300"></iframe>', { pages: { [`${HOME}/frame`]: { body: staying(signIn()) } }, act: async r => {
        const frame = r.tab.frameLocator('#i');
        await frame.locator('#user').fill('dana');
        await frame.locator('#pass').fill('made-up-1');
        await frame.locator('#go').click();
    } });
    expect(r.bar).toBe(SAVE);
});

const PASSING = { body: 'Signing in<script>setTimeout(() => location.replace("/welcome"), 500)</script>' };

test('An offer first shown on a page still waiting for the server is shown again on the page it leads to', async ({ context }) => {
    const r = await run(context, signIn(), { pages: { [`${HOME}/welcome`]: { ...DONE, delay: 1500 } }, wait: 3500 });
    expect(r.tab.url()).toContain('/welcome');
    // The page being left showed it first.
    expect(r.log.some(line => line.startsWith('take_save_offer site.test/ -> {'))).toBe(true);
    expect(r.bar).toBe(SAVE);
    expect(await lookups(r)).toBe(1);
    expect(r.received.join()).not.toContain('made-up-1');
    await r.answer(SAVE);
    await expect.poll(() => r.bg.evaluate(() => window.written.length)).toBe(1);
    expect(await r.held()).toBe(false);
});

test('An offer shown on a page that only passes the person on is shown again where they arrive', async ({ context }) => {
    const r = await run(context, signIn('/passing'), { pages: { [`${HOME}/passing`]: PASSING }, wait: 3500 });
    expect(r.tab.url()).toContain('/welcome');
    expect(r.bar).toBe(SAVE);
});

test('An offer still being looked up as the page changes is shown on the next page, from the one lookup', async ({ context }) => {
    const r = await run(context, signIn('/passing'), { pages: { [`${HOME}/passing`]: PASSING }, keypaste: { lookupMs: 1500 }, wait: 4500 });
    expect(r.bar).toBe(SAVE);
    expect(await lookups(r)).toBe(1);
});

for (const answer of [ 'barNotNow', 'barNever', 'barSave' ]) {
    test(`An offer answered with ${answer} never comes back, however the page reloads or moves`, async ({ context }) => {
        const r = await run(context, signIn());
        expect(r.bar).toBe(SAVE);
        await r.answer(message(answer));
        await expect.poll(() => r.held()).toBe(false);
        for (const path of [ '/welcome', '/', '/welcome' ]) {
            await r.open(HOME + path);
            expect(await r.barAfter(1000)).toBeNull();
        }
        expect(await lookups(r)).toBe(1);
    });
}

test('An offer is not shown again on another origin, nor back on its own after one', async ({ context }) => {
    const r = await run(context, signIn(), { pages: { 'https://other.test/': DONE } });
    expect(r.bar).toBe(SAVE);
    await r.open('https://other.test/');
    expect(await r.barAfter(1000)).toBeNull();
    expect(await r.held()).toBe(false);
    await r.open(`${HOME}/welcome`);
    expect(await r.barAfter(1000)).toBeNull();
});

test('The bar comes back when the page replaces its body, while it shows and for a later sign-in', async ({ context }) => {
    const swap = (html: string) => {
        const body = document.createElement('body');
        body.style.padding = '80px 24px';
        body.innerHTML = html;
        document.body.replaceWith(body);
    };
    const r = await run(context, staying(signIn()));
    expect(r.bar).toBe(SAVE);
    await r.tab.evaluate(swap, staying(signIn()));
    expect(await r.barAfter(500)).toBe(SAVE);
    await r.answer(message('barNotNow'));
    await r.tab.evaluate(swap, staying(signIn()));
    await r.typeIn('sam', 'made-up-2');
    await r.tab.locator('#go').click();
    expect(await r.barAfter()).toBe(SAVE);
});

test('A fourth sign-in within a minute is offered from the names keypaste last gave, and Save saves it', async ({ context }) => {
    const r = await run(context, staying(signIn()), { act: async r => {
        for (let i = 0; i < 4; i++) {
            await r.typeIn('dana', `made-up-${i}`);
            await r.tab.locator('#go').click();
            await r.tab.waitForTimeout(1700);
        }
    } });
    expect(await lookups(r)).toBe(3);
    await r.answer(SAVE);
    await expect.poll(() => r.bg.evaluate(() => window.written.map(args => args[3].password))).toEqual([ 'made-up-3' ]);
});

test('A password scrolled out of view when its form is sent is offered with its username', async ({ context }) => {
    const r = await run(context, signIn('/welcome', '<div style="height:900px">Terms</div><button id="go">Sign in</button>'));
    expect(r.tab.url()).toContain('/welcome');
    expect(r.bar).toBe(SAVE);
    expect(r.received.join()).toContain('"username":"dana"');
});

// What a page's script does to the form between the person's typing and their click, on the content scripts alone.
const FORM = staying(signIn());
const sentAfter = async (page, body: string, change: () => void, act?: () => Promise<void>) => {
    await loadSite(page, body);
    await page.locator('#user').fill('dana');
    await page.locator('#pass').fill('made-up-1');
    await page.evaluate(change);
    await (act ? act() : page.locator('#go').click());
    await afterAnswers(page);
    return (await sentWith(page, REMEMBERED)).map(([ login ]) => ({ username: login.username, password: login.password, kind: login.kind }));
};
const SENT = [ { username: 'dana', password: 'made-up-1', kind: 'login' } ];

test('A form the page disables or covers as its button is pressed is still sent for saving', async ({ page }) => {
    expect(await sentAfter(page, FORM, () => document.getElementById('go').addEventListener('mousedown', () => {
        document.querySelectorAll('input').forEach(input => (input.disabled = true));
    }))).toEqual(SENT);
    expect(await sentAfter(page, FORM, () => document.getElementById('go').addEventListener('mousedown', () => {
        document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0 0 auto 0;height:100px;background:#fff"></div>');
    }))).toEqual(SENT);
});

test('A password shown as text when its form is sent is still taken as the password', async ({ page }) => {
    expect(await sentAfter(page, FORM, () => (document.getElementById('pass').type = 'text'))).toEqual(SENT);
});

test('A generated password taken with Use is sent when its field is scrolled away', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="user" autocomplete="username" ${F}><input id="new" type="password" autocomplete="new-password" ${F}>
        <div style="height:900px">Terms</div><button id="go">Create account</button></form>`,
    { generate_password: { state: 'done', password: 'made-up-generated', generated: 'history-1' }, keep_draft: { state: 'done', written: 'drafted' } });
    await page.locator('#user').fill('dana');
    await page.locator('#new').click();
    await settle(page);
    await page.getByText(message('generatorApply'), { exact: true }).click();
    await expect(page.locator('#new')).toHaveValue('made-up-generated');
    await page.locator('#go').click();
    const [ [ sent ] ] = await sentWith(page, REMEMBERED);
    expect(sent).toMatchObject({ username: 'dana', password: 'made-up-generated', kind: 'new' });
});

test('A current password shown as text is never sent as the username of a password change', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="old" type="password" autocomplete="current-password" ${F}>
        <input id="new" type="password" autocomplete="new-password" ${F}><button id="go">Change password</button></form>`);
    await page.locator('#old').fill('made-up-old');
    await page.locator('#new').fill('made-up-new');
    await page.evaluate(() => (document.getElementById('old').type = 'text'));
    await page.locator('#go').click();
    const [ [ change ] ] = await sentWith(page, REMEMBERED);
    expect(change).toMatchObject({ username: '', password: 'made-up-new', kind: 'change' });
});

test('An input the page reuses for a code, once it took the password, sends no code as a password', async ({ page }) => {
    for (const reuse of [
        () => Object.assign(document.getElementById('pass'), { type: 'text', autocomplete: 'one-time-code', value: '' }),
        () => Object.assign(document.getElementById('pass'), { type: 'text', id: 'answer', value: '' }),
    ]) {
        expect(await sentAfter(page, FORM, reuse, async () => {
            await page.locator('input').nth(1).fill('482913');
            await page.locator('#go').click();
        })).toEqual([]);
    }

    await loadSite(page, FORM.replace('id="pass" ', ''));
    await page.locator('input').nth(1).fill('made-up-1');
    await page.evaluate(() => Object.assign(document.querySelectorAll('input')[1], { type: 'text', value: '' }));
    await page.locator('input').nth(1).fill('482913');
    await page.locator('#go').click();
    expect(await sentWith(page, REMEMBERED)).toEqual([]);
});

test('A password typed into a field the page never showed, or hid before the form was sent, is not sent', async ({ page }) => {
    await loadSite(page, FORM);
    await page.evaluate(() => (document.getElementById('pass').style.opacity = '0'));
    await page.locator('#pass').focus();
    await page.keyboard.type('made-up-1');
    await page.locator('#go').click();
    expect(await sentWith(page, REMEMBERED)).toEqual([]);

    expect(await sentAfter(page, FORM, () => (document.getElementById('pass').style.display = 'none'))).toEqual([]);
});

const BESIDE = `${staying(signIn('/welcome', ''))}<button id="go" type="button">Sign in</button>`;

test('A button beside the form sends the one form whose password the person typed', async ({ page }) => {
    expect(await sentAfter(page, BESIDE, () => {})).toEqual(SENT);
});

test('A button outside every form sends nothing when two forms hold a typed password, or the page filled the only one, nor does Enter elsewhere', async ({ page }) => {
    const second = `<form><input id="other" type="password" ${F}></form><input id="search" ${F}>`;
    expect(await sentAfter(page, BESIDE + second, () => {}, async () => {
        await page.locator('#search').fill('shoes');
        await page.locator('#search').press('Enter');
    })).toEqual([]);
    expect(await sentAfter(page, BESIDE + second, () => {}, async () => {
        await page.locator('#other').fill('made-up-2');
        await page.locator('#go').click();
    })).toEqual([]);

    await loadSite(page, BESIDE);
    await page.evaluate(() => (document.getElementById('pass').value = 'page-chosen-1'));
    await page.locator('#go').click();
    await page.evaluate(() => document.getElementById('go').click());
    expect(await sentWith(page, REMEMBERED)).toEqual([]);
});

const sent = async (page) => {
    await afterAnswers(page);
    return (await sentWith(page, REMEMBERED)).map(([ login ]) => `${login.kind}|${login.username}|${login.password}`);
};

// A sign-in panel, and a sign-up panel that swap() puts over it, whose script does what cover says to the one beneath.
const panels = (cover = '') => `<div style="position:relative;height:300px">
    <div id="in" style="position:absolute;inset:0"><input id="user" ${F}><input id="pass" type="password" ${F}><button>Sign in</button></div>
    <div id="up" style="display:none;position:absolute;inset:0;background:#fff"><input id="u2" name="newuser" ${F}><input id="p2" name="newpass" type="password" ${F}>
        <input id="p3" name="again" type="password" ${F}><button id="go">Create account</button></div></div>
    <script>window.swap = () => { document.getElementById('up').style.display = 'block'; ${cover} };</script>`;
const signUpOver = async (page) => {
    await page.locator('#user').fill('dana');
    await page.locator('#pass').fill('dana-half');
    await page.evaluate(() => window.swap());
    await page.locator('#u2').fill('sam');
    await page.locator('#p2').fill('sam-new');
    await page.locator('#p3').fill('sam-new');
};

for (const [ name, cover ] of [ [ 'covered', '' ], [ 'faded', 'document.getElementById("in").style.opacity = 0;' ], [ 'hidden', 'document.getElementById("in").style.display = "none";' ] ]) {
    test(`A sign-up over a ${name} sign-in the person began is sent as a sign-up`, async ({ page }) => {
        await loadSite(page, panels(cover));
        await signUpOver(page);
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([ 'new|sam|sam-new' ]);
    });
}

test('A sign-up over a sign-in the person began is read from its own fields when the page covers both as it is sent', async ({ page }) => {
    await loadSite(page, panels());
    await signUpOver(page);
    await page.evaluate(() => document.getElementById('go').addEventListener('mousedown', () => {
        document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0 0 auto 0;height:136px;background:#fff"></div>');
    }));
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'new|sam|sam-new' ]);
});

test('A sign-up over a sign-in the person began offers Save, never Update of the other login', async ({ context }) => {
    const r = await run(context, panels(), { keypaste: { logins: [ 'dana' ] }, act: async r => {
        await signUpOver(r.tab);
        await r.tab.locator('#go').click();
    } });
    expect(r.bar).toBe(SAVE);
    await expect(r.tab.locator('.kpxc-bar__name')).toHaveAccessibleName('sam');
});

for (const [ asks, label, autocomplete ] of [ [ 'a card number', 'Card number', 'cc-number' ], [ 'a card number, saying so only to the browser', 'Password', 'cc-number' ],
    [ 'a security answer', 'Name of your first school', '' ], [ 'a code', 'Enter the 6 digits we texted you', '' ], [ 'more, described as before', 'Password', '' ] ]) {
    test(`An input reused as text for ${asks} after it took the password sends nothing more`, async ({ page }) => {
        await loadSite(page, `<form onsubmit="event.preventDefault()"><label id="label" for="field">Password</label><input id="field" name="value" type="password" ${F}><button id="go">Continue</button></form>`);
        await page.locator('#field').fill('made-up-1');
        await page.locator('#go').click();
        // Past the time in which a form sent twice counts once.
        await page.waitForTimeout(1600);
        await page.evaluate(([ label, autocomplete ]) => {
            Object.assign(document.getElementById('field'), { type: 'text', value: '', autocomplete });
            document.getElementById('label').textContent = label;
        }, [ label, autocomplete ]);
        await page.locator('#field').pressSequentially('4111111111111111');
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([ 'login||made-up-1' ]);
    });
}

test('A button outside the form that does not say just what the form does sends nothing', async ({ page }) => {
    const words = [ 'Save cookie choices', 'Next slide', 'Next', 'Continue', 'Sign up', 'Sign in with Example', 'Log in help', 'Join our newsletter', 'Change password' ];
    await loadSite(page, FORM + words.map(word => `<button class="other" type="button">${word}</button>`).join('') + '<button id="real" type="button">Log in</button>');
    await page.locator('#user').fill('dana');
    await page.locator('#pass').pressSequentially('made-');
    for (const word of words) {
        await page.getByRole('button', { name: word, exact: true }).click();
    }
    expect(await sent(page)).toEqual([]);
    await page.locator('#real').click();
    expect(await sent(page)).toEqual([ 'login|dana|made-' ]);
});

test('Enter outside every form sends the login only from its own username and password fields', async ({ page }) => {
    const LOOSE = `<input id="user" ${F}><input id="pass" type="password" ${F}><input id="search" type="search" ${F}><input id="find" ${F}>`;
    await loadSite(page, `<input id="top" ${F}>${LOOSE}`);
    await page.locator('#user').fill('dana');
    await page.locator('#pass').fill('made-up-1');
    for (const id of [ 'search', 'find', 'top' ]) {
        await page.locator(`#${id}`).fill('shoes');
        await page.locator(`#${id}`).press('Enter');
    }
    expect(await sent(page)).toEqual([]);

    for (const id of [ 'user', 'pass' ]) {
        await loadSite(page, LOOSE);
        await page.locator('#user').fill('dana');
        await page.locator('#pass').fill('made-up-1');
        await page.locator(`#${id}`).press('Enter');
        expect(await sent(page)).toEqual([ 'login|dana|made-up-1' ]);
    }

    await loadSite(page, `<input id="user" ${F}><input id="new" type="password" ${F}><input id="again" type="password" ${F}>`);
    await page.locator('#user').fill('dana');
    await page.locator('#new').fill('made-up-new');
    await page.locator('#again').fill('made-up-new');
    await page.locator('#again').press('Enter');
    expect(await sent(page)).toEqual([ 'new|dana|made-up-new' ]);
});

const CHANGE = (attributes: string) => `<form onsubmit="event.preventDefault()"><input class="old" type="password" ${attributes} ${F}>
    <input id="new" type="password" autocomplete="new-password" ${F}><button id="go">Change password</button></form>`;
for (const [ name, attributes, typed, relabel ] of [
    [ 'typed, and described anew as it is shown', 'id="old" aria-label="Password hidden"', true, true ],
    [ 'typed, in a field with no name', '', true, false ],
    [ 'filled and shown before the new one is typed', 'id="old" autocomplete="current-password"', false, false ],
    [ 'filled and shown, in a field with no name', '', false, false ],
] as const) {
    test(`An old password ${name} is never sent as a username`, async ({ page }) => {
        await loadSite(page, CHANGE(attributes));
        if (typed) {
            await page.locator('.old').fill('made-up-old');
            await page.locator('#new').fill('made-up-new');
        } else {
            await page.locator('.old').focus();
        }
        await page.evaluate((relabel) => {
            const field = document.querySelector('.old') as HTMLInputElement;
            field.value = 'made-up-old';
            field.type = 'text';
            if (relabel) {
                field.setAttribute('aria-label', 'Password shown');
            }
        }, relabel);
        if (!typed) {
            await page.locator('#new').fill('made-up-new');
        }
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([]);
    });
}

test('A field faded out before the form is sent is not its username', async ({ page }) => {
    for (const fade of [ () => (document.getElementById('company').style.opacity = '0'), () => document.styleSheets[0].insertRule('#wrap { opacity: 0 }') ]) {
        await loadSite(page, `<style></style><form onsubmit="event.preventDefault()"><input id="user" ${F}><div id="wrap"><input id="company" ${F}></div><input id="pass" type="password" ${F}><button id="go">Sign in</button></form>`);
        await page.locator('#user').fill('dana');
        await page.locator('#company').fill('unrelated');
        await page.locator('#pass').fill('made-up-1');
        await page.evaluate(fade);
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([ 'login|dana|made-up-1' ]);
    }
});

test('A username a script changed since the last keystroke sends nothing, however often the form is sent', async ({ context }) => {
    const r = await run(context, FORM, { keypaste: { logins: [ 'n4' ] }, act: async r => {
        await r.typeIn();
        await r.tab.evaluate(() => {
            let tries = 0;
            document.getElementById('go').addEventListener('mousedown', () => ((document.getElementById('user') as HTMLInputElement).value = `n${tries++}`));
        });
        for (let i = 0; i < 3; i++) {
            await r.tab.locator('#go').click();
            await r.tab.waitForTimeout(1600);
        }
    } });
    expect(r.bar).toBeNull();
    expect(await lookups(r)).toBe(0);
    expect(r.log.join()).not.toContain(REMEMBERED);
});

test('A username keypaste filled, the page filled first, or a script only reformatted is sent', async ({ page }) => {
    const filled = async (fill: () => unknown) => {
        await loadSite(page, FORM);
        await page.evaluate(fill);
        await page.locator('#pass').fill('made-up-1');
        await page.locator('#go').click();
        return sent(page);
    };
    expect(await filled(() => kpxcFill.setValueWithChange(document.getElementById('user'), 'dana'))).toEqual([ 'login|dana|made-up-1' ]);
    expect(await filled(() => ((document.getElementById('user') as HTMLInputElement).value = 'dana'))).toEqual([ 'login|dana|made-up-1' ]);

    await loadSite(page, FORM);
    await page.locator('#pass').fill('made-up-1');
    await page.evaluate(() => kpxcFill.setValueWithChange(document.getElementById('user'), 'dana'));
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'login|dana|made-up-1' ]);

    await loadSite(page, FORM);
    await page.evaluate(() => document.getElementById('user').addEventListener('change', e => ((e.target as HTMLInputElement).value = '(555) 010-0000')));
    await page.locator('#user').fill('5550100000');
    await page.locator('#pass').fill('made-up-1');
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'login|(555) 010-0000|made-up-1' ]);
});

test('A password change whose old password is scrolled away is not taken for a sign-up', async ({ page }) => {
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="old" type="password" ${F}><div style="height:300px"></div><input id="new" type="password" ${F}><input id="again" type="password" ${F}>
        <div style="height:900px"></div><button id="go">Save</button></form>`);
    await page.locator('#old').fill('made-up-old');
    await page.locator('#new').fill('made-up-new');
    await page.locator('#again').fill('made-up-new');
    await page.evaluate(() => scrollTo(0, 200));
    await page.locator('#again').press('Enter');
    expect(await sent(page)).toEqual([]);
});

test('A login waiting for its answer stays when keypaste disconnects, and the names kept for it go', async ({ context }) => {
    const r = await run(context, signIn());
    expect(r.bar).toBe(SAVE);
    expect(await r.bg.evaluate(() => {
        Object.assign(keepass, { updateToolbar: () => {}, updateDatabaseHashToContent: () => {} });
        browser.runtime.lastError = null;
        keepassClient.nativePort = {};
        onDisconnected(keepassClient.nativePort);
        return [ page.submittedLogins.size, page.siteNames.size ];
    })).toEqual([ 1, 0 ]);
});

test('An unanswered offer is shown on five pages and no more', async ({ context }) => {
    const r = await run(context, signIn(), { wait: 1000 });
    expect(r.bar).toBe(SAVE);
    for (let i = 0; i < 4; i++) {
        await r.open(`${HOME}/welcome`);
        await expect(r.tab.locator('.kpxc-bar--visible')).toBeVisible();
    }
    await r.open(`${HOME}/welcome`);
    expect(await r.barAfter(600)).toBeNull();
    expect(await r.held()).toBe(true);
});

// A sign-in and a sign-up side by side in one form, or outside every form.
const NAME = `<input id="user" name="user" ${F}>`;
const PASS = `<input id="pass" name="pass" type="password" ${F}>`;
const JOIN = `<input id="u2" name="newuser" ${F}><input id="p2" name="newpass" type="password" ${F}><input id="p3" name="again" type="password" ${F}>`;
const inForm = (html: string) => `<form onsubmit="event.preventDefault()">${html}</form>`;
const fillAll = async (page, values: Record<string, string>) => {
    for (const [ id, value ] of Object.entries(values)) {
        await page.locator(`#${id}`).fill(value);
    }
};
const SAM = { u2: 'sam', p2: 'sam-new', p3: 'sam-new' };
const disableAtPress = () => document.getElementById('go').addEventListener('mousedown', () => document.querySelectorAll('input').forEach(input => (input.disabled = true)));

for (const [ begun, typed ] of [ [ 'its name', { user: 'dana' } ], [ 'its name and password', { user: 'dana', pass: 'dana-1' } ], [ 'its name and the same password', { user: 'dana', pass: 'sam-new' } ] ] as const) {
    test(`A sign-up beside a sign-in given ${begun} never sends the sign-in's name`, async ({ page }) => {
        const go = '<button id="go">Continue</button>';
        const layouts = {
            'on screen': inForm(`${NAME}${PASS}<hr>${JOIN}${go}`),
            'sign-up first': inForm(`${JOIN}<hr>${NAME}${PASS}${go}`),
            'scrolled away': inForm(`${NAME}${PASS}<div style="height:200px"></div>${JOIN}<div style="height:1200px"></div>${go}`),
            'sign-in scrolled away': inForm(`${NAME}${PASS}<div style="height:900px"></div>${JOIN}${go}`),
            'one new password': inForm(`${NAME}${PASS}<hr>${JOIN.replace(/<input id="p3".*/, '')}${go}`),
            'marked': inForm(`${NAME}${PASS.replace('type=', 'autocomplete="current-password" type=')}<hr>${JOIN.replaceAll('type=', 'autocomplete="new-password" type=')}${go}`),
            'sign-up name last': inForm(`${NAME}${PASS}<hr>${JOIN.replace(/(<input id="u2"[^>]*>)(.*)/, '$2$1')}${go}`),
            'sign-up name last, marked': inForm(`${NAME}${PASS}<hr>${JOIN.replace(/(<input id="u2"[^>]*>)(.*)/, '$2$1').replaceAll('type=', 'autocomplete="new-password" type=')}${go}`),
        };
        for (const [ layout, body ] of Object.entries(layouts)) {
            for (const disabling of [ false, true ]) {
                await loadSite(page, body);
                await fillAll(page, typed);
                await fillAll(page, layout === 'one new password' ? { u2: 'sam', p2: 'sam-new' } : SAM);
                if (disabling) {
                    await page.evaluate(disableAtPress);
                }
                await page.locator('#go').click();
                expect((await sent(page)).filter(login => login.includes('dana')), `${layout}${disabling ? ', disabled' : ''}`).toEqual([]);
            }
        }

        await loadSite(page, `${NAME}${PASS}<hr>${JOIN}`);
        await fillAll(page, { ...typed, ...SAM });
        await page.locator('#p3').press('Enter');
        expect((await sent(page)).filter(login => login.includes('dana'))).toEqual([]);
    });
}

test('A sign-up beside a sign-in never updates the sign-in\'s login', async ({ context }) => {
    const r = await run(context, inForm(`${NAME}${PASS}<hr>${JOIN}<button id="go">Create account</button>`), { keypaste: { logins: [ 'dana' ] }, act: async r => {
        await fillAll(r.tab, { user: 'dana', ...SAM });
        await r.tab.locator('#go').click();
    } });
    expect(r.bar).not.toBe(message('barUpdate'));
    expect(r.received.join()).not.toContain('dana');
});

test('An ordinary password change is sent, with its old password typed or filled by keypaste before or after the new one', async ({ page }) => {
    const change = (mark: string) => inForm(`${NAME}<input id="old" name="old" type="password" ${F}><input id="new" name="new" type="password" ${mark} ${F}><input id="again" name="again" type="password" ${mark} ${F}><button id="go">Change password</button>`);
    const given = { new: 'made-up-new', again: 'made-up-new' };
    const fillOld = () => page.evaluate(() => kpxcFill.setValueWithChange(document.getElementById('old'), 'made-up-old'));
    for (const mark of [ '', 'autocomplete="new-password"' ]) {
        for (const steps of [ () => fillAll(page, { old: 'made-up-old', ...given }), async () => (await fillOld(), await fillAll(page, given)), async () => (await fillAll(page, given), await fillOld()) ]) {
            await loadSite(page, change(mark));
            await page.evaluate(() => ((document.getElementById('user') as HTMLInputElement).value = 'dana'));
            await steps();
            await page.locator('#go').click();
            expect(await sent(page)).toEqual([ 'change|dana|made-up-new' ]);
        }
    }
});

test('A search box, or another form\'s field, above a lone password is never its username', async ({ page }) => {
    for (const search of [ inForm(`<input id="q" name="topic" ${F}>`), `<input id="q" name="q" ${F}>`, `<input id="q" placeholder="Search" ${F}>` ]) {
        await loadSite(page, `${search}${PASS}<button id="go" type="button">Sign in</button>`);
        await fillAll(page, { q: 'shoes', pass: 'made-up-1' });
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([ 'login||made-up-1' ]);
    }
});

test('Enter outside every form in a text field not marked as a username sends nothing', async ({ page }) => {
    await loadSite(page, `<input id="topic" name="topic" ${F}>${PASS}`);
    await fillAll(page, { pass: 'half', topic: 'shoes' });
    await page.locator('#topic').press('Enter');
    expect(await sent(page)).toEqual([]);
});

test('A password field a script gave another value, as text or not, is not sent as the person\'s password', async ({ page }) => {
    await loadSite(page, inForm(`${PASS}<button id="go">Continue</button>`));
    await fillAll(page, { pass: 'made-up-1' });
    await page.evaluate(() => Object.assign(document.getElementById('pass'), { type: 'text', value: '+1 ' }));
    await page.locator('#pass').press('End');
    await page.keyboard.type('5550100');
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([]);

    expect(await sentAfter(page, FORM, () => ((document.getElementById('pass') as HTMLInputElement).value = 'page-chosen-1'))).toEqual([]);
});

test('A username a script changed by a sign or a space sends nothing, unless it is a phone number', async ({ page }) => {
    const changed = async (typed: string, value: string) => {
        await loadSite(page, FORM);
        await fillAll(page, { user: typed, pass: 'made-up-1' });
        await page.evaluate((value) => ((document.getElementById('user') as HTMLInputElement).value = value), value);
        await page.locator('#go').click();
        return sent(page);
    };
    for (const [ typed, value ] of [ [ 'dan-a', 'dana' ], [ 'dana+shop@example.com', 'danashop@example.com' ], [ 'dan a', 'dana' ], [ '12-34', '1234' ], [ '5550100000', '5550100001' ] ]) {
        expect(await changed(typed, value), `${typed} to ${value}`).toEqual([]);
    }
    expect(await changed(' Dana@example.com', 'dana@example.com')).toEqual([ 'login|dana@example.com|made-up-1' ]);
    expect(await changed('+1 555 010 0000', '+1 (555) 010-0000')).toEqual([ 'login|+1 (555) 010-0000|made-up-1' ]);
});

test('A password change that asks for its old password last is sent', async ({ page }) => {
    await loadSite(page, inForm(`<input id="email" type="email" value="dana@example.com" ${F}><input id="new" type="password" autocomplete="new-password" ${F}>
        <input id="again" type="password" autocomplete="new-password" ${F}><input id="old" type="password" autocomplete="current-password" ${F}><button id="go">Update</button>`));
    await fillAll(page, { new: 'made-up-new', again: 'made-up-new', old: 'made-up-old' });
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'change|dana@example.com|made-up-new' ]);
});

test('A sign-up named by a number beside a sign-in sends nothing', async ({ page }) => {
    await loadSite(page, inForm(`${NAME}${PASS}${JOIN.replace('id="u2"', 'id="u2" type="number"')}<button id="go">Continue</button>`));
    await fillAll(page, { user: 'dana', pass: 'dana-1', ...SAM, u2: '1234' });
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([]);
});

const NAME_CHANGES = {
    removed: () => document.getElementById('u2').remove(),
    'made hidden': () => { (document.getElementById('u2') as HTMLInputElement).type = 'hidden'; },
    'hidden and emptied': () => { Object.assign(document.getElementById('u2'), { hidden: true, value: '' }); },
    'moved above the sign-in': () => document.getElementById('user').before(document.getElementById('u2')),
    'turned into a button': () => { (document.getElementById('u2') as HTMLInputElement).type = 'button'; },
};
for (const [ change, apply ] of Object.entries(NAME_CHANGES)) test(`A sign-up beside a sign-in sends nothing once the page has ${change} the name typed for it`, async ({ page }) => {
    const [ , name, passwords ] = JOIN.match(/(<input id="u2"[^>]*>)(.*)/s);
    const steps = `${NAME}${PASS}${name}<div id="step" hidden>${passwords}</div>`;
    for (const body of [ inForm(`${steps}<button id="go">Continue</button>`), steps ]) {
        await loadSite(page, body);
        await fillAll(page, { user: 'dana', pass: 'dana-1', u2: 'sam' });
        await page.evaluate(apply);
        await page.evaluate(() => {
            document.getElementById('step').hidden = false;
        });
        await fillAll(page, { p2: 'sam-new', p3: 'sam-new' });
        await page.locator('#p3').press('Enter');
        expect(await sent(page)).toEqual([]);
    }
});

test('A password change is sent after an earlier sign-in the page has removed', async ({ page }) => {
    await loadSite(page, `<div id="view">${NAME}${PASS}</div>`);
    await fillAll(page, { user: 'dana', pass: 'dana-1' });
    await page.evaluate((html) => (document.getElementById('view').innerHTML = html), `<input id="old" type="password" ${F}><input id="new" type="password" ${F}><input id="again" type="password" ${F}>`);
    await fillAll(page, { old: 'dana-1', new: 'made-up-new', again: 'made-up-new' });
    await page.locator('#again').press('Enter');
    expect(await sent(page)).toEqual([ 'change||made-up-new' ]);
});

// Types into a field that is out of view, which the browser scrolls to only after the keystroke.
const typeOutOfView = async (page, values: Record<string, string>) => {
    await page.evaluate(() => document.addEventListener('beforeinput', () => scrollTo(0, 0), true));
    for (const [ id, value ] of Object.entries(values)) {
        await page.locator(`#${id}`).focus();
        await page.evaluate(() => scrollTo(0, 0));
        await page.keyboard.insertText(value);
    }
};

test('A sign-up typed out of view, far below a sign-in, never sends the sign-in once its fields are disabled', async ({ page }) => {
    for (const [ name, values ] of [ [ JOIN, SAM ], [ JOIN.replace('id="u2"', 'id="u2" value="sam"'), { p2: 'sam-new', p3: 'sam-new' } ] ] as const) {
        await loadSite(page, inForm(`${NAME}${PASS}<div style="height:900px"></div>${name}<button id="go">Continue</button>`));
        await fillAll(page, { user: 'dana', pass: 'dana-1' });
        await typeOutOfView(page, values);
        await page.evaluate(disableAtPress);
        await page.locator('#go').click();
        expect(await sent(page)).toEqual([]);
    }
});

test('A sign-up typed out of view is sent once its fields are disabled', async ({ page }) => {
    await loadSite(page, inForm(`<div style="height:1200px"></div>${JOIN}<button id="go">Create account</button>`));
    await typeOutOfView(page, SAM);
    await page.evaluate(disableAtPress);
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'new|sam|sam-new' ]);
});

test('A sign-in beside a password typed in a field the page covers is not sent for it', async ({ page }) => {
    await loadSite(page, inForm(`${NAME}${PASS}<div style="position:relative"><input id="p2" name="newpass" type="password" ${F}><div style="position:absolute;inset:0;pointer-events:auto"></div></div><button id="go">Continue</button>`));
    await fillAll(page, { user: 'dana', pass: 'dana-1', p2: 'sam-new' });
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([]);
});

const nextFrame = (page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const DECOYS = { 'above the page': 'position:absolute;top:-500px', 'fixed below the window': 'position:fixed;top:2000px', 'fixed above the window': 'position:fixed;top:-300px' };
for (const [ place, style ] of Object.entries(DECOYS)) test(`Keys the page moves to a password field ${place} are never sent as a password`, async ({ page }) => {
    await loadSite(page, inForm(`<input id="note" name="note" ${F}><input id="decoy" name="decoy" type="password" style="${style};left:20px;width:240px;height:28px"><button id="go">Continue</button>`));
    await page.evaluate(() => document.getElementById('note').addEventListener('keydown', () => document.getElementById('decoy').focus({ preventScroll: true })));
    await page.locator('#note').click();
    await page.keyboard.type('a private note');
    expect(await page.locator('#decoy').inputValue()).toBe('a private note');
    await nextFrame(page);
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([]);
});

test('A password typed out of view is sent with the username shown at its keystroke, and not with one a script put there after', async ({ page }) => {
    for (const [ script, expected ] of [ [ false, [ 'login|dana|made-up-1' ] ], [ true, [] ] ] as const) {
        await loadSite(page, inForm(`${NAME.replace('id=', 'value="dana" id=')}<input id="remember" type="checkbox"><div style="height:1200px"></div>${PASS}<button id="go">Continue</button>`));
        if (script) {
            await page.evaluate(() => document.getElementById('pass').addEventListener('input', () => ((document.getElementById('user') as HTMLInputElement).value = 'sam')));
        }
        await page.locator('#remember').check();
        await typeOutOfView(page, { pass: 'made-up-1' });
        await nextFrame(page);
        await page.locator('#go').click();
        expect(await sent(page)).toEqual(expected);
    }
});

const NAME_HIDDEN = {
    hidden: () => { document.getElementById('one').hidden = true; },
    covered: () => document.getElementById('one').insertAdjacentHTML('beforeend', '<div style="position:absolute;inset:0;background:#fff"></div>'),
    faded: () => { document.getElementById('one').style.opacity = '0'; },
    removed: () => document.getElementById('one').remove(),
    'moved above and hidden': () => { const one = document.getElementById('one'); document.getElementById('user').before(one); one.hidden = true; },
    'moved above': () => document.getElementById('user').before(document.getElementById('one')),
    disabled: () => { (document.getElementById('u2') as HTMLInputElement).disabled = true; },
    'moved off': () => { document.getElementById('one').style.top = '-900px'; },
    'turned into a button': () => { (document.getElementById('u2') as HTMLInputElement).type = 'button'; },
};
const [ , JOIN_NAME, JOIN_PASSWORDS ] = JOIN.match(/(<input id="u2"[^>]*>)(.*)/s);
for (const [ change, apply ] of Object.entries(NAME_HIDDEN)) test(`A sign-up whose typed name the page has ${change} is not sent with another name`, async ({ page }) => {
    const fields = (passwords: string) => `${NAME}<div id="one" style="position:relative">${JOIN_NAME}</div><div id="step">${passwords}</div>`;
    const later = async () => page.evaluate(html => (document.getElementById('step').innerHTML = html), JOIN_PASSWORDS);
    const one = JOIN_PASSWORDS.replace(/<input id="p3".*/s, '');
    for (const [ body, act ] of [ [ inForm(`${fields(JOIN_PASSWORDS)}<button id="go">Continue</button>`), null ], [ fields(JOIN_PASSWORDS), null ], [ fields(''), later ],
        [ inForm(`${fields(one)}<button id="go">Continue</button><button>Sign in</button>`), null ], [ fields(one), null ] ] as const) {
        for (const names of [ { user: 'dana', u2: 'sam' }, { u2: 'sam', user: 'dana' } ]) {
            await loadSite(page, body);
            await fillAll(page, names);
            await page.evaluate(apply);
            await act?.();
            const passwords = act || body.includes('id="p3"') ? { p2: 'sam-new', p3: 'sam-new' } : { p2: 'sam-new' };
            await fillAll(page, passwords);
            await page.locator(`#${Object.keys(passwords).at(-1)}`).press('Enter');
            expect.soft(await sent(page), `${body} ${Object.keys(names)}`).toEqual([]);
        }
    }
});

for (const [ order, names ] of [ [ 'last', { user: 'dana', u2: 'sam' } ], [ 'first', { u2: 'sam', user: 'dana' } ] ] as const) test(`A sign-up whose name, typed ${order}, the page removes never updates the login of another name still shown`, async ({ context }) => {
    const r = await run(context, inForm(`${NAME}<div id="one">${JOIN_NAME}</div>${JOIN_PASSWORDS}<button id="go">Continue</button>`), { keypaste: { logins: [ 'dana' ] }, act: async r => {
        await fillAll(r.tab, names);
        await r.tab.evaluate(NAME_HIDDEN.removed);
        await fillAll(r.tab, { p2: 'sam-new', p3: 'sam-new' });
        await r.tab.locator('#go').click();
    } });
    expect(r.bar).toBeNull();
    expect(r.received.join()).not.toContain('dana');
});

for (const type of [ 'number', 'url', 'search' ]) test(`A sign-up whose name, typed in a ${type} field, the page hides is not sent with another name`, async ({ page }) => {
    await loadSite(page, inForm(`${NAME}<div id="one">${JOIN_NAME.replace('<input', `<input type="${type}"`)}</div>${JOIN_PASSWORDS}<button id="go">Continue</button>`));
    await fillAll(page, { user: 'dana', u2: '1234' });
    await page.evaluate(NAME_HIDDEN.hidden);
    await fillAll(page, { p2: 'sam-new', p3: 'sam-new' });
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([]);
});

test('A sign-in whose button says so is sent though the page has hidden another name typed in it', async ({ page }) => {
    const form = inForm(`${NAME}<div id="one">${JOIN_NAME}</div>${PASS}<button id="go">Log in</button><button>Continue</button>`);
    const sends = { click: () => page.locator('#go').click(), Enter: () => page.locator('#pass').press('Enter') };
    for (const [ body, send ] of [ [ form, sends.click ], [ form, sends.Enter ], [ form.replace(/<\/?form[^>]*>/g, '').replace('id="go"', 'id="go" type="button"'), sends.click ] ] as const) {
        await loadSite(page, body);
        await fillAll(page, { user: 'dana', u2: 'unrelated' });
        await page.evaluate(NAME_HIDDEN.hidden);
        await fillAll(page, { pass: 'made-up-1' });
        await send();
        expect(await sent(page)).toEqual([ 'login|dana|made-up-1' ]);
    }
});

test('A sign-up in steps is sent with the name its last step shows, though the page has hidden an earlier step\'s', async ({ page }) => {
    await loadSite(page, inForm(`<div id="one"><input id="email" name="email" type="email" ${F}></div>${JOIN}<button id="go">Create account</button>`));
    await fillAll(page, { email: 'dana@site.test' });
    await page.evaluate(NAME_HIDDEN.hidden);
    await fillAll(page, SAM);
    await page.locator('#go').click();
    expect(await sent(page)).toEqual([ 'new|sam|sam-new' ]);
});

test('An ordinary sign-up with a second name typed in it is sent, on screen, scrolled away or disabled as it is sent', async ({ page }) => {
    const display = `<input id="display" name="display" ${F}>`;
    const email = `<input id="email" name="email" type="email" ${F}>`;
    const gap = '<div style="height:900px"></div>';
    for (const [ html, username ] of [ [ `${display}${email}`, 'dana@site.test' ], [ `${email}${display}`, 'Dana' ], [ `${display}${gap}${email}`, 'dana@site.test' ], [ `${display}${email}${gap}`, 'dana@site.test' ] ]) {
        for (const disabling of [ false, true ]) {
            await loadSite(page, inForm(`${html}${JOIN_PASSWORDS}<button id="go">Create account</button>`));
            await fillAll(page, { display: 'Dana', email: 'dana@site.test', p2: 'made-up-1', p3: 'made-up-1' });
            if (disabling) {
                await page.evaluate(disableAtPress);
            }
            await page.locator('#go').click();
            expect.soft(await sent(page), `${html}${disabling}`).toEqual([ `new|${username}|made-up-1` ]);
        }
    }
});

const ACCOUNTS = 'https://accounts.site.test';
// A sign-in typed on accounts.site.test, which leads to action.
const fromAccounts = async (context: BrowserContext, action: string, { pages = {}, keypaste = {}, body = signIn(action) }: { pages?: Record<string, Site>, keypaste?: Keypaste, body?: string } = {}) => {
    const r = await start(context, { [`${ACCOUNTS}/`]: { body }, [action]: DONE, ...pages }, keypaste);
    await r.open(`${ACCOUNTS}/`);
    await r.typeIn();
    await r.tab.locator('#go').click();
    return { ...r, bar: await r.barAfter() };
};
const barText = (r: Run) => r.tab.locator('.kpxc-bar--visible').textContent();

test('A sign-in that moves to another address of its site is offered there, and named and saved for the address it was typed on', async ({ context }) => {
    const r = await fromAccounts(context, `${HOME}/welcome`);
    expect(r.tab.url()).toContain(`${HOME}/welcome`);
    expect(r.bar).toBe(SAVE);
    expect(await barText(r)).toContain(message('barSaveTitle', [ 'accounts.site.test' ]));
    expect(await barText(r)).toContain(message('barTypedOn', [ 'accounts.site.test' ]));
    expect(await lookups(r)).toBe(1);
    expect(r.received.join()).not.toContain('made-up-1');
    await r.answer(SAVE);
    await expect.poll(() => r.bg.evaluate(() => window.written)).toEqual([
        [ 'set-login', `${ACCOUNTS}/`, `${HOME}/welcome`, { login: 'dana', password: 'made-up-1', answer: 'save' } ],
    ]);
    expect(await r.held()).toBe(false);
});

test('A login is looked up for the address it was typed on, though the first page to ask is on another', async ({ context }) => {
    const r = await start(context, { [`${ACCOUNTS}/`]: { body: signIn(`${HOME}/welcome`) }, [`${HOME}/welcome`]: DONE });
    await r.bg.evaluate(() => {
        const ask = keepass.ask;
        window.asked = [];
        keepass.ask = (action, tab, data) => (window.asked.push(data.url), ask(action, tab, data));
    });
    await r.open(`${ACCOUNTS}/`);
    await r.typeIn();
    await r.tab.locator('#go').click();
    expect(await r.barAfter()).toBe(SAVE);
    expect(await r.bg.evaluate(() => window.asked)).toEqual([ `${ACCOUNTS}/` ]);
});

test('The address a moved login was typed on is shown whole, however long', async ({ context }) => {
    const long = `https://${'accounts-and-sign-in.'.repeat(5)}site.test`;
    const r = await start(context, { [`${long}/`]: { body: signIn(`${HOME}/welcome`) }, [`${HOME}/welcome`]: DONE });
    await r.open(`${long}/`);
    await r.typeIn();
    await r.tab.locator('#go').click();
    expect(await r.barAfter()).toBe(SAVE);
    const address = r.tab.locator('.kpxc-bar__address');
    await expect(address).toHaveText(message('barTypedOn', [ new URL(long).host ]));
    expect(await address.evaluate(line => line.scrollWidth <= line.clientWidth)).toBe(true);
});

test('A login typed on a sibling address never updates the real one from the page it moves to, only where it was typed', async ({ context }) => {
    const evil = 'https://evil.example.com';
    const real = 'https://example.com/welcome';
    const body = `<form action="${real}"><input id="user" autocomplete="username" ${F}><input id="old" type="password" autocomplete="current-password" ${F}>
        <input id="new" name="new" type="password" autocomplete="new-password" ${F}><button id="go">Change password</button></form>`;
    const r = await start(context, { [`${evil}/`]: { body }, [real]: DONE }, { logins: [ 'dana' ] });
    await r.open(`${evil}/`);
    await fillAll(r.tab, { user: 'dana', old: 'made-up-old', new: 'made-up-new' });
    await r.tab.locator('#go').click();
    expect(await r.barAfter()).toBeNull();
    expect(r.tab.url()).toContain(real);
    expect(await r.held()).toBe(true);

    await r.open(`${evil}/`);
    expect(await r.barAfter(1000)).toBe(message('barUpdate'));
    await expect(r.tab.locator('.kpxc-bar__address')).toHaveText('site.test');
    expect(await r.bg.evaluate(() => window.written)).toEqual([]);
});

test('An offer follows a move to another address of the site and back, which names the site alone again', async ({ context }) => {
    const r = await fromAccounts(context, `${HOME}/welcome`);
    expect(r.bar).toBe(SAVE);
    await r.open(`${ACCOUNTS}/`);
    expect(await r.barAfter(1000)).toBe(SAVE);
    await expect(r.tab.locator('.kpxc-bar__address')).toHaveText('site.test');
    await r.open(`${HOME}/welcome`);
    await r.answer(message('barNotNow'));
    for (const address of [ `${ACCOUNTS}/`, `${HOME}/welcome` ]) {
        await r.open(address);
        expect(await r.barAfter(1000)).toBeNull();
    }
    expect(await lookups(r)).toBe(1);
});

test('Five pages in all may show an offer, whichever addresses of the site they are on', async ({ context }) => {
    const r = await fromAccounts(context, `${HOME}/welcome`);
    const shown = [ r.bar ];
    for (const address of [ `${ACCOUNTS}/`, `${HOME}/welcome`, `${ACCOUNTS}/`, `${HOME}/welcome`, `${ACCOUNTS}/` ]) {
        await r.open(address);
        shown.push(await r.barAfter(600));
    }
    expect(shown).toEqual([ SAVE, SAVE, SAVE, SAVE, SAVE, null ]);
});

test('A sign-in that passes through another site is not offered back on its own', async ({ context }) => {
    const r = await fromAccounts(context, 'https://other.test/provider', { pages: {
        'https://other.test/provider': { body: `Signing in<script>setTimeout(() => location.replace("${HOME}/welcome"), 300)</script>` }, [`${HOME}/welcome`]: DONE } });
    expect(r.tab.url()).toContain(`${HOME}/welcome`);
    expect(r.bar).toBeNull();
    expect(await r.held()).toBe(false);
});

test('A sign-in that moves from https to http is dropped, there and back on https', async ({ context }) => {
    // By script, since Firefox asks the person before a form on https is sent to http.
    const body = `${staying(signIn())}<script>document.getElementById('go').addEventListener('click', () => setTimeout(() => location.assign('http://site.test/welcome'), 300))</script>`;
    const r = await start(context, { [`${ACCOUNTS}/`]: { body }, 'http://site.test/welcome': DONE, [`${HOME}/welcome`]: DONE });
    await r.open(`${ACCOUNTS}/`);
    await r.typeIn();
    await r.tab.locator('#go').click();
    await r.tab.waitForURL('http://site.test/**');
    expect(r.log.join()).toContain('remember_submitted_login accounts.site.test/ -> true');
    await expect.poll(() => r.held()).toBe(false);
    await r.open(`${HOME}/welcome`);
    expect(await r.barAfter(1000)).toBeNull();
});

test('A sign-in on a shared host is not offered on its neighbour', async ({ context }) => {
    const r = await start(context, { 'https://alice.github.io/': { body: signIn('https://sam.github.io/') }, 'https://sam.github.io/': DONE });
    await r.open('https://alice.github.io/');
    await r.typeIn();
    await r.tab.locator('#go').click();
    expect(await r.barAfter()).toBeNull();
    expect(r.tab.url()).toContain('sam.github.io');
    expect(await r.held()).toBe(false);
});

test('A sign-in in a frame on another address of the site is not offered', async ({ context }) => {
    const r = await start(context, { [`${HOME}/`]: { body: `<iframe id="i" src="${ACCOUNTS}/" width="400" height="300"></iframe>` }, [`${ACCOUNTS}/`]: { body: staying(signIn()) } });
    await r.open(`${HOME}/`);
    const frame = r.tab.frameLocator('#i');
    await frame.locator('#user').fill('dana');
    await frame.locator('#pass').fill('made-up-1');
    await frame.locator('#go').click();
    expect(await r.barAfter()).toBeNull();
    expect(await r.held()).toBe(false);
});

// RubyGems' sign-up as its page writes it, each field's own names, labels and marks kept.
const RUBYGEMS = {
    name: `<label for="user_full_name">Full name</label><input type="text" name="user[full_name]" id="user_full_name" ${F}>`,
    email: `<label for="user_email">Email address</label><input required type="email" name="user[email]" id="user_email" ${F}>`,
    handle: `<label for="user_handle">Username</label><input required type="text" name="user[handle]" id="user_handle" ${F}>`,
    password: `<label for="user_password">Password</label><input autocomplete="new-password" required type="password" name="user[password]" id="user_password" ${F}>`,
};
const RUBYGEMS_TYPED = { user_full_name: 'Dana Example', user_email: 'dana@site.test', user_handle: 'dana', user_password: 'made-up-1' };
const signUp = (html: string) => inForm(`${html}<button id="go">Sign up</button>`);
const sentLogin = async (page) => {
    await afterAnswers(page);
    return (await sentWith(page, REMEMBERED)).map(([ { username, email } ]) => ({ username, email }));
};
// Fills what is there to fill, in the page's order, and sends the form.
const signUpWith = async (page, values: Record<string, string>) => {
    await fillAll(page, values);
    await page.locator('#go').click();
    return sentLogin(page);
};

for (const order of [ [ 'name', 'email', 'handle' ], [ 'name', 'handle', 'email' ], [ 'email', 'handle', 'name' ], [ 'handle', 'email', 'name' ], [ 'email', 'name', 'handle' ] ]) {
    test(`RubyGems' sign-up, with its fields as ${order.join(', ')}, is sent with its username, and its email beside it`, async ({ page }) => {
        await loadSite(page, signUp(`${order.map(field => RUBYGEMS[field]).join('')}${RUBYGEMS.password}`));
        expect(await signUpWith(page, RUBYGEMS_TYPED)).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
    });
}

const EMAIL = `<input id="email" name="email" type="email" ${F}>`;
const NEW = `<input id="new" type="password" autocomplete="new-password" ${F}>`;
const labelled = (label: string, attributes = '') => `<label>${label} <input id="other" ${attributes} ${F}></label>`;
for (const [ what, field ] of Object.entries({
    'marked as the username': labelled('Nom public', 'autocomplete="username"'), 'labelled User name': labelled('User name'), 'labelled Choose a username': labelled('Choose a username (3 to 20 letters)'),
    'labelled Username, though its code says workspace': labelled('Username', 'name="workspace_handle"'), 'labelled Create a username, not a real name': labelled('Create a username', 'placeholder="Don\'t use your real name"'),
    'labelled Login': labelled('Login'), 'labelled Handle': labelled('Your handle:'), 'with the placeholder Username': labelled('', 'placeholder="Username"'), 'read out as Username': labelled('', 'aria-label="Username"'),
    ...Object.fromEntries([ 'Benutzername', 'Nombre de usuario', 'Nom d’utilisateur', 'Identifiant *', 'Nome utente', 'Nome de usuário', 'Gebruikersnaam (verplicht)', 'Nazwa użytkownika', 'Användarnamn', 'Brugernavn', 'Brukernavn',
        'Имя пользователя', 'Логин:', 'Kullanıcı adı', 'ユーザー名', 'ログイン', 'ユーザーID', '사용자 이름', '아이디', '用户名', '使用者名稱' ].map(label => [ `labelled ${label}`, labelled(label) ])),
})) {
    test(`Above the email, a field ${what} is the username`, async ({ page }) => {
        await loadSite(page, signUp(`${field}${EMAIL}${NEW}`));
        expect(await signUpWith(page, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' })).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
    });
}

// Above the email none of these takes its place, whatever the page's code calls them. Below it, an address comes before what is labelled as a
// person's own name, a group's name does not count, and the rest stay the username as the last name field.
const CODED = 'name="username"';
for (const [ what, attributes, below ] of [
    ...[ 'Name', 'Full name', 'First name', 'Last name', 'Display name', 'Nickname', 'Name (optional)', 'Name (required)', 'Enter your name', 'What\'s your name?', 'Contact person', 'Nom', 'Nombre completo', 'Imię i nazwisko', 'お名前', 'Ihr Name', '' ]
        .map(label => [ label, CODED, [ 'Name', 'Full name', 'First name', 'Last name', 'Display name', 'Nickname' ].includes(label) ? 'dana@site.test' : 'Dana' ]),
    [ 'Name', 'name="user[name]"', 'dana@site.test' ],
    ...[ 'Company username', 'Company name', 'Organization account name', 'Store name', 'Parent\'s username', 'Team handle' ].map(label => [ label, CODED, 'dana@site.test' ]),
    [ 'Twitter username', 'name="twitter_username"', 'Dana' ], [ 'Username of the friend who invited you', 'name="referrer"', 'Dana' ], [ 'We never show your login to anyone', '', 'Dana' ],
]) {
    test(`A field labelled ${what || 'nothing'}, with ${attributes || 'no name'}, does not take the email's place as the username`, async ({ page }) => {
        for (const [ html, expected ] of [ [ `${labelled(what, attributes)}${EMAIL}${NEW}`, 'dana@site.test' ], [ `${EMAIL}${labelled(what, attributes)}${NEW}`, below ] ]) {
            await loadSite(page, signUp(html));
            expect((await signUpWith(page, { other: 'Dana', email: 'dana@site.test', new: 'made-up-1' })).map(login => login.username)).toEqual([ expected ]);
        }
    });
}

// Sign-ups with the labels and names their sites give the fields, in their order.
const typedIn = (label: string, name: string, id: string) => `<label>${label} <input id="${id}" name="${name}" ${F}></label>`;
for (const [ site, html, username ] of [
    [ 'GitLab', `${typedIn('First name', 'new_user[first_name]', 'first')}${typedIn('Last name', 'new_user[last_name]', 'last')}${typedIn('Username', 'new_user[username]', 'other')}${EMAIL}`, 'dana' ],
    [ 'Discord', `${EMAIL}${typedIn('Display Name', 'global_name', 'first')}${typedIn('Username', 'username', 'other')}`, 'dana' ],
    [ 'Discourse', `${EMAIL}${typedIn('Username', 'new-account-username', 'other')}${typedIn('Name (optional)', 'new-account-name', 'first')}`, 'dana' ],
    [ 'phpBB', `${typedIn('Username:', 'username', 'other')}${EMAIL}`, 'dana' ],
    [ 'one whose email is a text field above a display name', `${typedIn('Email', 'email', 'mail')}${typedIn('Display name', 'display', 'first')}`, 'dana@site.test' ],
]) {
    test(`A sign-up as ${site} asks for it is sent with ${username}`, async ({ page }) => {
        await loadSite(page, signUp(`${html}${NEW}`));
        const typed = { first: 'Dana', last: 'Example', other: 'dana', email: 'dana@site.test', mail: 'dana@site.test' };
        expect((await signUpWith(page, { ...Object.fromEntries(Object.entries(typed).filter(([ id ]) => html.includes(`id="${id}"`))), new: 'made-up-1' })).map(login => login.username)).toEqual([ username ]);
    });
}

// The person's own email counts whatever it is called, and a username's label holds beside words of a person's name.
const FIELD = (id: string, label: string, attributes = '') => `<label>${label} <input id="${id}" ${attributes} ${F}></label>`;
const MAIL = (label: string, attributes = 'type="email" name="email"') => FIELD('mail', label, attributes);
const PHONE = FIELD('other', 'Phone', 'type="tel" name="phone"');
for (const [ what, html, other, username ] of [
    [ 'Phone and School email', `${PHONE}${MAIL('School email')}`, '5551234567', 'dana@site.test' ],
    [ 'Phone and an email whose code says group', `${PHONE}${MAIL('Email').replace('name="email"', 'name="input-group-email"')}`, '5551234567', 'dana@site.test' ],
    [ 'Contact person and Business email', `${labelled('Contact person')}${MAIL('Business email')}`, 'Dana Example', 'dana@site.test' ],
    [ 'Nom and an email the code calls the company\'s', `${labelled('Nom')}${MAIL('E-mail', 'type="email" name="company[email]"')}`, 'Dana Example', 'dana@site.test' ],
    [ 'Full name and Company email as a text field', `${labelled('Full name')}${MAIL('Company email', 'name="company_email"')}`, 'Dana Example', 'dana@site.test' ],
    [ 'Business email alone', MAIL('Business email'), '', 'dana@site.test' ],
    [ 'Company name alone', labelled('Company name', 'name="company"'), 'acme', 'acme' ],
    [ 'a Username its code calls the team\'s alone', labelled('Username', 'name="team_username"'), 'dana', 'dana' ],
    [ 'an email and Create a username, which should not be the real name', `${MAIL('Email')}${labelled('Create a username', 'placeholder="Don\'t use your real name"')}`, 'dana', 'dana' ],
    [ 'an email and Pick a username, which is the display name', `${MAIL('Email')}${labelled('Pick a username (this is your display name)')}`, 'dana', 'dana' ],
    [ 'an email and Display name, which says the username is private', `${MAIL('Email')}${labelled('Display name (your username stays private)')}`, 'Dana', 'dana@site.test' ],
]) {
    test(`A sign-up with ${what} is sent with ${username}`, async ({ page }) => {
        await loadSite(page, signUp(`${html}${NEW}`));
        expect((await signUpWith(page, { ...(html.includes('id="other"') ? { other } : {}), ...(html.includes('id="mail"') ? { mail: 'dana@site.test' } : {}), new: 'made-up-1' }))
            .map(login => login.username)).toEqual([ username ]);
    });
}

const TYPED = { other: 'dana', mail: 'dana@site.test', extra: 'typed too' };
for (const [ what, html, username, empty ] of [
    [ 'Username and School', `${labelled('Username')}${FIELD('extra', 'School', 'name="school"')}`, 'dana' ],
    [ 'Username, Email and Mobile', `${labelled('Username')}${MAIL('Email')}${FIELD('extra', 'Mobile', 'name="m"')}`, 'dana' ],
    [ 'Username, Email and Friend code', `${labelled('Username')}${MAIL('Email')}${FIELD('extra', 'Friend code (optional)', 'name="ref"')}`, 'dana' ],
    [ 'Email, Username and an empty Referral username', `${MAIL('Email')}${labelled('Username')}${FIELD('extra', 'Referral username', 'name="ref"')}`, 'dana', 'extra' ],
    [ 'Email and a Username whose hint speaks of a first letter', `${MAIL('Email')}${labelled('Username', 'title="The first character must be a letter"')}`, 'dana' ],
    [ 'Create a username, with a first letter in brackets, and Email', `${labelled('Create a username (first character a letter)')}${MAIL('Email')}`, 'dana' ],
    [ 'Email and Login name', `${MAIL('Email')}${labelled('Login name')}`, 'dana' ],
    [ 'Nickname alone', labelled('Nickname'), 'dana' ],
    [ 'Email and a Username the team will see', `${MAIL('Email')}${labelled('Username (your team will see this)')}`, 'dana' ],
    [ 'Email and Choose a username, not the company\'s name', `${MAIL('Email')}${labelled('Choose a username (not your company name)')}`, 'dana' ],
    [ 'Email and a Username whose hint names a school', `${MAIL('Email')}${labelled('Username', 'placeholder="e.g. your school name"')}`, 'dana' ],
    [ 'Email and a Handle that is the shop\'s address', `${MAIL('Email')}${labelled('Handle (your shop\'s address)')}`, 'dana' ],
    [ 'Email and Username for your organization', `${MAIL('Email')}${labelled('Username for your organization')}`, 'dana@site.test' ],
    [ 'Email or username alone', MAIL('Email or username', 'name="login"'), 'dana@site.test' ],
    [ 'Company and Email', `${labelled('Company')}${MAIL('Email')}`, 'dana@site.test' ],
    [ 'an organization\'s email and Username', `${MAIL('Email', 'type="email" name="org_email"')}${labelled('Username')}`, 'dana' ],
]) {
    test(`A sign-up's username is ${username} with ${what}`, async ({ page }) => {
        await loadSite(page, signUp(`${html}${NEW}`));
        const typed = Object.fromEntries(Object.entries(TYPED).filter(([ id ]) => html.includes(`id="${id}"`) && id !== empty));
        expect((await signUpWith(page, { ...typed, new: 'made-up-1' })).map(login => login.username)).toEqual([ username ]);
    });
}

test('In every order of three fields, only a field labelled as the username takes the place of an email last above the password', async ({ page }) => {
    await loadSite(page, '<main></main>');
    const wrong = await page.evaluate(() => {
        const fields = { 'Phone': [ '5551234567', 'type="tel"' ], 'Name': [ 'Dana' ], 'Contact person': [ 'Dana' ], 'Nom': [ 'Dana', 'name="username"' ], 'Company': [ 'acme' ], 'Team handle': [ 'acme' ],
            'Email': [ 'dana@site.test', 'type="email"' ], 'School email': [ 'dana@school.test', 'type="email"' ], 'Work e-mail': [ 'dana@work.test', 'name="company"' ], 'Username': [ 'dana', 'name="team"' ] };
        const names = Object.keys(fields);
        const isEmail = (name) => /mail/.test(name.toLowerCase());
        const wrong = [];
        for (const order of names.flatMap(a => names.flatMap(b => names.map(c => [ a, b, c ]))).filter(order => new Set(order).size === 3)) {
            document.querySelector('main').innerHTML = `<form>${order.map(name => `<label>${name} <input ${fields[name][1] ?? ''} value="${fields[name][0]}" style="display:block;width:240px;height:28px"></label>`).join('')}
                <input id="new" type="password" autocomplete="new-password" style="display:block;width:240px;height:28px"></form>`;
            const inputs = [ ...document.querySelectorAll('main label input') ] as HTMLInputElement[];
            inputs.forEach(input => kpxcForm.namesGiven.set(input, input.value));
            const chosen = order[inputs.indexOf(kpxcNewPassword.usernameFor(document.getElementById('new'), { sent: true, kind: 'new' }))];
            const expected = order.includes('Username') ? 'Username' : isEmail(order[2]) ? order[2] : undefined;
            if (expected ? chosen !== expected : [ 'Company', 'Team handle' ].includes(chosen)) {
                wrong.push(`${order.join(', ')}: ${chosen}`);
            }
        }
        return wrong;
    });
    expect(wrong).toEqual([]);
});

const CURRENT = `<input id="current" type="password" autocomplete="current-password" ${F}>`;
const PREFILLED = EMAIL.replace('type=', 'value="dana@site.test" type=');
test('In a sign-in and a password change a field labelled Username above the email does not take its place, and one marked as it does', async ({ page }) => {
    const both = (attributes: string) => `${labelled('Username', attributes)}${EMAIL}`;
    for (const [ passwords, values ] of [ [ CURRENT, { current: 'made-up-1' } ], [ `${CURRENT}${NEW}`, { current: 'made-up-0', new: 'made-up-1' } ] ]) {
        await loadSite(page, inForm(`${both('name="username"')}${passwords}<button id="go">Continue</button>`));
        expect((await signUpWith(page, { email: 'dana@site.test', ...values })).map(login => login.username)).toEqual([ 'dana@site.test' ]);
    }
    await loadSite(page, inForm(`${both('name="username"')}${CURRENT}<button id="go">Continue</button>`));
    expect(await signUpWith(page, { other: 'acme', email: 'dana@site.test', current: 'made-up-1' })).toEqual([ { username: 'dana@site.test' } ]);
    await loadSite(page, inForm(`${both('autocomplete="username"')}${CURRENT}<button id="go">Continue</button>`));
    expect(await signUpWith(page, { other: 'dana', email: 'dana@site.test', current: 'made-up-1' })).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
    await loadSite(page, inForm(`${labelled('Company', 'autocomplete="username" name="company"')}${EMAIL}${CURRENT}<button id="go">Continue</button>`));
    expect(await signUpWith(page, { other: 'acme', email: 'dana@site.test', current: 'made-up-1' })).toEqual([ { username: 'dana@site.test' } ]);
});

test('A username the page filled in, or a script did as the person leaves the password, does not take the typed email\'s place', async ({ page }) => {
    for (const script of [ '', '<script>document.getElementById("new").onblur = () => { document.getElementById("other").value = "suggested"; };</script>' ]) {
        await loadSite(page, `${signUp(`${labelled('Username', script ? '' : 'autocomplete="username" value="trap"')}${EMAIL}${NEW}`)}${script}`);
        expect(await signUpWith(page, { email: 'dana@site.test', new: 'made-up-1' })).toEqual([ { username: 'dana@site.test' } ]);
    }
});

test('Outside a form, Enter in the email or in the username above it sends the sign-up with the username', async ({ page }) => {
    for (const id of [ 'email', 'other' ]) {
        await loadSite(page, `${labelled('Username')}${EMAIL}${NEW}`);
        await fillAll(page, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' });
        await page.locator(`#${id}`).press('Enter');
        expect(await sentLogin(page)).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
    }
});

test('A sign-up with an email alone, or a username left empty, is sent with the email', async ({ page }) => {
    for (const fields of [ EMAIL, `${labelled('Username (optional)')}${EMAIL}` ]) {
        await loadSite(page, signUp(`${fields}${NEW}`));
        expect(await signUpWith(page, { email: 'dana@site.test', new: 'made-up-1' })).toEqual([ { username: 'dana@site.test' } ]);
    }
});

test('An email marked as the username gives way to a field labelled Username, and beats one for a display name', async ({ page }) => {
    const marked = EMAIL.replace('type=', 'autocomplete="username" type=');
    for (const [ label, expected ] of [ [ 'Username', { username: 'dana', email: 'dana@site.test' } ], [ 'Public title', { username: 'dana@site.test' } ] ] as const) {
        await loadSite(page, signUp(`${marked}${labelled(label)}${NEW}`));
        expect(await signUpWith(page, { email: 'dana@site.test', other: 'dana', new: 'made-up-1' })).toEqual([ expected ]);
    }
});

for (const [ how, style ] of Object.entries({ 'hidden': 'display:none', 'placed off the page': 'position:absolute;left:-9999px', 'see-through': 'opacity:0', 'invisible': 'visibility:hidden' })) {
    test(`A field the page marks as the username but keeps ${how} never becomes it`, async ({ page }) => {
        await loadSite(page, signUp(`<div style="${style}"><input id="trap" name="username" autocomplete="username" value="trap" ${F}></div>${EMAIL}${NEW}`));
        expect(await signUpWith(page, { email: 'dana@site.test', new: 'made-up-1' })).toEqual([ { username: 'dana@site.test' } ]);
    });
}

test('The username of a sign-in above a sign-up with an email is never taken for it', async ({ page }) => {
    for (const passwords of [ `<input id="pass" type="password" ${F}>`, `<input id="pass" type="password" autocomplete="current-password" ${F}>` ]) {
        await loadSite(page, signUp(`<input id="user" autocomplete="username" ${F}>${passwords}<hr>${EMAIL}${NEW}`));
        expect((await signUpWith(page, { user: 'sam', email: 'dana@site.test', new: 'made-up-1' })).filter(login => login.username === 'sam')).toEqual([]);
        expect(await page.evaluate(() => kpxcNewPassword.usernameFor(document.getElementById('new'), { sent: true })?.id)).toBe('email');
    }
});

test('A username the person scrolled away, or a form disabled as it is sent, still gives the username and the email', async ({ page }) => {
    await loadSite(page, signUp(`${RUBYGEMS.handle}<div style="height:900px"></div>${RUBYGEMS.email}${RUBYGEMS.password}`));
    const { user_full_name: _, ...typed } = RUBYGEMS_TYPED;
    expect(await signUpWith(page, { user_handle: typed.user_handle, user_email: typed.user_email, user_password: typed.user_password })).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
    await loadSite(page, signUp(`${RUBYGEMS.handle}${RUBYGEMS.email}${RUBYGEMS.password}`));
    await fillAll(page, typed);
    await page.evaluate(disableAtPress);
    await page.locator('#go').click();
    expect(await sentLogin(page)).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
});

test('A sign-up in a shadow root is sent with its username and email', async ({ page }) => {
    await loadSite(page, '<div id="host"></div>');
    await page.evaluate(html => (document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = html), signUp(`${RUBYGEMS.handle}${RUBYGEMS.email}${RUBYGEMS.password}`));
    const { user_full_name: _, ...typed } = RUBYGEMS_TYPED;
    expect(await signUpWith(page, typed)).toEqual([ { username: 'dana', email: 'dana@site.test' } ]);
});

test('An email a script put there, or two the person typed, are not kept as the one beside the username', async ({ page }) => {
    await loadSite(page, signUp(`${RUBYGEMS.email.replace('required', 'value="script@site.test"')}${RUBYGEMS.handle}${RUBYGEMS.password}`));
    expect(await signUpWith(page, { user_handle: 'dana', user_password: 'made-up-1' })).toEqual([ { username: 'dana' } ]);
    await loadSite(page, signUp(`${RUBYGEMS.email}${EMAIL}${RUBYGEMS.handle}${RUBYGEMS.password}`));
    expect(await signUpWith(page, { user_email: 'dana@site.test', email: 'other@site.test', user_handle: 'dana', user_password: 'made-up-1' })).toEqual([ { username: 'dana' } ]);
});

const heldEmail = (r: Run) => r.bg.evaluate(() => page.submittedLogins.get(7)?.email);
test('A sign-up on one page is held with its email, offered and saved by its username, and keypaste is sent no email', async ({ context }) => {
    const { user_full_name: _, ...typed } = RUBYGEMS_TYPED;
    const r = await run(context, signUp(`${RUBYGEMS.email}${RUBYGEMS.handle}${RUBYGEMS.password}`), { act: async r => {
        await fillAll(r.tab, typed);
        await r.tab.locator('#go').click();
    } });
    expect(r.bar).toBe(SAVE);
    expect(await heldEmail(r)).toBe('dana@site.test');
    // What the page is told holds the username alone.
    expect(r.received.join()).toContain('"username":"dana"');
    expect(r.received.join()).not.toContain('dana@site.test');
    await r.answer(SAVE);
    await expect.poll(() => r.bg.evaluate(() => window.written.length)).toBe(1);
    expect(JSON.stringify(await r.bg.evaluate(() => window.written))).not.toContain('dana@site.test');
    expect(await r.held()).toBe(false);
});

test('A sign-up that asks for the email on one page and the username on the next is held with both', async ({ context }) => {
    const r = await run(context, `<form action="/two">${EMAIL}<button id="go">Continue</button></form>`, {
        pages: { [`${HOME}/two`]: { body: `<form action="/welcome">${RUBYGEMS.handle}${RUBYGEMS.password}<button id="go">Sign up</button></form>` } }, act: async r => {
            await r.tab.locator('#email').fill('dana@site.test');
            await r.tab.locator('#go').click();
            await r.tab.waitForURL('**/two?*');
            await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
            await fillAll(r.tab, { user_handle: 'dana', user_password: 'made-up-1' });
            await r.tab.locator('#go').click();
        } });
    expect(r.bar).toBe(SAVE);
    expect(await r.bg.evaluate(() => (({ username, email }) => ({ username, email }))(page.submittedLogins.get(7)))).toEqual({ username: 'dana', email: 'dana@site.test' });
});

const STEP_TWO = `<h1>Your account</h1><form action="/welcome">${RUBYGEMS.email}${RUBYGEMS.password}<button id="go">Sign up</button></form>`;
for (const [ what, first, expected ] of [
    [ 'a sign-up asked for', `<h1>Create your account</h1><form action="/two">${RUBYGEMS.handle}<button id="go">Continue</button></form>`, { username: 'dana', email: 'dana@site.test', nameGiven: false } ],
    [ 'a form that registers asked for', `<form action="/two" id="register">${RUBYGEMS.handle}<button id="go">Continue</button></form>`, { username: 'dana', email: 'dana@site.test', nameGiven: false } ],
    [ 'a sign-in asked for', `<h1>Sign in, or create an account</h1><form action="/two">${RUBYGEMS.handle}<button id="go">Continue</button></form>`, { username: 'dana@site.test', email: '', nameGiven: true } ],
    [ 'a page that says neither asked for', `<form action="/two">${RUBYGEMS.handle}<button id="go">Continue</button></form>`, { username: 'dana@site.test', email: '', nameGiven: true } ],
    [ 'a sign-up asked for as a display name', `<h1>Create your account</h1><form action="/two">${labelled('Display name', 'name="user_display_name"').replace('id="other"', 'id="user_handle"')}<button id="go">Continue</button></form>`, { username: 'dana@site.test', email: '', nameGiven: true } ],
] as const) {
    test(`Beside an email and password, the username ${what} on the page before is ${expected.username === 'dana' ? 'the login\'s, and asked about' : 'not taken'}`, async ({ context }) => {
        const r = await run(context, first, { keypaste: { features: [ 'saves' ] },
            pages: { [`${HOME}/two`]: { body: STEP_TWO }, [`${HOME}/welcome`]: { body: '<h1>Welcome</h1><a href="/out">Sign out</a>' } }, act: async r => {
                await r.tab.locator('#user_handle').fill('dana');
                await r.tab.locator('#go').click();
                await r.tab.waitForURL('**/two*');
                await r.tab.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
                await fillAll(r.tab, { user_email: 'dana@site.test', user_password: 'made-up-1' });
                await r.bg.evaluate(() => {
                    const remember = kpxcEvent.messageHandlers.remember_submitted_login;
                    kpxcEvent.messageHandlers.remember_submitted_login = async (...args) => {
                        const answer = await remember(...args);
                        window.heldLogin = (({ username, email, nameGiven }) => ({ username, email, nameGiven }))(page.submittedLogins.get(7));
                        return answer;
                    };
                });
                await r.tab.locator('#go').click();
            } });
        expect(await r.bg.evaluate(() => window.heldLogin)).toEqual(expected);
        if (!expected.nameGiven) {
            expect(r.bar).toBe(SAVE);
            expect(await r.bg.evaluate(() => window.written)).toEqual([]);
        }
        expect(JSON.stringify(await r.bg.evaluate(() => window.written)).includes('"dana@site.test"')).toBe(expected.nameGiven);
    });
}

const SIGNED_IN = { body: '<h1>Your orders</h1><p>Nothing here yet.</p><a href="/out">Sign out</a>' };
const ACCOUNT = (attributes: string) => `${labelled('Username', attributes)}${EMAIL}`;
const FILLED = `${labelled('Username', 'name="user[handle]" value="dana"')}${PREFILLED}`;
for (const [ what, html, values, logins, bar, written ] of [
    [ 'A sign-up whose email keypaste has a login under offers to update that one', `${ACCOUNT('')}${NEW}`, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' }, [ 'dana@site.test' ], 'barUpdateTitle', [] ],
    [ 'A sign-up whose email is one of several logins of the site is left to keypaste to match', `${ACCOUNT('')}${NEW}`, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' }, [ 'dana@site.test', 'other' ], 'barChoose', [] ],
    [ 'A sign-up whose username keypaste has, and not its email, offers to update that one', `${ACCOUNT('')}${NEW}`, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' }, [ 'dana' ], 'barUpdateTitle', [] ],
    [ 'A sign-in by a marked username offers nothing where keypaste has a login under the email typed beside it', `${ACCOUNT('autocomplete="username"')}${CURRENT}`, { other: 'dana', email: 'dana@site.test', current: 'made-up-1' }, [ 'dana@site.test' ], null, [] ],
    [ 'A sign-in with a company\'s username beside a known email offers nothing', `${labelled('Company username', 'name="company_username"')}${EMAIL}${CURRENT}`, { other: 'acme', email: 'dana@site.test', current: 'made-up-1' }, [ 'dana@site.test' ], null, [] ],
    [ 'A profile confirmed by its password, for a known email, offers nothing', `${FILLED}${CURRENT}`, { current: 'made-up-1' }, [ 'dana@site.test' ], null, [] ],
    [ 'A password change beside a known email offers to update it', `${FILLED}${CURRENT}${NEW}`, { current: 'made-up-0', new: 'made-up-1' }, [ 'dana@site.test' ], 'barUpdateTitle', [] ],
    [ 'A sign-up to a workspace keypaste has the name of is saved under the email', `${labelled('Workspace', 'name="workspace_handle"')}${EMAIL}${NEW}`, { other: 'acme', email: 'dana@site.test', new: 'made-up-1' }, [ 'acme' ], 'barSaved', [ 'dana@site.test' ] ],
    [ 'A sign-up with a phone number and a school email is saved under the email', `${labelled('Phone', 'type="tel" name="phone"')}${EMAIL.replace('<input', '<label for="email">School email</label><input')}${NEW}`, { other: '5551234567', email: 'dana@site.test', new: 'made-up-1' }, [], 'barSaved', [ 'dana@site.test' ] ],
    [ 'A sign-in marked as a new password, with a business email keypaste has, offers to update it', `${EMAIL.replace('<input', '<label for="email">Business email</label><input')}${NEW}`, { email: 'dana@site.test', new: 'made-up-1' }, [ 'dana@site.test' ], 'barUpdateTitle', [] ],
    [ 'A sign-up whose username and email keypaste both has is left to keypaste to match', `${ACCOUNT('')}${NEW}`, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' }, [ 'dana@site.test', 'dana' ], 'barChoose', [] ],
    [ 'A sign-up with a person\'s name its code calls username is saved under the email', `${labelled('Nom', 'name="username"')}${EMAIL}${NEW}`, { other: 'Dana Example', email: 'dana@site.test', new: 'made-up-1' }, [], 'barSaved', [ 'dana@site.test' ] ],
] as const) {
    test(what, async ({ context }) => {
        const r = await run(context, `<form action="/welcome">${html}<button id="go">Continue</button></form>`, { keypaste: { features: [ 'saves' ], logins: [ ...logins ] }, pages: { [`${HOME}/welcome`]: SIGNED_IN }, wait: 0,
            act: async r => {
                await fillAll(r.tab, values);
                await r.tab.locator('#go').click();
                await r.tab.waitForURL('**/welcome*');
            } });
        if (bar) {
            await expect(r.tab.locator('.kpxc-bar--visible')).toContainText(message(bar), { timeout: 15000 });
        } else {
            // Past the two seconds a page must hold its answer.
            await r.tab.waitForTimeout(3000);
            await expect(r.tab.locator('.kpxc-bar--visible')).toHaveCount(0);
        }
        expect(await r.bg.evaluate(() => window.written.map(args => args[3].login))).toEqual(written);
    });
}

test('Update on a sign-up whose email keypaste has a login under goes to that login', async ({ context }) => {
    const r = await run(context, `<form action="/welcome">${ACCOUNT('')}${NEW}<button id="go">Sign up</button></form>`, { keypaste: { logins: [ 'dana@site.test' ] }, act: async r => {
        await fillAll(r.tab, { other: 'dana', email: 'dana@site.test', new: 'made-up-1' });
        await r.tab.locator('#go').click();
    } });
    await r.answer(message('barUpdate'));
    await expect.poll(() => r.bg.evaluate(() => window.written.map(args => [ args[3].answer, args[3].uuid ]))).toEqual([ [ 'update', 'u0' ] ]);
});
