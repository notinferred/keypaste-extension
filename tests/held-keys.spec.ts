import { test, expect, Page } from '@playwright/test';
import { background } from './relay-harness';
import { CONTENT_SCRIPTS, loadSite, message, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
// The page listens for whatever a key brings it, at the window and before keypaste's other scripts.
const PAGE = `<form onsubmit="event.preventDefault()"><input id="username" autocomplete="username" ${FIELD}><input id="password" type="password" ${FIELD}></form><p id="text">Text</p>
<script>
    window.heard = [];
    for (const type of [ 'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'paste' ]) {
        window.addEventListener(type, e => window.heard.push(type + ' ' + (e.key ?? e.data ?? '')), true);
    }
</script>`;
const UNLOCK = [ 'list_logins', 'open_generator', 'unlock_keypaste', 'await_unlock', 'answer_save_offer' ];
// The person's own acts, the answer and the time end the hold; what a page can bring about by itself does not.
const waiting = { list_logins: { state: 'locked', entries: [], lockedVaults: [] }, open_generator: { state: 'locked' } };

// The page with a locked keypaste, whose answer to the person's press on Unlock comes only by answerUnlock or failUnlock.
const site = async (page: Page, answers: Record<string, unknown> = {}) => {
    await loadSite(page, PAGE, { ...waiting, ...answers });
    await page.evaluate(unlocking => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => {
            const isPress = unlocking.includes(m.action) && (![ 'list_logins', 'open_generator' ].includes(m.action) || m.args.at(-1)?.unlock);
            return isPress ? new Promise((resolve, reject) => Object.assign(window, { pressed: m.action, answerUnlock: resolve, failUnlock: () => reject(new Error('gone')) })) : send(m);
        };
    }, UNLOCK);
};
const list = (page: Page) => page.locator('.kpxcAutocomplete-container--visible');
const openList = async (page: Page) => {
    await page.locator('#username').click();
    // The list stands in a dialog the field is in.
    await page.locator('[data-keypaste-ready]').first().waitFor({ state: 'attached' });
};
const button = (page: Page) => page.getByRole('button', { name: message('loginListUnlock'), exact: true });
const pressed = (page: Page) => page.waitForFunction(() => window.pressed !== undefined);
const pressUnlock = async (page: Page) => {
    await openList(page);
    await button(page).click();
    await pressed(page);
    await page.evaluate(() => { window.heard = []; });
};
const heard = (page: Page) => page.evaluate(() => window.heard);
const username = (page: Page) => page.locator('#username');
const focused = (page: Page) => page.evaluate(() => document.activeElement?.id ?? '');

const ended = (page: Page) => page.waitForFunction(() => kpxcHeldKeys.held === undefined);

