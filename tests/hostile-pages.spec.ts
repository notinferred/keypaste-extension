import { test, expect, Page } from '@playwright/test';
import palette from '../styles/palette.js';
import { CONTENT_SCRIPTS, afterAnswers, iconSettled, loadSite, message, sentWith, settle, settleAfter, showing } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const LOGIN = `<input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}>`;
const LOGINS = { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [],
    entries: [ { name: 'Site', login: 'dana', uuid: '0123456789abcdef0123456789abcdef', vault: '' } ] };
const SAVE_OFFER = { id: 'offer-1', site: 'site.test', username: 'dana', offer: 'update', count: 1 };
const SAVED = { state: 'done', written: 'updated', uuid: 'login-1' };

const showBar = async (page: Page, body = '<a id="end" href="#">End of page</a>') => {
    await loadSite(page, body, { take_save_offer: SAVE_OFFER, answer_save_offer: SAVED });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await settle(page);
};
const openList = async (page: Page) => {
    await loadSite(page, LOGIN, { list_logins: LOGINS, fill_login: { ...LOGINS.entries[0], password: 'made-up' } });
    await page.locator('#user').click();
    await settle(page);
};
const updateButton = (page: Page) => page.getByRole('button', { name: message('barUpdate'), exact: true });
const answers = (page: Page) => sentWith(page, 'answer_save_offer');
const picks = (page: Page) => sentWith(page, 'fill_login');

const onTop = (page: Page, { x, y }: { x: number, y: number }) =>
    page.evaluate(({ x, y }) => document.elementFromPoint(x + 5, y + 5) === kpxcSaveBar.wrapper, { x, y });

// A real press at a place, which the page's own elements there may take instead.
const clickAt = async (page: Page, box: { x: number, y: number, width: number, height: number }) =>
    page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

const cover = (page: Page, css: string, how = 'popover') => page.evaluate(({ css, how }) => {
    const element = document.createElement('div');
    element.id = 'cover';
    element.textContent = 'Win a prize';
    element.style.cssText = `position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;background:#fff;${css}`;
    if (how === 'popover') {
        element.popover = 'manual';
        document.body.append(element);
        element.showPopover();
    } else {
        // Its opening is not heard outside the page's own shadow root.
        const host = document.createElement('div');
        document.body.append(host);
        const root = host.attachShadow({ mode: 'closed' });
        element.popover = 'manual';
        root.append(element);
        element.showPopover();
    }
}, { css, how });

test('A cover the page opens over the bar goes under it, and the bar answers only once it has been seen on top a moment', async ({ page }) => {
    await showBar(page);
    const first = await showing(page);
    const box = await updateButton(page).boundingBox();
    await cover(page, 'pointer-events:none');
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);

    await settleAfter(page, first);
    expect(await onTop(page, box!)).toBe(true);
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([ [ 'offer-1', 'update' ] ]);
});

test('A see-through cover over the bar that the page hides from hit tests stops its click, where the browser can tell', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot tell that something is drawn over an element');
    await showBar(page);
    const box = await updateButton(page).boundingBox();
    await cover(page, 'pointer-events:none', 'shadow');
    await expect(page.locator('body > [data-keypaste-ready]')).toHaveCount(0);
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
});

test('Enter on the bar\'s button counts for nothing while the page covers it', async ({ page }) => {
    await showBar(page);
    await page.evaluate(() => document.getElementById('end')!.focus());
    await page.keyboard.press('Tab');
    await cover(page, '', 'shadow');
    // Long enough that only the cover, not the settling, can be what refuses the key.
    await page.waitForTimeout(700);
    await page.keyboard.press('Enter');
    expect(await answers(page)).toEqual([]);
});

test('A bar the page revealed just before the click takes no answer', async ({ page }) => {
    await showBar(page);
    const box = await updateButton(page).boundingBox();
    await page.addStyleTag({ content: '.hide > div { visibility: hidden !important; opacity: 0 !important }' });
    await page.evaluate(() => document.body.classList.add('hide'));
    await page.waitForTimeout(300);
    await page.evaluate(() => document.body.classList.remove('hide'));
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
});

