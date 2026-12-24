#!/usr/bin/env node
'use strict';

// Loads the packages build.js made, unpacked, in a real Chromium and a real Firefox, as a person's browser would: the other tests run the
// scripts from src/ over stand-ins for the browser's API, so a package a browser refuses passes them all. In each, the background must
// answer, the extension's own pages must be translated and run without an error, the fill shortcut must have its name, and a sign-in
// page must get keypaste's icon. Needs no keypaste, and runs on Linux alone: elsewhere a browser finds the person's own keypaste
// whatever profile it is given, and starts it.
//
// Usage: load-in-browsers.js <packages' folder> <firefox> <geckodriver>, after `node build.js` and `npx playwright install chromium`.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { FIREFOX_ID, STATUS_ACTION, Gecko, closeSetupPage, readOr, report, until, withinWait } = require('./browsers');

const [ packages, firefoxBinary, geckodriver ] = process.argv.slice(2);
if (!geckodriver) {
    console.error('usage: load-in-browsers.js <packages\' folder> <firefox> <geckodriver>');
    process.exit(2);
}

if (process.platform !== 'linux') {
    console.error('this check runs on Linux');
    process.exit(2);
}

const PAGES = [ 'popups/popup.html', 'options/options.html', 'welcome/welcome.html' ];
const SHORTCUT = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', '_locales', 'en', 'messages.json'), 'utf8')).contextMenuFillLogin.message;
const SIGN_IN = `<!doctype html><title>Sign in</title><form><input id="user" autocomplete="username" style="width:240px;height:28px">
    <input type="password" autocomplete="current-password" style="width:240px;height:28px"></form>`;

// What one of the extension's own pages finds of itself, once its words are in; run in the page.
const look = async (message) => {
    const [ status, commands ] = await Promise.all([ browser.runtime.sendMessage(message), browser.commands.getAll() ]);
    return {
        answers: typeof status?.keypasteAvailable === 'boolean',
        shortcuts: commands.map(({ description }) => description).filter(Boolean),
        untranslated: document.querySelectorAll('[data-i18n]').length,
        words: document.body.innerText.trim().length > 0,
    };
};
const LOOK = `const [ message, done ] = arguments; (${look})(message).then(done, error => done({ failed: String(error) }));`;

const requireSound = function(page, found) {
    if (!found.answers || found.untranslated > 0 || !found.words || found.shortcuts.length !== 1 || found.shortcuts[0] !== SHORTCUT) {
        throw new Error(`${page} found ${JSON.stringify(found)}, with the shortcut's name to be '${SHORTCUT}'`);
    }
    console.log(`  ${page} runs`);
};

const inChromium = async function(work, address) {
    const build = path.resolve(packages, 'chromium');
    const log = path.join(work, 'chromium.log');
    const context = await chromium.launchPersistentContext(path.join(work, 'chromium'), {
        channel: 'chromium',
        headless: true,
        env: { ...process.env, HOME: work },
        args: [ `--disable-extensions-except=${build}`, `--load-extension=${build}`, '--enable-logging', `--log-file=${log}` ],
    });
    try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20000 })
            .catch(() => Promise.reject(new Error('Chromium started no background of the extension')));
        const base = new URL('/', worker.url()).href;
        await closeSetupPage(context, new URL(base).host);
        const errors = [];
        for (const name of PAGES) {
            const page = await context.newPage();
            page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
            await page.goto(base + name);
            requireSound(name, await withinWait(page.evaluate(look, STATUS_ACTION), `${name} to answer`));
        }
        if (errors.length > 0) {
            throw new Error(errors.join('\n'));
        }

        const site = await context.newPage();
        await site.goto(address);
        await site.locator('body > [data-keypaste-icon-ready]').first().waitFor({ state: 'attached', timeout: 20000 });
        console.log('  a sign-in page has keypaste\'s icon');
    } catch (error) {
        report([ [ 'Chromium\'s log', readOr(log) ] ]);
        throw error;
    } finally {
        await context.close();
    }
};

const inFirefox = async function(work, address) {
    const log = path.join(work, 'firefox.log');
    const uuid = crypto.randomUUID();
    const gecko = await Gecko.start(geckodriver, { ...process.env, HOME: work }, log);
    try {
        console.log(`  Firefox ${(await gecko.open(firefoxBinary, uuid)).browserVersion}`);
        const id = await gecko.session('POST', '/moz/addon/install', { path: path.resolve(packages, 'firefox'), temporary: true });
        if (id !== FIREFOX_ID) {
            throw new Error(`Firefox installed ${id}`);
        }
        await gecko.closeSetupPage(uuid);
        for (const name of PAGES) {
            await gecko.openExtensionPage(`moz-extension://${uuid}/${name}`);
            await gecko.waitDisplayed('body');
            requireSound(name, await gecko.session('POST', '/execute/async', { script: LOOK, args: [ STATUS_ACTION ] }));
        }

        await gecko.session('POST', '/url', { url: address });
        await until(async () => await gecko.evaluate('return document.querySelector("body > [data-keypaste-icon-ready]") !== null') || undefined, 'the sign-in page to have keypaste\'s icon', 20000);
        console.log('  a sign-in page has keypaste\'s icon');
    } catch (error) {
        report([ [ 'Firefox\'s log', readOr(log) ] ]);
        throw error;
    } finally {
        await gecko.stop();
    }
};

(async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'keypaste-load-'));
    const server = http.createServer((_request, response) => response.writeHead(200, { 'Content-Type': 'text/html' }).end(SIGN_IN));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${server.address().port}/`;
    // Each browser is tried whatever the other did, so one run says how both are.
    let failed = false;
    for (const [ name, load ] of [ [ 'Chromium', inChromium ], [ 'Firefox', inFirefox ] ]) {
        console.log(`${name}:`);
        await load(work, address).then(() => console.log(`${name} loads its package`), error => {
            failed = true;
            console.error(`${name} FAILED: ${error.message}`);
        });
    }
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
})();
