import { test, expect, Page } from '@playwright/test';

const TAB = { id: 7, url: 'https://app.example.com/signup' };
const SENDER = { url: TAB.url, frameId: 0 };

// The background's keepass.js and page.js over a fake browser and a keypaste whose answers each test sets.
test.beforeEach(async ({ page }) => {
    // A secure origin, as the extension's own is, for crypto.randomUUID.
    await page.route('https://background.test/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Background</title>' }));
    await page.goto('https://background.test/');
    await page.addScriptTag({ path: 'src/common/global.js' });
    await page.evaluate(() => {
        const stored = {};
        const broadcast = [];
        Object.assign(window, {
            broadcast,
            stored,
            tr: (key) => key,
            logError: () => {},
            debugLogMessage: () => {},
            browserAction: { showDefault: () => {} },
            browser: {
                storage: { local: {
                    get: (defaults = {}) => Promise.resolve({ ...defaults, ...stored }),
                    set: (items) => Promise.resolve(Object.assign(stored, items)),
                } },
                runtime: { sendMessage: (message) => (broadcast.push(message), Promise.resolve()) },
                tabs: { sendMessage: () => Promise.resolve(), query: () => Promise.resolve([]) },
            },
        });
    });
    for (const script of [ 'nacl.min.js', 'nacl-util.min.js', 'client.js', 'keepass.js', 'tabs.js', 'page.js' ]) {
        await page.addScriptTag({ path: `src/background/${script}` });
    }
});

// What the bar offers for a login sent as kind, over the names keypaste lists for the site.
// Each in a tab of its own, as the extension's lookups are limited per tab and site.
let tabIds = 100;
const offerFor = (page: Page, kind: string, username: string, listed: Record<string, unknown>) => page.evaluate(async ({ kind, username, listed, TAB, SENDER }) => {
    keepass.listLogins = async () => listed;
    await page.rememberSubmittedLogin(TAB, [ { username, password: 'typed-1', kind, submitUrl: '' } ], SENDER);
    const offer = await page.takeSaveOffer(TAB, [], SENDER);
    return offer && { offer: offer.offer, count: offer.count };
}, { kind, username, listed, TAB: { ...TAB, id: tabIds++ }, SENDER });

const unlocked = (...logins: string[]) => ({ state: 'unlocked', site: 'example.com', entries: logins.map((login, i) => ({ login, name: 'App', uuid: `uuid-${i}` })) });

test('The bar offers to save a new login, update the one that matches, choose among several, and leaves a typed sign-in alone', async ({ page }) => {
    expect(await offerFor(page, 'new', 'dana', unlocked())).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'new', 'dana', unlocked('sam'))).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'new', 'dana', unlocked('dana'))).toEqual({ offer: 'update', count: 1 });
    expect(await offerFor(page, 'change', 'dana', unlocked('dana'))).toEqual({ offer: 'update', count: 1 });
    expect(await offerFor(page, 'change', '', unlocked('dana'))).toEqual({ offer: 'choose', count: 1 });
    expect(await offerFor(page, 'change', 'sam', unlocked('dana'))).toEqual({ offer: 'choose', count: 1 });
    expect(await offerFor(page, 'change', 'dana', unlocked('dana', 'sam', 'kim'))).toEqual({ offer: 'choose', count: 3 });
    expect(await offerFor(page, 'change', '', unlocked())).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'login', 'dana', unlocked('dana'))).toBeNull();
    expect(await offerFor(page, 'login', '', unlocked('dana'))).toBeNull();
    expect(await offerFor(page, 'login', 'kim', unlocked('dana'))).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'new', 'dana', { state: 'locked' })).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'change', 'dana', { state: 'locked' })).toEqual({ offer: 'choose', count: 0 });
    expect(await offerFor(page, 'login', 'dana', { state: 'locked' })).toBeNull();
    expect(await offerFor(page, 'new', 'dana', { state: 'disconnected' })).toBeNull();
});