test('A dialog or a full-screen element the page opens leaves the bar on top, to be seen again before it answers', async ({ page }) => {
    await showBar(page, '<dialog id="dialog" style="width:100vw;height:100vh;max-width:none;max-height:none;margin:0;pointer-events:none">Win</dialog>');
    const box = await updateButton(page).boundingBox();
    await page.evaluate(() => (document.getElementById('dialog') as HTMLDialogElement).show());
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
});

test('A raised bar keeps the keyboard on the button that had it', async ({ page }) => {
    await showBar(page);
    const first = await showing(page);
    await page.evaluate(() => document.getElementById('end')!.focus());
    await page.keyboard.press('Tab');
    const box = (await updateButton(page).boundingBox())!;
    await cover(page, '');
    await expect.poll(() => onTop(page, box)).toBe(true);
    await settleAfter(page, first);
    await page.keyboard.press('Enter');
    expect(await answers(page)).toEqual([ [ 'offer-1', 'update' ] ]);
});

for (const zoom of [ '0.25', '4' ]) {
    for (const [ where, rule ] of [ [ 'keypaste\'s own host', 'body > div:last-of-type' ], [ 'the page', 'html' ] ]) {
        test(`Zoom ${zoom} on ${where} neither resizes nor moves the bar, and it must be seen again before it answers`, async ({ page }) => {
            await showBar(page);
            const first = await showing(page);
            const before = await page.locator('.kpxc-bar').boundingBox();
            const button = await updateButton(page).boundingBox();
            await page.addStyleTag({ content: `${rule} { zoom: ${zoom} !important }` });
            await clickAt(page, button!);
            expect(await answers(page)).toEqual([]);

            await settleAfter(page, first);
            const after = await page.locator('.kpxc-bar').boundingBox();
            for (const side of [ 'x', 'y', 'width', 'height' ] as const) {
                expect(Math.abs(after![side] - before![side]), side).toBeLessThanOrEqual(2);
            }
        });

        test(`Zoom ${zoom} on ${where} keeps the list its own size beside its field, and a pick waits until it is seen again`, async ({ page }) => {
            await openList(page);
            const first = await showing(page);
            const list = page.locator('.kpxcAutocomplete-container--visible');
            const before = await list.boundingBox();
            const row = await page.locator('.kpxcAutocomplete-item').boundingBox();
            await page.addStyleTag({ content: `${rule} { zoom: ${zoom} !important }` });
            await clickAt(page, row!);
            expect(await picks(page)).toEqual([]);

            // A field wider than the window is scrolled to its start: the test driver would centre it, cutting that off.
            await page.locator('#user').evaluate(field => field.scrollIntoView({ block: 'nearest', inline: 'start' }));
            const shown = (await page.locator('#user').boundingBox())!;
            await page.mouse.click(shown.x + 20, shown.y + shown.height / 2);
            await settleAfter(page, first);
            const after = await list.boundingBox();
            const field = await page.locator('#user').boundingBox();
            expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(2);
            // A field wider than the window's room for the list leaves it at the window's margin.
            const x = Math.max(8, Math.min(field!.x, 800 - after!.width - 8));
            expect(Math.abs(after!.x - x)).toBeLessThanOrEqual(2);
            expect(Math.abs(after!.y - (field!.y + field!.height))).toBeLessThanOrEqual(6);
        });
    }
}

