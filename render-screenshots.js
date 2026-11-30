#!/usr/bin/env node
'use strict';

// Draws the store's and Help's screenshots: src/'s content scripts, CSS and popup in Chromium on a made-up acme.dev sign-in
// page, with browser.* answering as a paired, unlocked keypaste would. Usage: node render-screenshots.js <store dir> [help dir]

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const [ STORE_DIR, HELP_DIR ] = process.argv.slice(2);
const SRC = path.join(__dirname, 'src');
const EXTENSION = 'https://extension.test/';
const SITE = 'https://acme.dev/';
const STORE_SIZE = { width: 1280, height: 800 };
// The space kept around the field and the list in Help's crop.
const CROP_MARGIN = 24;

const CONTENT_SCRIPTS = [ 'common/browser-polyfill.min.js', 'common/global.js', 'common/sites.js', 'content/ui.js', 'content/autocomplete.js',
    'content/credential-autocomplete.js', 'content/fields.js', 'content/fill.js', 'content/form.js', 'content/icon.js',
    'content/icon-handler.js', 'content/keypaste.js', 'content/observer-helper.js', 'content/username-field.js' ];

const MESSAGES = JSON.parse(fs.readFileSync(path.join(SRC, '_locales/en/messages.json'), 'utf8'));

const LOGINS = {
    state: 'unlocked', site: 'acme.dev', warning: '', lockedVaults: [],
    entries: [
        { name: 'Acme', login: 'maya@acme.dev', uuid: '5f2c9a01e4b84d7aa1c3e0d29b6f7a10', vault: '' },
        { name: 'Acme admin', login: 'maya.ortiz', uuid: '0b7e4d22c19a4f6e8d5b3a7c2e9f1d04', vault: '' },
    ],
};

const STATUS = {
    keypasteAvailable: true, configured: true, associated: true, databaseClosed: false, encryptionKeyUnrecognized: false,
    error: undefined, iframeDetected: false, identifier: 'Chrome on MacBook Pro',
};

const ANSWERS = { list_logins: LOGINS, get_status: STATUS, load_settings: {}, is_connected: true, is_iframe_allowed: true };

// The sign-in page, its own scheme light, dark or following the system's.
const signInPage = scheme => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sign in · Acme</title>
<style>
:root { color-scheme: light; --bg: #F4F5F7; --card: #FFFFFF; --line: #D7DAE0; --text: #16181D; --muted: #5E6573; --field: #FFFFFF;
    --accent: #4F46E5; --on-accent: #FFFFFF; --ring: rgb(79 70 229 / 0.25); --shadow: 0 1px 2px rgb(16 24 40 / 0.06), 0 8px 24px rgb(16 24 40 / 0.06); }
${scheme === 'dark' ? ':root {' : scheme === 'auto' ? '@media (prefers-color-scheme: dark) { :root {' : ':root.never {'}
    color-scheme: dark; --bg: #0E1014; --card: #171A21; --line: #2C313C; --text: #ECEEF2; --muted: #9AA1AE; --field: #0E1014;
    --accent: #818CF8; --on-accent: #0E1014; --ring: rgb(129 140 248 / 0.3); --shadow: 0 1px 2px rgb(0 0 0 / 0.4), 0 8px 24px rgb(0 0 0 / 0.35);
${scheme === 'auto' ? '} }' : '}'}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display: flex; align-items: center; justify-content: space-between; height: 64px; padding: 0 40px; border-bottom: 1px solid var(--line); }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 18px; letter-spacing: -0.01em; }
.brand i { width: 26px; height: 26px; border-radius: 8px; background: var(--accent); display: inline-block; }
nav { display: flex; gap: 28px; color: var(--muted); font-size: 14px; }
main { display: grid; place-items: center; min-height: calc(100vh - 64px); padding-bottom: 64px; }
.card { width: 400px; padding: 36px 36px 56px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); }
h1 { margin: 0 0 4px; font-size: 24px; letter-spacing: -0.01em; }
.lede { margin: 0 0 24px; color: var(--muted); font-size: 14px; }
label { display: block; margin: 0 0 6px; font-size: 13px; font-weight: 600; }
input { display: block; width: 100%; height: 42px; margin: 0 0 18px; padding: 0 12px; font: inherit; color: var(--text);
    background: var(--field); border: 1px solid var(--line); border-radius: 8px; outline: none; }