test('A submitted login is offered once, to the tab\'s top frame, and its password goes to keypaste only with the person\'s answer', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const written = [];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] });
        keepass.writeLogin = async (tab, args) => (written.push(args), { state: 'done', written: 'updated', uuid: 'uuid-1' });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'new-password-9', kind: 'change', submitUrl: 'https://app.example.com/password' } ], SENDER);
        const fromFrame = await page.takeSaveOffer(TAB, [], { ...SENDER, frameId: 3 });
        const offer = await page.takeSaveOffer(TAB, [], SENDER);
        const again = await page.takeSaveOffer(TAB, [], SENDER);
        const answered = await page.answerSaveOffer(TAB, [ offer.id, 'update' ]);
        const twice = await page.answerSaveOffer(TAB, [ offer.id, 'update' ]);
        return { fromFrame, offer, again, answered, twice, written, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER });

    expect(result.fromFrame).toBeNull();
    expect(result.offer).toMatchObject({ site: 'example.com', username: 'dana', offer: 'update', count: 1 });
    expect(JSON.stringify(result.offer)).not.toContain('new-password-9');
    expect(result.again).toBeNull();
    expect(result.written).toEqual([ [ 'set-login', TAB.url, 'https://app.example.com/password', { login: 'dana', password: 'new-password-9', answer: 'update', uuid: 'uuid-1' } ] ]);
    expect(result.answered).toEqual({ state: 'done', written: 'updated', uuid: 'uuid-1' });
    expect(result.twice).toEqual({ state: 'refused' });
    expect(result.held).toBe(false);
});

test('Not now drops the login unsaved, and Never for this site keeps the site in the extension so it is not offered again', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const written = [];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
        keepass.writeLogin = async (tab, args) => (written.push(args), { state: 'done' });
        const offerOnce = async () => {
            await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
            return page.takeSaveOffer(TAB, [], SENDER);
        };
        const notNow = await page.answerSaveOffer(TAB, [ (await offerOnce()).id, 'not-now' ]);
        await page.answerSaveOffer(TAB, [ (await offerOnce()).id, 'never' ]);
        const remembered = await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-2', kind: 'new' } ], SENDER);
        const never = await page.getNeverSites();
        await page.removeNeverSite(TAB, [ 'example.com' ]);
        return { notNow, written, remembered, never: never.map(entry => entry.site), after: await page.getNeverSites() };
    }, { TAB, SENDER });

    expect(result.notNow).toEqual({ state: 'done', written: 'none' });
    expect(result.written).toEqual([]);
    expect(result.remembered).toBe(false);
    expect(result.never).toEqual([ 'example.com' ]);
    expect(result.after).toEqual([]);
});

test('A sign-up whose generated password keypaste keeps as a draft is offered Save, which makes the draft the login', async ({ page }) => {
    const offered = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.writeLogin = async () => ({ state: 'done', written: 'drafted', uuid: 'draft-1' });
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'example.com', uuid: 'draft-1' } ] });
        await page.keepDraft(TAB, [ 'dana', 'history-1' ], SENDER);
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'generated-1', kind: 'new' } ], SENDER);
        return (await page.takeSaveOffer(TAB, [], SENDER)).offer;
    }, { TAB, SENDER });
    expect(offered).toBe('save');
});

test('The Update bar names the matching login\'s username as keypaste listed it', async ({ page }) => {
    const offer = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'Dana', name: 'App', uuid: 'uuid-1' } ] });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        return page.takeSaveOffer(TAB, [], SENDER);
    }, { TAB, SENDER });
    expect(offer).toMatchObject({ offer: 'update', username: 'Dana' });
});

test('A held login is dropped when its tab closes, keypaste locks, or the tab leaves its origin', async ({ page }) => {
    const kept = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
        const hold = () => page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        const results = [];
        await hold();
        await tabs.onRemoved(TAB.id, {});
        results.push(page.submittedLogins.has(TAB.id));
        await hold();
        keepassClient.onNativeMessage({ action: 'database-locked' });
        results.push(page.submittedLogins.has(TAB.id));
        await hold();
        await tabs.onUpdated(TAB.id, { url: 'https://evil.test/' }, { ...TAB, url: 'https://evil.test/' });
        results.push(page.submittedLogins.has(TAB.id));
        await hold();
        results.push(await page.takeSaveOffer({ ...TAB, url: 'https://evil.test/' }, [], { ...SENDER, url: 'https://evil.test/' }));
        await hold();
        await tabs.onUpdated(TAB.id, { url: 'https://app.example.com/welcome' }, { ...TAB, url: 'https://app.example.com/welcome' });
        results.push(page.submittedLogins.has(TAB.id));
        return results;
    }, { TAB, SENDER });
    expect(kept).toEqual([ false, false, false, null, true ]);
});