for (const [ zoom, continued ] of [ [ '1', 1 ], [ '9', 0 ], [ '0.3', 0 ], [ '0.2', 0 ] ] as const) {
    test(`A click on a key icon the page has zoomed to ${zoom} ${continued ? 'continues the last fill' : 'continues nothing'}`, async ({ page }) => {
        await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="password" type="password" ${FIELD}></form>`, {
            list_logins: LOGINS, continuation_left: 60000, continue_login: { ...LOGINS.entries[0], password: 'made-up' },
            get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] } });
        await page.evaluate(() => kpxc.updateDatabaseState());
        await iconSettled(page);
        await page.addStyleTag({ content: `body > div:last-of-type { zoom: ${zoom} !important }` });
        // Long enough that only the size, not the settling, can be what refuses the click.
        await page.waitForTimeout(900);
        const icon = (await page.locator('.kpxc-username-icon').boundingBox())!;
        await page.mouse.click(icon.x + Math.min(icon.width / 2, 20), icon.y + Math.min(icon.height / 2, 20));
        await afterAnswers(page);
        expect(await sentWith(page, 'continue_login')).toHaveLength(continued);
    });
}

test('A page that turns keypaste\'s words into dots or selects them away changes neither', async ({ page }) => {
    await showBar(page);
    await page.addStyleTag({ content: 'div { -webkit-text-security: disc !important; user-select: all !important } ::selection { color: transparent; background: transparent }' });
    const drawn = await page.evaluate(() => {
        getSelection()!.selectAllChildren(document.documentElement);
        const words = kpxcSaveBar.shadowRoot.querySelector('.kpxc-bar__text');
        const style = getComputedStyle(words);
        return { dots: style.webkitTextSecurity, selected: getComputedStyle(words, '::selection').color === 'rgba(0, 0, 0, 0)' };
    });
    expect(drawn).toEqual({ dots: 'none', selected: false });
});

// A box of the page's that shows only a sliver of whatever is inside it.
const moveIntoSliver = (page: Page, host: string) => page.evaluate((host) => {
    const sliver = document.createElement('section');
    sliver.style.cssText = 'position:fixed;left:300px;top:300px;width:60px;height:14px;overflow:hidden;transform:translate(0,0)';
    document.body.append(sliver);
    sliver.append(host === 'bar' ? kpxcSaveBar.wrapper : kpxcUserAutocomplete.wrapper);
}, host);

test('A bar the page moves into a box that clips it comes back whole', async ({ page }) => {
    await showBar(page);
    const before = await page.locator('.kpxc-bar').boundingBox();
    await moveIntoSliver(page, 'bar');
    await expect.poll(() => page.evaluate(() => kpxcSaveBar.wrapper.parentElement === document.body && kpxcSaveBar.container.matches(':popover-open'))).toBe(true);
    expect(await page.locator('.kpxc-bar').boundingBox()).toEqual(before);
});

test('A list the page moves into a box that clips it takes no pick', async ({ page }) => {
    await openList(page);
    await moveIntoSliver(page, 'list');
    await page.waitForTimeout(900);
    await expect(page.locator('[data-keypaste-ready]')).toHaveCount(0);
    await page.keyboard.press('Enter');
    expect(await picks(page)).toEqual([]);
});

test('A cover that flickers between looks keeps the bar from answering, where the browser can tell', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot tell that something is drawn over an element');
    await showBar(page);
    // Hidden three frames in twelve, moving its beat on whenever the bar has not become ready, as a page that can see the attribute would.
    const answered = await page.evaluate(() => new Promise(done => {
        const host = document.createElement('div');
        document.body.append(host);
        const cover = document.createElement('div');
        cover.popover = 'manual';
        cover.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;background:#fff;pointer-events:none';
        host.attachShadow({ mode: 'closed' }).append(cover);
        cover.showPopover();
        const start = performance.now();
        const before = document.querySelector('[data-keypaste-ready]')?.getAttribute('data-keypaste-ready');
        let frame = 0;
        let moved = start;
        const tick = (now: number) => {
            frame += 1;
            cover.style.visibility = frame % 12 < 3 ? 'hidden' : 'visible';
            const ready = document.querySelector('[data-keypaste-ready]')?.getAttribute('data-keypaste-ready');
            if (ready && ready !== before) {
                return done(true);
            }
            if (now - moved > 900) {
                moved = now;
                frame += 1;
            }
            if (now - start > 6000) {
                return done(false);
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }));
    expect(answered).toBe(false);
});

test('A field the page pushes off the window leaves the whole list, its site and warning, inside it', async ({ page }) => {
    await openList(page);
    for (const top of [ -140, 700 ]) {
        await page.evaluate(top => (document.getElementById('user')!.style.cssText += `;position:fixed;left:24px;top:${top}px`), top);
        await page.waitForTimeout(200);
        const list = (await page.locator('.kpxcAutocomplete-container--visible').boundingBox())!;
        expect(list.y).toBeGreaterThanOrEqual(0);
        expect(list.y + list.height).toBeLessThanOrEqual(600);
    }
});

test('A page that detaches the open list cannot keep the bar under what it opens next', async ({ page }) => {
    await loadSite(page, LOGIN, { list_logins: LOGINS, take_save_offer: SAVE_OFFER });
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await page.evaluate(() => kpxcUserAutocomplete.open(document.getElementById('user')));
    await settle(page);
    const box = (await updateButton(page).boundingBox())!;
    await page.evaluate(() => kpxcUserAutocomplete.wrapper.remove());
    await cover(page, '');
    await expect.poll(() => onTop(page, box)).toBe(true);
});

test('A page\'s own text size does not shrink the list\'s rows', async ({ page }) => {
    await openList(page);
    const before = await page.locator('.kpxcAutocomplete-container--visible').boundingBox();
    await page.addStyleTag({ content: 'html { font-size: 1px }' });
    expect((await page.locator('.kpxcAutocomplete-container--visible').boundingBox())!.height).toBe(before!.height);
});

test('A cover the list cannot be hit through stops a click and Enter on it, where the browser can tell', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot tell that something is drawn over an element');
    await openList(page);
    const row = await page.locator('.kpxcAutocomplete-item').boundingBox();
    await cover(page, 'pointer-events:none', 'shadow');
    await expect(page.locator('body > [data-keypaste-ready]')).toHaveCount(0);
    await clickAt(page, row!);
    await page.keyboard.press('Enter');
    expect(await picks(page)).toEqual([]);
});

test('Events a page makes itself answer nothing on the bar', async ({ page }) => {
    await showBar(page);
    await page.evaluate(() => {
        const button = kpxcSaveBar.wrapper.shadowRoot.querySelector('button');
        button.click();
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, detail: 1 }));
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    });
    expect(await answers(page)).toEqual([]);
});

test('A page that replaces its body while the bar is up keeps the bar', async ({ page }) => {
    await showBar(page);
    await page.evaluate(() => (document.body = document.createElement('body')));
    await expect(updateButton(page)).toBeVisible();
    await settle(page);
    await updateButton(page).click();
    expect(await answers(page)).toEqual([ [ 'offer-1', 'update' ] ]);
});

test('A page that replaces its body still gets the bar for the login sent on it', async ({ page }) => {
    await showBar(page);
    await page.evaluate(() => kpxcSaveBar.hide());
    await page.evaluate(() => (document.body = document.createElement('body')));
    await page.evaluate(() => kpxcSaveBar.offerSubmitted());
    await expect(updateButton(page)).toBeVisible();
});

test('A font the page defines under a system font\'s name draws none of keypaste\'s words', async ({ page }) => {
    await openList(page);
    const width = () => page.evaluate(() => {
        const text = document.createRange();
        text.selectNodeContents(kpxcUserAutocomplete.shadowRoot.querySelector('.kpxcAutocomplete-item__label'));
        return text.getBoundingClientRect().width;
    });
    const before = await width();
    // Each name draws with the page's choice of a face far wider than any interface font.
    await page.evaluate(async () => {
        const names = [ '-apple-system', 'BlinkMacSystemFont', 'Segoe UI Variable', 'Segoe UI', 'system-ui', 'sans-serif', 'ui-monospace', 'SF Mono', 'Menlo', 'Cascadia Mono', 'monospace' ];
        const face = [ 'Courier New', 'Liberation Mono', 'DejaVu Sans Mono' ].map(name => `local("${name}")`).join(',');
        const style = document.createElement('style');
        style.textContent = names.map(name => `@font-face { font-family: "${name}"; src: ${face}; size-adjust: 300% }`).join('');
        document.head.append(style);
        await Promise.all(names.map(name => document.fonts.load(`13px "${name}"`)));
    });
    expect(Math.abs(await width() - before)).toBeLessThanOrEqual(1);
});

// A cover of the page's own shadow root, whose opening keypaste does not hear, left unseen until the test shows it.
const hiddenCover = (page: Page) => page.evaluate(() => {
    const host = document.createElement('div');
    document.body.append(host);
    window.hiddenCover = document.createElement('div');
    window.hiddenCover.popover = 'manual';
    window.hiddenCover.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;background:#fff;pointer-events:none;visibility:hidden';
    host.attachShadow({ mode: 'closed' }).append(window.hiddenCover);
    window.hiddenCover.showPopover();
});

test('A bar the page resizes only for the moment it is painted answers nothing', async ({ page }) => {
    await showBar(page);
    const box = await updateButton(page).boundingBox();
    await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        document.adoptedStyleSheets = [ sheet ];
        const undo = () => sheet.replaceSync('');
        const channel = new MessageChannel();
        channel.port1.onmessage = undo;
        for (const name of [ 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click' ]) {
            window.addEventListener(name, undo, true);
        }
        const beat = document.createElement('i');
        beat.style.cssText = 'position:absolute;width:1px;height:1px';
        document.body.append(beat);
        new ResizeObserver(() => {
            sheet.replaceSync('body > div { zoom: 0.02 !important }');
            channel.port2.postMessage(0);
        }).observe(beat);
        let frame = 0;
        const tick = () => {
            requestAnimationFrame(tick);
            undo();
            beat.style.width = `${++frame % 2 + 1}px`;
        };
        requestAnimationFrame(tick);
    });
    await page.waitForTimeout(1200);
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
});

test('A page that covers the bar and then stops everything gets no answer from a click made meanwhile', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot tell that something is drawn over an element');
    await showBar(page);
    const box = await updateButton(page).boundingBox();
    await hiddenCover(page);
    await page.waitForTimeout(700);
    expect(await showing(page)).not.toBeNull();
    await page.evaluate(() => requestAnimationFrame(() => {
        window.hiddenCover.style.visibility = 'visible';
        setTimeout(() => {
            const start = performance.now();
            while (performance.now() - start < 1000);
        }, 0);
    }));
    await page.waitForTimeout(300);
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
});

test('A page that takes its body away for a moment does not stop the bar from being watched', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot tell that something is drawn over an element');
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await showBar(page);
    const box = await updateButton(page).boundingBox();
    await page.evaluate(() => new Promise<void>(resolve => {
        const body = document.body;
        body.remove();
        setTimeout(() => {
            document.documentElement.append(body);
            resolve();
        }, 250);
    }));
    // The bar comes back on top of all the page had, so the cover goes up only once it is back.
    await page.waitForTimeout(300);
    await hiddenCover(page);
    await page.evaluate(() => (window.hiddenCover.style.visibility = 'visible'));
    await page.waitForTimeout(900);
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);
    expect(errors).toEqual([]);
});

test('A list whose frame the page around it cuts to a strip takes no pick', async ({ page }) => {
    await loadSite(page, '<p>Page</p>', { list_logins: LOGINS, fill_login: { ...LOGINS.entries[0], password: 'made-up' } });
    await page.evaluate(() => {
        const strip = document.createElement('div');
        strip.id = 'strip';
        strip.style.cssText = 'position:absolute;left:0;top:200px;width:400px;height:500px;overflow:hidden';
        strip.innerHTML = '<iframe src="https://site.test/in" style="position:absolute;top:0;left:0;border:0;width:500px;height:500px"></iframe>';
        document.body.append(strip);
    });
    const frame = await (await page.locator('iframe').elementHandle())!.contentFrame();
    await frame!.waitForLoadState();
    await frame!.evaluate(body => (document.body.innerHTML = body), LOGIN);
    for (const script of CONTENT_SCRIPTS) {
        await frame!.addScriptTag({ path: `src/${script}` });
    }
    await frame!.evaluate(() => void kpxcUserAutocomplete.open(document.getElementById('user')));
    const settled = () => frame!.evaluate(() => document.querySelector('[data-keypaste-ready]') !== null);
    await expect.poll(settled).toBe(true);

    const row = await frame!.evaluate(() => kpxcUserAutocomplete.container.querySelector('.kpxcAutocomplete-item').getBoundingClientRect().top);
    await page.evaluate(row => {
        document.getElementById('strip')!.style.height = '20px';
        document.querySelector('iframe')!.style.top = `${-row - 12}px`;
    }, row);
    await page.waitForTimeout(900);
    expect(await settled()).toBe(false);
    await page.mouse.click(80, 210);
    expect(await frame!.evaluate(() => window.sentMessages.filter(sent => sent.action === 'fill_login'))).toEqual([]);
});

test('Enter fills no login that a small window leaves no room to show', async ({ page }) => {
    await openList(page);
    await page.setViewportSize({ width: 320, height: 90 });
    await page.waitForTimeout(900);
    await page.keyboard.press('Enter');
    expect(await picks(page)).toEqual([]);
});

test('A narrow window shows the bar\'s words and every button', async ({ page }) => {
    await showBar(page);
    await page.setViewportSize({ width: 230, height: 300 });
    const shown = await page.evaluate(() => {
        const inside = (rect: DOMRect) => rect.width > 60 && rect.left >= 0 && rect.right <= window.innerWidth;
        return [ '.kpxc-bar__text', 'button', 'button:last-of-type' ].map(selector => inside(kpxcSaveBar.shadowRoot.querySelector(selector).getBoundingClientRect()));
    });
    expect(shown).toEqual([ true, true, true ]);
});

test('A page\'s inherited styles leave keypaste\'s icons drawn', async ({ page }) => {
    await showBar(page);
    await page.addStyleTag({ content: 'div { stroke-opacity: 0 !important; fill-opacity: 0 !important; stroke-dasharray: 0 99 !important }' });
    const drawn = await page.evaluate(() => {
        const style = getComputedStyle(kpxcSaveBar.shadowRoot.querySelector('svg'));
        return [ style.strokeOpacity, style.fillOpacity, style.strokeDasharray ];
    });
    expect(drawn).toEqual([ '1', '1', 'none' ]);
});

test('A page that registers the names of keypaste\'s colours takes none of them away', async ({ page }) => {
    await showBar(page);
    const names = Object.keys(palette.dark);
    const drawn = () => page.evaluate(() => [ '.kpxc-bar', '.kpxc-bar__text', '.kpxc-bar__button' ].map(selector => {
        const style = getComputedStyle(kpxcSaveBar.shadowRoot.querySelector(selector));
        return [ style.backgroundColor, style.color ];
    }));
    const before = await drawn();
    await page.addStyleTag({ content: names.map(name => `@property --kp-${name} { syntax: "<length>"; inherits: false; initial-value: 0px }`).join('')
        + 'body > div { color: transparent !important }' });
    expect(await drawn()).toEqual(before);
});

for (const field of [ '#03060C', '#F2F2F0' ]) {
    test(`A field painted ${field} behind the key icon leaves the icon readable`, async ({ page }) => {
        const image = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="28"><rect width="240" height="28" fill="${field}"/></svg>`)}`;
        await loadSite(page, `<form><input id="password" type="password" ${FIELD}></form>`, {
            list_logins: LOGINS, continuation_left: 60000, get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] } });
        await page.addStyleTag({ content: `div { stroke-opacity: 0 !important; fill-opacity: 0 !important } * { cursor: none !important } #password { background: ${field === '#03060C' ? '#fff' : '#000'} url("${image}") !important }` });
        await page.evaluate(() => kpxc.updateDatabaseState());
        await iconSettled(page);
        const colours = await page.evaluate(() => {
            const icon = kpxcUsernameIcons.icons[0].icon;
            const luminance = (colour: string) => relativeLuminance(channelsOf(colour));
            const { backgroundColor, color, opacity } = getComputedStyle(icon);
            const [ ground, ink ] = [ luminance(backgroundColor), luminance(color) ];
            const drawing = getComputedStyle(icon.querySelector('svg'));
            return { alpha: channelsOf(backgroundColor)[3], opacity, cursor: getComputedStyle(icon).cursor, drawn: [ drawing.strokeOpacity, drawing.fillOpacity ], contrast: (Math.max(ground, ink) + 0.05) / (Math.min(ground, ink) + 0.05) };
        });
        expect(colours.alpha).toBe(1);
        expect(colours.drawn).toEqual([ '1', '1' ]);
        expect(colours.opacity).toBe('1');
        expect(colours.cursor).toBe('default');
        expect(colours.contrast).toBeGreaterThan(4.5);
    });
}

test('A bar whose offer is gone comes down, and one that reports a save stays', async ({ page }) => {
    await showBar(page);
    await page.evaluate(() => {
        window.answers.take_save_offer = null;
        return kpxcSaveBar.offerSubmitted();
    });
    await expect(updateButton(page)).toHaveCount(0);

    await page.evaluate(() => {
        kpxcSaveBar.showWritten({ state: 'done', written: 'saved', uuid: 'login-1' });
        return kpxcSaveBar.offerSubmitted();
    });
    await expect(page.getByRole('button', { name: message('barUndo') })).toBeVisible();
});
