#!/usr/bin/env node
'use strict';

// scripts/verify-browser-fill.sh's browser half. tests/Keypaste.AppDriver holds a vault of logins and answers keypaste's
// pairing prompt; each browser loads keypaste's extension, pairs, and visits pages a local HTTPS server serves under test names,
// where a trusted click in the field opens keypaste's list of names and trusted keys pick one, as a person's do. Each
// page's fields and the owner's log must show what keypaste's rules allow: the list written as one line and no password before
// a pick, and a pick filled at once with no prompt and its fill recorded with the page's origin, on the item's site at the first
// visit and again, on a subdomain, on an http page and on a form posting elsewhere; a lookalike and another tenant of a shared
// host listing nothing; the fill shortcut with no field focused opening the list in the page's first login field, continuing a
// split sign-in as the key icon does, reaching into a frame keypaste already fills and asking nothing of one it doesn't, in the
// Chromium family, whose extension worker can run it; a sign-in split across pages, the username's page releasing no password and the password's page
// filled by the next click with no list; a one-time code filled after its login, by that click and by a pick; a frame from
// another site filled only with its own site's login once the person trusts it in keypaste, asked again once Settings removes
// that trust, and refused when they don't; a frame of the page's own site filled as the page is, with no question; and a
// sandboxed frame refused by the extension itself. Typing closes a list only a person's click could open. A successful sign-up
// saves by itself and fills its username or email where asked. A generated password goes into both fields on Apply and stays
// in a draft until Save. Undo takes back each save and a password update. Never goes to keypaste and stops the bar. A code
// fills only the field labelled for it or one box per digit.
//
// Usage: fill-in-browsers.js <settings.json>, written by verify-browser-fill.sh:
//   { root, driver, keypaste, vault, real, geckodriver, cert, key, chromiumBuild, edgeBuild, firefoxBuild, chromeId, edgeId,
//     browsers: [ { name: chromium|chrome|edge|brave|firefox|librewolf, executable } ] }
// With real set, keypaste is turned on in the browsers' own places for this user, as on a runner that is thrown away;
// otherwise in folders under root.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { chromium } = require('@playwright/test');
const { WAIT_MS, ELEMENT, FIREFOX_ID, STATUS_ACTION, escape, pause, readOr, listOr, report, statusOr, withinWait, until, freePort,
    HeldApp, pair, closeSetupPage, Gecko } = require('./browsers');

const settings = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { root, driver, keypaste, vault, real, geckodriver } = settings;

// The build each browser loads, the ID its store gives it, and how keypaste names it: Chromium and Brave take the Chrome Web
// Store's build, and Edge its own under Microsoft Edge Add-ons' key.
const chromeBuild = { build: settings.chromiumBuild, id: settings.chromeId, identity: `keypaste's extension from the Chrome Web Store (${settings.chromeId})` };
const BUILDS = {
    chromium: chromeBuild,
    chrome: chromeBuild,
    brave: chromeBuild,
    edge: { build: settings.edgeBuild, id: settings.edgeId, identity: `keypaste's extension from Microsoft Edge Add-ons (${settings.edgeId})` },
    firefox: { build: settings.firefoxBuild, identity: `keypaste's extension from Firefox Add-ons (${FIREFOX_ID})` },
};
// LibreWolf, a Firefox fork, runs the Firefox build and reads Firefox's manifest (HostPlaces.Slot).
BUILDS.librewolf = BUILDS.firefox;
const runsFirefoxAddOn = (name) => name === 'firefox' || name === 'librewolf';
// The runner starts this script once per browser. Even separate profiles would share the owner's Never choices.
if (settings.browsers.length !== 1) {
    throw new Error('each browser needs its own keypaste home and vault');
}
const [ requested ] = settings.browsers;
const browser = { ...requested, ...BUILDS[requested.name] };
const { KEYPASTE_DRIVER_PASSWORD: master, ...inherited } = process.env;
if (!master) {
    console.error('KEYPASTE_DRIVER_PASSWORD names no master password');
    process.exit(2);
}

// How long to watch for an action that must not happen.
const QUIET_MS = 5000;
// Any line the driver prints about a prompt in keypaste, none of which a fill may bring.
const PROMPT = /^(\w+-)?prompt\b/;
const platform = process.platform;
const keypasteHome = path.join(root, 'keypaste-home');
const home = real ? os.homedir() : path.join(root, 'home');
const configHome = real ? (process.env.XDG_CONFIG_HOME || path.join(home, '.config')) : path.join(root, 'config');
const localAppData = real ? process.env.LOCALAPPDATA : path.join(root, 'localappdata');
const appData = real ? process.env.APPDATA : path.join(root, 'appdata');
const auditLog = path.join(keypasteHome, 'audit.jsonl');

// The places, as Core's HostPlaces names them, where each browser keeps its profiles and reads keypaste's manifest.
const hostPlaceDir = function(name) {
    const folder = {
        darwin: { chromium: 'Chromium', chrome: 'Google/Chrome', edge: 'Microsoft Edge', brave: 'BraveSoftware/Brave-Browser' },
        linux: { chromium: 'chromium', chrome: 'google-chrome', edge: 'microsoft-edge', brave: 'BraveSoftware/Brave-Browser' },
    }[platform]?.[name];
    if (platform === 'darwin') {
        return path.join(home, 'Library', 'Application Support', folder);
    }
    if (platform === 'linux') {
        return path.join(configHome, folder);
    }
    // Windows reads the manifest through the registry, so any folder holds the profile.
    return path.join(root, 'profiles', name);
};

// A browser refuses DevTools on its default profile folder, so each runs in a folder of its own whose NativeMessagingHosts is
// the one keypaste wrote; Windows reads the registry wherever the profile is.
const userDataDir = function(name) {
    if (platform === 'win32') {
        return hostPlaceDir(name);
    }
    const own = path.join(root, 'profiles', name);
    fs.mkdirSync(own, { recursive: true });
    const hosts = path.join(own, 'NativeMessagingHosts');
    fs.rmSync(hosts, { force: true });
    fs.symlinkSync(manifestDirectory(name), hosts, 'dir');
    return own;
};

const manifestDirectory = function(name) {
    if (platform === 'win32') {
        return path.join(localAppData, 'keypaste', 'NativeMessagingHosts');
    }
    if (runsFirefoxAddOn(name)) {
        return platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts')
            : path.join(home, '.mozilla', 'native-messaging-hosts');
    }
    // Brave on macOS reads Chrome's folder, where keypaste writes its manifest (HostPlaces.Slot).
    return path.join(hostPlaceDir(platform === 'darwin' && name === 'brave' ? 'chrome' : name), 'NativeMessagingHosts');
};

const ownerEnvironment = {
    ...inherited,
    HOME: home,
    KEYPASTE_HOME: keypasteHome,
    KEYPASTE_DRIVER_PASSWORD: master,
    KEYPASTE_DRIVER_BROWSER_PROGRAM: keypaste,
    KEYPASTE_DRIVER_BROWSER_HOME: home,
    KEYPASTE_DRIVER_BROWSER_USERPROFILE: real ? os.homedir() : home,
    KEYPASTE_DRIVER_BROWSER_XDG_CONFIG_HOME: configHome,
    KEYPASTE_DRIVER_BROWSER_APPDATA: appData,
    KEYPASTE_DRIVER_BROWSER_LOCALAPPDATA: localAppData,
    KEYPASTE_DRIVER_BROWSER_REGISTRY_ROOT: real ? 'Software' : 'Software\\keypaste-tests\\browser-fill',
};
// What each browser passes to the keypaste it starts: the user folders the host was set up in, and the held vault.
const browserEnvironment = { ...inherited, HOME: home, XDG_CONFIG_HOME: configHome, KEYPASTE_HOME: keypasteHome, KEYPASTE_VAULT: vault };

// The pages. Every name resolves to this machine; the certificate names them all.
const NAMES = {
    shop: 'shop.test',
    www: 'www.shop.test',
    frame: 'login.shop.test',
    lookalike: 'shop.test.evil.test',
    other: 'pay.other.test',
    mail: 'mail.test',
    alice: 'alice.github.io',
    bob: 'bob.github.io',
    router: 'router.test',
    signup: 'signup.test',
    codes: 'codes.test',
};