test('The extension asks keypaste for a site\'s login names at most three times a minute per tab', async ({ page }) => {
    const asked = await page.evaluate(async ({ TAB, SENDER }) => {
        let lookups = 0;
        keepass.listLogins = async () => (lookups++, { state: 'unlocked', site: 'example.com', entries: [] });
        for (let i = 0; i < 5; i++) {
            await page.rememberSubmittedLogin(TAB, [ { username: `user${i}`, password: 'typed-1', kind: 'new' } ], SENDER);
            await page.takeSaveOffer(TAB, [], SENDER);
        }
        return lookups;
    }, { TAB, SENDER });
    expect(asked).toBe(3);
});

test('Never for this site keeps the registrable domain, so its subdomains are not offered, and older entries move to it', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'app.example.com', entries: [] });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        await page.answerSaveOffer(TAB, [ (await page.takeSaveOffer(TAB, [], SENDER)).id, 'never' ]);
        const other = { id: 8, url: 'https://login.example.com/' };
        const remembered = await page.rememberSubmittedLogin(other, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], { url: other.url, frameId: 0 });
        stored.neverSave = [ { site: 'www.shop.co.uk', added: 1 }, { site: 'alice.github.io', added: 2 } ];
        return { remembered, sites: (await page.getNeverSites()).map(entry => entry.site) };
    }, { TAB, SENDER });
    expect(result.remembered).toBe(false);
    expect(result.sites).toEqual([ 'shop.co.uk', 'alice.github.io' ]);
});

test('Undo takes back the tab\'s last save or update for 30 seconds, and only that login', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB }) => {
        const written = [];
        keepass.writeLogin = async (tab, args) => (written.push(args), { state: 'done', written: 'undone', uuid: args[3].uuid });
        page.lastWrites.set(TAB.id, { url: TAB.url, uuid: 'uuid-1', at: Date.now() });
        const other = await page.undoLogin(TAB, [ 'uuid-2' ]);
        const undone = await page.undoLogin(TAB, [ 'uuid-1' ]);
        page.lastWrites.set(TAB.id, { url: TAB.url, uuid: 'uuid-1', at: Date.now() - 31000 });
        const late = await page.undoLogin(TAB, [ 'uuid-1' ]);
        return { other, undone, late, written };
    }, { TAB });

    expect(result.other).toEqual({ state: 'refused' });
    expect(result.undone.state).toBe('done');
    expect(result.late).toEqual({ state: 'refused' });
    expect(result.written).toEqual([ [ 'undo-login', TAB.url, '', { uuid: 'uuid-1' } ] ]);
});

test('A request that may unlock names the pairing and asks to unlock, and the popup hears it wait and finish', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB }) => {
        const asked = [];
        keepass.keyRing = { hash: { id: 'Chrome on MacBook Pro', key: 'identification-key' } };
        keepass.isConnected = true;
        keepass.serverPublicKey = 'server-key';
        keepass.isDatabaseClosed = true;
        keepass.testAssociation = async () => true;
        keepass.ask = async (action, tab, data, triggerUnlock) => {
            asked.push({ action, data, triggerUnlock, waits: keepass.unlockWaits });
            return { message: { password: 'generated-1', generated: 'history-1' } };
        };
        const answer = await keepass.generatePassword(TAB, [ TAB.url, { passwordrules: 'minlength: 20;', minlength: 12, ignored: 'x' } ]);
        return { answer, asked, waits: keepass.unlockWaits, heard: broadcast.filter(m => m.action === 'unlock_wait_changed').map(m => m.waiting) };
    }, { TAB });

    expect(result.answer).toEqual({ state: 'done', password: 'generated-1', generated: 'history-1' });
    expect(result.asked).toEqual([ {
        action: 'generate-password',
        data: { url: TAB.url, passwordrules: 'minlength: 20;', minlength: '12', action: 'generate-password', id: 'Chrome on MacBook Pro', key: 'identification-key' },
        triggerUnlock: true,
        waits: 1,
    } ]);
    expect(result.waits).toBe(0);
    expect(result.heard).toEqual([ true, false ]);
});

