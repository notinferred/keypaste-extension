import { Page, BrowserContext, Route } from '@playwright/test';
import fs from 'node:fs';
import { contentScripts, message, settle } from './extension-stub';

// Joins the real content scripts, in every frame of a real navigating tab, to the real background scripts, as the browser does:
// only the browser's own API and keypaste's answers are stand-ins.
const TAB = 7;
const BACKGROUND = [ 'nacl.min.js', 'nacl-util.min.js', 'client.js', 'keepass.js', 'tabs.js', 'page.js', 'event.js' ];
const code = contentScripts().map(script => fs.readFileSync(`src/${script}`, 'utf8')).join('\n;\n');
const messages = JSON.parse(fs.readFileSync('src/_locales/en/messages.json', 'utf8'));

export type Site = { body: string, delay?: number };
export type Keypaste = { state?: 'unlocked' | 'locked' | 'disconnected', logins?: string[], lookupMs?: number };

export const F = 'style="display:block;width:240px;height:28px;margin:8px 0"';
export const signIn = (action = '/welcome', button = '<button id="go">Sign in</button>') =>
    `<form id="f" method="get" action="${action}"><input id="user" autocomplete="username" ${F}><input id="pass" type="password" ${F}>${button}</form>`;

const loadBackground = async (bg: Page, keypaste: Keypaste) => {
    await bg.goto('https://background.test/');
    await bg.addScriptTag({ path: 'src/common/global.js' });
    await bg.evaluate(() => {
        const stored = {};
        Object.assign(window, {
            tr: (key) => key, logError: () => {}, debugLogMessage: () => {},
            browserAction: { showDefault: () => {}, show: () => {} },
            browser: {
                storage: { local: { get: (d = {}) => Promise.resolve({ ...d, ...stored }), set: (i) => Promise.resolve(Object.assign(stored, i)) } },
                runtime: { sendMessage: () => Promise.resolve(), getManifest: () => ({ version: '1.0.3' }) },
                tabs: { sendMessage: (id, m, o) => window.toTab(m, o ?? {}), query: () => Promise.resolve([]) },
            },
        });
    });
    for (const script of BACKGROUND) {
        await bg.addScriptTag({ path: `src/background/${script}` });
    }
    // The real listLogins runs; only the pairing check and the encrypted request are answered here.
    await bg.evaluate(({ state = 'unlocked', logins = [], lookupMs = 0 }) => {
        window.lookups = 0;
        window.written = [];
        keepass.isKeypasteAvailable = state !== 'disconnected';
        keepass.isConnected = state !== 'disconnected';
        keepass.isDatabaseClosed = state !== 'unlocked';
        keepass.testAssociation = async () => state === 'unlocked';
        keepass.getCryptoKey = () => [ 'id', 'key' ];
        keepass.getCryptoKeys = () => [];
        keepass.isConfigured = async () => true;
        keepass.updateLastUsed = () => {};
        keepass.ask = async () => {
            window.lookups++;
            await new Promise(r => setTimeout(r, lookupMs));
            return { message: { site: 'site.test', entries: logins.map((login, i) => ({ login, name: 'Site', uuid: `u${i}`, password: '' })) } };
        };
        keepass.writeLogin = async (tab, args) => (window.written.push(args), { state: 'done', written: 'saved', uuid: 'n1' });
    }, keypaste);
};

