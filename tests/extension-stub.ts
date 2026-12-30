import { expect, Locator, Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const messages = JSON.parse(fs.readFileSync('src/_locales/en/messages.json', 'utf8'));
export const message = (key: string, subs: unknown[] = []) =>
    messages[key].message.replace(/\$(\d)/g, (_m: string, n: string) => String(subs[Number(n) - 1] ?? ''));

type Scripts = { js: string[], run_at: string };
const scriptsAt = (start: boolean, browser = 'chromium'): string[] =>
    JSON.parse(fs.readFileSync(`dist/manifest_${browser}.json`, 'utf8')).content_scripts.filter((scripts: Scripts) => (scripts.run_at === 'document_start') === start)
        .flatMap((scripts: Scripts) => scripts.js);
// The content scripts in the order a browser's manifest loads them, those before the page's own first, the Chromium one's by default.
export const contentScripts = (browser = 'chromium') => [ ...scriptsAt(true, browser), ...scriptsAt(false, browser) ];
export const CONTENT_SCRIPTS = contentScripts();

/**
 * The extension's pages over a browser.* that answers each runtime message from answers, which window.answers holds so a test
 * can change them, sends tabs' messages to tabAnswers, records each message sent in window.sent (actions) and window.sentMessages,
 * those to tabs in window.sentToTabs and each tab opened in window.opened, and keeps runtime.onMessage's listeners in
 * window.runtimeListeners and tabs.onUpdated's in window.tabListeners. window.stored is its local storage, which starts with what stored holds.
 */
export const stubExtension = async (page: Page, answers: Record<string, unknown>, tabAnswers: Record<string, unknown> = {}, base = pathToFileURL('src/').toString(), stored: Record<string, unknown> = {}) => {
    await page.addInitScript(({ messages, answers, tabAnswers, base, stored }) => {
        const getMessage = (key: string, subs?: unknown) => {
            const list = subs === undefined ? [] : Array.isArray(subs) ? subs : [ subs ];
            return (messages[key]?.message ?? '').replace(/\$(\d)/g, (_m: string, n: string) => String(list[Number(n) - 1] ?? ''));
        };
        const sent: string[] = [];
        const sentMessages: { action: string, args?: unknown[] }[] = [];
        const runtimeListeners: ((message: unknown) => unknown)[] = [];
        const tabListeners: ((id: number, change: { url?: string }) => unknown)[] = [];
        const sentToTabs: { action: string }[] = [];
        const opened: string[] = [];
        Object.assign(globalThis, {
            sent,
            sentMessages,
            sentToTabs,
            opened,
            stored,
            runtimeListeners,
            tabListeners,
            answers,
            // Chromium's dom API, as content scripts have it.
            chrome: { runtime: { id: 'test' }, dom: { openOrClosedShadowRoot: (element: Element) => element.shadowRoot } },
            browser: {
                runtime: {
                    id: 'test',
                    getURL: (path: string) => base + path,
                    getManifest: () => ({ version: '1.0.0' }),
                    sendMessage: (m: { action: string, args?: unknown[] }) => {
                        sent.push(m.action);
                        sentMessages.push(JSON.parse(JSON.stringify(m)));
                        const answers = () => (globalThis as unknown as { answers: Record<string, unknown> }).answers[m.action];
                        // The background waits before it asks keypaste again.
                        if (m.action === 'ask_generator') {
                            return new Promise(resolve => setTimeout(() => resolve(answers()), 20));
                        }
                        const answer = answers();
                        return answer === 'pending' ? new Promise(() => {}) : Promise.resolve(answer);
                    },
                    openOptionsPage: () => Promise.resolve(),
                    onMessage: { addListener: (listener: (message: unknown) => unknown) => runtimeListeners.push(listener) },
                },
                i18n: { getMessage, getUILanguage: () => 'en' },
                tabs: {
                    query: () => Promise.resolve([ { id: 1, url: 'https://github.com/login' } ]),
                    sendMessage: (_id: number, m: { action: string }) => {
                        sentToTabs.push(m);
                        return Promise.resolve(tabAnswers[m.action]);
                    },
                    onUpdated: { addListener: (listener: (id: number, change: { url?: string }) => unknown) => tabListeners.push(listener) },
                    create: ({ url }: { url: string }) => Promise.resolve(opened.push(url)),
                },
                webNavigation: { getAllFrames: () => Promise.resolve([ { frameId: 0 }, { frameId: 3 } ]) },
                storage: {
                    local: {
                        get: (defaults: Record<string, unknown> = {}) => Promise.resolve({ ...defaults, ...stored }),
                        set: (items: Record<string, unknown>) => Promise.resolve(Object.assign(stored, items)),
                        remove: (key: string) => Promise.resolve(void delete stored[key]),
                    },
                },
            },
        });
    }, { messages, answers, tabAnswers, base, stored });
};

// Notes how keypaste judges each press, in window.judged and in the console, which a failed test's recording keeps: whether it counted, how
// long before it the element was last painted, and the longest gap between paints in the second before, over a quarter second of which has
// it seen again.
const noteJudgements = () => {
    window.judged = [];
    const paints = new WeakMap();
    Object.defineProperty(Sight.prototype, 'paintedAt', {
        get() { return paints.get(this)?.at ?? -Infinity; },
        set(at) {
            const { at: last = -Infinity, gaps = [] } = paints.get(this) ?? {};
            paints.set(this, { at, gaps: Number.isFinite(at - last) ? [ ...gaps.filter(gap => at - gap.at < 1000), { at, ms: at - last } ] : [] });
        },
    });
    const { counts } = Sight.prototype;
    Sight.prototype.counts = function(e, ...answered) {
        const now = performance.now();
        const { at, gaps = [] } = paints.get(this) ?? {};
        const isReady = this.settling.settled;
        const judgement = { counted: counts.call(this, e, ...answered), isReady, sincePaint: Math.round(now - at), longestGap: Math.round(Math.max(now - at, ...gaps.map(gap => gap.ms))) };
        window.judged.push(judgement);
        console.debug(`press judged: ${JSON.stringify(judgement)}`);
        return judgement.counted;
    };
};

// The settings background/page.js fixes, as far as the content scripts read them.
const SETTINGS = { showLoginFormIcon: true, showNotifications: true, useObserver: false, autoSubmit: false };

/**
 * A site's page with the content scripts running as the browser runs them, each browser's own, over answers; the extension's shadow roots are left
 * open so a test can read and click them, and a click there still reaches the page's hit test as the root's host.
 */
export const loadSite = async (page: Page, body: string, answers: Record<string, unknown> = {}) => {
    const extension = 'https://extension.test/';
    await page.route(`${extension}**`, route => route.fulfill({ path: `src/${new URL(route.request().url()).pathname.slice(1)}` }));
    const browser = page.context().browser()?.browserType().name() === 'firefox' ? 'firefox' : 'chromium';
    // Those that load before the page's own scripts do so here too.
    const first = scriptsAt(true, browser).map(script => `<script src="${extension}${script}"></script>`).join('');
    await page.route('https://site.test/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head>${first}<title>Site</title></head><body style="margin:0;padding:24px">${body}</body></html>` }));
    await stubExtension(page, { load_settings: SETTINGS, get_status: { keypasteAvailable: true }, is_connected: true, is_iframe_allowed: true,
        ...answers }, {}, extension);
    await page.addInitScript(() => {
        const attach = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function(init: ShadowRootInit) {
            return attach.call(this, { ...init, mode: 'open' });
        };
    });
    if (browser === 'firefox') {
        // Firefox gives content scripts, never pages, each element's shadow root as openOrClosedShadowRoot.
        await page.addInitScript(() => Object.defineProperty(Element.prototype, 'openOrClosedShadowRoot', { get() { return this.shadowRoot; } }));
    }
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto('https://site.test/');
    // keypaste.js starts the content script as it loads, so it comes last, once everything it calls is there.
    for (const script of scriptsAt(false, browser).filter(script => script !== 'content/keypaste.js')) {
        await page.addScriptTag({ path: `src/${script}` });
    }
    await page.evaluate(noteJudgements);
    await page.addScriptTag({ path: 'src/content/keypaste.js' });
    await page.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
};

// keypaste's generator, open in its own window for the page, with nothing applied yet.
export const GENERATOR = { open_generator: { state: 'open', window: 'w1' }, ask_generator: { state: 'open' }, keep_draft: { state: 'done', written: 'drafted' } };

// Opens it from a click in the field, which only offers the button.
export const openGenerator = async (page: Page, field: Locator) => {
    await field.click();
    const open = page.getByRole('button', { name: message('generatorOpen') });
    // A notice beside it can be ready first, and a press before the popup itself has been seen counts for nothing.
    await expect.poll(() => open.evaluate(button => (button.getRootNode() as ShadowRoot).host?.hasAttribute('data-keypaste-ready') ?? false)).toBe(true);
    await pressOnceSeen(page, () => open.click());
};

// The person applies a password in keypaste's window.
export const applyInKeypaste = (page: Page, password: string, generated = 'history-1') =>
    page.evaluate(done => { window.answers.ask_generator = done; }, { state: 'done', password, generated });

// The messages the extension's scripts sent with an action, as their arguments.
export const sentWith = (page: Page, action: string) =>
    page.evaluate((action) => window.sentMessages.filter(m => m.action === action).map(m => m.args ?? []), action);

// The stub answers every message with a promise already settled, so whatever a page's event set off has run once the page has
// taken one more task; a check that nothing happened waits for this rather than for a time.
export const afterAnswers = (page: Page) => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));