// A frame of the page with the same form, whose scripts reach the page's as the background has them do.
const addFrame = async (page: Page) => {
    await page.evaluate(() => { document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame', width: 400, height: 250 })); });
    await expect.poll(() => page.frames().length).toBe(2);
    const child = page.frames()[1];
    await child.waitForLoadState();
    for (const script of CONTENT_SCRIPTS.filter(script => !script.includes('chromium') && ![ 'content/menu-target.js', 'content/held-keys.js' ].includes(script))) {
        await child.addScriptTag({ path: `src/${script}` });
    }
    await child.evaluate(() => {
        const send = browser.runtime.sendMessage;
        browser.runtime.sendMessage = m => (m.action === 'page_has_keyboard' ? window.parent.runtimeListeners[0]({ action: 'has_keyboard' }) : send(m));
    });
    return child;
};

const expectHeld = async (page: Page) => {
    await page.keyboard.type('Pa s1');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    expect(await heard(page)).toEqual([]);
    await expect(username(page)).toHaveValue('');
};
const expectGivenBack = async (page: Page, expected = 'back') => {
    await expect.poll(() => focused(page)).toBe('username');
    await page.keyboard.type('back');
    await expect(username(page)).toHaveValue(expected);
    expect(await heard(page)).toContain('keydown b');
};

test('From the press on Unlock in the list the page gets no key, until keypaste answers', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await expect(list(page)).toContainText(message('unlockingInKeypaste'));
    await expectHeld(page);

    await page.evaluate(() => window.answerUnlock({ state: 'unlocked', entries: [ { login: 'dana', name: 'Site', uuid: 'u1' } ], lockedVaults: [], site: 'site.test', warning: '' }));
    await expectGivenBack(page);
});

test('Enter on Unlock in the list holds the keys as a click does', async ({ page }) => {
    await site(page);
    await openList(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await pressed(page);
    await page.evaluate(() => { window.heard = []; });
    await expectHeld(page);
});

for (const [ how, end ] of [
    [ 'a refusal', () => window.answerUnlock({ state: 'refused', entries: [] }) ],
    [ 'an unlock that did not come', () => window.answerUnlock({ state: 'locked', entries: [] }) ],
    [ 'a connection that is gone', () => window.failUnlock() ],
] as [ string, () => void ][]) {
    test(`The page has its keys back after ${how}`, async ({ page }) => {
        page.on('pageerror', () => {});
        await site(page);
        await pressUnlock(page);
        await expectHeld(page);
        await page.evaluate(end);
        await expectGivenBack(page);
    });
}

test('Escape gives the page its keys back and closes the list, unheard by the page', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await expectHeld(page);
    await page.keyboard.down('Escape');
    expect(await heard(page)).toEqual([]);
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    expect(await heard(page)).toEqual([]);
    await expect(list(page)).toHaveCount(0);
    await expectGivenBack(page);
});

test('A click in the page gives it its keys back, and one on what keypaste draws does not', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await list(page).getByText(message('unlockingInKeypaste')).click();
    await expectHeld(page);
    await username(page).click();
    await expectGivenBack(page);
});

for (const [ how, act ] of [
    [ 'fades itself, which closes the list', () => { document.documentElement.style.opacity = '0.01'; } ],
    [ 'closes the dialog the list is in', () => document.querySelector('dialog').close() ],
    [ 'takes its field away', () => { const next = document.createElement('input'); next.id = 'username'; username.replaceWith(next); next.focus(); } ],
] as [ string, () => void ][]) {
    test(`A page that ${how} gets no key`, async ({ page }) => {
        await site(page);
        await page.evaluate(() => {
            const dialog = document.createElement('dialog');
            document.body.prepend(dialog);
            dialog.append(document.querySelector('form'));
            dialog.showModal();
        });
        await pressUnlock(page);
        await page.evaluate(act);
        await page.waitForTimeout(200);
        await page.evaluate(() => { username.closest('dialog:not([open])')?.show(); username.focus(); window.heard = []; });
        await expectHeld(page);
        await username(page).focus();
        await page.keyboard.press('Escape');
        await expectGivenBack(page);
    });
}

test('A page that wrote itself anew before the press gets no key either', async ({ page }) => {
    await site(page);
    // Chromium takes every listener of the window away with it; the page's own writes in the test would take the list too.
    await page.evaluate(() => {
        const { head, body } = document;
        const kept = [ ...body.childNodes ];
        document.open();
        document.write('<!doctype html><html><head></head><body></body></html>');
        document.close();
        document.head.replaceWith(head);
        document.body.append(...kept);
        window.heard = [];
        document.addEventListener('keydown', e => window.heard.push(e.key));
        void kpxcHeldKeys.during(new Promise(() => {}));
        username.focus();
    });
    await expectHeld(page);
});

test('The keyboard going from one frame of the page to another ends nothing', async ({ page }) => {
    await site(page);
    const child = await addFrame(page);
    await child.locator('#username').click();
    await child.evaluate(() => { window.heard = []; void kpxcHeldKeys.during(new Promise(() => {})); });
    await page.evaluate(() => window.focus());
    await expect.poll(() => child.evaluate(() => document.hasFocus())).toBe(false);
    await page.waitForTimeout(100);
    await child.evaluate(() => username.focus());
    await expect.poll(() => child.evaluate(() => document.hasFocus())).toBe(true);
    await page.keyboard.type('Pa');
    expect(await child.evaluate(() => window.heard)).toEqual([]);
    await expect(child.locator('#username')).toHaveValue('');

    // Once the page as a whole lost the keyboard, the frame's keys are its own again.
    await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
    await page.evaluate(() => window.focus());
    await child.waitForFunction(() => kpxcHeldKeys.held === undefined);
});