const field = 'display:block;box-sizing:border-box;width:320px;height:40px;margin:12px;font-size:16px';
const form = (action, email = false) => `<form method="post" action="${action}">
<input id="username" name="username" ${email ? 'type="email" autocomplete="email"' : 'autocomplete="username"'} style="${field}">
<input id="password" name="password" type="password" autocomplete="current-password" style="${field}">
<button type="submit" style="margin:12px">Sign in</button>
</form>`;
const signUpForm = (joins = false) => `<form method="post" action="${joins ? '/joined' : '/accounts'}">
${joins ? `<input id="username" name="username" autocomplete="username" style="${field}">` : ''}
<input id="${joins ? 'email' : 'username'}" name="email" type="email" autocomplete="email" style="${field}">
<input id="password" name="password" type="password" autocomplete="new-password" minlength="12" style="${field}">
<input id="confirm" name="confirm" type="password" autocomplete="new-password" style="${field}">
<button type="submit" style="margin:12px">Create account</button>
</form><a id="end" href="#end">End</a>`;
const changeForm = `<form method="post" action="/password">
<input id="username" name="username" autocomplete="username" value="dana" style="${field}">
<input id="current" name="current" type="password" autocomplete="current-password" style="${field}">
<input id="password" name="password" type="password" autocomplete="new-password" style="${field}">
<input id="confirm" name="confirm" type="password" autocomplete="new-password" style="${field}">
<button type="submit" style="margin:12px">Change password</button>
</form><a id="end" href="#end">End</a>`;
const codeForm = `<form method="post" action="/verify">
<input id="username" name="username" autocomplete="username" style="${field}">
<label style="display:block;margin:12px">Verification code <input id="code" name="code" inputmode="numeric" style="${field}"></label>
<button type="submit" style="margin:12px">Verify</button>
</form>`;
const boxesForm = `<form method="post" action="/verify"><div style="margin:12px">${Array.from({ length: 6 }, (_, i) =>
    `<input id="box${i}" name="box${i}" maxlength="1" inputmode="numeric" style="width:36px;height:44px;margin:0 4px;font-size:20px">`).join('')}</div>
<button type="submit" style="margin:12px">Verify</button></form>`;
const onlyUsername = `<form method="post" action="/next">
<input id="username" name="username" autocomplete="username" style="${field}">
<button type="submit" style="margin:12px">Next</button>
</form>`;
const onlyPassword = `<form method="post" action="/session">
<input id="password" name="password" type="password" autocomplete="current-password" style="${field}">
<button type="submit" style="margin:12px">Sign in</button>
</form>`;
const oneTimeCode = `<form method="post" action="/verify">
<input id="code" name="code" autocomplete="one-time-code" inputmode="numeric" style="${field}">
<button type="submit" style="margin:12px">Verify</button>
</form>`;
const frameOf = (src, sandbox = '') => `<iframe id="frame" ${sandbox} src="${src}" style="width:400px;height:240px;border:0"></iframe>`;
const pageOf = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0">${body}</body></html>`;

// The forms the pages posted, which a fill never does.
const submitted = [];

const serve = function(port, httpsPort) {
    return (request, response) => {
        const url = new URL(request.url, `https://${request.headers.host}`);
        let body;
        if (url.pathname === '/login') {
            body = pageOf('Sign in', form('/session'));
        } else if (url.pathname === '/email') {
            body = pageOf('Sign in by email', form('/session', true) + '<a id="end" href="#end">End</a>');
        } else if (url.pathname === '/cross') {
            body = pageOf('Sign in', form(`https://${NAMES.other}:${httpsPort}/session`));
        } else if (url.pathname === '/signup') {
            body = pageOf('Sign up', signUpForm());
        } else if (url.pathname === '/join') {
            body = pageOf('Sign up', signUpForm(true));
        } else if (url.pathname === '/joined' && request.method === 'POST') {
            submitted.push(`${request.headers.host}${url.pathname}`);
            body = pageOf('Account created', '<p>Welcome</p><button>Sign out</button>');
        } else if (url.pathname === '/change') {
            body = pageOf('Change password', changeForm);
        } else if (url.pathname === '/code') {
            body = pageOf('Verify', codeForm);
        } else if (url.pathname === '/boxes') {
            body = pageOf('Verify', boxesForm);
        } else if (url.pathname === '/username') {
            body = pageOf('Sign in', onlyUsername);
        } else if (url.pathname === '/next-password') {
            body = pageOf('Sign in', onlyPassword);
        } else if (url.pathname === '/otp') {
            body = pageOf('Verify', oneTimeCode);
        } else if (url.pathname === '/framed') {
            body = pageOf('Framed', frameOf(`https://${NAMES.frame}:${httpsPort}/login?next=/frame`));
        } else if (url.pathname === '/framed-other') {
            body = pageOf('Framed', frameOf(`https://${NAMES.other}:${httpsPort}/login?next=/frame`));
        } else if (url.pathname === '/sandboxed') {
            body = pageOf('Framed', frameOf(`https://${NAMES.shop}:${httpsPort}/login?next=/frame`, 'sandbox="allow-scripts allow-forms"'));
        } else {
            if (request.method === 'POST') {
                submitted.push(`${request.headers.host}${url.pathname}`);
            }
            response.writeHead(request.method === 'POST' ? 204 : 404);
            response.end();
            return;
        }
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(body);
    };
};

const startServers = async function() {
    const httpsPort = await freePort();
    const httpPort = await freePort();
    const secure = https.createServer({ cert: fs.readFileSync(settings.cert), key: fs.readFileSync(settings.key) }, serve(httpsPort, httpsPort));
    const plain = http.createServer(serve(httpPort, httpsPort));
    await Promise.all([ [ secure, httpsPort ], [ plain, httpPort ] ].map(([ server, port ]) =>
        new Promise((resolve, reject) => server.on('error', reject).listen(port, '127.0.0.1', resolve))));
    return { httpsPort, httpPort, close: () => Promise.all([ secure, plain ].map((server) => new Promise((resolve) => server.close(resolve)))) };
};

// The logins, each a password no page and no log line may show.
const logins = (ports) => [
    { title: 'Shop', username: 'dana', password: `shop-dana-${crypto.randomUUID()}`, url: `https://${NAMES.shop}:${ports.httpsPort}` },
    { title: 'Shop work', username: 'sam', password: `shop-sam-${crypto.randomUUID()}`, url: `https://${NAMES.shop}:${ports.httpsPort}` },
    { title: 'Mail', username: 'dana', password: `mail-dana-${crypto.randomUUID()}`, url: `https://${NAMES.mail}:${ports.httpsPort}` },
    { title: 'Pages', username: 'alice', password: `pages-alice-${crypto.randomUUID()}`, url: `https://${NAMES.alice}:${ports.httpsPort}` },
    { title: 'Router', username: 'admin', password: `router-admin-${crypto.randomUUID()}`, url: `http://${NAMES.router}:${ports.httpPort}` },
    { title: 'Pay', username: 'pat', password: `pay-pat-${crypto.randomUUID()}`, url: `https://${NAMES.other}:${ports.httpsPort}` },
];

// A login with a one-time code, which keypaste set cannot write, is imported from a LastPass export as a person's would be.
// A different seed from Mail's, so a code from the previous site cannot stand in for this one's.
const TOTP_SECRET = 'GEZDGNBVGY3TQOJQ';
const codesPassword = `codes-dana-${crypto.randomUUID()}`;
const privateValues = new Set([ codesPassword, TOTP_SECRET ]);
const addCodeLogin = function(ports) {
    const exported = path.join(root, 'codes.csv');
    fs.writeFileSync(exported, `url,username,password,totp,extra,name,grouping,fav\nhttps://${NAMES.codes}:${ports.httpsPort},dana,${codesPassword},${TOTP_SECRET},,Codes,,0\n`);
    const imported = spawnSync(keypaste, [ 'import', exported, '--vault', vault ], {
        env: { ...inherited, HOME: home, KEYPASTE_HOME: keypasteHome },
        input: `${master}\n`,
        encoding: 'utf8',
    });
    if (imported.status !== 0) {
        throw new Error(`keypaste import exited ${imported.status}: ${imported.stderr}`);
    }
};

// Mail's one-time code: a TOTP seed in KeePassXC's otp field, which keypaste turns into a code and never sends.
const MAIL_SEED = 'JBSWY3DPEHPK3PXP';
const MAIL_OTP = `otpauth://totp/Mail:dana?secret=${MAIL_SEED}&issuer=Mail&period=30&digits=6&algorithm=SHA1`;

// RFC 6238's code for a base32 seed at a time step, as keypaste computes it.
const totpAt = function(seed, step) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = [ ...seed ].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
    const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = crypto.createHmac('sha1', key).update(counter).digest();
    const offset = mac[mac.length - 1] & 0x0f;
    return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
};

// The codes that are current around now, one step either side, since the fill and the check fall in different moments.
const currentCodes = function(seed) {
    const step = Math.floor(Date.now() / 30000);
    return [ step - 1, step, step + 1 ].map((at) => totpAt(seed, at));
};

const addLogins = function(items) {
    for (const item of items) {
        const added = spawnSync(keypaste, [ 'set', item.title, '--username', item.username, '--url', item.url, '--password', '--vault', vault ], {
            env: { ...inherited, HOME: home, KEYPASTE_HOME: keypasteHome },
            input: `${master}\n${item.password}\n`,
            encoding: 'utf8',
        });
        if (added.status !== 0) {
            throw new Error(`keypaste set ${item.title} exited ${added.status}: ${added.stderr}`);
        }
    }

    // keypaste leaves KeePassXC's otp field to its own one-time-code setup, which the driver does as the item pane does.
    const otp = spawnSync(driver, [ 'totp', vault, '', 'Mail' ], {
        env: { ...inherited, HOME: home, KEYPASTE_HOME: keypasteHome, KEYPASTE_DRIVER_PASSWORD: master },
        input: `${MAIL_OTP}\n`,
        encoding: 'utf8',
    });
    if (otp.status !== 0) {
        throw new Error(`the driver's totp for Mail exited ${otp.status}: ${otp.stderr}`);
    }
};

