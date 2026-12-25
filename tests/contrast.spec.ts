import { test, expect, Page } from '@playwright/test';
import { loadSite, settle } from './extension-stub';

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

test('With forced colours, the login Enter picks is outlined in the list and Unlock has an edge', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await load(page, 'light');
    await SURFACES.list.open(page);
    await expect(page.locator('.kpxcAutocomplete-item.kpxcAutocomplete--chosen')).toHaveCSS('outline-style', 'solid');
    await expect(page.locator('.kpxcAutocomplete-button')).toHaveCSS('border-top-style', 'solid');
});

test('With forced colours, each of the save bar\'s buttons has an edge, and an outline while it has the keyboard', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await load(page, 'light');
    await SURFACES['save bar'].open(page);
    const buttons = await page.locator('.kpxc-bar--visible').getByRole('button').all();
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
        await expect(button).toHaveCSS('border-top-style', 'solid');
        await button.press('Shift');
        await expect(button).toHaveCSS('outline-style', 'solid');
    }
});