test('The keys given back in every frame leave the keyboard in the one that had it', async ({ page }) => {
    await site(page);
    const child = await addFrame(page);
    await child.locator('#username').click();
    await username(page).click();
    for (const frame of [ page.mainFrame(), child ]) {
        await frame.evaluate(() => { void kpxcHeldKeys.during(new Promise(resolve => { window.answerUnlock = resolve; })); });
    }
    for (const frame of [ page.mainFrame(), child ]) {
        await frame.evaluate(async () => { window.answerUnlock(); await new Promise(resolve => setTimeout(resolve, 50)); });
    }
    await page.keyboard.type('back');
    await expect(username(page)).toHaveValue('back');
    await expect(child.locator('#username')).toHaveValue('');
});

test('A second press in the popup leaves the keys held', async ({ page }) => {
    await site(page);
    await username(page).focus();
    await page.evaluate(() => { for (const tell of window.runtimeListeners) { tell({ action: 'hold_keys' }); tell({ action: 'hold_keys' }); } window.heard = []; });
    await expectHeld(page);
    expect(await page.evaluate(() => window.sent.includes('release_keys'))).toBe(false);
});

// The keyboard goes to a frame in the page and back.
const leave = async (page: Page) => {
    await page.evaluate(() => {
        if (!document.querySelector('iframe')) {
            document.body.append(Object.assign(document.createElement('iframe'), { srcdoc: '<input>' }));
        }
    });
    await page.frameLocator('iframe').locator('input').click();
    await page.waitForTimeout(100);
    await page.evaluate(() => { document.querySelector('iframe').blur(); window.focus(); });
};

test('The keyboard going to a frame in the page and back ends nothing', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await leave(page);
    await expectHeld(page);
});

test('The page has its keys back once it lost the keyboard', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'A test can take the keyboard from the page only by a frame, which Firefox does not tell the window of');
    await site(page);
    await pressUnlock(page);
    // As the browser says once another program's window came in front.
    await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
    await leave(page);
    await expectGivenBack(page);
});

test('An unlock that is never answered holds the keys for no longer than keypaste waits', async ({ page }) => {
    await page.clock.install();
    await loadSite(page, PAGE);
    await page.evaluate(() => { username.focus(); void kpxcHeldKeys.during(new Promise(() => {})); window.heard = []; });
    await page.clock.fastForward(140 * 1000);
    await expectHeld(page);
    await page.clock.fastForward(11 * 1000);
    await expectGivenBack(page);
});

test('An extension the browser took away holds no key', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await page.evaluate(() => { browser.runtime.id = undefined; });
    await page.keyboard.type('back');
    await expect.poll(() => heard(page)).toContain('keydown b');
    expect(await focused(page)).toBe('username');
});

test('Shortcuts go through to the page and the browser, and a paste does not', async ({ page }) => {
    await site(page);
    await page.context().grantPermissions([]);
    await pressUnlock(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Meta+j');
    const shortcuts = await heard(page);
    expect(shortcuts).toContain('keydown k');
    expect(shortcuts).toContain('keydown j');

    // The page's own script takes the keyboard back to its field, where a paste would land.
    await page.evaluate(() => { username.focus(); window.heard = []; });
    await page.keyboard.press('ControlOrMeta+v');
    expect((await heard(page)).filter(line => /^(paste|beforeinput|input)/.test(line))).toEqual([]);
    await expect(username(page)).toHaveValue('');
});

for (const [ platform, keys, types ] of [
    [ 'MacIntel', 'Alt+e', true ], [ 'Win32', 'Alt+e', false ], [ 'Win32', 'Control+Alt+e', true ], [ 'Win32', 'Alt+Numpad1', true ], [ 'MacIntel', 'Meta+Alt+e', false ],
] as const) {
    test(`${keys} on ${platform} counts as ${types ? 'a character typed' : 'a shortcut'}`, async ({ page }) => {
        await page.addInitScript(platform => Object.defineProperty(navigator, 'platform', { value: platform }), platform);
        await site(page);
        await pressUnlock(page);
        await page.keyboard.press(keys);
        const typed = (await heard(page)).filter(line => /^keydown (e|1|End)$/.test(line));
        expect(typed).toHaveLength(types ? 0 : 1);
    });
}

test('A page that takes the keyboard back to its field meanwhile gets no key either', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await page.evaluate(() => username.focus());
    await expectHeld(page);
});