test('The relay saying keypaste is not running is told apart from locked', async ({ page }) => {
    const running = await page.evaluate(async () => {
        keepass.isConnected = true;
        keepass.serverPublicKey = nacl.box.keyPair().publicKey;
        keepass.generateNewKeyPair();
        const answer = (keypaste) => async () => ({ action: 'get-databasehash', error: 'Database not opened', errorCode: '1', keypaste });
        keepassClient.sendNativeMessage = answer('not-running');
        await keepass.getDatabaseHash({ id: 7 });
        const notRunning = [ keepass.isKeypasteRunning, keepass.isDatabaseClosed ];
        keepassClient.sendNativeMessage = answer('locked');
        await keepass.getDatabaseHash({ id: 7 });
        return [ notRunning, [ keepass.isKeypasteRunning, keepass.isDatabaseClosed ] ];
    });
    expect(running).toEqual([ [ false, true ], [ true, true ] ]);
});

// 8.6: a username-only page releases no password, and the password and then the code continue it with no pick; the founder's
// Linode case, login.linode.com asking the username first and the password on its next page, is this split sign-in.
test('A split sign-in continues the tab\'s last fill once each for its password and its code, on the same site, within keypaste\'s window', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const uuid = '0123456789abcdef0123456789abcdef';
        const tab = { id: 9, url: 'https://login.example.com/username' };
        const asked = [];
        keepass.features = [ 'fill', 'continued', 'frames' ];
        keepass.keyRing = { hash: { id: 'pairing', key: 'identification-key' } };
        keepass.isConnected = true;
        keepass.serverPublicKey = 'server-key';
        keepass.isDatabaseClosed = false;
        keepass.getCryptoKey = () => [ 'pairing' ];
        keepass.getCryptoKeys = () => [];
        keepass.ask = async (action, _tab, data) => {
            asked.push({ action, fill: data.fill, continued: data.continued, uuid: data.uuid });
            const continuation = { continueSite: 'example.com', continueSeconds: 120 };
            return action === 'get-totp'
                ? { message: { totp: '482913', ...continuation } }
                : { message: { entries: [ { uuid, login: 'dana', password: data.fill === 'username' ? '' : 's3cret', name: 'Example' } ], ...continuation } };
        };

        const picked = await page.fillLogin(tab, [ uuid, '', 'username' ], { url: tab.url, frameId: 0 });
        const password = await page.continueLogin({ ...tab, url: 'https://login.example.com/password' }, [ 'password', '' ], { url: 'https://login.example.com/password', frameId: 0 });
        const again = await page.continueLogin({ ...tab, url: 'https://login.example.com/password' }, [ 'password', '' ], { url: 'https://login.example.com/password', frameId: 0 });
        const code = await page.continueLogin({ ...tab, url: 'https://example.com/verify' }, [ 'totp', '' ], { url: 'https://example.com/verify', frameId: 0 });
        const elsewhere = await page.continueLogin({ ...tab, url: 'https://example.org/verify' }, [ 'totp', '' ], { url: 'https://example.org/verify', frameId: 0 });
        return { picked: [ picked.login, picked.password ], password: password?.password, again, code: code?.totp, elsewhere, asked };
    });

    expect(result.picked).toEqual([ 'dana', '' ]);
    expect(result.password).toBe('s3cret');
    expect(result.again).toBeNull();
    expect(result.code).toBe('482913');
    expect(result.elsewhere).toBeNull();
    expect(result.asked).toEqual([
        { action: 'get-login', fill: 'username', continued: undefined, uuid: '0123456789abcdef0123456789abcdef' },
        { action: 'get-login', fill: 'password', continued: 'true', uuid: '0123456789abcdef0123456789abcdef' },
        { action: 'get-totp', fill: undefined, continued: 'true', uuid: '0123456789abcdef0123456789abcdef' },
    ]);
});

test('With a keypaste that offers no continued fill, nothing is continued and the pick asks as 1.0.0 did', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const uuid = '0123456789abcdef0123456789abcdef';
        const tab = { id: 10, url: 'https://login.example.com/username' };
        const asked = [];
        keepass.features = [];
        keepass.getCryptoKey = () => [ 'pairing' ];
        keepass.getCryptoKeys = () => [];
        keepass.ask = async (action, _tab, data) => {
            asked.push(Object.keys(data).sort().join(' '));
            return { message: { entries: [ { uuid, login: 'dana', password: 's3cret', name: 'Example' } ] } };
        };
        await page.fillLogin(tab, [ uuid, '', 'username' ], { url: tab.url, frameId: 0 });
        const continued = await page.continueLogin(tab, [ 'password', '' ], { url: tab.url, frameId: 0 });
        return { asked, continued };
    });

    expect(result.asked).toEqual([ 'action id keys url uuid' ]);
    expect(result.continued).toBeNull();
});