// These pages put no div directly under body or html. Field menus live in the body and the bar under html (ui.js).
const PAGE_STATE = `
    const value = (id) => document.getElementById(id)?.value ?? null;
    const ours = [ ...document.body.children ].filter((element) => element.tagName === 'DIV');
    const bar = document.querySelector('html > div');
    const rect = (document.getElementById('username') ?? document.getElementById('password') ?? document.getElementById('code'))?.getBoundingClientRect();
    return {
        username: value('username'),
        password: value('password'),
        code: value('code'),
        focused: document.activeElement?.id ?? '',
        icons: ours.filter((element) => element.style.cssText === 'all: unset;').length,
        notices: ours.filter((element) => element.style.display === 'block').length,
        divs: ours.length,
        styles: ours.map((element) => element.style.cssText.slice(0, 60)),
        ready: Math.max(0, ...ours.map((element) => Number(element.getAttribute('data-keypaste-ready')) || 0)),
        bar: Boolean(bar),
        barReady: Number(bar?.getAttribute('data-keypaste-ready')) || 0,
        iconReady: ours.some((element) => element.hasAttribute('data-keypaste-icon-ready')),
        field: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
    };`;

// A field menu takes a pick only once it has been on screen a moment. Its host names when that showing began (sight.js).
const readyAfter = (tab, name, after, framed = false) => until(async () => {
    const { ready } = await tab.state(framed);
    return ready > after ? ready : undefined;
}, `${name}'s field menu to take a pick`);

// Where the extension draws the field icon on a 40-pixel field: its right end, centred, as icon-handler.js places it.
const iconPoint = (rect) => ({ x: rect.left + rect.width - 19, y: rect.top + rect.height / 2 });
// A point in a field away from its icon.
const fieldPoint = (rect) => ({ x: rect.left + Math.min(40, rect.width / 2), y: rect.top + rect.height / 2 });


// A Chromium-family browser started here, so its standard error, where the hosts it starts write theirs, reaches a file. The
// extension is loaded over the DevTools pipe, as branded Chrome no longer loads one from its command line, and pages are driven
// through the DevTools port.
const launchChromiumFamily = async function(browser, log, spki) {
    // The browser's own password manager stays off, so whatever fills a page is keypaste.
    const preferences = path.join(userDataDir(browser.name), 'Default', 'Preferences');
    fs.mkdirSync(path.dirname(preferences), { recursive: true });
    fs.writeFileSync(preferences, JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false } }));
    const child = spawn(browser.executable, [
        '--headless',
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--password-store=basic',
        '--use-mock-keychain',
        '--enable-logging=stderr',
        '--v=0',
        '--remote-debugging-pipe',
        '--remote-debugging-port=0',
        '--enable-unsafe-extension-debugging',
        `--host-resolver-rules=${Object.values(NAMES).map((name) => `MAP ${name} 127.0.0.1`).join(',')}`,
        `--ignore-certificate-errors-spki-list=${spki}`,
        '--disable-features=HttpsUpgrades',
        `--user-data-dir=${userDataDir(browser.name)}`,
        'about:blank',
    ], { env: browserEnvironment, stdio: [ 'ignore', 'pipe', 'pipe', 'pipe', 'pipe' ] });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    const out = fs.createWriteStream(log);
    child.stdout.pipe(out, { end: false });
    let devtools;
    const stop = async () => {
        await devtools?.close().catch(() => {});
        child.kill();
        await withinWait(exited, `${browser.name} to exit`);
        await new Promise((resolve) => out.end(resolve));
    };
    try {
        const endpoint = await withinWait(new Promise((resolve, reject) => {
            readline.createInterface({ input: child.stderr }).on('line', (line) => {
                out.write(line + '\n');
                const listening = /DevTools listening on (ws:\/\/\S+)/.exec(line);
                if (listening) {
                    resolve(listening[1]);
                }
            });
            exited.then((code) => reject(new Error(`${browser.name} exited with ${code} before it listened for DevTools`)));
        }), `${browser.name} to listen for DevTools`);

        // The pipe's messages are JSON, each ended by a NUL.
        const loaded = withinWait(new Promise((resolve, reject) => {
            let pending = '';
            child.stdio[4].on('data', (chunk) => {
                pending += chunk.toString('utf8');
                let end;
                while ((end = pending.indexOf('\0')) >= 0) {
                    const message = JSON.parse(pending.slice(0, end));
                    pending = pending.slice(end + 1);
                    if (message.id === 1) {
                        message.error ? reject(new Error(`Extensions.loadUnpacked: ${message.error.message}`)) : resolve(message.result.id);
                    }
                }
            });
        }), `${browser.name} to load the extension`);
        child.stdio[3].write(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: browser.build } }) + '\0');
        const id = await loaded;
        if (id !== browser.id) {
            throw new Error(`${browser.name} loaded the extension as ${id}, not ${browser.id}`);
        }

        devtools = await chromium.connectOverCDP(endpoint);
        const context = devtools.contexts()[0];
        const version = devtools.version();
        return { context, version, stop };
    } catch (error) {
        await stop();
        throw error;
    }
};

// A page of a Chromium-family browser, through Playwright.
class ChromiumTab {
    constructor(page, extensionId) {
        this.page = page;
        this.extensionId = extensionId;
    }

    // No automation presses a browser's own shortcut, so the extension's worker runs its handler of one as the browser does.
    async shortcut(command) {
        const worker = this.page.context().serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${this.extensionId}/`));
        if (!worker) {
            throw new Error(`the worker of the extension ${this.extensionId} is not running`);
        }
        // The handler sends the shortcut to the current tab, which the browser started with beside this one.
        await this.page.bringToFront();
        const current = await worker.evaluate('getCurrentTab().then((tab) => tab?.url ?? \'\')');
        if (current !== this.page.url()) {
            throw new Error(`the extension's current tab is ${current || 'none'}, not ${this.page.url()}`);
        }
        await worker.evaluate(`runShortcut(${JSON.stringify(command)})`);
    }

    async goto(url) {
        await this.page.goto(url, { waitUntil: 'load' });
    }

    async reload() {
        await this.page.reload({ waitUntil: 'load' });
    }

    // The page's state, in its frame when framed names one.
    async state(framed = false) {
        const frame = framed ? await (await this.page.$('#frame')).contentFrame() : this.page.mainFrame();
        const state = await frame.evaluate(`(() => {${PAGE_STATE}})()`);
        if (framed && state.field) {
            const box = await (await this.page.$('#frame')).boundingBox();
            state.field.left += box.x;
            state.field.top += box.y;
        }
        return state;
    }

    // A click at a point of the page, or, framed, through the frame's own locator at the point within it, so it lands in the
    // frame however the browser runs it.
    async clickAt({ x, y }, framed = false) {
        if (!framed) {
            await this.page.mouse.click(x, y);
            return;
        }
        const box = await (await this.page.$('#frame')).boundingBox();
        await this.page.frameLocator('#frame').locator('html').click({ position: { x: x - box.x, y: y - box.y }, force: true });
    }

    // A trusted key press to whatever has focus; the browser routes it into a frame that holds the focus.
    async press(key, _framed = false) {
        await this.page.keyboard.press(key);
    }

    async type(text) {
        await this.page.keyboard.type(text);
    }

    // What the page's own document has at a point: a shadow root the extension draws in shows as its host.
    at({ x, y }, framed = false) {
        if (!framed) {
            return this.page.evaluate(`document.elementFromPoint(${x}, ${y})?.tagName ?? ''`);
        }
        return (async () => {
            const element = await this.page.$('#frame');
            const box = await element.boundingBox();
            return (await element.contentFrame()).evaluate(`document.elementFromPoint(${x - box.x}, ${y - box.y})?.tagName ?? ''`);
        })();
    }

    // Runs a function body in the page, as the page's own script.
    run(body) {
        return this.page.evaluate(`(() => {${body}})()`);
    }

    async openOptions() {
        await this.page.goto(`chrome-extension://${this.extensionId}/options/options.html`);
    }

    neverSites() {
        return this.page.evaluate(() => chrome.runtime.sendMessage({ action: 'get_never_sites' }));
    }
}

// A page of Firefox, through geckodriver.
class FirefoxTab {
    constructor(gecko, uuid) {
        this.gecko = gecko;
        this.uuid = uuid;
    }

    // geckodriver reaches neither the browser's shortcuts nor the add-on's background page.
    shortcut = undefined;

    async goto(url) {
        await this.gecko.session('POST', '/url', { url });
    }

    async reload() {
        await this.gecko.session('POST', '/refresh', {});
    }

    async state(framed = false) {
        if (!framed) {
            return this.gecko.evaluate(PAGE_STATE);
        }
        const frame = await this.gecko.element('#frame');
        const box = await this.gecko.session('GET', `/element/${frame}/rect`);
        await this.gecko.session('POST', '/frame', { id: { [ELEMENT]: frame } });
        try {
            const state = await this.gecko.evaluate(PAGE_STATE);
            if (state.field) {
                state.field.left += box.x;
                state.field.top += box.y;
            }
            return state;
        } finally {
            await this.gecko.session('POST', '/frame/parent', {});
        }
    }

    // Framed, the click is sent in the frame's own browsing context, at the point within it, so it reaches a frame Firefox runs
    // in another process; from the top document's it reached a frame of the page's site but not one of another site.
    async clickAt({ x, y }, framed = false) {
        if (!framed) {
            await this.gecko.clickAt(x, y);
            return;
        }
        const frame = await this.gecko.element('#frame');
        const box = await this.gecko.session('GET', `/element/${frame}/rect`);
        await this.gecko.session('POST', '/frame', { id: { [ELEMENT]: frame } });
        try {
            await this.gecko.clickAt(x - box.x, y - box.y);
        } finally {
            await this.gecko.session('POST', '/frame/parent', {});
        }
    }