test('A field has its caret where it was once the keys are given back', async ({ page }) => {
    await site(page);
    await openList(page);
    await page.evaluate(() => { username.value = 'dana'; username.setSelectionRange(2, 2); });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await pressed(page);
    await page.evaluate(() => window.answerUnlock({ state: 'refused', entries: [] }));
    await expectGivenBack(page, 'dabackna');
});

test('The page gets nothing an input method composes', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Only Chromium lets a test compose');
    await site(page);
    await pressUnlock(page);
    const cdp = await page.context().newCDPSession(page);
    const compose = async () => {
        await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
        await cdp.send('Input.imeSetComposition', { text: 'nih', selectionStart: 3, selectionEnd: 3 });
        await cdp.send('Input.insertText', { text: 'nihao' });
    };
    expect(await focused(page)).not.toBe('username');
    await compose();
    // As a page does that takes the keyboard back.
    await page.evaluate(() => username.focus());
    await compose();
    await expect(username(page)).toHaveValue('');
    expect(await heard(page)).toEqual([]);

    await page.evaluate(() => window.answerUnlock({ state: 'refused', entries: [] }));
    await expect.poll(() => focused(page)).toBe('username');
    await compose();
    await expect(username(page)).toHaveValue('nihao');
});

test('Nothing the page does by itself has its keys held', async ({ page }) => {
    await site(page);
    await openList(page);
    await page.evaluate(() => {
        for (const type of [ 'keydown', 'keyup' ]) {
            document.activeElement.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true }));
        }
        document.querySelectorAll('div').forEach(div => div.shadowRoot?.querySelector('button')?.click());
    });
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => window.pressed)).toBeUndefined();
    await expectGivenBack(page);
});

test('A page still hears the key events it makes itself', async ({ page }) => {
    await site(page);
    await pressUnlock(page);
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })));
    expect(await heard(page)).toEqual([ 'keydown x' ]);
});

test('Unlock in the password popup holds the keys too', async ({ page }) => {
    await site(page);
    await page.evaluate(async () => {
        password.setAttribute('autocomplete', 'new-password');
        password.focus();
        await kpxcPasswordOffer.open(password, { direct: true });
    });
    await settle(page);
    await button(page).click();
    await pressed(page);
    await page.evaluate(() => { password.focus(); window.heard = []; });
    await expectHeld(page);
    await expect(page.locator('#password')).toHaveValue('');
    await page.evaluate(() => window.answerUnlock({ state: 'refused' }));
    await ended(page);
    await page.evaluate(() => password.focus());
    await page.keyboard.type('x');
    await expect(page.locator('#password')).toHaveValue('x');
});

for (const [ state, name, offer ] of [ [ 'locked', 'popupUnlock', 'save' ], [ 'not-running', 'loginListOpenKeypaste', 'save' ], [ 'unlocked', 'barUpdate', 'update' ] ]) {
    // keypaste locked since the question came answers a press on it with its unlock too.
    test(`${message(name)} on the bar holds the keys while keypaste is locked`, async ({ page }) => {
        await site(page, { take_save_offer: null });
        await username(page).focus();
        await page.evaluate(() => { kpxc.databaseState = DatabaseState.LOCKED; });
        await page.evaluate(({ state, offer }) => kpxcSaveBar.offerSave({ id: 1, site: 'site.test', username: 'dana', offer, state, until: Date.now() + 60000 }), { state, offer });
        await settle(page);
        await page.getByRole('button', { name: message(name), exact: true }).click();
        await pressed(page);
        await page.evaluate(() => { username.focus(); window.heard = []; });
        await expectHeld(page);
        await page.evaluate(() => window.answerUnlock('refused'));
        await ended(page);
        await username(page).focus();
        await expectGivenBack(page);
    });
}

test('A page told that the popup asked for the unlock holds its keys until that is answered', async ({ page }) => {
    await site(page);
    await username(page).focus();
    await page.evaluate(() => { window.heard = []; window.runtimeListeners.forEach(tell => tell({ action: 'hold_keys' })); });
    await pressed(page);
    expect(await page.evaluate(() => window.pressed)).toBe('await_unlock');
    await expectHeld(page);
    await page.evaluate(() => window.answerUnlock(undefined));
    await expectGivenBack(page);
    expect(await page.evaluate(() => window.sent.includes('release_keys'))).toBe(false);
});