// A pick or an answer counts only once keypaste's list or bar has been on screen half a second, which its host then says.
export const settle = (page: Page) => page.locator(':is(html, body) > [data-keypaste-ready]').first().waitFor({ state: 'attached' });

// When the list's or bar's current showing began, and a wait for a later one, after a change that has it seen again.
export const showing = (page: Page) => page.locator(':is(html, body) > [data-keypaste-ready]').first().getAttribute('data-keypaste-ready');
export const settleAfter = (page: Page, before: string | null) => page.waitForFunction(before => {
    const now = document.querySelector(':is(html, body) > [data-keypaste-ready]')?.getAttribute('data-keypaste-ready');
    return now && now !== before;
}, before);

// Measures in window.longestStop how long the browser drew nothing, by the page's own frames and not by what keypaste says of them.
const watchStops = (page: Page) => page.evaluate(() => {
    let last = performance.now();
    window.longestStop = 0;
    const beat = () => {
        window.longestStop = Math.max(window.longestStop, performance.now() - last);
        last = performance.now();
        window.beating = requestAnimationFrame(beat);
    };
    cancelAnimationFrame(window.beating);
    beat();
});

// Presses once the list or bar counts a press. After the browser drew nothing for a quarter second, as when a busy machine stops it, keypaste
// has itself seen again, which can come after it said it was ready: only then is it pressed again, as a person would, so a press refused for
// any other reason still fails its test.
export const pressOnceSeen = async (page: Page, press: () => Promise<void>) => {
    for (let presses = 0; presses < 5; presses++) {
        await watchStops(page);
        await settle(page);
        const before = await showing(page);
        await press();
        const isRefused = await page.evaluate(before => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
            resolve(window.longestStop > 200 && document.querySelector(':is(html, body) > [data-keypaste-ready]')?.getAttribute('data-keypaste-ready') !== before)))), before);
        if (!isRefused || await page.locator('.kpxcAutocomplete-container--visible, .kpxc-bar--visible').count() === 0) {
            return;
        }
    }
};

