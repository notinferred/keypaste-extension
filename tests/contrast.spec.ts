import { test, expect, Page } from '@playwright/test';
import { loadSite, message, settle } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const LOGIN = `<input id="user" autocomplete="username" ${FIELD}><input id="pass" type="password" autocomplete="current-password" ${FIELD}>`;
const LOGINS = { state: 'unlocked', site: 'site.test', warning: '', lockedVaults: [ 'Acme' ],
    entries: [ 'dana', 'sam' ].map((login, i) => ({ name: 'Site', login, uuid: `${i}`.repeat(32), vault: 'Personal' })) };
const OFFER = { id: 'offer-1', site: 'site.test', username: 'dana', offer: 'save', count: 0, state: 'unlocked', until: Date.now() + 3600000 };

// Each of keypaste's elements on a website, how it comes up there, and the root of what it draws.
const SURFACES = {
    list: { root: '.kpxcAutocomplete-container--visible', open: async (page: Page) => {
        await page.locator('#user').click();
        await settle(page);
        // The first login is the one Enter picks.
        await page.keyboard.press('ArrowDown');
    } },
    'save bar': { root: '.kpxc-bar--visible', open: async (page: Page) => {
        await page.evaluate(() => kpxcSaveBar.offerSubmitted());
        await settle(page);
    } },
    notice: { root: '.kpxc-notification', open: async (page: Page) => {
        await page.evaluate(() => kpxcUI.createNotification('error', 'keypaste did not fill this login.'));
        await page.locator('.kpxc-notification').waitFor();
    } },
};

const load = async (page: Page, theme: string) => {
    await loadSite(page, `<style>html, body { background: ${theme === 'dark' ? '#14171C' : '#FFFFFF'}; color-scheme: ${theme} }</style>${LOGIN}`, {
        list_logins: LOGINS, take_save_offer: OFFER, get_status: { keypasteAvailable: true, features: [ 'fill', 'continued', 'frames', 'generator', 'saves' ] } });
};

// The contrast of every word, icon and button on a surface with what is painted behind it, and of the surface's border with its own ground.
const contrasts = (page: Page, root: string) => page.locator(root).first().evaluate(root => {
    const over = (top: number[], under: number[]) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3])).concat(1);
    const groundOf = (element: Element | null): number[] => element === null ? [ 255, 255, 255, 1 ]
        : over(channelsOf(getComputedStyle(element).backgroundColor), groundOf(element.parentElement));
    const ratio = (ink: string, ground: number[]) => {
        const [ a, b ] = [ over(channelsOf(ink), ground), ground ].map(c => relativeLuminance(c)).sort((a, b) => b - a);
        return (a + 0.05) / (b + 0.05);
    };
    const drawn = [ ...root.querySelectorAll('*') ].filter(element => element.checkVisibility() && (element.matches('svg') || element.hasAttribute('data-text')
        || [ ...element.childNodes ].some(node => node.nodeType === 3 && node.nodeValue.trim())));
    return { border: ratio(getComputedStyle(root).borderTopColor, groundOf(root)),
        words: Object.fromEntries(drawn.map(element => [ `${element.getAttribute('class')}: ${element.getAttribute('data-text') ?? element.textContent}`, ratio(getComputedStyle(element).color, groundOf(element)) ])) };
});

for (const theme of [ 'light', 'dark' ] as const) {
    for (const [ name, { root, open } ] of Object.entries(SURFACES)) {
        test(`With more contrast asked for, the ${name} on a ${theme} page reads at 7:1 or more inside a border of 3:1 or more`, async ({ page }) => {
            await page.emulateMedia({ contrast: 'more', colorScheme: theme });
            await load(page, theme);
            await open(page);
            const { border, words } = await contrasts(page, root);
            expect(Object.keys(words).length).toBeGreaterThan(1);
            expect(Object.entries(words).filter(([ , ratio ]) => ratio < 7)).toEqual([]);
            expect(border).toBeGreaterThanOrEqual(3);
        });

        test(`With forced colours, the ${name} on a ${theme} page has an edge`, async ({ page }) => {
            await page.emulateMedia({ forcedColors: 'active', colorScheme: theme });
            await load(page, theme);
            await open(page);
            await expect(page.locator(root).first()).toHaveCSS('border-top-style', 'solid');
        });
    }
}

