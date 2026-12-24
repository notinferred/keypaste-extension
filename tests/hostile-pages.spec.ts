import { test, expect, Page } from '@playwright/test';
import { iconSettled, loadSite, message, sentWith, settle } from './extension-stub';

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
    const box = await updateButton(page).boundingBox();
    await cover(page, 'pointer-events:none');
    await clickAt(page, box!);
    expect(await answers(page)).toEqual([]);

    await settle(page);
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
    await page.evaluate(() => document.getElementById('end')!.focus());
    await page.keyboard.press('Tab');
    const box = (await updateButton(page).boundingBox())!;
    await cover(page, '');
    await expect.poll(() => onTop(page, box)).toBe(true);
    await settle(page);
    await page.keyboard.press('Enter');
    expect(await answers(page)).toEqual([ [ 'offer-1', 'update' ] ]);
});

for (const zoom of [ '0.25', '4' ]) {
    for (const [ where, rule ] of [ [ 'keypaste\'s own host', 'body > div:last-of-type' ], [ 'the page', 'html' ] ]) {
        test(`Zoom ${zoom} on ${where} neither resizes nor moves the bar, and it must be seen again before it answers`, async ({ page }) => {
            await showBar(page);
            const before = await page.locator('.kpxc-bar').boundingBox();
            const button = await updateButton(page).boundingBox();
            await page.addStyleTag({ content: `${rule} { zoom: ${zoom} !important }` });
            await clickAt(page, button!);
            expect(await answers(page)).toEqual([]);

            await settle(page);
            const after = await page.locator('.kpxc-bar').boundingBox();
            for (const side of [ 'x', 'y', 'width', 'height' ] as const) {
                expect(Math.abs(after![side] - before![side]), side).toBeLessThanOrEqual(2);
            }
        });

        test(`Zoom ${zoom} on ${where} keeps the list its own size beside its field, and a pick waits until it is seen again`, async ({ page }) => {
            await openList(page);
            const list = page.locator('.kpxcAutocomplete-container--visible');
            const before = await list.boundingBox();
            const row = await page.locator('.kpxcAutocomplete-item').boundingBox();
            await page.addStyleTag({ content: `${rule} { zoom: ${zoom} !important }` });
            await clickAt(page, row!);
            expect(await picks(page)).toEqual([]);

            await page.locator('#user').click();
            await settle(page);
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

test('A key icon the page has blown up continues nothing, and its click opens the list', async ({ page }) => {
    await loadSite(page, LOGIN, { list_logins: LOGINS, continuation_left: 60000, continue_login: { ...LOGINS.entries[0], password: 'made-up' },
        get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames' ] } });
    await page.evaluate(() => kpxc.updateDatabaseState());
    await iconSettled(page);
    await page.addStyleTag({ content: 'body > div:last-of-type { zoom: 9 !important }' });
    await page.locator('body > [data-keypaste-icon-ready]').nth(1).waitFor({ state: 'detached' });
    const icon = page.locator('.kpxc-username-icon').last();
    expect((await icon.boundingBox())!.width).toBeGreaterThan(100);
    await page.waitForTimeout(700);
    await icon.click({ position: { x: 5, y: 5 } });
    expect(await sentWith(page, 'continue_login')).toEqual([]);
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