    // Framed, the press is sent in the frame's own browsing context, as a framed click is, so it reaches the field focused in a
    // frame Firefox runs in another process.
    async press(key, framed = false) {
        if (!framed) {
            await this.gecko.press(key);
            return;
        }
        const frame = await this.gecko.element('#frame');
        await this.gecko.session('POST', '/frame', { id: { [ELEMENT]: frame } });
        try {
            await this.gecko.press(key);
        } finally {
            await this.gecko.session('POST', '/frame/parent', {});
        }
    }

    async type(text) {
        await this.gecko.type(text);
    }

    // For a failure's message: every element under a point, each body div's box and display, and the frame as a PNG.
    async describe({ x, y }) {
        const frame = await this.gecko.element('#frame');
        const box = await this.gecko.session('GET', `/element/${frame}/rect`);
        const png = await this.gecko.session('GET', `/element/${frame}/screenshot`).catch((error) => `(no picture: ${error.message})`);
        await this.gecko.session('POST', '/frame', { id: { [ELEMENT]: frame } });
        try {
            const inside = await this.gecko.evaluate(`return {
                under: document.elementsFromPoint(${x - box.x}, ${y - box.y}).map((e) => e.tagName + (e.id ? '#' + e.id : '')),
                divs: [ ...document.body.children ].filter((e) => e.tagName === 'DIV').map((e) => {
                    const r = e.getBoundingClientRect();
                    return { rect: [ r.left, r.top, r.width, r.height ], display: getComputedStyle(e).display, popover: e.matches(':popover-open') };
                }),
                visibility: document.visibilityState,
            };`);
            return { ...inside, frame: box, png };
        } finally {
            await this.gecko.session('POST', '/frame/parent', {});
        }
    }

    async at({ x, y }, framed = false) {
        if (!framed) {
            return this.gecko.evaluate(`return document.elementFromPoint(${x}, ${y})?.tagName ?? '';`);
        }
        const frame = await this.gecko.element('#frame');
        const box = await this.gecko.session('GET', `/element/${frame}/rect`);
        await this.gecko.session('POST', '/frame', { id: { [ELEMENT]: frame } });
        try {
            return await this.gecko.evaluate(`return document.elementFromPoint(${x - box.x}, ${y - box.y})?.tagName ?? '';`);
        } finally {
            await this.gecko.session('POST', '/frame/parent', {});
        }
    }

    run(body) {
        return this.gecko.evaluate(body);
    }

    async openOptions() {
        await this.gecko.openExtensionPage(`moz-extension://${this.uuid}/options/options.html`);
    }

    neverSites() {
        return this.gecko.ask({ action: 'get_never_sites' });
    }
}

// Take offsets only between complete JSON lines. The owner can be appending one as a page is read.
const auditText = () => {
    const log = fs.readFileSync(auditLog, 'utf8');
    return log.slice(0, log.lastIndexOf('\n') + 1);
};

const browserRecords = (since = 0) => auditText().slice(since).split('\n').filter(Boolean)
    .map((line) => JSON.parse(line)).filter((record) => record.tool === 'browser');

// Match the complete reason since a frame or continuation can name two origins. Account for each decision by its log sequence.
const checkedRecords = new Set();
const recorded = async (name, since, field, method, reason, entry, decision = 'granted') => {
    const matches = (record) => record.args.field === field && record.decision === decision && record.method === method
        && record.reason === reason && (entry === undefined || record.args.entry === entry);
    const found = await until(() => browserRecords(since).find(matches),
        `${name}'s ${decision} ${field} (${method})${entry ? ' of ' + entry : ''}: ${reason}`);
    checkedRecords.add(found.seq);
    return found;
};

const listed = (name, since, origin, count, frame = '') => recorded(name, since, 'list', 'exposure',
    `listed ${count} login(s) by name, no password, on ${origin}${frame}; marked those that may have a one-time code`);

const releases = (since) => browserRecords(since).filter(({ args, decision }) =>
    [ 'fill', 'code' ].includes(args.field) && decision === 'granted');

const requireEmpty = (name, state, since) => {
    if (state.username || state.password || state.code || releases(since).length) {
        throw new Error(`${name}: keypaste released or filled a login or code without a pick`);
    }
};

const picked = "the person picked it in the page's list";
const pickedCode = "filled the one-time code of the login the person picked in the page's list";
const requireRelease = (name, since, entry, field, method, reason) => {
    const granted = releases(since);
    const [ first ] = granted;
    if (granted.length !== 1 || first.args.field !== field || first.args.entry !== entry || first.method !== method || first.reason !== reason) {
        throw new Error(`${name}: expected one ${method} ${field} of ${entry}: ${reason}`);
    }
    checkedRecords.add(first.seq);
};

