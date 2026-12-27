import { Page } from '@playwright/test';

export const SITE_URL = 'https://site.test/';

// The real background scripts with real boxes, over a relay that answers as keypaste 1.0.2's does: one request at a time, database-unlocked before the first answer after a lock, _paired kept over a lock.
// With sites, keypaste keeps a never-save list too, as its relay reads one: both members strings, the address a scheme and host alone.
export const background = async (bg: Page, site: Page | null, { locked = true, running = true, tabUrl = SITE_URL, sites, hasCode, kept = {} }: { hasCode?: string, locked?: boolean, running?: boolean, tabUrl?: string, sites?: string[], kept?: object } = {}) => {
    await bg.route('https://background.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>b</title>' }));
    await bg.goto('https://background.test/');
    await bg.exposeFunction('toTab', async (m: unknown) => site?.evaluate(m => { window.runtimeListeners.forEach(l => l(m)); }, m));
    await bg.addScriptTag({ path: 'src/common/global.js' });
    await bg.evaluate(({ tabUrl, kept }) => {
        const stored = { keyRing: { H: { id: 'Chrome', key: 'idkey', hash: 'H', created: 1 } }, ...kept };
        const listeners = [];
        Object.assign(window, {
            stored, errors: [], tr: k => k, logError: e => window.errors.push(String(e)), debugLogMessage: () => {}, browserAction: { showDefault: () => {}, show: () => {} },
            nativeListeners: listeners, relay: { locked: true, paired: null, told: false, held: [], knocks: 0, log: [], queue: Promise.resolve() },
            browser: {
                storage: { local: { get: async d => ({ ...(typeof d === 'object' ? d : {}), ...stored }), set: async i => Object.assign(stored, i) } },
                runtime: { getURL: p => 'chrome-extension://keypaste/' + p, getManifest: () => ({ version: '1.0.3' }), getPlatformInfo: async () => ({ os: 'linux' }), lastError: null, sendMessage: async () => {},
                    connectNative: () => ({ postMessage: r => window.relayTake(r), disconnect() {}, onMessage: { addListener: l => listeners.push(l) }, onDisconnect: { addListener() {} } }) },
                tabs: { get: async id => ({ id, url: tabUrl }), sendMessage: async (id, m) => { await window.toTab(m); }, query: async q => (q.currentWindow ? [ { id: 7 } ] : []) },
            },
        });
    }, { tabUrl, kept });
    for (const s of [ 'nacl.min.js', 'nacl-util.min.js', 'client.js', 'keepass.js', 'tabs.js', 'page.js', 'never-sites.js', 'event.js' ]) {
        await bg.addScriptTag({ path: `src/background/${s}` });
    }
    await bg.evaluate(async ({ locked, running, sites, hasCode }) => {
        const r = relay, b64 = nacl.util.encodeBase64, un = nacl.util.decodeBase64;
        r.locked = locked;
        r.running = running;
        r.sites = sites;
        r.never = [];
        // Any name for exactly these sites does.
        const nameOf = sites => [ ...sites ].sort().join().split('').reduce((sum, c) => (sum * 31n + BigInt(c.charCodeAt(0))) % (1n << 64n), 7n).toString(16).padStart(16, '0');
        const lists = () => r.sites && !r.unreadable ? { neverSites: nameOf(r.sites) } : {};
        const out = m => nativeListeners.forEach(l => l(m));
        const attach = () => {
            if (r.locked) { r.told = true; return false; }
            if (r.told) { r.told = false; r.log.push('signal database-unlocked'); out({ action: 'database-unlocked' }); }
            return true;
        };
        const answer = async m => {
            const next = keepassClient.incrementedNonce(m.nonce);
            const err = (code, extra = {}) => ({ action: m.action, errorCode: String(code), error: 'e' + code, ...extra });
            if (m.action === 'change-public-keys') {
                r.keys = nacl.box.keyPair(); r.ext = un(m.publicKey); r.paired = null;
                return { action: m.action, version: '2.6.0', publicKey: b64(r.keys.publicKey), nonce: next, success: 'true' };
            }
            const inner = JSON.parse(nacl.util.encodeUTF8(nacl.box.open(un(m.message), un(m.nonce), r.ext, r.keys.secretKey)));
            const seal = f => ({ action: m.action, nonce: next, message: b64(nacl.box(nacl.util.decodeUTF8(JSON.stringify({ version: '2.6.0', success: 'true', nonce: next, ...f })), un(next), r.ext, r.keys.secretKey)) });
            const knock = m.triggerUnlock === 'true';
            r.log.push(`${m.action}${knock ? ' unlock' : ''}`);
            if (m.action === 'get-databasehash') { return attach() ? seal({ hash: 'H' }) : err(1, { keypaste: r.running ? 'locked' : 'not-running' }); }
            if (m.action === 'test-associate') {
                r.paired = null;
                if (!attach()) { return err(1); }
                r.paired = { id: inner.id };
                return seal({ hash: 'H', id: inner.id, features: [ 'fill', 'continued', 'frames', ...(r.sites ? [ 'never-sites' ] : []), ...(hasCode ? [ 'has-code' ] : []) ], ...lists() });
            }
            if (inner.what === 'start' && r.start) { return seal({}); }
            if (r.paired === null && knock && inner.id && inner.key) {
                if (!attach()) {
                    if (!/^https?:/.test(inner.url)) { r.log.push('hold refused: not a web page'); return err(1); }
                    // A closed keypaste is started for a request that may unlock, and then holds it.
                    r.running = true;
                    r.held.push({ id: inner.id, url: inner.url });
                    await new Promise(resolve => (r.release = resolve));
                    if (!attach()) { return err(1); }
                }
                r.paired = { id: inner.id };
            }
            if (r.paired === null) { return err(8); }
            if (!attach()) { if (knock) { r.knocks++; } return err(1); }
            if (m.action === 'has-code') { return hasCode ? seal({ hasCode }) : err(12); }
            if (m.action === 'never-sites') {
                const { url, added } = inner;
                r.never.push(url ?? 'read');
                await r.beforeNever?.();
                if (!r.sites) { return err(12); }
                const isChoice = /^https?:\/\/[a-z0-9.-]*[a-z0-9]$/.test(url) && typeof added === 'string' && /^\d+$/.test(added);
                if (r.unreadable || (url !== undefined || added !== undefined) && (!isChoice || r.full)) { return err(6); }
                const site = url && (r.siteFor?.[url] ?? new URL(url).hostname.split('.').slice(-2).join('.'));
                if (site && !r.sites.includes(site)) { r.sites.unshift(site); }
                return seal({ ...lists(), sites: r.sites });
            }
            if (m.action === 'set-login') { r.wrote = [ inner.answer, inner.login, inner.password, inner.url ]; return seal({ written: 'saved', uuid: 'n1' }); }
            return seal({ count: 1, entries: [ { login: 'dana', name: 'Site', uuid: 'a'.repeat(32), password: '', vault: '' } ], lockedVaults: [], site: 'site.test', warning: '', id: inner.id });
        };
        window.relayTake = m => { r.queue = r.queue.then(() => answer(m)).then(a => new Promise(res => setTimeout(() => { out(a); res(undefined); }, 5))); };
        window.lockApp = () => { r.locked = true; r.told = true; out({ action: 'database-locked' }); };
        window.unlockApp = () => { r.locked = false; r.release?.(); };
        window.ask = m => kpxcEvent.onMessage(m, { tab: { id: 7, url: 'https://site.test/' }, url: 'https://site.test/', origin: 'https://site.test', frameId: 0 });
        tabs.currentTabId = 7;
        await tabs.createTabEntry(7);
        await new Promise(res => setTimeout(res, 20));
        await keepass.reconnect(null, 5000);
        await keepass.updateDatabase();
    }, { locked, running, sites, hasCode });
};