// Presses a page's own button. Firefox on a busy machine now and then gives a page the button going up without its going down, with keypaste's
// scripts there or not, and makes no click of that: only then is it pressed again.
export const pressWhole = async (page: Page, button: Pick<Locator, 'click'>) => {
    for (let presses = 0; presses < 3; presses++) {
        await page.evaluate(() => {
            window.pressed = [];
            for (const event of [ 'pointerdown', 'mouseup' ]) {
                window.addEventListener(event, () => window.pressed.push(event), { capture: true, once: true });
            }
        });
        await button.click();
        // A page the press has already led away from was given it.
        const isHalf = await page.evaluate(() => window.pressed?.includes('mouseup') && !window.pressed.includes('pointerdown')).catch(() => false);
        if (!isHalf) {
            return;
        }
    }
};

// A click on the key icon continues a fill only once the icon has been on screen, in one place and uncovered, half a second, which
// its host then says.
export const iconSettled = (page: Page) => page.locator('body > [data-keypaste-icon-ready]').first().waitFor({ state: 'attached' });

// Clicks the key icon once it counts a click. One it refuses opens the list instead, and is made again only where the browser had stopped, as
// pressOnceSeen does.
export const clickIconOnceSeen = async (page: Page, click = () => page.locator('.kpxc-username-icon').click()) => {
    for (let clicks = 0; clicks < 5; clicks++) {
        await watchStops(page);
        await iconSettled(page);
        await click();
        const isRefused = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
            resolve(window.longestStop > 200 && window.judged.at(-1)?.counted === false)))));
        if (!isRefused) {
            return;
        }
        await page.keyboard.press('Escape');
    }
};

// The words in part of the list, those it draws from attributes, which no page can search, among them.
export const wordsIn = (part: Locator) => part.evaluateAll(parts => parts.flatMap(part => [ ...part.querySelectorAll('*'), part ])
    .flatMap(element => [ element.getAttribute('data-text'), ...[ ...element.childNodes ].filter(node => node.nodeType === 3).map(node => node.nodeValue) ])
    .filter(Boolean).join(' '));

declare global {
    interface Window {
        [name: string]: any;
    }
}