// The acts every browser performs, on one pairing of its own.
const browserActs = async function(app, tab, ports, items, name) {
    const [ shopDana, shopSam, mail, , router, pay ] = items;
    const at = (host, pagePath, port = ports.httpsPort, scheme = 'https') => `${scheme}://${host}:${port}${pagePath}`;
    const origin = (host, port = ports.httpsPort, scheme = 'https') => `${scheme}://${host}:${port}`;

    // The page's fields have their icon once the extension has read the page, and only once it is placed is it under the point a
    // click aims at, in the frame's own document for a framed field; a click before then, as just after a reload, lands on nothing.
    const ready = (framed = false) => {
        let seen;
        return until(async () => {
            const state = await tab.state(framed);
            seen = { state, at: state.field ? await tab.at(iconPoint(state.field), framed) : '' };
            return state.field && state.icons > 0 && seen.at.startsWith('DIV') ? state : undefined;
        }, `${name} to draw and place keypaste's icon`).catch(async (error) => {
            const described = framed && seen?.state?.field && tab.describe
                ? `; under the point and in the frame: ${JSON.stringify(await tab.describe(iconPoint(seen.state.field)).catch((reason) => reason.message))}`
                : '';
            throw new Error(`${error.message}; the ${framed ? 'frame' : 'page'} last showed ${JSON.stringify(seen?.state)} with ${seen?.at || 'nothing'} at the icon's point${described}`);
        });
    };

    // A click in the field opens keypaste's list beside it, a div more in the page, and writes one line when it names a login. Brave has let a first click on a page just opened do nothing (BACKLOG), so one more click is allowed and printed.
    const opened = async (framed = false) => {
        const { divs: before, field } = await ready(framed);
        const point = fieldPoint(field);
        await tab.clickAt(point, framed);
        await until(async () => (await tab.state(framed)).divs > before || undefined, `${name} to open keypaste's list`, QUIET_MS * 2).catch(async () => {
            console.log(`${name}: a click brought no list; clicking again`);
            await tab.clickAt(point, framed);
            await until(async () => (await tab.state(framed)).divs > before || undefined, `${name} to open keypaste's list`);
        });
    };

    // Only a frame of another site names its containing page in the owner's log.
    const frameOnShop = ` in a sign-in frame on ${origin(NAMES.shop)}`;
    const frameOfOrigin = (expectedOrigin, framed) => framed && expectedOrigin === origin(NAMES.other) ? frameOnShop : '';

    // The fill shortcut with no field focused opens keypaste's list in the page's first login field, which it focuses, as the
    // field's key icon opens it; framed, the page has no login field and the shortcut reaches into its frame.
    const openedByShortcut = (fieldId) => async (framed = false) => {
        const before = await ready(framed);
        if (before.focused !== '') {
            throw new Error(`${name}: ${before.focused} had the focus before the fill shortcut`);
        }
        await tab.shortcut('fill_username_password');
        const shown = await until(async () => {
            const state = await tab.state(framed);
            return state.divs > before.divs ? state : undefined;
        }, `${name} to open keypaste's list from the fill shortcut`);
        if (shown.focused !== fieldId) {
            throw new Error(`${name}: the fill shortcut focused ${shown.focused || 'nothing'}, not ${fieldId}`);
        }
    };

    // Opens the list on the page, waits for its line, and picks the login at row (from 1) with the keys, focus being in the field.
    const pickRow = async (expectedOrigin, count, row, framed = false, open = opened) => {
        const since = auditText().length;
        const shown = (await tab.state(framed)).ready;
        await open(framed);
        await listed(name, since, expectedOrigin, count, frameOfOrigin(expectedOrigin, framed));
        await readyAfter(tab, name, shown, framed);
        for (let i = 1; i < row; i++) {
            await tab.press('ArrowDown', framed);
        }
        requireEmpty(name, await tab.state(framed), since);
        await tab.press('Enter', framed);
        return since;
    };

    // The page's fields hold the item's username and password, or only those of the two the page has.
    const filledWith = (item, framed = false) => {
        let seen;
        return until(async () => {
            seen = await tab.state(framed);
            return seen.username === item.username && seen.password === item.password ? seen : undefined;
        }, `${name} to fill ${item.title}`).catch((error) => {
            throw new Error(`${error.message}; the page showed ${seen?.username} with ${seen?.password ? 'a password' : 'no password'}, `
                + `forms posted: ${submitted.join(', ') || 'none'}`);
        });
    };

    // A pick keypaste fills at once, asking nobody, its fill recorded in the owner's log with the page's origin.
    const atOnce = async (expectedOrigin, count, row, item, framed = false, open = opened) => {
        const prompts = app.watch(PROMPT);
        const since = await pickRow(expectedOrigin, count, row, framed, open);
        await filledWith(item, framed);
        prompts.stop();
        if (prompts.lines.length > 0) {
            throw new Error(`${name}: a pick of ${item.title} on ${expectedOrigin} brought a prompt: ${prompts.lines[0]}`);
        }
        const parts = item.password === null ? ', its username' : item.emailOnly ? ', its email and password' : '';
        requireRelease(name, since, item.title, 'fill', 'picked', `${picked}${parts}${frameOfOrigin(expectedOrigin, framed)}, on ${expectedOrigin}`);
    };

    // A click on the icon fills with no list only once the icon has been on screen, in one place and uncovered, a moment, which its
    // host then says (username-field.js).
    const iconSettled = () => until(async () => {
        const state = await ready();
        return state.iconReady ? state : undefined;
    }, `${name}'s icon to take a click that fills`);

    // A click on the icon where the site has one login: it fills with no list, and the owner records the fill as a pick.
    const filledByIcon = async (expectedOrigin, item) => {
        const since = auditText().length;
        const { field, divs } = await iconSettled();
        await tab.clickAt(iconPoint(field));
        await filledWith(item);
        // The icon still looks up the site's names before deciding that there is just one.
        await listed(name, since, expectedOrigin, 1);
        if ((await tab.state()).divs > divs) {
            throw new Error(`${name}: the fill of ${item.title}, the site's one login, opened keypaste's list`);
        }
        requireRelease(name, since, item.title, 'fill', 'picked', `${picked}, on ${expectedOrigin}`);
    };

    // A click on the key icon, or the fill shortcut with no field focused, that continues the tab's last fill: the field fills
    // with no list and no prompt, and the owner records a continued fill, never a list, on the page's origin.
    const continued = async (expectedOrigin, item, part, holds, byShortcut = false) => {
        const what = `${item.title}'s ${part}`;
        const prompts = app.watch(PROMPT);
        const since = auditText().length;
        const state = byShortcut ? await ready() : await iconSettled();
        await (byShortcut ? tab.shortcut('fill_username_password') : tab.clickAt(iconPoint(state.field)));
        let seen;
        await until(async () => {
            seen = await tab.state();
            return holds(seen) || undefined;
        }, `${name} to fill ${what} with no list`).catch((error) => {
            throw new Error(`${error.message}; the page showed ${JSON.stringify({ ...seen, password: seen?.password ? '(a password)' : seen?.password })}`);
        });
        prompts.stop();
        if (prompts.lines.length > 0) {
            throw new Error(`${name}: the continued fill of ${what} brought a prompt: ${prompts.lines[0]}`);
        }
        if ((await tab.state()).divs > state.divs) {
            throw new Error(`${name}: the continued fill of ${what} opened keypaste's list`);
        }
        if (browserRecords(since).some(({ args }) => args.field === 'list')) {
            throw new Error(`${name}: the continued fill of ${what} listed logins`);
        }
        requireRelease(name, since, item.title, part === 'password' ? 'fill' : 'code', 'continued',
            `it continued, within two minutes, the person's pick on ${expectedOrigin}, its ${part}, on ${expectedOrigin}`);
    };

    // A frame the person refuses to trust when keypaste asks: its list opens with no login, nothing is filled, and nothing is listed.
    const refusedFrame = async (topHost, frameHost) => {
        const since = auditText().length;
        const { divs: before, ready: shown } = await ready(true);
        await askedToTrust(topHost, frameHost, 'deny');
        await recorded(name, since, 'trust', 'prompt', `a person did not trust sign-in from ${frameHost} on ${topHost}`, undefined, 'denied');
        await until(async () => (await tab.state(true)).divs > before || undefined, `${name} to open keypaste's list in the refused frame`);
        await readyAfter(tab, name, shown, true);
        await tab.press('Enter', true);
        await pause(1000);
        requireEmpty(name, await tab.state(true), since);
        if (browserRecords(since).some(({ args }) => args.field === 'list')) {
            throw new Error(`${name}: the refused frame from ${frameHost} listed a login`);
        }
    };

    const holdsCode = (seed) => (state) => currentCodes(seed).includes(state.code);

    // A click in a frame keypaste asks the person about: the trust question names the tab's host and the frame's, and is answered.
    const askedToTrust = async (topHost, frameHost, answer) => {
        const before = (await ready(true)).divs;
        const asked = app.next(/^frame-prompt /, WAIT_MS).catch(async (error) => {
            // Whether the click opened keypaste's list in the frame tells a click that never arrived from a frame the extension refused.
            const after = await tab.state(true).catch(() => undefined);
            throw new Error(`${error.message}; the frame then held ${after?.divs ?? 'unknown'} of the extension's elements against ${before} before the click`);
        });
        const point = iconPoint((await ready(true)).field);
        await tab.clickAt(point, true);
        // Brave has let a first click on a page just opened do nothing (BACKLOG), so one more click is allowed and printed.
        const shown = await Promise.race([ asked, pause(QUIET_MS * 2).then(() => undefined) ]) ?? await (async () => {
            console.log(`${name}: a click asked nothing; clicking again`);
            await tab.clickAt(point, true);
            return asked;
        })();
        const match = /^frame-prompt pairing=(.+) top=(\S+) frame=(\S+)$/.exec(shown);
        if (!match || match[2] !== topHost || match[3] !== frameHost) {
            throw new Error(`${name}: keypaste asked ${shown}, not about ${frameHost} on ${topHost}`);
        }
        app.send(answer);
        return match[1];
    };

    // A click that lists nothing: the list opens, keypaste records no list line for the host and asks nobody, and the fields stay empty.
    const nothingListed = async (what, host, framed = false) => {
        const prompts = app.watch(PROMPT);
        const since = auditText().length;
        const shown = (await tab.state(framed)).ready;
        await opened(framed);
        await readyAfter(tab, name, shown, framed);
        await tab.press('Enter', framed);
        await pause(1000);
        prompts.stop();
        if (prompts.lines.length > 0) {
            throw new Error(`${name}: ${what} brought a prompt: ${prompts.lines[0]}`);
        }
        requireEmpty(name, await tab.state(framed), since);
        if (browserRecords(since).some(({ args }) => args.field === 'list')) {
            throw new Error(`${name}: ${what} listed a login on ${host}`);
        }
    };

    // The item's own site lists both of its logins by name; a pick of each fills at once, the first visit included.
    await tab.goto(at(NAMES.shop, '/login?next=/account'));
    await atOnce(origin(NAMES.shop), 2, 1, shopDana);
    await tab.reload();
    await atOnce(origin(NAMES.shop), 2, 2, shopSam);

    // A subdomain of the item's site lists its logins, and a pick there fills at once.
    await tab.goto(at(NAMES.www, '/login'));
    await atOnce(origin(NAMES.www), 2, 1, shopDana);

    // A lookalike name and another tenant of a shared host list nothing, and nobody is asked.
    await tab.goto(at(NAMES.lookalike, '/login'));
    await nothingListed('a lookalike of the item\'s site', NAMES.lookalike);
    await tab.goto(at(NAMES.bob, '/login'));
    await nothingListed('another tenant of github.io', NAMES.bob);

    // The fill shortcut with no field focused opens the list in the username, and a pick there fills at once.
    if (tab.shortcut) {
        await tab.goto(at(NAMES.shop, '/login'));
        await atOnce(origin(NAMES.shop), 2, 1, shopDana, false, openedByShortcut('username'));
    } else {
        console.log(`${name}: the fill shortcut is not run, as nothing here reaches the browser's own shortcuts`);
    }

    // An http page, and a form that posts to another site, which the list warns of, fill at once at the person's pick.
    await tab.goto(at(NAMES.router, '/login', ports.httpPort, 'http'));
    await atOnce(origin(NAMES.router, ports.httpPort, 'http'), 1, 1, router);
    await tab.goto(at(NAMES.shop, '/cross'));
    await atOnce(origin(NAMES.shop), 2, 1, shopDana);

    // A site with one login fills at once at a pick, and by a click on the icon with no list.
    await tab.goto(at(NAMES.mail, '/login'));
    await atOnce(origin(NAMES.mail), 1, 1, mail);
    await tab.reload();
    await filledByIcon(origin(NAMES.mail), mail);

    // Mail's one-time code fills after its login by the next click in the code's field, with no list, and later at a pick there.
    await tab.goto(at(NAMES.mail, '/otp'));
    await continued(origin(NAMES.mail), mail, 'one-time code', holdsCode(MAIL_SEED));
    await tab.reload();
    const codePick = await pickRow(origin(NAMES.mail), 1, 1);
    await until(async () => holdsCode(MAIL_SEED)(await tab.state()) || undefined, `${name} to fill Mail's one-time code at a pick`);
    requireRelease(name, codePick, mail.title, 'code', 'picked', `${pickedCode}, on ${origin(NAMES.mail)}`);

    // A sign-in split across pages: the username's page gets only the username, so no password leaves keypaste, and the next
    // click on the password's page fills the password with no list and no second pick; keypaste continues only what was left.
    await tab.goto(at(NAMES.shop, '/username'));
    await atOnce(origin(NAMES.shop), 2, 2, { ...shopSam, password: null });
    await tab.goto(at(NAMES.shop, '/next-password'));
    await continued(origin(NAMES.shop), shopSam, 'password', (state) => state.password === shopSam.password);

    // The fill shortcut continues a split sign-in as the click does.
    if (tab.shortcut) {
        await tab.goto(at(NAMES.shop, '/username'));
        await atOnce(origin(NAMES.shop), 2, 2, { ...shopSam, password: null });
        await tab.goto(at(NAMES.shop, '/next-password'));
        await continued(origin(NAMES.shop), shopSam, 'password', (state) => state.password === shopSam.password, true);
    }

    // A frame from another site lists only its own site's logins, never the tab's, once the person trusts it in keypaste: the
    // first click asks, the pick fills the frame's login, and the next visit fills at once, asking nobody.
    await tab.goto(at(NAMES.shop, '/framed-other'));
    let since = auditText().length;
    const { divs: closed, ready: unshown } = await ready(true);
    const pairing = await askedToTrust(NAMES.shop, NAMES.other, 'allow');
    await until(async () => (await tab.state(true)).divs > closed || undefined, `${name} to open keypaste's list in the trusted frame`);
    await recorded(name, since, 'trust', 'prompt', `a person trusted sign-in from ${NAMES.other} on ${NAMES.shop}`);
    await listed(name, since, origin(NAMES.other), 1, frameOnShop);
    await readyAfter(tab, name, unshown, true);
    requireEmpty(name, await tab.state(true), since);
    await tab.press('Enter', true);
    await filledWith(pay, true);
    requireRelease(name, since, pay.title, 'fill', 'picked', `${picked}${frameOnShop}, on ${origin(NAMES.other)}`);
    await tab.reload();
    await atOnce(origin(NAMES.other), 1, 1, pay, true);
    // The page has no login field of its own, so the fill shortcut reaches into the trusted frame, asking nobody.
    if (tab.shortcut) {
        await tab.reload();
        await atOnce(origin(NAMES.other), 1, 1, pay, true, openedByShortcut('username'));
    }
    const trusted = await app.act('frames', new RegExp(`^frame pairing=${escape(pairing)} top=${escape(NAMES.shop)} frame=${escape(NAMES.other)}$|^frames none$`));
    if (trusted === 'frames none') {
        throw new Error(`${name}: Settings lists no trust of ${NAMES.other} on ${NAMES.shop}`);
    }

    // Removed in Settings, the trust is asked for again; refused, the frame gets nothing.
    since = auditText().length;
    const removed = await app.act(`distrust ${NAMES.shop} ${NAMES.other}`, /^(not )?distrusted\b/);
    if (removed !== `distrusted ${NAMES.shop} ${NAMES.other}`) {
        throw new Error(`${name}: Settings did not remove the trust: ${removed}`);
    }
    await recorded(name, since, 'trust', 'removed', `the person removed their trust of sign-in from ${NAMES.other} on ${NAMES.shop} in keypaste`);
    await tab.reload();
    // The fill shortcut reaches into no frame keypaste would have to ask about: nobody is asked, the frame shows no list, and
    // keypaste records that it refused.
    if (tab.shortcut) {
        const prompts = app.watch(PROMPT);
        const before = (await ready(true)).divs;
        const unasked = auditText().length;
        await tab.shortcut('fill_username_password');
        await recorded(name, unasked, 'list', 'out-of-scope',
            `sign-in from ${NAMES.other} on ${NAMES.shop} is not trusted, and the fill shortcut asks nobody, on ${origin(NAMES.other)}`, undefined, 'denied');
        await pause(1000);
        prompts.stop();
        const frame = await tab.state(true);
        requireEmpty(name, frame, unasked);
        if (prompts.lines.length > 0 || frame.divs > before || browserRecords(unasked).some(({ args, decision }) => args.field === 'list' && decision === 'granted')) {
            throw new Error(`${name}: the fill shortcut asked about or opened a list in the untrusted frame from ${NAMES.other}`);
        }
    }
    await refusedFrame(NAMES.shop, NAMES.other);

    // A frame of the page's own site fills as the page does, with its own logins and no question.
    await tab.goto(at(NAMES.shop, '/framed'));
    await atOnce(origin(NAMES.frame), 2, 1, shopDana, true);
    if (tab.shortcut) {
        await tab.reload();
        await atOnce(origin(NAMES.frame), 2, 1, shopDana, true, openedByShortcut('username'));
    }

    // A sandboxed frame, even of the tab's own address, is refused by the extension before keypaste is asked.
    since = auditText().length;
    await tab.goto(at(NAMES.shop, '/sandboxed'));
    await nothingListed('a sandboxed frame', NAMES.shop, true);
    if (browserRecords(since).some(({ args }) => args.field !== 'check')) {
        throw new Error(`${name}: the sandboxed frame reached keypaste`);
    }

    await writeActs(app, tab, ports, items, name, atOnce, nothingListed);
};