input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring); }
.check { display: flex; align-items: center; gap: 8px; margin: 0 0 14px; font-weight: 400; color: var(--muted); }
.check input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
.row { display: flex; justify-content: space-between; align-items: baseline; }
.row a { font-size: 13px; color: var(--accent); text-decoration: none; }
button { width: 100%; height: 42px; margin-top: 6px; border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent); font: 600 15px system-ui, sans-serif; }
.foot { margin: 24px 0 0; text-align: center; color: var(--muted); font-size: 13px; }
.foot a { color: var(--accent); text-decoration: none; }
</style></head>
<body>
<header><div class="brand"><i></i>Acme</div><nav><span>Product</span><span>Pricing</span><span>Docs</span></nav></header>
<main><div><form class="card" onsubmit="return false">
  <h1>Sign in</h1>
  <p class="lede">Welcome back to Acme.</p>
  <label for="username">Email or username</label>
  <input id="username" name="username" type="text" autocomplete="username">
  <div class="row"><label for="password">Password</label><a href="#">Forgot password?</a></div>
  <input id="password" name="password" type="password" autocomplete="current-password">
  <label class="check"><input type="checkbox" checked> Keep me signed in</label>
  <button type="submit">Sign in</button>
</form><p class="foot">New to Acme? <a href="#">Create an account</a></p></div></main>
</body></html>`;

// A browser.* that answers each runtime message from answers, as the background would for a paired, unlocked keypaste.
const stubExtension = ({ messages, answers, base }) => {
    const getMessage = (key, subs) => {
        const list = subs === undefined ? [] : Array.isArray(subs) ? subs : [ subs ];
        return (messages[key]?.message ?? '').replace(/\$(\d)/g, (_m, n) => String(list[Number(n) - 1] ?? ''));
    };
    Object.assign(globalThis, {
        chrome: { runtime: { id: 'screenshots' } },
        browser: {
            runtime: {
                id: 'screenshots',
                getURL: file => base + file,
                getManifest: () => ({ version: '1.0.1' }),
                sendMessage: m => Promise.resolve(answers[m.action]),
                openOptionsPage: () => Promise.resolve(),
                onMessage: { addListener: () => {} },
            },
            i18n: { getMessage, getUILanguage: () => 'en' },
            tabs: { query: () => Promise.resolve([ { id: 1, url: 'https://acme.dev/' } ]), sendMessage: () => Promise.resolve() },
            webNavigation: { getAllFrames: () => Promise.resolve([ { frameId: 0 } ]) },
            storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
        },
    });
};

const openPage = async (browser, { site, system, scale = 1 }) => {
    const page = await browser.newPage({ viewport: STORE_SIZE, deviceScaleFactor: scale, colorScheme: system });
    await page.route(`${EXTENSION}**`, route => {
        const file = path.join(SRC, new URL(route.request().url()).pathname.slice(1));
        if (!file.endsWith('.css')) {
            return route.fulfill({ path: file });
        }
        // Chrome writes the extension's own address into its CSS where __MSG_@@extension_id__ stands.
        const css = fs.readFileSync(file, 'utf8').replaceAll('chrome-extension://__MSG_@@extension_id__/', EXTENSION);
        return route.fulfill({ contentType: 'text/css', body: css });
    });
    await page.route(SITE, route => route.fulfill({ contentType: 'text/html', body: signInPage(site) }));
    await page.addInitScript(stubExtension, { messages: MESSAGES, answers: ANSWERS, base: EXTENSION });
    await page.goto(SITE);
    for (const script of CONTENT_SCRIPTS) {
        await page.addScriptTag({ path: path.join(SRC, script) });
    }
    // Opens the shadow roots the scripts close, only so the list's box can be measured for Help's crop.
    await page.evaluate(() => {
        const attach = Element.prototype._attachShadow;
        Element.prototype.attachShadow = function() {
            const root = attach.call(this, { mode: 'open' });
            (window.shadowRoots ??= []).push(root);
            return root;
        };
        kpxcFields.getCombination = async () => ({});
        kpxc.getFormActionUrl = () => '';
        kpxcUsernameIcons.newIcon(document.getElementById('username'), DatabaseState.UNLOCKED);
    });
    await page.waitForFunction(() => getComputedStyle(kpxcUsernameIcons.icons[0].icon).backgroundImage.includes('keypaste'));
    return page;
};

const openList = async page => {
    await page.evaluate(() => kpxcUserAutocomplete.open(document.getElementById('username')));
    await page.waitForFunction(() => window.shadowRoots.some(root => {
        const list = root.querySelector('.kpxcAutocomplete-container--visible');
        return list && getComputedStyle(list).display === 'block' && getComputedStyle(list).borderRadius === '10px';
    }));
};

// The box around the field, its label, its icon and the list, in the page's pixels.
const fieldAndList = page => page.evaluate(margin => {
    const boxes = [ document.querySelector('label[for=username]').getBoundingClientRect(), document.getElementById('username').getBoundingClientRect(),
        ...window.shadowRoots.map(root => root.querySelector('.kpxcAutocomplete-container--visible')?.getBoundingClientRect()).filter(Boolean) ];
    const x = Math.min(...boxes.map(b => b.left)) - margin;
    const y = Math.min(...boxes.map(b => b.top)) - margin;
    return { x, y, width: Math.max(...boxes.map(b => b.right)) + margin - x, height: Math.max(...boxes.map(b => b.bottom)) + margin - y };
}, CROP_MARGIN);

// The popup as the toolbar opens it, framed and placed under the browser's toolbar at the page's top right.
const openPopup = async (page, system) => {
    await page.evaluate(({ url, system }) => {
        const frame = document.createElement('iframe');
        frame.src = url;
        frame.style.cssText = `position:fixed;top:8px;right:16px;width:360px;height:120px;border:0;border-radius:10px;z-index:2147483647;
            color-scheme:${system};box-shadow:0 12px 32px rgb(0 0 0 / 0.28), 0 0 0 0.5px rgb(0 0 0 / ${system === 'dark' ? 0.6 : 0.2});`;
        frame.id = 'popup';
        document.body.append(frame);
    }, { url: `${EXTENSION}popups/popup.html`, system });
    const popup = page.frameLocator('#popup');
    await popup.locator('#configured-and-associated').waitFor();
    const height = await popup.locator('body').evaluate(body => body.scrollHeight);
    await page.evaluate(height => document.getElementById('popup').style.height = `${height}px`, height);
};

const SHOTS = [
    { name: 'fill-list', site: 'auto', act: openList, help: true },
    { name: 'field-icon', site: 'auto', act: page => page.focus('#username'), zoom: 1.6 },
    // Only under a light system: under a dark one the list and the page would match fill-list's dark shot.
    { name: 'dark-site', site: 'dark', act: openList, systems: [ 'light' ] },
    { name: 'popup', site: 'auto', act: openPopup },
];

const main = async () => {
    if (!STORE_DIR) {
        throw new Error('Usage: node render-screenshots.js <store dir> [help dir]');
    }
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const browser = await chromium.launch();
    try {
        for (const shot of SHOTS) {
            for (const system of shot.systems ?? [ 'light', 'dark' ]) {
                const file = `${shot.name}-${system}.png`;
                const page = await openPage(browser, { site: shot.site, system, scale: shot.zoom ?? 1 });
                await shot.act(page, system);
                // A zoomed shot is the sign-in card enlarged, still 1280 by 800 pixels.
                const clip = shot.zoom ? await page.evaluate(({ width, height }) => {
                    const card = document.querySelector('main > div').getBoundingClientRect();
                    return { x: card.left + card.width / 2 - width / 2, y: card.top + card.height / 2 - height / 2, width, height };
                }, { width: STORE_SIZE.width / shot.zoom, height: STORE_SIZE.height / shot.zoom }) : undefined;
                await page.screenshot({ path: path.join(STORE_DIR, file), clip });
                await page.close();

                if (shot.help && HELP_DIR) {
                    const help = await openPage(browser, { site: shot.site, system, scale: 2 });
                    await shot.act(help, system);
                    await help.screenshot({ path: path.join(HELP_DIR, system === 'light' ? `${shot.name}.png` : `${shot.name}-dark.png`),
                        clip: await fieldAndList(help) });
                    await help.close();
                }
            }
        }
    } finally {
        await browser.close();
    }
};

main().catch(error => {
    console.error(error);
    process.exit(1);
});