test('Escape in one frame has every frame of the tab give its keys back', async ({ page }) => {
    await site(page);
    await username(page).focus();
    await page.evaluate(() => { window.runtimeListeners.forEach(tell => tell({ action: 'hold_keys' })); });
    await pressed(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.sent.filter(action => action === 'release_keys').length)).toBe(1);
});

test('Only the popup\'s Unlock has the page told to hold its keys, and the answer ends it', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null);
    const told = await bg.evaluate(async () => {
        const told = [];
        browser.tabs.sendMessage = async (id, m) => { told.push([ id, m.action ]); };
        const after = ms => new Promise(resolve => setTimeout(resolve, ms));
        const isOver = asking => Promise.race([ asking.then(() => true), after(50).then(() => false) ]);
        const holds = () => told.filter(([ , action ]) => action === 'hold_keys');
        const page_ = { tab: { id: 7, url: 'https://site.test/' }, url: 'https://site.test/', frameId: 0 };
        const popup = { url: browser.runtime.getURL('popups/popup.html') };
        const found = { early: await isOver(ask({ action: 'await_unlock' })) };

        const fromPage = kpxcEvent.onMessage({ action: 'unlock_keypaste' }, page_);
        await after(100);
        found.byPage = holds().length;
        unlockApp();
        await fromPage;
        lockApp();
        await after(300);

        const fromPopup = kpxcEvent.onMessage({ action: 'unlock_keypaste', args: [ 7 ] }, popup);
        await after(100);
        found.byPopup = holds();
        const waiting = ask({ action: 'await_unlock' });
        found.whileWaiting = await isOver(waiting);
        unlockApp();
        await fromPopup;
        found.afterAnswer = await isOver(waiting);
        lockApp();
        await after(300);

        void kpxcEvent.onMessage({ action: 'unlock_keypaste', args: [ 7 ] }, popup);
        await after(100);
        const second = ask({ action: 'await_unlock' });
        found.second = await isOver(second);
        await ask({ action: 'release_keys' });
        found.afterRelease = await isOver(second);
        return found;
    });
    expect(told).toEqual({ early: true, byPage: 0, byPopup: [ [ 7, 'hold_keys' ] ], whileWaiting: false, afterAnswer: true, second: false, afterRelease: true });
});

test('A frame hears whether the page still has the keyboard from its topmost frame alone', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null);
    expect(await bg.evaluate(async () => {
        const asked = [];
        const answers = [ true, false ];
        browser.tabs.sendMessage = async (id, m, options) => { asked.push([ id, m.action, options ]); return answers.shift(); };
        const said = [ await ask({ action: 'page_has_keyboard' }), await ask({ action: 'page_has_keyboard' }) ];
        browser.tabs.sendMessage = async () => { throw new Error('no such tab'); };
        return { asked, said: [ ...said, await ask({ action: 'page_has_keyboard' }) ] };
    })).toEqual({ asked: Array(2).fill([ 7, 'has_keyboard', { frameId: 0 } ]), said: [ true, false, false ] });
});

test('A save answered in the popup has the page hold its keys only when keypaste is locked', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null);
    expect(await bg.evaluate(async () => {
        const told = [];
        browser.tabs.sendMessage = async (id, m) => { told.push([ id, m.action ]); };
        const popup = { url: browser.runtime.getURL('popups/popup.html') };
        page.answerSaveOffer = async () => ({ state: 'refused' });
        const counts = [];
        for (const answer of [ 'not-now', 'save' ]) {
            await kpxcEvent.onMessage({ action: 'answer_from_popup', args: [ 7, 'id', answer ] }, popup);
            counts.push(told.filter(([ , action ]) => action === 'hold_keys').length);
        }
        keepass.isDatabaseClosed = false;
        await kpxcEvent.onMessage({ action: 'answer_from_popup', args: [ 7, 'id', 'save' ] }, popup);
        return [ ...counts, told.filter(([ , action ]) => action === 'hold_keys').length ];
    })).toEqual([ 0, 1, 1 ]);
});