// The owner's log distinguishes automatic saves from the person's answers in the page.
const writeActs = async function(app, tab, ports, items, name, atOnce, nothingListed) {
    const mail = items[2];
    const origin = (host) => `https://${host}:${ports.httpsPort}`;
    const signup = origin(NAMES.signup);
    const rectOf = (id) => tab.run(`const r = document.getElementById('${id}')?.getBoundingClientRect();
        return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;`);
    const valueOf = (id) => tab.run(`return document.getElementById('${id}')?.value ?? null;`);
    const iconsDrawn = (count) => until(async () => (await tab.state()).icons >= count || undefined, `${name} to draw keypaste's icons`);
    const prompts = app.watch(PROMPT);

    // A write is logged before the vault is saved. Wait for the bar's next buttons before pressing one or leaving the page.
    const barAfter = (after = 0) => until(async () => {
        const { barReady } = await tab.state();
        return barReady > after ? barReady : undefined;
    }, `${name}'s save bar to take an answer`);
    const pressBarButton = async (index) => {
        await tab.run(`document.getElementById('end').focus(); return true;`);
        for (let i = 0; i <= index; i++) {
            await tab.press('Tab');
        }
        if (!await tab.run(`return document.activeElement === document.querySelector('html > div[data-keypaste-ready]');`)) {
            throw new Error(`${name}: Tab did not reach keypaste's bar`);
        }
        const since = auditText().length;
        await tab.press('Enter');
        return since;
    };
    const undo = async (written, where, reason, after = 0) => {
        const ready = await barAfter(after);
        // A save offers Edit before Undo. An update offers Undo first.
        const since = await pressBarButton(written.args.field === 'save' ? 1 : 0);
        const undone = await recorded(name, since, 'undo', 'answered', `${reason}, on ${where}`, written.args.entry);
        if (!written.args.item || undone.args.item !== written.args.item) {
            throw new Error(`${name}: Undo did not name the login just written`);
        }
        await barAfter(ready);
    };
    const restored = 'put back the login as it was before its update';
    const answered = "the person answered in keypaste's bar in the page";

    // The successful sign-up uses trusted typing. The forms that stay put show a name supplied by the page, so they ask at once.
    const presetName = (value) => tab.run(`document.getElementById('username').value = ${JSON.stringify(value)}; return true;`);
    const typeInto = async (id, text) => {
        await tab.run(`document.getElementById('${id}').focus(); return true;`);
        await tab.type(text);
        if (await valueOf(id) !== text) {
            throw new Error(`${name}: typing did not reach ${id}`);
        }
    };
    const typePassword = async (password) => {
        privateValues.add(password);
        await typeInto('password', password);
        await typeInto('confirm', password);
    };
    const submit = async (host, action) => {
        const before = submitted.length;
        const since = auditText().length;
        await tab.press('Enter');
        await until(() => submitted[before] === `${host}:${ports.httpsPort}${action}` || undefined, `${name} to post ${action} on ${host}`);
        return since;
    };

    // A page's own events open nothing. A trusted click opens the list and typing closes it without picking a login.
    await tab.goto(`${origin(NAMES.shop)}/login`);
    await iconsDrawn(1);
    let since = auditText().length;
    const before = await tab.state();
    await tab.run(`const field = document.getElementById('username'); field.focus(); field.click();
        field.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); return true;`);
    await pause(QUIET_MS);
    const after = await tab.state();
    requireEmpty(name, after, since);
    if (after.divs > before.divs || after.ready || after.bar || browserRecords(since).some(({ args }) => args.field === 'list')) {
        throw new Error(`${name}: a page script's click or focus opened keypaste's list`);
    }
    await tab.clickAt(fieldPoint(after.field));
    await listed(name, since, origin(NAMES.shop), 2);
    const opened = await readyAfter(tab, name, after.ready);
    requireEmpty(name, await tab.state(), since);
    await tab.type('d');
    const typed = await tab.state();
    if (typed.ready || typed.username !== 'd' || typed.password || releases(since).length) {
        throw new Error(`${name}: typing did not close the list without filling`);
    }
    // ArrowDown brings back just the list typed past. Escape leaves the person's text alone.
    since = auditText().length;
    await tab.press('ArrowDown');
    await listed(name, since, origin(NAMES.shop), 2);
    await readyAfter(tab, name, opened);
    await tab.press('Escape');
    const closed = await tab.state();
    if (closed.ready || closed.username !== 'd' || closed.password || releases(since).length) {
        throw new Error(`${name}: Escape did not dismiss the reopened list without filling`);
    }

    // A page that accepts a new account shows Sign out. Only then may keypaste save it by itself.
    const joined = { title: NAMES.signup, username: 'dana', password: 'joined-Pa55word-4' };
    const email = `dana@${NAMES.signup}`;
    await tab.goto(`${signup}/join`);
    await iconsDrawn(2);
    await typeInto('username', joined.username);
    await typeInto('email', email);
    await typePassword(joined.password);
    if ((await tab.state()).bar) {
        throw new Error(`${name}: a typed login was offered before submission`);
    }
    since = await submit(NAMES.signup, '/joined');
    const automatic = await recorded(name, since, 'save', 'saved-unasked',
        `saved a new login by itself; the browser said the person sent it, on ${signup}`, joined.title);
    await barAfter();
    if (browserRecords(since).some(({ args }) => args.field === 'list')) {
        throw new Error(`${name}: the empty site listed a login before its first save`);
    }
    await tab.goto(`${signup}/login`);
    await atOnce(signup, 1, 1, joined);
    await tab.goto(`${signup}/email`);
    await atOnce(signup, 1, 1, { ...joined, username: email, emailOnly: true });
    // The saved notice follows the tab.
    await undo(automatic, signup, 'moved the login it saved to Trash');
    await tab.goto(`${signup}/login`);
    await nothingListed('the site after Undo of its only login', NAMES.signup);

    // Keep the draft off the empty site used for Never and out of its three lookups a minute. Router's HTTP login cannot match HTTPS.
    const draftSite = origin(NAMES.router);
    const draftName = `dana@${NAMES.router}`;
    await tab.goto(`${draftSite}/signup`);
    await iconsDrawn(2);
    since = auditText().length;
    await presetName(draftName);
    const unoffered = (await tab.state()).ready;
    await tab.clickAt(fieldPoint(await rectOf('password')));
    await readyAfter(tab, name, unoffered);
    const askedFor = app.next(/^generator /);
    await tab.press('Enter');
    const windowFor = await askedFor;
    if (windowFor !== `generator browser=${runsFirefoxAddOn(name) ? 'Firefox' : name === 'edge' ? 'Edge' : 'Chrome'} site=${new URL(draftSite).host}`) {
        throw new Error(`${name}: keypaste's generator opened for "${windowFor}", not for ${draftSite}`);
    }
    await pause(QUIET_MS);
    if (await valueOf('password') || await valueOf('confirm') || browserRecords(since).some(({ args }) => [ 'generate', 'draft', 'save' ].includes(args.field))) {
        throw new Error(`${name}: keypaste filled or kept a password before Apply`);
    }
    since = auditText().length;
    await app.act('apply', /^applied$/);
    await recorded(name, since, 'generate', 'prompt', `the person applied it in keypaste's generator, on ${draftSite}`);
    const generated = await until(async () => {
        const [ password, confirm ] = [ await valueOf('password'), await valueOf('confirm') ];
        return password && password === confirm && password.length >= 12 ? password : undefined;
    }, `${name} to fill the generated password into both fields`);
    privateValues.add(generated);
    const draft = await recorded(name, since, 'draft', 'answered',
        `kept a draft login with the password keypaste generated and the page filled, on ${draftSite}`, NAMES.router);
    const cancelReady = await barAfter();
    if (auditText().includes(generated)) {
        throw new Error(`${name}: the owner's log holds the generated password`);
    }

    // A 204 leaves the form in place without a sign of success. Save must wait for the person, even with automatic saves on.
    await tab.run(`document.getElementById('confirm').focus(); return true;`);
    since = await submit(NAMES.router, '/accounts');
    await listed(name, since, draftSite, 1);
    const saveReady = await barAfter(cancelReady);
    if (browserRecords(since).some(({ args }) => args.field === 'save')) {
        throw new Error(`${name}: the draft was saved without an answer`);
    }
    const saved = await recorded(name, await pressBarButton(0), 'save', 'answered',
        `made the site's draft login a saved login; ${answered}, on ${draftSite}`, draft.args.entry);
    if (!draft.args.item || saved.args.item !== draft.args.item) {
        throw new Error(`${name}: Save did not make the draft the login`);
    }
    await undo(saved, draftSite, restored, saveReady);
    await tab.goto(`${draftSite}/login`);
    await atOnce(draftSite, 1, 1, { title: draft.args.entry, username: draftName, password: generated });

    // With no login left the lookup records nothing. The ready bar itself offers Save, Not now and Never.
    await tab.goto(`${signup}/signup`);
    await iconsDrawn(2);
    since = auditText().length;
    await presetName(`sam@${NAMES.signup}`);
    await typePassword('typed-Pa55word-1');
    if ((await tab.state()).bar || browserRecords(since).some(({ args }) => args.field === 'list')) {
        throw new Error(`${name}: keypaste offered a typed password before Enter`);
    }
    await submit(NAMES.signup, '/accounts');
    await barAfter();
    if (browserRecords(since).some(({ args }) => [ 'list', 'save', 'update' ].includes(args.field))) {
        throw new Error(`${name}: keypaste listed or wrote a login on the empty site before Never`);
    }
    await pressBarButton(2);
    const neverFile = path.join(keypasteHome, 'never-save.json');
    await until(() => fs.existsSync(neverFile) && JSON.parse(fs.readFileSync(neverFile, 'utf8')).sites.some(({ site }) => site === NAMES.signup) || undefined,
        `keypaste to keep ${NAMES.signup} on its Never list`);
    await tab.openOptions();
    // Options reads the pending sites once on load. The owner may have written its file just before the reply reached the browser.
    const pending = await until(async () => await tab.run(`const list = document.getElementById('never-sites');
        return list?.firstElementChild ? list.textContent.includes('${NAMES.signup}') : null;`) ?? undefined, `${name} to show the Never list`);
    if (pending) {
        await until(async () => {
            const list = await tab.neverSites();
            return list?.inKeypaste && list.sites.length === 0 || undefined;
        }, `${name} to finish transferring Never to keypaste`);
        await tab.reload();
    }
    await until(async () => await tab.run(`return document.getElementById('never-in-keypaste')?.hidden === false
        && document.getElementById('never-here')?.hidden === true && !document.getElementById('never-sites').textContent.includes('${NAMES.signup}');`) || undefined,
        `${name}'s options page to show that keypaste has the list and no site is waiting`);
    await tab.goto(`${signup}/signup`);
    await iconsDrawn(2);
    since = auditText().length;
    const shown = await tab.state();
    await presetName(`kim@${NAMES.signup}`);
    await typePassword('typed-Pa55word-2');
    await submit(NAMES.signup, '/accounts');
    await pause(QUIET_MS);
    const suppressed = await tab.state();
    if (suppressed.bar || suppressed.divs > shown.divs || auditText().slice(since).includes(signup)) {
        throw new Error(`${name}: keypaste offered or recorded a login on ${NAMES.signup} after Never for this site`);
    }

    // Update has Undo first. The original login must actually fill again after the vault has been saved.
    const mailOrigin = origin(NAMES.mail);
    await tab.goto(`${mailOrigin}/change`);
    await iconsDrawn(2);
    await tab.run(`document.getElementById('current').value = ${JSON.stringify(mail.password)}; return true;`);
    await typePassword('changed-Pa55word-3');
    since = await submit(NAMES.mail, '/password');
    await listed(name, since, mailOrigin, 1);
    const updateReady = await barAfter();
    const updated = await recorded(name, await pressBarButton(0), 'update', 'answered',
        `updated the login's password; ${answered}, on ${mailOrigin}`, mail.title);
    await undo(updated, mailOrigin, restored, updateReady);
    await tab.goto(`${mailOrigin}/login`);
    await atOnce(mailOrigin, 1, 1, mail);

    // The username can have its icon before the code has one. A split code's icon sits just beyond its last box.
    const codes = origin(NAMES.codes);
    for (const split of [ false, true ]) {
        const pagePath = split ? '/boxes' : '/code';
        const read = () => tab.run(`return [ ...document.querySelectorAll('${split ? 'input' : '#code'}') ].map((box) => box.value);`);
        await tab.goto(`${codes}${pagePath}`);
        const rect = await rectOf(split ? 'box5' : 'code');
        const point = split ? { x: rect.left + rect.width + 15, y: rect.top + rect.height / 2 } : iconPoint(rect);
        await until(async () => await tab.run(`return document.elementFromPoint(${point.x}, ${point.y})?.hasAttribute('data-keypaste-icon-ready');`) || undefined,
            `${name} to place the code icon on ${pagePath}`);
        since = auditText().length;
        const unlisted = (await tab.state()).ready;
        await tab.clickAt(fieldPoint(await rectOf(split ? 'box0' : 'code')));
        await listed(name, since, codes, 1);
        await readyAfter(tab, name, unlisted);
        requireEmpty(name, await tab.state(), since);
        if ((await read()).some(Boolean)) {
            throw new Error(`${name}: a code appeared before the pick on ${pagePath}`);
        }
        await tab.press('Enter');
        await until(async () => {
            const value = await read();
            if (split && !value.every((digit) => digit.length === 1)) {
                return undefined;
            }
            return currentCodes(TOTP_SECRET).includes(value.join('')) || undefined;
        }, `${name} to fill the current code on ${pagePath}`);
        requireRelease(name, since, 'codes/Codes', 'code', 'picked', `${pickedCode}, on ${codes}`);
        if (!split && await valueOf('username') !== '') {
            throw new Error(`${name}: the username field did not stay empty during a code fill`);
        }
    }

    prompts.stop();
    if (prompts.lines.length > 0) {
        throw new Error(`${name}: the extension's writes brought a prompt: ${prompts.lines[0]}`);
    }
};