export const start = async (context: BrowserContext, sites: Record<string, Site>, keypaste: Keypaste = {}) => {
    const bg = await context.newPage();
    const tab = await context.newPage();
    const log: string[] = [];
    const received: string[] = [];
    await context.route('https://background.test/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>b</title>' }));
    await context.route('https://extension.test/**', r => r.fulfill({ path: `src/${new URL(r.request().url()).pathname.slice(1)}` }));
    const serve = async (r: Route) => {
        const url = new URL(r.request().url());
        const site = sites[url.origin + url.pathname];
        if (!site) {
            return r.fulfill({ status: 404, body: '' });
        }
        await new Promise(done => setTimeout(done, site.delay ?? 0));
        return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>S</title></head><body style="margin:0;padding:80px 24px">${site.body}</body></html>` }).catch(() => {});
    };
    await context.route(/https:\/\/([a-z]+\.)?(site|other)\.test\//, serve);

    // Answers and messages reach a document by a request it keeps open, since the test driver's own evaluate stalls while a
    // navigation is pending, when a real extension's message still arrives.
    const documents = new Map<string, { top: boolean, queue: unknown[], poll?: Route }>();
    let topDocument = '';
    const deliver = (key: string, item: unknown) => {
        const doc = documents.get(key);
        doc?.queue.push(item);
        flush(key);
    };
    const flush = (key: string) => {
        const doc = documents.get(key);
        if (doc?.poll && doc.queue.length > 0) {
            const { poll } = doc;
            doc.poll = undefined;
            poll.fulfill({ contentType: 'application/json', body: JSON.stringify(doc.queue.splice(0)) }).catch(() => {});
        }
    };
    await context.route('**/__poll?*', r => {
        const key = new URL(r.request().url()).search.slice(1);
        const doc = documents.get(key);
        if (doc) {
            doc.poll = r;
            flush(key);
        }
    });
    await bg.exposeFunction('toTab', (m: unknown, options: { frameId?: number }) => {
        for (const [ key, doc ] of documents) {
            if (key === topDocument || (!doc.top && options.frameId !== 0)) {
                deliver(key, { message: m });
            }
        }
    });
    await tab.exposeBinding('hello', ({ frame }, key: string) => {
        const top = frame === tab.mainFrame();
        documents.set(key, { top, queue: [] });
        topDocument = top ? key : topDocument;
    });
    await tab.exposeBinding('toBackground', async ({ frame }, key: string, id: number, m: { action: string, args: unknown[] }, href: string) => {
        const top = frame === tab.mainFrame();
        const sender = { tab: { id: TAB, url: top ? href : tab.url() }, url: href, origin: new URL(href).origin, frameId: top ? 0 : 3 };
        const answer = await bg.evaluate(({ m, sender }) => kpxcEvent.onMessage(m, sender), { m, sender });
        if ([ 'remember_submitted_login', 'take_save_offer' ].includes(m.action)) {
            received.push(JSON.stringify(answer) ?? '');
            log.push(`${m.action} ${new URL(href).host}${new URL(href).pathname} -> ${JSON.stringify(answer)}`);
        }
        deliver(key, { id, answer });
    });
    tab.on('framenavigated', f => {
        if (f === tab.mainFrame()) {
            bg.evaluate(({ id, url }) => tabs.onUpdated(id, { url }, { id, url }), { id: TAB, url: f.url() }).catch(() => {});
        }
    });

    await tab.addInitScript(({ code, messages }) => {
        // keypaste's shadow roots are closed: left open here for the test to read, and still kept from the document's listeners.
        const attach = Element.prototype.attachShadow;
        const closed = new WeakSet();
        Element.prototype.attachShadow = function(init) {
            const root = attach.call(this, { ...init, mode: 'open' });
            if (init.mode === 'closed') {
                closed.add(root);
            }
            return root;
        };
        const pathOf = Event.prototype.composedPath;
        Event.prototype.composedPath = function() {
            const path = pathOf.call(this);
            return this.currentTarget === document ? path.slice(path.findLastIndex(node => closed.has(node)) + 1) : path;
        };
        const listeners = [];
        const key = crypto.randomUUID();
        const waiting = new Map();
        let calls = 0;
        if (location.protocol === 'https:') {
            window.hello(key);
            (async () => {
                for (;;) {
                    for (const item of await (await fetch(`/__poll?${key}`)).json()) {
                        if (item.message) {
                            listeners.forEach(l => l(item.message, {}));
                        } else {
                            waiting.get(item.id)?.(item.answer);
                        }
                    }
                }
            })().catch(() => {});
        }
        Object.assign(window, {
            runtimeListeners: listeners,
            chrome: { runtime: { id: 'test' } },
            browser: {
                runtime: { id: 'test', getURL: (p) => `https://extension.test/${p}`, getManifest: () => ({ version: '1.0.3' }),
                    sendMessage: (m) => new Promise(done => { waiting.set(++calls, done); window.toBackground(key, calls, JSON.parse(JSON.stringify(m)), location.href); }), onMessage: { addListener: (l) => listeners.push(l) } },
                i18n: { getUILanguage: () => 'en', getMessage: (k, subs) => {
                    const list = subs === undefined ? [] : [ subs ].flat();
                    return (messages[k]?.message ?? '').replace(/\$(\d)/g, (_m, n) => String(list[Number(n) - 1] ?? ''));
                } },
                dom: { openOrClosedShadowRoot: (e) => e.shadowRoot },
            },
        });
        document.addEventListener('DOMContentLoaded', () => {
            if (location.protocol !== 'https:') {
                return;
            }
            const script = document.createElement('script');
            script.textContent = code;
            document.documentElement.append(script);
            script.remove();
        });
    }, { code, messages });
    await loadBackground(bg, keypaste);
    await tab.setViewportSize({ width: 800, height: 600 });

    const open = async (url: string) => {
        await tab.goto(url);
        for (const frame of tab.frames()) {
            await frame.waitForFunction('typeof kpxcForm !== "undefined" && kpxcForm.watching === true');
        }
    };
    const typeIn = async (user = 'dana', pass = 'made-up-1') => {
        await tab.locator('#user').fill(user);
        await tab.locator('#pass').fill(pass);
    };
    // Whether the person sees the bar with an offer, once everything has had its chance.
    const barAfter = async (ms = 2500) => {
        await tab.waitForTimeout(ms);
        const bar = tab.locator('.kpxc-bar--visible');
        return await bar.count() > 0 && await bar.isVisible() ? (await bar.locator('.kpxc-bar__button').first().textContent()) : null;
    };
    const answer = async (name: string) => {
        await settle(tab);
        await tab.getByRole('button', { name, exact: true }).click();
    };
    const held = () => bg.evaluate(() => page.submittedLogins.has(7));
    return { bg, tab, log, received, open, typeIn, barAfter, answer, held };
};