// What has the keyboard: the page's own element, or the one inside keypaste's shadow root.
const outlineOfFocused = (page: Page) => page.evaluate(() => {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) {
        element = element.shadowRoot.activeElement;
    }
    return outlineOf(element);
});
// Each of keypaste's elements with its outline in the system's own colour for what is chosen, and no other.
const OUTLINED = { style: 'solid', width: '2px', isHighlight: true };
const forced = async (page: Page) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.addInitScript(() => (window.outlineOf = (element: Element) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = 'Highlight';
        const highlight = getComputedStyle(probe).color;
        probe.remove();
        const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(element);
        return { name: `${element.getAttribute('aria-label') || element.textContent} ${element.getAttribute('type') ?? ''}`.trim(), style: outlineStyle, width: outlineWidth, isHighlight: outlineColor === highlight };
    }));
};

test('With forced colours, each login and button of the list is outlined as the arrow keys choose it', async ({ page }) => {
    await forced(page);
    await load(page, 'light');
    await page.locator('#user').click();
    await settle(page);
    await expect(page.locator('.kpxcAutocomplete-button')).toHaveCSS('border-top-style', 'solid');
    const names = [];
    for (let i = 0; i < 3; i++) {
        await page.keyboard.press('ArrowDown');
        const { name, ...outline } = await page.locator('.kpxcAutocomplete--chosen').evaluate(element => window.outlineOf(element));
        names.push(name);
        expect.soft(outline, name).toEqual(OUTLINED);
    }
    expect(new Set(names).size).toBe(3);
    expect(names).toContain(`${message('loginListUnlock')} button`);
});

// Goes round a surface with Tab until it is back where it began, and gives what had the keyboard.
const tabRound = async (page: Page, most = 20) => {
    const seen = [];
    for (let i = 0; i < most; i++) {
        const { name, ...outline } = await outlineOfFocused(page);
        if (seen.length > 0 && name === seen[0]) {
            break;
        }
        seen.push(name);
        expect.soft(outline, name).toEqual(OUTLINED);
        await page.keyboard.press('Tab');
    }
    return seen;
};

test('With forced colours, everything in the password popup is outlined while it has the keyboard', async ({ page }) => {
    await forced(page);
    const HELD = { state: 'done', password: 'vT4r-qe9X-mB2k-Lp7wZ', generated: 'held-1', adjustable: true, bits: 119, limits: '' };
    await loadSite(page, `<form onsubmit="event.preventDefault()"><input id="email" type="email" ${FIELD}><input id="password" type="password" autocomplete="new-password" ${FIELD}></form>`, { generate_password: HELD });
    await page.locator('#password').click();
    await page.locator('.kpxcPopup-value').waitFor();
    await page.keyboard.press('Tab');
    expect((await tabRound(page)).length).toBeGreaterThanOrEqual(5);

    for (const more of [ 'generatorChange', 'generatorMore' ]) {
        await page.locator('.kpxcAutocomplete-container--popup').getByText(message(more), { exact: true }).press('Enter');
        expect((await tabRound(page)).length).toBeGreaterThanOrEqual(7);
    }
});

test('With forced colours, each of the save bar\'s buttons has an edge, and an outline while it has the keyboard', async ({ page }) => {
    await forced(page);
    await load(page, 'light');
    await SURFACES['save bar'].open(page);
    const buttons = await page.locator('.kpxc-bar--visible').getByRole('button').all();
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
        await expect(button).toHaveCSS('border-top-style', 'solid');
        await button.press('Shift');
        expect.soft(await outlineOfFocused(page)).toMatchObject(OUTLINED);
    }
});

test('With forced colours, the notice\'s Dismiss is outlined while it has the keyboard', async ({ page }) => {
    await forced(page);
    await load(page, 'light');
    await SURFACES.notice.open(page);
    await page.locator('.kpxc-notification').getByRole('button').press('Shift');
    expect(await outlineOfFocused(page)).toMatchObject(OUTLINED);
});