const requireAudit = function(items, ports) {
    const log = fs.readFileSync(auditLog, 'utf8');
    if (!log.endsWith('\n')) {
        throw new Error("the owner's log ends with an incomplete record");
    }
    // This also catches a second list of a frame's containing page or a save outside the intervals watched above.
    const acts = [ 'list', 'fill', 'code', 'generate', 'draft', 'discard', 'save', 'update', 'undo', 'trust' ];
    for (const record of browserRecords()) {
        if (acts.includes(record.args.field) && !checkedRecords.has(record.seq)) {
            throw new Error(`unexpected browser ${record.args.field} in the owner's log at record ${record.seq}`);
        }
    }
    // The JSON writer escapes punctuation a generated password can contain.
    const decoded = log.split('\n').filter(Boolean).map((line) => JSON.stringify(JSON.parse(line))).join('\n');
    for (const value of privateValues) {
        if (log.includes(value) || decoded.includes(JSON.stringify(value).slice(1, -1))) {
            throw new Error("the owner's log holds a password or one-time code seed");
        }
    }
    for (const item of items) {
        if (log.includes(item.password)) {
            throw new Error(`the owner's log holds ${item.title}'s password`);
        }
    }
    if (log.includes('next=')) {
        throw new Error('the owner\'s log holds a page\'s path or query: next=');
    }
    // A path follows a host or port, never a scheme's "//", so an origin such as https://login.shop.test is not taken for one.
    for (const leak of [ '/login', '/account', '/cross' ]) {
        if (new RegExp(`[^/]${leak}`).test(log)) {
            throw new Error(`the owner's log holds a page's path or query: ${leak}`);
        }
    }
    if (log.includes(MAIL_SEED)) {
        throw new Error('the owner\'s log holds Mail\'s one-time code seed');
    }
    for (const expected of [ `https://${NAMES.shop}:${ports.httpsPort}`, `http://${NAMES.router}:${ports.httpPort}`, `https://${NAMES.mail}:${ports.httpsPort}`, `https://${NAMES.other}:${ports.httpsPort}` ]) {
        if (!log.includes(expected)) {
            throw new Error(`the owner's log names no fill on ${expected}`);
        }
    }
};

const runChromiumFamily = async function(app, browser, ports, items, spki) {
    const log = path.join(root, `${browser.name}.log`);
    const consoles = [];
    let page;
    let stop = async () => {};
    try {
        const launched = await launchChromiumFamily(browser, log, spki);
        stop = launched.stop;
        console.log(`${browser.name}: ${launched.version}`);
        const { context } = launched;
        const listen = (worker) => worker.on('console', (message) => consoles.push(`worker ${message.type()}: ${message.text()}`));
        context.on('serviceworker', listen);
        context.serviceWorkers().forEach(listen);

        await closeSetupPage(context, browser.id);
        page = await context.newPage();
        page.on('console', (message) => consoles.push(`page ${message.type()}: ${message.text()}`));
        page.on('pageerror', (error) => consoles.push(`page error: ${error.message}`));
        await page.goto(`chrome-extension://${browser.id}/options/options.html`);
        await page.locator('#paired').waitFor({ state: 'hidden' });
        // Connect is pressed at once, while the extension's worker may still be starting, as a person might.
        await pair(app, browser.identity, () => page.locator('#connect-button').click());
        await page.locator('#paired').waitFor({ state: 'visible' });
        const tab = new ChromiumTab(page, browser.id);
        await browserActs(app, tab, ports, items, browser.name);
    } catch (error) {
        const shown = page ? await new ChromiumTab(page).state().then((state) => `${page.url()} ${JSON.stringify(state)}`, (reason) => `(${reason.message})`) : '(no page)';
        const status = page?.url().startsWith('chrome-extension://')
            ? await statusOr(() => page.evaluate((message) => chrome.runtime.sendMessage(message), STATUS_ACTION))
            : '(not on the extension\'s page)';
        await stop().catch((reason) => console.error(`closing ${browser.name}: ${reason.message}`));
        report([
            [ `${browser.name}: the page`, shown ],
            [ `${browser.name}: the extension's status`, status ],
            [ `${browser.name}: the extension's console`, consoles.join('\n') ],
            [ `host manifests in ${manifestDirectory(browser.name)}`, listOr(manifestDirectory(browser.name)) ],
            [ 'the owner\'s audit', readOr(auditLog) ],
            [ `${browser.name}'s log, with keypaste's standard error (${log})`, readOr(log) ],
        ]);
        throw error;
    }
    await stop();
};

const runFirefox = async function(app, browser, ports, items) {
    const uuid = crypto.randomUUID();
    const log = path.join(root, 'geckodriver-fill.log');
    let gecko;
    try {
        gecko = await Gecko.start(geckodriver, browserEnvironment, log);
        // Every name resolves to this machine, and the pages' certificate, made for this run, is accepted.
        const capabilities = await gecko.open(browser.executable, uuid, {
            'network.dns.forceResolve': '127.0.0.1',
            'dom.security.https_first': false,
            // LibreWolf turns HTTPS-Only on, which refuses the http page whose fill keypaste must warn about.
            'dom.security.https_only_mode': false,
            'signon.rememberSignons': false,
            'signon.autofillForms': false,
        // LibreWolf's software renderer gets no surface in a headless window on Windows, so it runs in a visible one there.
        }, { acceptInsecureCerts: true, headless: !(browser.name === 'librewolf' && platform === 'win32') });
        console.log(`${browser.name}: ${capabilities.browserVersion}`);
        const installed = await gecko.session('POST', '/moz/addon/install', { path: browser.build, temporary: true });
        if (installed !== FIREFOX_ID) {
            throw new Error(`${browser.name} installed the add-on as ${installed}, not ${FIREFOX_ID}`);
        }
        await gecko.closeSetupPage(uuid);
        await gecko.openExtensionPage(`moz-extension://${uuid}/options/options.html`);
        await gecko.waitDisplayed('#paired', false);
        const connect = await gecko.element('#connect-button');
        // A visible LibreWolf on Windows can take a moment to draw its page, and until then nothing in it can be clicked.
        const press = () => until(
            () => gecko.session('POST', `/element/${connect}/click`, {}).then(() => true, (error) => {
                if (!/not interactable/.test(error.message)) {
                    throw error;
                }
                return undefined;
            }),
            `${browser.name} to draw the Connect button`,
            15000);
        await pair(app, browser.identity, press);
        await gecko.waitDisplayed('#paired');
        const tab = new FirefoxTab(gecko, uuid);
        await browserActs(app, tab, ports, items, browser.name);
    } catch (error) {
        const shown = gecko?.id
            ? await new FirefoxTab(gecko).state().then(JSON.stringify, (reason) => `(${reason.message})`)
            : '(no session)';
        await gecko?.stop().catch((reason) => console.error(`closing ${browser.name}: ${reason.message}`));
        report([
            [ `${browser.name}: the page`, shown ],
            [ `host manifests in ${manifestDirectory(browser.name)}`, listOr(manifestDirectory(browser.name)) ],
            [ 'the owner\'s audit', readOr(auditLog) ],
            [ `geckodriver's and Firefox's log, with the add-on's console and keypaste's standard error (${log})`, readOr(log) ],
        ]);
        throw error;
    }
    await gecko.stop();
};

// The browser's keypaste ends when the browser does, so none outlives the run.
const requireNoHostLeft = async function(name) {
    const left = () => {
        const listed = platform === 'win32'
            ? spawnSync('tasklist', [ '/FO', 'CSV', '/NH' ], { encoding: 'utf8' }).stdout
            : spawnSync('ps', [ '-eo', 'args' ], { encoding: 'utf8' }).stdout;
        return listed.split(/\r?\n/).filter((line) => line.includes(keypaste) || (platform === 'win32' && /"keypaste\.exe"/i.test(line)));
    };
    await until(async () => left().length === 0 || undefined, `the keypaste ${name} started to end`, 15000).catch(() => {
        throw new Error(`a keypaste ${name} started is still running: ${left().join(' | ')}`);
    });
};

(async () => {
    const spki = crypto.createHash('sha256')
        .update(new crypto.X509Certificate(fs.readFileSync(settings.cert)).publicKey.export({ type: 'spki', format: 'der' }))
        .digest('base64');
    const ports = await startServers();
    const items = logins(ports);
    addLogins(items);
    addCodeLogin(ports);
    fs.mkdirSync(keypasteHome, { recursive: true });

    const app = new HeldApp(driver, vault, ownerEnvironment);
    let code = 0;
    try {
        await app.held();
        await app.browserOn(browser.name);
        runsFirefoxAddOn(browser.name)
            ? await runFirefox(app, browser, ports, items)
            : await runChromiumFamily(app, browser, ports, items, spki);
        await requireNoHostLeft(browser.name);
        await app.act(`browser-off ${browser.name}`, new RegExp(`^browser-off ${escape(browser.name)}`));
        requireAudit(items, ports);
        console.log(`${browser.name} filled and refused as keypaste's rules say`);
    } catch (error) {
        console.error(`::error::${error.message}`);
        code = 1;
    } finally {
        await app.quit().catch((error) => {
            console.error(`::error::${error.message}`);
            app.process.kill('SIGKILL');
            code = 1;
        });
        await ports.close();
    }
    process.exit(code);
})();
