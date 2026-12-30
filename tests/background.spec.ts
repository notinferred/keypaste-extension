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
                runtime: { getURL: (path) => `chrome-extension://keypaste/${path}`, getManifest: () => ({ version: '1.0.0' }), getPlatformInfo: async () => ({ os: 'linux' }), sendMessage: (message) => (broadcast.push(message), Promise.resolve()) },
                tabs: { sendMessage: () => Promise.resolve(), query: () => Promise.resolve([]) },
                webNavigation: { getAllFrames: () => Promise.resolve([]) },
            },
        });
    });
    for (const script of [ 'nacl.min.js', 'nacl-util.min.js', 'client.js', 'keepass.js', 'tabs.js', 'page.js', 'never-sites.js', 'event.js' ]) {
        await page.addScriptTag({ path: `src/background/${script}` });
    }
});

// Goes to each tab in turn over a clearing time short enough to wait out, and gives the tabs whose page was told to clear.
const clearedAfter = (page: Page, visits: { id: number, status: string, answersAfter?: number }[]) => page.evaluate(async (visits) => {
    const cleared: number[] = [];
    page.settings = { clearCredentialsTimeout: 0.1 };
    const status = new Map(visits.map(({ id, status }) => [ id, status ]));
    let after = 0;
    browser.tabs.get = async (id) => {
        const info = { id, status: status.get(id) };
        await new Promise(resolve => setTimeout(resolve, after));
        return info;
    };
    browser.tabs.sendMessage = (id, { action }) => (action === 'clear_credentials' && cleared.push(id), Promise.resolve());
    for (const { id, status: now, answersAfter = 0 } of visits) {
        await tabs.createTabEntry(id);
        status.set(id, now);
        after = answersAfter;
        const done = tabs.onActivated({ tabId: id });
        if (!answersAfter) {
            await done;
        }
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    return cleared;
}, visits);

test('A tab left for another is cleared, and one the person is back on is not, whether or not its page has loaded', async ({ page }) => {
    const [ away, back, loading ] = [ { id: 2, status: 'complete' }, { id: 1, status: 'complete' }, { id: 1, status: 'loading' } ];
    expect(await clearedAfter(page, [ back, away ])).toEqual([ 1 ]);
    expect(await clearedAfter(page, [ back, away, back ])).toEqual([ 2 ]);
    expect(await clearedAfter(page, [ back, away, loading ])).toEqual([ 2 ]);
    // Leaving the same tab twice leaves no earlier clearing behind.
    expect(await clearedAfter(page, [ back, away, back, away, back ])).toEqual([ 2 ]);
    // The browser's word of a tab the person has already left again changes nothing.
    expect(await clearedAfter(page, [ back, { ...away, status: 'loading', answersAfter: 50 }, back ])).toEqual([ 2 ]);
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
    expect(await offerFor(page, 'new', 'dana', { state: 'disconnected' })).toEqual({ offer: 'save', count: 0 });
    expect(await offerFor(page, 'login', 'dana', { state: 'disconnected' })).toBeNull();
});

test('A submitted login is offered to each page of the tab\'s top frame until it is answered, and its password goes to keypaste only with the answer', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.isDatabaseClosed = false;
        const written = [];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] });
        keepass.writeLogin = async (tab, args) => (written.push(args), { state: 'done', written: 'updated', uuid: 'uuid-1' });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'new-password-9', kind: 'change', submitUrl: 'https://app.example.com/password' } ], SENDER);
        const fromFrame = await page.takeSaveOffer(TAB, [], { ...SENDER, frameId: 3 });
        const offer = await page.takeSaveOffer(TAB, [], SENDER);
        const again = await page.takeSaveOffer(TAB, [], SENDER);
        const answered = await page.answerSaveOffer(TAB, [ offer.id, 'update' ]);
        const afterwards = await page.takeSaveOffer(TAB, [], SENDER);
        const twice = await page.answerSaveOffer(TAB, [ offer.id, 'update' ]);
        return { fromFrame, offer, again, answered, afterwards, twice, written, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER });

    expect(result.fromFrame).toBeNull();
    expect(result.offer).toMatchObject({ site: 'example.com', username: 'dana', offer: 'update', count: 1 });
    expect(JSON.stringify(result.offer)).not.toContain('new-password-9');
    expect(result.again).toEqual(result.offer);
    expect(result.afterwards).toBeNull();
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
        const never = (await neverSites.list()).sites;
        await neverSites.remove(TAB, [ 'example.com' ]);
        return { notNow, written, remembered, never: never.map(entry => entry.site), after: (await neverSites.list()).sites };
    }, { TAB, SENDER });

    expect(result.notNow).toEqual({ state: 'done', written: 'none' });
    expect(result.written).toEqual([]);
    expect(result.remembered).toBe(false);
    expect(result.never).toEqual([ 'example.com' ]);
    expect(result.after).toEqual([]);
});

test('Only keypaste\'s own word marks a login as having no one-time code', async ({ page }) => {
    const listed = await page.evaluate(async ({ TAB }) => {
        Object.assign(keepass, { isConnected: true, isKeypasteAvailable: true, isDatabaseClosed: false, testAssociation: async () => true, getCryptoKeys: () => [], getCryptoKey: () => [ 'id', 'key' ] });
        keepass.ask = async () => ({ message: { site: 'example.com', entries: [ 'true', 'false', undefined, 'no' ].map((hasCode, i) => ({ login: `l${i}`, name: 'App', uuid: `u${i}`, password: '', hasCode })) } });
        const marks = [];
        for (const features of [ [ 'codes' ], [ 'fill' ] ]) {
            keepass.features = features;
            marks.push((await keepass.listLogins(TAB, [ TAB.url ])).entries.map(({ codeless }) => codeless));
        }
        return marks;
    }, { TAB });
    expect(listed).toEqual([ [ undefined, true, undefined, undefined ], [ undefined, undefined, undefined, undefined ] ]);
});

test('Whether a site lacks a code is asked quietly: one request, a yes or no, and nothing else of the extension changed', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const asked = [];
        const changes = [];
        const note = (what) => () => { changes.push(what); };
        Object.assign(keepass, { features: [ 'codes', 'has-code' ], isConnected: true, isKeypasteAvailable: true, isDatabaseClosed: false, databaseHash: 'hash', associated: { value: true, hash: 'hash' },
            updateLastUsed: note('use'), clearErrorMessage: note('error'), handleError: note('error'), updateToolbar: note('toolbar'), testAssociation: note('check'), reconnect: note('reconnect') });
        browserAction.showDefault = note('toolbar');
        browserAction.show = note('toolbar');
        tabs.updateTabValues = note('tab');
        browser.storage.local.set = note('storage');
        const ask = async (answered, { sender = SENDER, ...state } = {}) => {
            page.lookups.clear();
            const before = { ...keepass };
            Object.assign(keepass, state);
            keepass.ask = async (action, _tab, data, unlock) => (asked.push([ action, data, unlock ]), answered);
            const answer = await page.lacksCode(TAB, [], sender);
            Object.assign(keepass, before);
            return answer;
        };
        const no = { message: { hasCode: 'false' } };
        const sure = await ask(no);
        const requests = asked.splice(0);
        const unsure = [];
        for (const answered of [ { message: { hasCode: 'true' } }, { message: {} }, { message: { hasCode: false } }, ...[ '1', '6', '8', '12', '14' ].map(errorCode => ({ errorCode })) ]) {
            unsure.push(await ask(answered));
        }
        asked.length = 0;
        // Not asked at all: locked, unpaired, out of reach, an older keypaste that marks codes in its list, and another site's frame.
        const unasked = [ await ask(no, { isDatabaseClosed: true }), await ask(no, { associated: { value: false, hash: null } }), await ask(no, { isConnected: false }), await ask(no, { features: [ 'codes' ] }),
            await ask(no, { sender: { url: 'https://evil.test/', frameId: 3 } }) ];
        const without = asked.length;
        page.lookups.clear();
        keepass.ask = async () => (asked.push('again'), no);
        const loads = [];
        for (let i = 0; i < 6; i++) {
            loads.push(await page.lacksCode(TAB, [], SENDER));
        }
        return { sure, requests, unsure, unasked, without, loads, asks: asked.length, changes, saves: page.mayLookUp(TAB.id, TAB.url) };
    }, { TAB, SENDER });
    expect(result).toEqual({ sure: true, requests: [ [ 'has-code', { action: 'has-code', url: TAB.url }, false ] ],
        unsure: Array(8).fill(false), unasked: Array(5).fill(false), without: 0, loads: Array(6).fill(true), asks: 3, changes: [], saves: true });
});

test('Past three askings a minute a tab\'s last answer about codes stands, until the vaults, the pairing or the minute change', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        let pairing = 'one';
        let no = true;
        let asks = 0;
        const timers = [];
        window.setTimeout = (act, ms) => timers.push([ act, ms ]);
        Object.assign(keepass, { features: [ 'has-code' ], isConnected: true, isDatabaseClosed: false, isAssociated: () => true, getCryptoKey: () => [ 'Chrome', pairing ], lacksCode: async () => (asks++, no) });
        const ask = (tab = TAB) => page.lacksCode(tab, [], { ...SENDER, tab });
        const after = async (change, answers = [ true, true, true ]) => {
            page.lookups.clear();
            page.codeAnswers.clear();
            timers.length = 0;
            for (no of answers) { await ask(); }
            asks = 0;
            await change();
            const answer = await ask();
            pairing = 'one';
            keepass.isDatabaseClosed = false;
            return [ answer, asks ];
        };
        const results = {
            kept: await after(() => {}),
            lastYes: await after(() => {}, [ true, true, false ]),
            lastNo: await after(() => {}, [ false, false, true ]),
            lastUnanswered: await after(() => {}, [ true, true, undefined ]),
            neverAnswered: await after(() => {}, [ undefined, undefined, undefined ]),
            vaults: await after(() => page.forgetSiteAnswers()),
            pairing: await after(() => { pairing = 'two'; }),
            locked: await after(() => { keepass.isDatabaseClosed = true; }),
            closedTab: await after(() => page.forgetTab(TAB.id)),
            minute: await after(() => { timers.forEach(([ act ]) => act()); }),
            earlierTimer: await after(() => { timers.slice(0, 2).forEach(([ act ]) => act()); }),
        };
        // An answer on its way while the vaults change is not kept.
        const late = await after(async () => {
            page.lookups.clear();
            let answerNow;
            const { lacksCode } = keepass;
            keepass.lacksCode = () => new Promise(resolve => { answerNow = resolve; });
            const asking = [ ask(), ask(), ask() ];
            page.forgetSiteAnswers();
            answerNow(true);
            await asking[2];
            keepass.lacksCode = lacksCode;
        });
        no = false;
        const otherTab = await ask({ ...TAB, id: TAB.id + 1 });
        return { ...results, late, otherTab, waits: [ ...new Set(timers.map(([ , ms ]) => ms)) ] };
    }, { TAB, SENDER });
    expect(result).toEqual({ kept: [ true, 0 ], lastYes: [ false, 0 ], lastNo: [ true, 0 ], lastUnanswered: [ true, 0 ], neverAnswered: [ false, 0 ], vaults: [ false, 0 ], pairing: [ false, 0 ], locked: [ false, 0 ], closedTab: [ false, 0 ],
        minute: [ false, 0 ], earlierTimer: [ true, 0 ], late: [ false, 0 ], otherTab: false, waits: [ 60000 ] });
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

// What set-login is given for a sign-up answered so, with these features and logins on the site.
const signUpSent = (page: Page, sent, answer: string, { features = [ 'saves', 'email' ], logins = [] as string[], kind = 'new' } = {}) => page.evaluate(async ({ sent, answer, features, logins, kind, TAB, SENDER }) => {
    const [ written, logged ] = [ [], [] ];
    window.logError = (...words) => logged.push(words.join(' '));
    Object.assign(keepass, { features, isDatabaseClosed: false, writeLogin: async (_tab, args) => (written.push(args), { state: 'refused' }),
        listLogins: async () => ({ state: 'unlocked', site: 'example.com', entries: logins.map((login, i) => ({ login, name: 'App', uuid: `uuid-${i}` })) }) });
    page.lookups.clear();
    await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind, ...sent } ], SENDER);
    const offer = await page.takeSaveOffer(TAB, [], SENDER);
    await page.answerSaveOffer(TAB, [ offer.id, answer ], SENDER);
    return { fields: written.map(args => args[3]), told: JSON.stringify([ offer, logged ]) };
}, { sent, answer, features, logins, kind, TAB, SENDER });

test('A sign-up\'s email is sent beside its username, by each answer that can save a new login, and told to no page or log', async ({ page }) => {
    for (const [ answer, options ] of [ [ 'save', {} ], [ 'automatic', {} ], [ 'choose', { logins: [ 'kim', 'dana' ] } ] ] as const) {
        const { fields, told } = await signUpSent(page, { email: ' dana@site.test ' }, answer, options);
        expect(fields).toEqual([ { login: 'dana', password: 'typed-1', answer, email: 'dana@site.test' } ]);
        expect(told).not.toContain('dana@site.test');
    }
});

test('A sign-up saved while keypaste is locked sends its email once the unlock says that keypaste keeps it', async ({ page }) => {
    const sent = await page.evaluate(async ({ TAB, SENDER }) => {
        const written = [];
        keepass.writeLogin = async (_tab, args) => (written.push(args[3]), { state: 'refused' });
        keepass.listLogins = async () => keepass.isDatabaseClosed ? { state: 'locked' } : { state: 'unlocked', site: 'example.com', entries: [] };
        page.unlockForTab = async () => (Object.assign(keepass, { features: [ 'saves', 'email' ], isDatabaseClosed: false }), 'unlocked');
        for (const answer of [ 'save', 'choose' ]) {
            Object.assign(keepass, { features: [], isDatabaseClosed: true });
            await page.rememberSubmittedLogin(TAB, [ { username: 'dana', email: 'dana@site.test', password: 'typed-1', kind: 'new' } ], SENDER);
            await page.answerSaveOffer(TAB, [ page.heldLogin(TAB.id).id, answer ], SENDER);
        }
        return written.map(({ answer, email }) => [ answer, email ]);
    }, { TAB, SENDER });
    expect(sent).toEqual([ [ 'save', 'dana@site.test' ], [ 'choose', 'dana@site.test' ] ]);
});

test('An email is left out of an update, for a keypaste that doesn\'t keep it, and where it is the username', async ({ page }) => {
    const email = 'dana@site.test';
    const update = await signUpSent(page, { email }, 'update', { logins: [ 'dana' ] });
    expect(update.fields).toEqual([ { login: 'dana', password: 'typed-1', answer: 'update', uuid: 'uuid-0' } ]);
    for (const [ sent, options ] of [ [ { email }, { features: [ 'saves' ] } ], [ { email }, { features: [] } ], [ {}, {} ], [ { email, username: 'Dana@Site.test' }, {} ] ] as const) {
        const { fields } = await signUpSent(page, sent, 'save', options);
        expect(fields.map(({ login, answer, ...rest }) => [ answer, Object.keys(rest) ])).toEqual([ [ 'save', [ 'password' ] ] ]);
    }
});

test('An email keypaste would not take is left out, and the login is saved without it', async ({ page }) => {
    const longest = `${'a'.repeat(310)}@site.test`;
    expect((await signUpSent(page, { email: longest }, 'save')).fields[0].email).toBe(longest);
    for (const email of [ `a${longest}`, 'dana', '@site.test', 'dana@site', 'dana@.test', 'dana@site.', 'da na@site.test', 'dana@a@site.test', 'dana\u0007@site.test', 'da{na@site.test', '%API_KEY%@site.test', 'dana\uFFFE@site.test', 'mailto:dana@site.test' ]) {
        expect((await signUpSent(page, { email }, 'save')).fields, email.slice(0, 40)).toEqual([ { login: 'dana', password: 'typed-1', answer: 'save' } ]);
    }
});

test('A username or password keypaste refuses to save is never sent to it, by any answer or as a draft, nor logged', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const [ asked, logged, states ] = [ [], [], [] ];
        window.logError = (...words) => logged.push(words.join(' '));
        Object.assign(keepass, { features: [ 'saves' ], isDatabaseClosed: false, writeLogin: async (_tab, args) => (asked.push(args), { state: 'done', written: 'saved', uuid: 'uuid-1' }),
            listLogins: async () => ({ state: 'unlocked', site: 'example.com', entries: window.entries }) });
        page.unlockForTab = async () => (asked.push('unlock'), 'unlocked');
        const offers = [];
        for (const [ username, password ] of [ [ '{USERNAME}', 'typed-1' ], [ 'dana', '\\{PASSWORD\\}' ], [ 'dana', '%API_KEY%' ], [ 'dana', 'typed\u0001' ] ]) {
            for (const [ answer, kind, entries ] of [ [ 'save', 'new', [] ], [ 'automatic', 'login', [] ], [ 'choose', 'change', [ { login: 'kim', uuid: 'a' }, { login: 'sam', uuid: 'b' } ] ],
                [ 'update', 'new', [ { login: username, uuid: 'a' } ] ] ]) {
                window.entries = entries;
                page.lookups.clear();
                await page.rememberSubmittedLogin(TAB, [ { username, password, kind } ], SENDER);
                const offer = await page.takeSaveOffer(TAB, [], SENDER);
                offers.push([ offer.offer, offer.refused, offer.automatic, JSON.stringify(offer).includes(password) ]);
                keepass.isDatabaseClosed = answer === 'save';
                states.push((await page.answerSaveOffer(TAB, [ offer.id, answer ], SENDER)).state);
                keepass.isDatabaseClosed = false;
            }
        }
        states.push((await page.keepDraft(TAB, [ '{USERNAME}', 'history-1' ], SENDER)).state);
        // The last gate, whoever writes.
        states.push((await page.writeLogin(TAB, [ 'set-login', TAB.url, '', { login: 'dana', password: 'kp://acme/prod/KEY' } ])).state);
        const refusals = asked.length;

        // One that only looks like it is sent as it was typed.
        window.entries = [];
        page.lookups.clear();
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: '\\{x\\}', kind: 'new' } ], SENDER);
        const { id, refused } = await page.takeSaveOffer(TAB, [], SENDER);
        await page.answerSaveOffer(TAB, [ id, 'save' ], SENDER);
        return { offers, states, refusals, logged, refused, sent: asked.map(args => args[3]?.password), drafts: page.drafts.size };
    }, { TAB, SENDER });
    const offers = (why: string) => [ 'save', 'save', 'choose', 'update' ].map(offer => [ offer, why, undefined, false ]);
    expect(result).toEqual({ offers: [ ...offers('barRefused'), ...offers('barRefused'), ...offers('barRefused'), ...offers('barNotStorable') ], states: Array(18).fill('refused'), refusals: 0, logged: [], refused: undefined, sent: [ '\\{x\\}' ], drafts: 0 });
});

test('The Update bar names the matching login\'s username as keypaste listed it', async ({ page }) => {
    const offer = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'Dana', name: 'App', uuid: 'uuid-1' } ] });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        return page.takeSaveOffer(TAB, [], SENDER);
    }, { TAB, SENDER });
    expect(offer).toMatchObject({ offer: 'update', username: 'Dana' });
});

test('A held login is dropped when its tab closes or leaves its origin, and waits for the unlock when keypaste locks', async ({ page }) => {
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
    expect(kept).toEqual([ false, true, false, null, true ]);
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

test('Past three lookups a minute, the names keypaste last gave decide the offer, until it writes, locks, unlocks or disconnects', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.isDatabaseClosed = false;
        let lookups = 0;
        keepass.listLogins = async () => (lookups++, { state: 'unlocked', site: 'example.com', entries: [ { login: 'sam', name: 'App', uuid: 'uuid-1' } ] });
        keepass.writeLogin = async () => ({ state: 'done', written: 'saved', uuid: 'uuid-2' });
        const send = async (username) => {
            await page.rememberSubmittedLogin(TAB, [ { username, password: 'typed-1', kind: 'login' } ], SENDER);
            return page.takeSaveOffer(TAB, [], SENDER);
        };
        await send('dana');
        await send('dana');
        await send('dana');
        const fourth = await send('dana');
        const known = await send('sam');
        const other = await send('kim');
        await page.answerSaveOffer(TAB, [ other.id, 'save' ]);
        const saved = await send('kim');
        const names = [];
        for (const change of [
            () => keepassClient.onNativeMessage({ action: 'database-locked' }),
            () => keepassClient.onNativeMessage({ action: 'database-unlocked' }),
            () => page.undoLogin(TAB, [ 'uuid-2' ]),
            () => page.keepDraft(TAB, [ 'kim', 'history-1' ], SENDER),
            () => page.discardDraft(TAB, [], SENDER),
        ]) {
            page.lookups.clear();
            await send('kim');
            const before = page.siteNames.size;
            page.lastWrites.set(TAB.id, { url: TAB.url, uuid: 'uuid-2', at: Date.now() });
            await change();
            names.push([ before, page.siteNames.size ]);
        }
        return { fourth: fourth.offer, known, other: other.offer, saved, names };
    }, { TAB, SENDER });
    expect(result).toEqual({ fourth: 'save', known: null, other: 'save', saved: null, names: Array(5).fill([ 1, 0 ]) });
});

test('An offer keypaste was still asked about is made anew once it locked, and not given once its login was dropped or replaced', async ({ page }) => {
    const given = await page.evaluate(async ({ TAB, SENDER }) => {
        const during = async (id, change) => {
            const tab = { ...TAB, id };
            let answer;
            keepass.listLogins = () => new Promise(resolve => (answer = resolve));
            await page.rememberSubmittedLogin(tab, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
            const offer = page.takeSaveOffer(tab, [], SENDER);
            await change(tab);
            keepass.listLogins = async () => ({ state: 'locked' });
            answer({ state: 'unlocked', site: 'example.com', entries: [] });
            return (await offer)?.state ?? null;
        };
        return [
            await during(21, () => {}),
            await during(22, () => keepassClient.onNativeMessage({ action: 'database-locked' })),
            await during(23, (tab) => tabs.onRemoved(tab.id, {})),
            await during(24, (tab) => tabs.onUpdated(tab.id, { url: 'https://evil.test/' }, tab)),
            await during(25, (tab) => page.rememberSubmittedLogin(tab, [ { username: 'sam', password: 'typed-2', kind: 'new' } ], SENDER)),
        ];
    }, { TAB, SENDER });
    expect(given).toEqual([ 'unlocked', 'locked', null, null, null ]);
});

test('A login saved from one tab is never offered in another from the names kept before it', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.isDatabaseClosed = false;
        const entries = [];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ ...entries ] });
        keepass.writeLogin = async () => (entries.push({ login: 'dana', name: 'App', uuid: 'uuid-1' }), { state: 'done', written: 'saved', uuid: 'uuid-1' });
        const send = async (id) => {
            await page.rememberSubmittedLogin({ ...TAB, id }, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
            return page.takeSaveOffer({ ...TAB, id }, [], SENDER);
        };
        await send(21);
        await send(21);
        await send(23);
        await send(21);
        await page.answerSaveOffer({ ...TAB, id: 22 }, [ (await send(22)).id, 'save' ]);
        return { waiting: (await page.takeSaveOffer({ ...TAB, id: 23 }, [], SENDER)).offer, limited: await send(21) };
    }, { TAB, SENDER });
    expect(result).toEqual({ waiting: 'update', limited: null });
});

test('An unanswered offer is given to five pages at most, and its login then waits in the popup alone', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        const given = [];
        for (let i = 0; i < 6; i++) {
            given.push(Boolean(await page.takeSaveOffer(TAB, [], SENDER)));
        }
        return { given, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER });
    expect(result).toEqual({ given: [ true, true, true, true, true, false ], held: true });
});

const REGISTRY_ENDINGS = [ 'geek.nz', 'school.nz', 'maori.nz', 'asso.fr', 'info.pl', 'tokyo.jp', 'firm.in', 'police.uk', 'blog.br', 'store.ro' ];
test('A login is kept only on https addresses of its own site, and on its exact origin where the site can\'t be told', async ({ page }) => {
    const kept = (from: string, to: string) => page.evaluate(async ({ from, to, TAB }) => {
        const tab = { ...TAB, url: from };
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
        await page.rememberSubmittedLogin(tab, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], { url: from, frameId: 0 });
        // The offer itself refuses the address, whether or not the browser told of the move first.
        const offered = Boolean(await page.takeSaveOffer({ ...tab, url: to }, [], { url: to, frameId: 0 }));
        await page.rememberSubmittedLogin(tab, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], { url: from, frameId: 0 });
        await tabs.onUpdated(tab.id, { url: to }, { ...tab, url: to });
        const held = page.submittedLogins.has(tab.id);
        page.forgetTab(tab.id);
        page.lookups.clear();
        return [ offered, held ];
    }, { from, to, TAB });

    for (const [ from, to ] of [
        [ 'https://accounts.example.com/', 'https://example.com/' ],
        [ 'https://example.com/', 'https://a.b.example.com:8443/' ],
        [ 'https://login.shop.co.uk/', 'https://www.shop.co.uk/' ],
        [ 'https://a.alice.github.io/', 'https://alice.github.io/' ],
        ...REGISTRY_ENDINGS.map(ending => [ `https://login.alice.${ending}/`, `https://alice.${ending}/` ]),
        [ 'http://localhost:3000/', 'http://localhost:3000/next' ],
        [ 'https://192.0.2.1/', 'https://192.0.2.1/next' ],
        [ 'https://alice.me.uk/', 'https://alice.me.uk/next' ],
    ]) {
        expect(await kept(from, to), `${from} to ${to}`).toEqual([ true, true ]);
    }

    for (const [ from, to ] of [
        [ 'https://accounts.example.com/', 'https://example.org/' ],
        [ 'https://accounts.example.com/', 'https://example.com.evil.test/' ],
        [ 'https://accounts.example.com/', 'https://notexample.com/' ],
        [ 'https://accounts.example.com/', 'http://example.com/' ],
        [ 'https://example.com/', 'http://example.com/' ],
        [ 'http://example.com/', 'https://example.com/' ],
        [ 'http://accounts.example.com/', 'http://example.com/' ],
        [ 'http://localhost:3000/', 'http://localhost:4000/' ],
        [ 'https://localhost:3000/', 'https://localhost:4000/' ],
        [ 'https://192.0.2.1/', 'https://192.0.2.1:8443/' ],
        [ 'https://192.0.2.1/', 'https://198.51.2.1/' ],
        [ 'https://[2001:db8::1]/', 'https://[2001:db8::1]:8443/' ],
        [ 'https://alice.github.io/', 'https://sam.github.io/' ],
        [ 'https://alice.github.io/', 'https://github.io/' ],
        [ 'https://alice.s3.amazonaws.com/', 'https://sam.s3.amazonaws.com/' ],
        [ 'https://alice.s3.eu-west-1.amazonaws.com/', 'https://sam.s3.eu-west-1.amazonaws.com/' ],
        [ 'https://alice.blogspot.co.uk/', 'https://sam.blogspot.co.uk/' ],
        [ 'https://alice.me.uk/', 'https://sam.me.uk/' ],
        [ 'https://alice.co.uk/', 'https://sam.co.uk/' ],
        ...REGISTRY_ENDINGS.flatMap(ending => [ [ `https://alice.${ending}/`, `https://sam.${ending}/` ], [ `https://alice.${ending}/`, `https://${ending}/` ] ]),
        [ 'https://accounts.example.com/', 'about:blank' ],
    ]) {
        expect(await kept(from, to), `${from} to ${to}`).toEqual([ false, false ]);
    }
});

test('On another address of its site a login may only be saved, whatever answer the page sends, and may be updated back where it was typed', async ({ page }) => {
    const result = await page.evaluate(async () => {
        keepass.isDatabaseClosed = false;
        const written = [];
        const evil = 'https://evil.example.com/';
        const real = 'https://example.com/';
        const at = (url) => [ { id: 7, url }, { url, frameId: 0 } ];
        const take = (url) => page.takeSaveOffer(at(url)[0], [], at(url)[1]);
        const answer = (url, id, act) => page.answerSaveOffer(at(url)[0], [ id, act ], at(url)[1]);
        const send = (kind) => {
            page.lookups.clear();
            return page.rememberSubmittedLogin(at(evil)[0], [ { username: 'dana', password: 'typed-1', kind } ], at(evil)[1]);
        };
        const names = (...logins) => (keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: logins.map((login, i) => ({ login, name: 'App', uuid: `uuid-${i}` })) }));
        keepass.writeLogin = async (tab, args) => (written.push([ args[1], args[3].answer ]), { state: 'done', written: 'saved', uuid: 'uuid-9' });
        const results = {};

        for (const [ name, logins ] of [ [ 'update', [ 'dana' ] ], [ 'choose', [ 'dana', 'sam' ] ] ]) {
            names(...logins);
            for (const act of [ 'update', 'choose', 'save' ]) {
                await send('change');
                const moved = await take(real);
                const back = await take(evil);
                results[`${name} answered ${act}`] = [ moved, back?.offer, (await answer(real, back?.id, act)).state, page.submittedLogins.has(7) ];
            }
        }
        const refused = written.splice(0);

        names();
        for (const act of [ 'update', 'choose', 'save' ]) {
            await send('new');
            const moved = await take(real);
            results[`save answered ${act}`] = [ moved?.offer, (await answer(real, moved?.id, act)).state ];
        }
        const saved = written.splice(0);

        names('dana');
        await send('change');
        await take(real);
        results.back = (await answer(evil, (await take(evil))?.id, 'update')).state;
        return { results, refused, saved, updated: written };
    });
    const refusedFor = (offer: string) => Object.fromEntries([ 'update', 'choose', 'save' ].map(act => [ `${offer} answered ${act}`, [ null, offer, 'refused', false ] ]));
    expect(result.results).toEqual({ ...refusedFor('update'), ...refusedFor('choose'),
        'save answered update': [ 'save', 'refused' ], 'save answered choose': [ 'save', 'refused' ], 'save answered save': [ 'save', 'done' ], back: 'done' });
    expect(result.refused).toEqual([]);
    expect(result.saved).toEqual([ [ 'https://evil.example.com/', 'save' ] ]);
    expect(result.updated).toEqual([ [ 'https://evil.example.com/', 'update' ] ]);
});

test('Offering a login again never lengthens its two minutes', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const written = [];
        const now = Date.now;
        const start = now();
        const at = (ms) => (Date.now = () => start + ms);
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
        keepass.writeLogin = async (tab, args) => (written.push(args), { state: 'done' });
        at(0);
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        at(60000);
        await page.takeSaveOffer(TAB, [], SENDER);
        at(119000);
        const offer = await page.takeSaveOffer(TAB, [], SENDER);
        at(121000);
        const answered = await page.answerSaveOffer(TAB, [ offer?.id, 'save' ]);
        const late = await page.takeSaveOffer(TAB, [], SENDER);
        const held = page.submittedLogins.has(TAB.id);
        Date.now = now;
        return { offered: offer?.offer, answered, late, held, written };
    }, { TAB, SENDER });
    expect(result).toEqual({ offered: 'save', answered: { state: 'refused' }, late: null, held: false, written: [] });
});

test('Never for this site keeps the registrable domain, so its subdomains are not offered, and older entries move to it', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'app.example.com', entries: [] });
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        await page.answerSaveOffer(TAB, [ (await page.takeSaveOffer(TAB, [], SENDER)).id, 'never' ]);
        const other = { id: 8, url: 'https://login.example.com/' };
        const remembered = await page.rememberSubmittedLogin(other, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], { url: other.url, frameId: 0 });
        stored.neverSave = [ { site: 'www.shop.co.uk', added: 1 }, { site: 'alice.github.io', added: 2 } ];
        await neverSites.upgrade();
        return { remembered, sites: (await neverSites.list()).sites.map(entry => entry.site) };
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
            return { message: { window: 'w1' } };
        };
        const answer = await keepass.openGenerator(TAB, [ TAB.url, { passwordrules: 'minlength: 20;', minlength: 12, ignored: 'x' }, { unlock: true } ]);
        return { answer, asked, waits: keepass.unlockWaits, heard: broadcast.filter(m => m.action === 'unlock_wait_changed').map(m => m.waiting) };
    }, { TAB });

    expect(result.answer).toEqual({ state: 'open', window: 'w1' });
    const { version } = result.asked[0].data;
    expect(result.asked).toEqual([ {
        // A check first, so a relay that still holds the pairing it proved before the lock lets it go.
        action: 'test-associate',
        data: { action: 'test-associate', id: 'Chrome on MacBook Pro', key: 'identification-key', version },
        waits: 1,
    }, {
        action: 'generate-password',
        data: { url: TAB.url, settings: 'window', passwordrules: 'minlength: 20;', minlength: '12', action: 'generate-password', id: 'Chrome on MacBook Pro', key: 'identification-key' },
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

// 8.6: a username-only page releases no password, and the password and then the code continue it with no pick; the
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

// S-0007g: keypaste's Settings shows the extension's version, and while keypaste says it is behind the extension asks its store.
const checkWith = (page: Page, answer: Record<string, unknown>, updateCheck?: string) => page.evaluate(async ({ answer, updateCheck }) => {
    const sent = [];
    const checks = [];
    let reloads = 0;
    Object.assign(browser.runtime, {
        getManifest: () => ({ version: '1.0.3' }),
        reload: () => { reloads++; },
        requestUpdateCheck: updateCheck === undefined ? undefined : async () => (checks.push(updateCheck), { status: updateCheck }),
    });
    keepass.getDatabaseHash = async () => 'hash';
    keepass.databaseHash = 'hash';
    keepass.isDatabaseClosed = false;
    keepass.isKeypasteAvailable = true;
    keepass.serverPublicKey = 'server-key';
    keepass.getCryptoKey = () => [ 'Chrome on MacBook Pro', 'identification-key' ];
    keepassClient.sendMessage = async (action, tab, data) => {
        sent.push(data);
        keepass.associated = { value: true, hash: 'hash' };
        return { success: 'true', id: 'Chrome on MacBook Pro', hash: 'hash', features: [], ...answer };
    };
    const associated = await keepass.testAssociation(null, [ true ]);
    // Lets the update check's answer settle without a timer, which a test's installed clock holds.
    for (let turn = 0; turn < 10; turn++) {
        await null;
    }
    return { associated, sent, checks, reloads };
}, { answer, updateCheck });

test('A pairing check names the extension\'s version, and asks the browser for an update only when keypaste says it is behind', async ({ page }) => {
    const plain = await checkWith(page, {}, 'no_update');
    const behind = await checkWith(page, { checkUpdate: 'true' }, 'no_update');

    expect(plain.associated).toBe(true);
    expect(plain.sent).toEqual([ { action: 'test-associate', id: 'Chrome on MacBook Pro', key: 'identification-key', version: '1.0.3' } ]);
    expect(plain.checks).toEqual([]);
    expect(behind.checks).toEqual([ 'no_update' ]);
    expect(behind.reloads).toBe(0);
});

test('While keypaste keeps saying it is behind, the extension asks the browser at most once an hour', async ({ page }) => {
    await page.clock.install();
    const first = await checkWith(page, { checkUpdate: 'true' }, 'throttled');
    const soon = await checkWith(page, { checkUpdate: 'true' }, 'throttled');
    await page.clock.runFor(60 * 60 * 1000);
    const later = await checkWith(page, { checkUpdate: 'true' }, 'throttled');

    expect([ first.checks, soon.checks, later.checks ]).toEqual([ [ 'throttled' ], [], [ 'throttled' ] ]);
});

test('An update the browser found applies at once when nothing waits, and waits for a login waiting for its bar', async ({ page }) => {
    const idle = await checkWith(page, { checkUpdate: 'true' }, 'update_available');
    expect(idle.reloads).toBe(1);

    await page.clock.install();
    const status = await page.evaluate(async () => {
        Object.assign(window, { reloads: 0 });
        browser.runtime.reload = () => { window.reloads++; };
        browser.runtime.requestUpdateCheck = async () => ({ status: 'update_available' });
        page.submittedLogins.set(7, { at: Date.now() });
        return keepass.checkForUpdate();
    });
    expect(status).toBe('update_available');
    expect(await page.evaluate(() => [ window.reloads, keepass.reloadPending ])).toEqual([ 0, true ]);

    await page.clock.runFor(60 * 1000);
    expect(await page.evaluate(() => window.reloads)).toBe(0);

    await page.evaluate(() => page.submittedLogins.clear());
    await page.clock.runFor(60 * 1000);
    expect(await page.evaluate(() => [ window.reloads, keepass.reloadPending ])).toEqual([ 1, false ]);
});

test('Where the browser has no update check, as Firefox, asking does nothing and says so', async ({ page }) => {
    const firefox = await checkWith(page, { checkUpdate: 'true' });
    const status = await page.evaluate(() => keepass.checkForUpdate());

    expect(firefox.associated).toBe(true);
    expect(firefox.reloads).toBe(0);
    expect(status).toBe('unsupported');
});

// A restart applies the update but loses what the background holds, so it waits for each of these, looking again each minute.
const reloadWaitsWhile = async (page: Page, hold: string, release: string, minutes = 1) => {
    await page.clock.install();
    await page.evaluate(async (hold) => {
        Object.assign(window, { reloads: 0 });
        browser.runtime.reload = () => { window.reloads++; };
        browser.runtime.requestUpdateCheck = async () => ({ status: 'update_available' });
        new Function(hold)();
        await keepass.checkForUpdate();
    }, hold);
    const held = await page.evaluate(() => window.reloads);
    await page.evaluate((release) => new Function(release)(), release);
    await page.clock.runFor(minutes * 60 * 1000);
    return [ held, await page.evaluate(() => window.reloads) ];
};

test('An update waits while a request waits on keypaste, such as a pick waiting on the person\'s answer', async ({ page }) => {
    expect(await reloadWaitsWhile(page, 'messageBuffer.buffer.push({ request: { action: "get-login" } });', 'messageBuffer.buffer.length = 0;')).toEqual([ 0, 1 ]);
});

test('An update waits while Undo is open, and goes once the 30 seconds pass', async ({ page }) => {
    expect(await reloadWaitsWhile(page, 'page.lastWrites.set(7, { url: "https://app.example.com/", uuid: "uuid-1", at: Date.now() });', '')).toEqual([ 0, 1 ]);
});

test('An update waits while keypaste keeps a draft or a fill may continue', async ({ page }) => {
    expect(await reloadWaitsWhile(page, 'page.drafts.set(7, { origin: "https://app.example.com", uuid: "uuid-1" });', 'page.drafts.clear();')).toEqual([ 0, 1 ]);
    expect(await page.evaluate(() => {
        page.continuations.set(8, { uuid: 'uuid-1', site: 'example.com', until: Date.now() + 120000, filled: [ 'username' ] });
        return keepass.isIdle();
    })).toBe(false);
});

test('The hour between update checks holds across a restart of the background, through session storage', async ({ page }) => {
    await page.clock.install();
    const result = await page.evaluate(async () => {
        const session = {};
        browser.storage.session = {
            get: (defaults = {}) => Promise.resolve({ ...defaults, ...session }),
            set: (items) => Promise.resolve(Object.assign(session, items)),
        };
        const checks = [];
        browser.runtime.requestUpdateCheck = async () => (checks.push(Date.now()), { status: 'no_update' });
        await keepass.checkForUpdate();
        // A restarted service worker starts with nothing in memory.
        keepass.lastUpdateCheck = -Infinity;
        return { dueAfterRestart: await keepass.updateCheckDue(), checks: checks.length };
    });
    expect(result).toEqual({ dueAfterRestart: false, checks: 1 });

    await page.clock.runFor(60 * 60 * 1000);
    expect(await page.evaluate(() => keepass.updateCheckDue())).toBe(true);
});

test('Unlock asks for the page\'s logins naming the pairing, with the message a locked keypaste holds and then answers', async ({ page }) => {
    const unlock = (from: 'list' | 'popup') => page.evaluate(async ({ TAB, from }) => {
        const asked: unknown[] = [];
        browser.tabs.get = async () => TAB;
        keepass.keyRing = { hash: { id: 'Chrome on MacBook Pro', key: 'identification-key' } };
        keepass.databaseHash = '';
        keepass.isConnected = true;
        keepass.isKeypasteAvailable = true;
        keepass.serverPublicKey = 'server-key';
        keepass.isDatabaseClosed = true;
        keepass.testAssociation = async () => false;
        keepass.ask = async (action, tab, data, triggerUnlock) => {
            asked.push({ action, url: data.url, id: data.id, key: data.key, triggerUnlock, waits: keepass.unlockWaits });
            return { message: { entries: [ { login: 'dana', name: 'Site', uuid: 'uuid-1', password: '' } ], site: 'example.com' } };
        };
        const answer = from === 'list'
            ? await page.listLogins(TAB, [ '', { unlock: true } ], { url: TAB.url, origin: new URL(TAB.url).origin })
            : await page.unlockForTab({ id: TAB.id });
        return { asked, answer };
    }, { TAB, from });

    const asked = [ { action: 'test-associate', id: 'Chrome on MacBook Pro', key: 'identification-key', waits: 1 },
        { action: 'get-logins', url: TAB.url, id: 'Chrome on MacBook Pro', key: 'identification-key', triggerUnlock: true, waits: 1 } ];
    const list = await unlock('list');
    expect(list.asked).toEqual(asked);
    expect(list.answer).toMatchObject({ state: 'unlocked', entries: [ { login: 'dana', uuid: 'uuid-1' } ] });
    const popup = await unlock('popup');
    expect(popup.asked).toEqual(asked);
    expect(popup.answer).toBe('unlocked');
});

test('Unlock with no pairing says so and asks keypaste nothing', async ({ page }) => {
    const { answer, asked } = await page.evaluate(async ({ TAB }) => {
        let asked = 0;
        keepass.keyRing = {};
        keepass.isConnected = true;
        keepass.serverPublicKey = 'server-key';
        keepass.isDatabaseClosed = true;
        keepass.ask = async () => (asked++, {});
        return { answer: await keepass.listLogins(TAB, [ TAB.url, '', undefined, { unlock: true } ]), asked };
    }, { TAB });
    expect(answer).toEqual({ state: 'unpaired' });
    expect(asked).toBe(0);
});

const POPUP = { url: 'chrome-extension://keypaste/popups/popup.html' };

test('Only the popup is given the logins of a tab it names, by the browser\'s address for it, and each without a password', async ({ page }) => {
    const { popup, asked, others, noSite } = await page.evaluate(async ({ TAB, POPUP }) => {
        const asked = [];
        browser.tabs.get = async (id) => ({ id, url: id === 7 ? TAB.url : 'chrome://newtab/' });
        keepass.testAssociation = async () => true;
        keepass.isConnected = true;
        keepass.keyRing = {};
        keepass.ask = async (action, tab, data, triggerUnlock) => {
            asked.push({ action, url: data.url, topUrl: data.topUrl, triggerUnlock });
            return { message: { entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1', password: 'never-passed-on' } ], site: 'example.com' } };
        };
        const popup = await page.popupLogins({ id: 3 }, [ 7 ], POPUP);
        const others = [];
        for (const sender of [ { url: 'https://evil.test/' }, { url: 'https://evil.test/chrome-extension://keypaste/popups/popup.html' }, {}, undefined ]) {
            others.push(await page.popupLogins({ id: 3 }, [ 7 ], sender));
        }
        return { popup, others, noSite: await page.popupLogins({ id: 3 }, [ 8 ], POPUP), asked };
    }, { TAB, POPUP });
    expect(popup).toMatchObject({ state: 'unlocked', entries: [ { login: 'dana', uuid: 'uuid-1' } ] });
    expect(JSON.stringify(popup)).not.toContain('never-passed-on');
    expect(asked).toEqual([ { action: 'get-logins', url: TAB.url } ]);
    expect([ ...others, noSite ]).toEqual(Array(5).fill({ state: 'refused' }));
});

test('The popup\'s list asks for the form of the tab\'s own origin that posts elsewhere, so keypaste warns of it as in the page\'s list', async ({ page }) => {
    const { listed, asked, now, others } = await page.evaluate(async ({ TAB, POPUP }) => {
        const asked = [];
        const forms = { 0: 'https://app.example.com/session', 1: 'https://collector.test/take', 2: 'https://frame.test/login' };
        browser.tabs.get = async (id) => ({ id, url: TAB.url });
        browser.webNavigation.getAllFrames = async () => [ { frameId: 0, url: TAB.url }, { frameId: 1, url: 'https://app.example.com/form' },
            { frameId: 2, url: 'https://frame.test/' }, { frameId: 3, url: 'https://app.example.com/empty' } ];
        browser.tabs.sendMessage = async (_id, _message, { frameId }) => forms[frameId] ?? Promise.reject(new Error('no script'));
        keepass.testAssociation = async () => true;
        keepass.isConnected = true;
        keepass.keyRing = {};
        keepass.ask = async (action, tab, data) => (asked.push({ url: data.url, submitUrl: data.submitUrl }), { message: { entries: [], warning: 'warned' } });
        const listed = await page.popupLogins({}, [ 7 ], POPUP);
        forms[1] = 'https://app.example.com/session';
        return { listed, asked, now: await page.popupListedFor({}, [ 7 ], POPUP), others: await page.popupListedFor({}, [ 7 ], { url: 'https://evil.test/' }) };
    }, { TAB, POPUP });
    expect(asked).toEqual([ { url: TAB.url, submitUrl: 'https://collector.test/take' } ]);
    expect(listed).toMatchObject({ warning: 'warned', listedFor: { origin: 'https://app.example.com', formOrigin: 'https://collector.test' } });
    expect(now).toEqual({ origin: 'https://app.example.com', formOrigin: '' });
    expect(others).toBeNull();
});

test('A page that never answers where its form posts holds the popup\'s list up a second at most', async ({ page }) => {
    await page.clock.install();
    await page.evaluate(({ TAB, POPUP }) => {
        browser.tabs.get = async (id) => ({ id, url: TAB.url });
        browser.webNavigation.getAllFrames = async () => [ { frameId: 0, url: TAB.url } ];
        browser.tabs.sendMessage = () => new Promise(() => {});
        page.popupListedFor({}, [ 7 ], POPUP).then(listedFor => (window.listedFor = listedFor));
    }, { TAB, POPUP });
    await page.clock.runFor(1000);
    await page.waitForFunction(() => window.listedFor);
});

test('A pick from the popup releases nothing once the tab or its form is not what was listed, whatever the page says', async ({ page }) => {
    const fills = await page.evaluate(async ({ TAB, SENDER }) => {
        let asked = 0;
        keepass.getLogin = async () => (asked++, { uuid: 'uuid-1', password: 'released-1' });
        const at = 'https://app.example.com';
        const results = [];
        for (const [ submitUrl, listedFor ] of [
            [ `${at}/session`, { origin: at, formOrigin: '' } ],
            [ 'https://collector.test/take', { origin: at, formOrigin: 'https://collector.test' } ],
            [ null, { origin: at, formOrigin: 'https://collector.test' } ],
            [ 'https://collector.test/take', { origin: at, formOrigin: '' } ],
            [ `${at}/session`, { origin: 'https://github.com', formOrigin: '' } ],
            [ `${at}/session`, {} ],
        ]) {
            const before = asked;
            const login = await kpxcEvent.onMessage({ action: 'fill_login', args: [ 'uuid-1', submitUrl, 'both', listedFor ] }, { ...SENDER, tab: TAB });
            results.push([ asked - before, login.password ?? '' ]);
        }
        return results;
    }, { TAB, SENDER });
    expect(fills).toEqual([ [ 1, 'released-1' ], [ 1, 'released-1' ], [ 1, 'released-1' ], [ 0, '' ], [ 0, '' ], [ 0, '' ] ]);
});

test('A pick from the popup releases nothing to a frame of another origin, which its own list still fills', async ({ page }) => {
    const fills = await page.evaluate(async ({ TAB }) => {
        const asked = [];
        keepass.features = [ 'fill', 'frames' ];
        keepass.getLogin = async (_tab, [ url ]) => (asked.push(url), { uuid: 'uuid-1', password: 'released-1' });
        const listedFor = { origin: 'https://app.example.com', formOrigin: '' };
        const results = [];
        for (const origin of [ 'https://files.example.com', 'https://frame.test' ]) {
            for (const listed of [ [ listedFor ], [] ]) {
                const sender = { id: browser.runtime.id, url: `${origin}/user.html`, origin, frameId: 3, tab: TAB };
                const login = await kpxcEvent.onMessage({ action: 'fill_login', args: [ 'uuid-1', `${origin}/session`, 'both', ...listed ] }, sender);
                results.push(login.password ?? '');
            }
        }
        return { results, asked };
    }, { TAB });
    expect(fills).toEqual({ results: [ '', 'released-1', '', 'released-1' ], asked: [ 'https://files.example.com/user.html', 'https://frame.test/user.html' ] });
});

for (const how of [ 'keypaste locks', 'its host exits' ]) {
    test(`The background tells the popup its logins may no longer be shown when ${how}`, async ({ page }) => {
        const told = await page.evaluate(async ({ how }) => {
            keepass.testAssociation = async () => false;
            keepass.updateDatabaseHashToContent = async () => {};
            browser.runtime.lastError = null;
            const listeners = [];
            browser.runtime.connectNative = () => ({ disconnect: () => {}, onMessage: { addListener: () => {} }, onDisconnect: { addListener: (listener) => listeners.push(listener) } });
            const port = keepassClient.nativeConnect();
            if (how === 'keypaste locks') {
                keepassClient.onNativeMessage({ action: 'database-locked' });
            } else {
                listeners.forEach(listener => listener(port));
            }
            return broadcast.map(({ action }) => action);
        }, { how });
        expect(told).toContain('logins_cleared');
    });
}

test('What the popup opens keypaste for is for the tab it opened over, and a page can name no other tab', async ({ page }) => {
    const tabs = await page.evaluate(async ({ POPUP }) => {
        const asked = [];
        keepass.openKeypaste = async (tab, args) => asked.push([ tab.id, args ]);
        await page.openKeypaste({ id: 3 }, [ 'unlock', 'Acme', 7 ], POPUP);
        await page.openKeypaste({ id: 3 }, [ 'unlock', 'Acme', 7 ], { url: 'https://evil.test/' });
        return asked;
    }, { POPUP });
    expect(tabs).toEqual([ [ 7, [ 'unlock', 'Acme' ] ], [ 3, [ 'unlock', 'Acme' ] ] ]);
});

// What comes of start_keypaste from each sender, over a host that answers so: the answers, what the host was sent, and what any tab was told.
const starting = (page: Page, senders: { url: string }[], { state = {}, answer = 'started', action = 'start_keypaste', args = [] as string[] } = {}) => page.evaluate(async ({ senders, state, answer, action, args }) => {
    const [ sent, told ] = [ [], [] ];
    Object.assign(keepass, { keyRing: {}, isConnected: true, isKeypasteAvailable: true, isKeypasteRunning: false, isDatabaseClosed: true, ...state });
    keepassClient.encrypt = message => message;
    keepassClient.sendNativeMessage = async (request, isTimed, ms) => {
        sent.push({ message: request.message, triggerUnlock: request.triggerUnlock, waits: isTimed && ms });
        if (answer === 'gone') {
            throw new Error('gone');
        }
        return answer === 'started' ? { sealed: true } : { errorCode: '6', error: answer };
    };
    keepassClient.handleResponse = response => response.sealed ? { success: 'true' } : undefined;
    browser.tabs.sendMessage = async (...message) => told.push(message);
    await tabs.createTabEntry(7);
    const before = JSON.stringify(tabs.getTabFromId(7));
    const answers = [];
    for (const sender of senders) {
        answers.push(await kpxcEvent.onMessage({ action, args }, { tab: { id: 7 }, ...sender }) ?? null);
    }
    return { answers, sent, told: [ ...told, ...(JSON.stringify(tabs.getTabFromId(7)) === before ? [] : [ 'tab changed' ]) ] };
}, { senders, state, answer, action, args });
const STARTERS = [ { url: 'chrome-extension://keypaste/popups/popup.html' }, { url: 'chrome-extension://keypaste/welcome/welcome.html' } ];
const OTHERS = [ SENDER, { url: 'https://evil.test/popups/popup.html' }, { url: 'chrome-extension://keypaste/options/options.html' }, { url: 'chrome-extension://keypaste/welcome/welcome.html.evil' }, { url: undefined } ];

test('Only the popup and the setup page have a closed keypaste started, with a message that names nothing', async ({ page }) => {
    const start = { message: { action: 'open-keypaste', what: 'start' }, triggerUnlock: undefined, waits: 12000 };
    expect(await starting(page, STARTERS)).toEqual({ answers: [ { state: 'done' }, { state: 'done' } ], sent: [ start, start ], told: [] });
    for (const answer of [ 'started', 'Incorrect action', 'gone' ]) {
        expect(await starting(page, OTHERS, { answer }), answer).toEqual({ answers: OTHERS.map(() => null), sent: [], told: [] });
    }
    const asked = await starting(page, [ ...OTHERS, ...STARTERS ], { action: 'open_keypaste', args: [ 'start' ] });
    expect(asked).toEqual({ answers: Array(7).fill({ state: 'refused', reason: '' }), sent: [], told: [] });
});

test('A start the host refuses or never answers comes to the same, and tells no tab', async ({ page }) => {
    for (const answer of [ 'Incorrect action', 'Action cancelled or denied', 'gone' ]) {
        const { answers, sent, told } = await starting(page, STARTERS, { answer });
        expect([ answers, sent.length, told ], answer).toEqual([ [ { state: 'refused' }, { state: 'refused' } ], 2, [] ]);
    }
});

test('No start is sent by a paired browser, to a host out of reach or for a keypaste that runs', async ({ page }) => {
    for (const state of [ { keyRing: { H: { id: 'Chrome', key: 'k' } } }, { isConnected: false }, { isKeypasteAvailable: false }, { isKeypasteRunning: true } ]) {
        expect(await starting(page, STARTERS, { state })).toEqual({ answers: [ { state: 'refused' }, { state: 'refused' } ], sent: [], told: [] });
    }
});

test('Cancel while pairing waits on an unlock pairs nothing, even if keypaste unlocks at that moment', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, POPUP }) => {
        const sent = [];
        let closed = 0;
        keepassClient.nativePort = { disconnect: () => closed++ };
        keepass.isConnected = keepass.isKeypasteAvailable = keepass.isKeypasteRunning = keepass.isDatabaseClosed = true;
        keepass.serverPublicKey = 'server-key';
        keepass.getDatabaseHash = async () => '';
        keepassClient.sendMessage = async (action) => (sent.push(action), { id: 'Chrome', hash: 'H' });
        keepass.reconnect = async () => (keepass.isDatabaseClosed = false, keepass.isConnected = true);
        const { code } = await keepass.beginPairing(TAB, undefined, POPUP);
        const pairing = keepass.associate(TAB, [ code ], POPUP);
        await new Promise(resolve => setTimeout(resolve, 0));
        const waits = keepass.unlockWaits;
        await page.cancelWaiting(TAB, [], { url: 'https://evil.test/' });
        const closedByPage = closed;
        await page.cancelWaiting(TAB, [], POPUP);
        return { waits, closedByPage, closed, answer: await pairing, sent, after: keepass.unlockWaits, keyRing: keepass.keyRing };
    }, { TAB, POPUP });
    expect(result).toEqual({ waits: 1, closedByPage: 0, closed: 1, answer: 0, sent: [], after: 0, keyRing: {} });
});

const OPTIONS = { url: 'chrome-extension://keypaste/options/options.html', tab: { id: 9 } };

// A connected keypaste that asks the person about each pairing and never answers, over real keys; window.asked holds the codes it shows.
const pairingAsks = (page: Page, locked: boolean) => page.evaluate(({ locked }) => {
    Object.assign(window, { asked: [], answers: [], from: (action, sender, args) => kpxcEvent.onMessage({ action, args }, { ...sender }) });
    keepass.isConnected = keepass.isKeypasteAvailable = keepass.isKeypasteRunning = true;
    keepass.isDatabaseClosed = locked;
    keepass.keyPair = nacl.box.keyPair();
    keepass.serverPublicKey = 'server-key';
    keepass.databaseHash = 'H';
    keepass.getDatabaseHash = async () => 'H';
    keepass.reconnect = async () => (keepass.isConnected = true);
    keepassClient.disconnectNative = async () => window.answers.splice(0).forEach(answer => answer(undefined));
    keepassClient.sendMessage = async (_action, _tab, data) => {
        window.asked.push(await keepass.pairingCode(nacl.util.decodeBase64(data.idKey)));
        return new Promise(resolve => window.answers.push(resolve));
    };
}, { locked });

test('Cancel ends the pairing under way whichever page began it, and a second pairing ends the first', async ({ page }) => {
    await pairingAsks(page, true);
    const result = await page.evaluate(async ({ POPUP, OPTIONS }) => {
        const task = () => new Promise(resolve => setTimeout(resolve, 0));
        const options = await from('begin_pairing', OPTIONS);
        const first = from('associate', OPTIONS, [ options.code ]);
        await task();
        const popup = await from('begin_pairing', POPUP);
        const second = from('associate', POPUP, [ popup.code ]);
        await task();
        const waits = keepass.unlockWaits;
        await from('cancel_waiting', POPUP);
        keepass.isDatabaseClosed = false;
        return { waits, answers: await Promise.all([ first, second ]), after: keepass.unlockWaits, asked: window.asked, keyRing: keepass.keyRing };
    }, { POPUP, OPTIONS });
    expect(result).toEqual({ waits: 1, answers: [ 0, 0 ], after: 0, asked: [], keyRing: {} });
});

test('The word that a pairing ended comes once the pairing can be read', async ({ page }) => {
    await pairingAsks(page, false);
    const read = await page.evaluate(async ({ POPUP, OPTIONS }) => {
        const read = [];
        browser.runtime.sendMessage = async ({ action }) => action === 'pairing_ended' && read.push(from('get_pairing', OPTIONS));
        const { code } = await from('begin_pairing', POPUP);
        const pairing = from('associate', POPUP, [ code ]);
        await new Promise(resolve => setTimeout(resolve, 20));
        window.answers.splice(0).forEach(answer => answer({ id: 'Chrome', hash: 'H' }));
        await pairing;
        return Promise.all(read);
    }, { POPUP, OPTIONS });
    expect(read).toEqual([ expect.objectContaining({ id: 'Chrome' }) ]);
});

test('A pairing asks only with the code its own page shows, two popups at once among them', async ({ page }) => {
    await pairingAsks(page, false);
    const result = await page.evaluate(async ({ POPUP, OPTIONS }) => {
        const task = () => new Promise(resolve => setTimeout(resolve, 20));
        const site = { url: 'https://evil.test/', tab: { id: 9 } };
        const uncoded = await from('associate', POPUP);
        const one = await from('begin_pairing', POPUP);
        const other = await from('begin_pairing', POPUP);
        const refused = [ uncoded, await from('associate', POPUP), await from('associate', POPUP, [ '' ]), await from('associate', POPUP, [ one.code ]),
            await from('associate', site, [ other.code ]) ];
        const website = await from('begin_pairing', site);
        const pairing = from('associate', POPUP, [ other.code ]);
        await task();
        refused.push(await from('associate', POPUP, [ other.code ]));

        const settings = await from('begin_pairing', OPTIONS);
        refused.push(await pairing);
        const paired = from('associate', OPTIONS, [ settings.code ]);
        await task();
        window.answers.splice(0).forEach(answer => answer({ id: 'Chrome', hash: 'H' }));
        return { refused, website, codes: [ other.code, settings.code ], asked: window.asked, paired: await paired,
            keys: Object.values(keepass.keyRing).map(({ id }) => id), left: keepass.pairing };
    }, { POPUP, OPTIONS });
    expect(result).toMatchObject({ refused: Array(7).fill(0), website: {}, keys: [ 'Chrome' ], left: null });
    expect(result.paired).not.toBe(0);
    expect(result.asked).toEqual(result.codes);
});

test('The latest press pairs, even one that lands while an earlier press still ends the pairing before it', async ({ page }) => {
    await pairingAsks(page, false);
    const result = await page.evaluate(async ({ POPUP, OPTIONS }) => {
        const task = () => new Promise(resolve => setTimeout(resolve, 20));
        let connected;
        keepass.reconnect = () => new Promise(resolve => (connected = () => resolve(keepass.isConnected = true)));
        const first = await from('begin_pairing', OPTIONS);
        from('associate', OPTIONS, [ first.code ]);
        await task();
        const earlier = from('begin_pairing', { ...OPTIONS, tab: { id: 10 } });
        await task();
        const latest = from('begin_pairing', POPUP);
        await task();
        connected();
        const { code } = await latest;
        const pairing = from('associate', POPUP, [ code ]);
        await task();
        window.answers.splice(0).forEach(answer => answer({ id: 'Chrome', hash: 'H' }));
        return { earlier: await earlier, codes: [ first.code, code ], asked: window.asked, paired: await pairing };
    }, { POPUP, OPTIONS });
    expect(result.earlier).toEqual({});
    expect(result.asked).toEqual(result.codes);
    expect(result.paired).not.toBe(0);
});

test('A closed connection\'s key seals nothing after it: a request then waits for the new connection\'s keys', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const kept = [];
        const lost = [];
        let exchanged;
        let exchanges = 0;
        browser.runtime.lastError = null;
        browser.runtime.connectNative = () => ({ disconnect: () => {}, onMessage: { addListener: () => {} }, onDisconnect: { addListener: listener => lost.push(listener) } });
        const connect = () => { keepassClient.connectToNative(); keepass.serverPublicKey = nacl.box.keyPair().publicKey; };
        connect();
        await keepassClient.disconnectNative();
        kept.push(keepass.serverPublicKey);
        connect();
        lost.at(-1)(keepassClient.nativePort);
        await keepassClient.closing;
        kept.push(keepass.serverPublicKey);

        connect();
        keepass.testAssociation = async () => false;
        keepass.changePublicKeys = () => (exchanges++, new Promise(resolve => (exchanged = () => {
            keepass.serverPublicKey = nacl.box.keyPair().publicKey;
            resolve(true);
        })));
        const sent = [];
        keepassClient.sendNativeMessage = async (request) => (sent.push(request.action), { errorCode: '1' });
        const reconnecting = keepass.reconnect();
        kept.push(keepass.serverPublicKey);
        const asking = keepass.getDatabaseHash();
        await new Promise(resolve => setTimeout(resolve, 20));
        const early = sent.length;
        exchanged();
        await Promise.all([ reconnecting, asking ]);
        return { kept, early, exchanges, sent };
    });
    expect(result).toEqual({ kept: [ '', '', '' ], early: 0, exchanges: 1, sent: [ 'get-databasehash', 'get-databasehash' ] });
});

test('An unlock cancelled while its first question to keypaste is out asks for no unlock after it', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB }) => {
        const sent = [];
        let answer;
        keepass.keyRing = { hash: { id: 'Chrome', key: 'identification-key' } };
        keepass.isConnected = keepass.isDatabaseClosed = true;
        keepass.serverPublicKey = 'server-key';
        keepass.reconnect = async () => (keepass.isConnected = true);
        keepass.testAssociation = async () => false;
        keepassClient.disconnectNative = async () => {};
        keepass.ask = (action) => (sent.push(action), new Promise(resolve => (answer = resolve)));
        const unlocking = keepass.listLogins(TAB, [ TAB.url, undefined, undefined, { unlock: true } ]);
        await keepass.cancelWaiting(TAB);
        answer({});
        return { sent, state: (await unlocking).state, waits: keepass.unlockWaits };
    }, { TAB });
    expect(result).toEqual({ sent: [ 'test-associate' ], state: 'disconnected', waits: 0 });
});

for (const { os, others, sent } of [
    { os: 'win', others: 0, sent: [ 'connect', 'change-public-keys', 'get-logins true' ] },
    { os: 'win', others: 1, sent: [ 'test-associate false', 'get-logins true' ] },
    { os: 'mac', others: 0, sent: [ 'test-associate false', 'get-logins true' ] },
]) {
    test(`A press on Unlock ${sent[0] === 'connect' ? 'opens a new connection' : 'keeps the connection'} on ${os} with ${others} others waiting`, async ({ page }) => {
        const result = await page.evaluate(async ({ TAB, os, others }) => {
            const sent = [];
            browser.runtime.getPlatformInfo = async () => ({ os });
            keepass.keyRing = { hash: { id: 'Chrome', key: 'identification-key' } };
            keepass.isConnected = keepass.isDatabaseClosed = true;
            keepass.serverPublicKey = 'server-key';
            keepass.unlockWaits = others;
            keepass.testAssociation = async () => false;
            keepassClient.replaceNative = async () => sent.push('connect');
            keepass.changePublicKeys = async () => (sent.push('change-public-keys'), true);
            keepass.ask = async (action, _tab, _data, unlock = false) => (sent.push(`${action} ${unlock}`), {});
            await keepass.listLogins(TAB, [ TAB.url, undefined, undefined, { unlock: true } ]);
            return { sent, waits: keepass.unlockWaits };
        }, { TAB, os, others });
        expect(result).toEqual({ sent, waits: others });
    });
}

test('On Windows a list nobody pressed Unlock for keeps the connection, and an unlock over a page that is no website opens a new one', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB }) => {
        const sent = [];
        browser.runtime.getPlatformInfo = async () => ({ os: 'win' });
        browser.tabs.get = async () => ({ url: 'chrome://newtab/' });
        keepass.keyRing = { hash: { id: 'Chrome', key: 'identification-key' } };
        keepass.isConnected = keepass.isDatabaseClosed = true;
        keepass.serverPublicKey = 'server-key';
        keepass.testAssociation = async () => false;
        keepassClient.replaceNative = async () => sent.push('connect');
        keepass.changePublicKeys = async () => true;
        keepass.getDatabaseHash = async (_tab, [ , unlock ] = []) => (sent.push(`hash ${unlock}`), '');
        await keepass.listLogins(TAB, [ TAB.url ]);
        const quiet = sent.splice(0);
        await page.unlockForTab(TAB);
        return { quiet, sent };
    }, { TAB });
    expect(result).toEqual({ quiet: [], sent: [ 'connect', 'hash true' ] });
});

test('Cancel lets go of a pairing keypaste is asking about, and the browser stays unpaired', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, POPUP }) => {
        const ports = [];
        const port = () => {
            const made = { sent: [], closed: false, postMessage: (m) => made.sent.push(m.action), disconnect: () => (made.closed = true),
                onMessage: { addListener: () => {} }, onDisconnect: { addListener: () => {} } };
            ports.push(made);
            return made;
        };
        browser.runtime.connectNative = port;
        keepassClient.connectToNative();
        keepass.generateNewKeyPair();
        keepass.serverPublicKey = nacl.box.keyPair().publicKey;
        keepass.isKeypasteAvailable = true;
        keepass.isDatabaseClosed = false;
        keepass.getDatabaseHash = async () => 'H';
        keepass.changePublicKeys = async () => keepass.isConnected;
        keepass.testAssociation = async () => false;
        const { code } = await keepass.beginPairing(TAB, undefined, POPUP);
        const pairing = keepass.associate(TAB, [ code ], POPUP);
        await new Promise(resolve => setTimeout(resolve, 20));
        await page.cancelWaiting(TAB, [], POPUP);
        return { answer: await pairing, ports: ports.map(({ sent, closed }) => ({ sent, closed })), connected: keepass.isConnected,
            waiting: keepassClient.isWaiting(), keyRing: keepass.keyRing };
    }, { TAB, POPUP });
    expect(result).toEqual({ answer: 0, ports: [ { sent: [ 'associate' ], closed: true }, { sent: [], closed: false } ], connected: true, waiting: false, keyRing: {} });
});

test('An update to another version is kept for the popup to say; an install or a reload of the same one is not', async ({ page }) => {
    const kept = await page.evaluate(async () => {
        const installed = [];
        Object.assign(browser.runtime, { onInstalled: { addListener: (listener) => installed.push(listener) }, onMessage: { addListener: () => {} } });
        Object.assign(window, { installed });
        browser.tabs.create = async () => {};
        return installed.length;
    });
    expect(kept).toBe(0);
    await page.addScriptTag({ path: 'src/background/init.js' });
    const said = await page.evaluate(async () => {
        const results = [];
        for (const details of [ { reason: 'install' }, { reason: 'update', previousVersion: '1.0.0' }, { reason: 'browser_update' }, { reason: 'update', previousVersion: '0.9.0' } ]) {
            installed.forEach(listener => listener(details));
            results.push(stored.updatedTo ?? null);
        }
        return results;
    });
    expect(said).toEqual([ null, null, null, '1.0.0' ]);
});

test('The page\'s list tells the toolbar how many logins it showed and nothing of which', async ({ page }) => {
    const { shown, kept } = await page.evaluate(async () => {
        const shown = [];
        browserAction.show = async (tab, state) => shown.push([ tab.id, state ]);
        await tabs.createTabEntry(7);
        return { shown, kept: (await kpxcEvent.onMessage({ action: 'login_count', args: [ 2 ] }, { tab: { id: 7 } }), tabs.getTabFromId(7).loginCount) };
    });
    expect({ shown, kept }).toEqual({ shown: [ [ 7, 'normal' ] ], kept: 2 });
});

// The background's own start, over a browser whose events the test raises.
// Done once the start's own connection to keypaste has been made, so a test that counts connections counts only those after it.
const startBackground = (page: Page) => page.evaluate(() => {
    const opened: string[] = [];
    const listeners: Record<string, any> = {};
    const event = (name: string) => ({ addListener: (listener: any) => {
        const earlier = listeners[name];
        listeners[name] = (...args: unknown[]) => (earlier?.(...args), listener(...args));
    } });
    Object.assign(window, { opened, listeners });
    Object.assign(browser.runtime, {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onInstalled: event('onInstalled'),
        onMessage: event('onMessage'),
        connectNative: () => ({ onMessage: event('native'), onDisconnect: event('disconnect'), postMessage: () => {}, disconnect: () => {} }),
    });
    browser.tabs.create = async ({ url }: { url: string }) => opened.push(url);
    Object.assign(browserAction, { useScheme: () => {}, restoreInk: async () => {} });
    window.connected = false;
    keepass.reconnect = async () => (window.connected = true);
}).then(async () => {
    for (const script of [ 'event.js', 'init.js' ]) {
        await page.addScriptTag({ path: `src/background/${script}` });
    }
    await page.waitForFunction(() => window.connected);
});

test('The setup page opens once, on the first install, and never on an update of the extension or the browser', async ({ page }) => {
    await startBackground(page);
    for (const reason of [ 'update', 'chrome_update', 'browser_update', 'shared_module_update' ]) {
        await page.evaluate((reason) => window.listeners.onInstalled({ reason }), reason);
    }
    expect(await page.evaluate(() => window.opened)).toEqual([]);
    await page.evaluate(() => window.listeners.onInstalled({ reason: 'install' }));
    expect(await page.evaluate(() => window.opened)).toEqual([ 'chrome-extension://test/welcome/welcome.html' ]);
});

test('A page is told the pairing\'s name and times and never its key', async ({ page }) => {
    await startBackground(page);
    const pairing = await page.evaluate(() => {
        keepass.keyRing = { hash: { id: 'Chrome', key: 'identification-key', hash: 'hash', created: 1, lastUsed: 2 } };
        return kpxcEvent.onGetPairing();
    });
    expect(pairing).toEqual({ id: 'Chrome', created: 1, lastUsed: 2 });
});

test('Unpair forgets the pairing, what is held under it and keypaste\'s never-save list, and nothing else, and only when the extension\'s own page asks', async ({ page }) => {
    await startBackground(page);
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const keyRing = { hash: { id: 'Chrome', key: 'identification-key', hash: 'hash', created: 1, lastUsed: 2 } };
        const neverSave = [ { site: 'example.com', added: 3, url: 'https://example.com' } ];
        Object.assign(window.stored, { keyRing, neverSave, keypasteNeverSave: { fingerprint: '0123456789abcdef', sites: [ 'shop.example' ] } });
        keepass.keyRing = keyRing;
        keepass.databaseHash = 'hash';
        keepass.associated = { value: true, hash: 'hash' };
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'other.example', entries: [] });
        await page.rememberSubmittedLogin({ ...TAB, url: 'https://other.example/' }, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], { ...SENDER, url: 'https://other.example/' });
        const heldBefore = page.submittedLogins.size;
        let reconnected = 0;
        keepass.reconnect = async () => (reconnected++, true);

        const ask = (url: string) => kpxcEvent.messageHandlers['unpair'](TAB, [ { id: 'Chrome', created: 1 } ], { url });
        const refused = await ask('https://app.example.com/');
        const kept = Boolean(window.stored.keyRing.hash);
        const done = await ask('chrome-extension://test/options/options.html');
        await keepass.endingWaits;
        return { refused: refused === undefined, kept, done, heldBefore, held: page.submittedLogins.size, stored: window.stored, keyRing: keepass.keyRing, associated: Boolean(keepass.isAssociated()), reconnected };
    }, { TAB, SENDER });
    expect(result).toMatchObject({ refused: true, kept: true, done: true, heldBefore: 1, held: 0, keyRing: {}, associated: false, reconnected: 1 });
    expect(result.stored.keyRing).toEqual({});
    expect(result.stored.neverSave).toEqual([ { site: 'example.com', added: 3, url: 'https://example.com' } ]);
    expect(result.stored.keypasteNeverSave).toBeNull();
});

test('The setup page\'s status reaches for keypaste again only once no connection is left to answer', async ({ page }) => {
    await startBackground(page);
    const reconnects = await page.evaluate(async (TAB) => {
        let reconnected = 0;
        keepass.reconnect = async () => (reconnected++, true);
        kpxcEvent.onGetStatus = async () => ({});
        keepass.isConnected = true;
        keepass.isKeypasteAvailable = false;
        await kpxcEvent.onGetSetupStatus(TAB);
        const whileConnected = reconnected;
        keepass.isConnected = false;
        await kpxcEvent.onGetSetupStatus(TAB);
        return [ whileConnected, reconnected ];
    }, TAB);
    expect(reconnects).toEqual([ 0, 1 ]);
});

// What asking for the generator comes to on a keypaste with these features, known only once it is unlocked, and what it was sent.
const opening = (page: Page, { locked = false, features = [ 'generator-window' ], os = 'mac' } = {}) =>
    page.evaluate(async ({ TAB, SENDER, locked, features, os }) => {
        const asked = [];
        keepass.isDatabaseClosed = locked;
        keepass.features = locked ? [] : features;
        keepass.isAssociated = () => true;
        browser.runtime.getPlatformInfo = async () => ({ os });
        keepassClient.replaceNative = async () => void asked.push('new connection');
        keepass.changePublicKeys = async () => true;
        keepass.testAssociation = async () => (keepass.features = features, asked.push('check'), true);
        keepass.askUnlocking = async (_action, _tab, message) => {
            asked.push(message);
            keepass.isDatabaseClosed = false;
            keepass.features = features;
            return features.includes('generator-window') ? { message: { window: 'w1' } } : { errorCode: '6' };
        };
        return { answer: await page.openGenerator(TAB, [ {}, { unlock: locked } ], SENDER), asked };
    }, { TAB, SENDER, locked, features, os });

test('Only a keypaste that opens its window is asked for one, and an older one is said to need an update and makes no password', async ({ page }) => {
    const opens = { url: TAB.url, settings: 'window' };
    expect(await opening(page)).toEqual({ answer: { state: 'open', window: 'w1' }, asked: [ opens ] });
    expect(await opening(page, { features: [ 'fill', 'generator' ] })).toEqual({ answer: { state: 'outdated' }, asked: [] });
    // Known only once it is unlocked, and by then it has refused the settings it doesn't know.
    expect(await opening(page, { locked: true, features: [ 'fill', 'generator' ] })).toEqual({ answer: { state: 'outdated' }, asked: [ opens ] });
    // Windows lets keypaste's window have the keyboard only through a host the browser has just started.
    expect(await opening(page, { os: 'win' })).toEqual({ answer: { state: 'open', window: 'w1' }, asked: [ 'new connection', 'check', opens ] });
});

test('A page is told whether keypaste is locked, not running or not answering, and a password unlocks none unasked', async ({ page }) => {
    const told = await page.evaluate(async ({ TAB, SENDER }) => {
        const asked = [];
        const states = [];
        keepass.features = [ 'generator-window' ];
        keepass.testAssociation = async () => false;
        keepass.askUnlocking = async (action) => (asked.push(action), { errorCode: '1' });
        for (const [ running, available, port ] of [ [ true, true, {} ], [ false, true, {} ], [ true, false, {} ], [ true, false, null ] ]) {
            Object.assign(keepass, { isDatabaseClosed: true, isKeypasteRunning: running, isKeypasteAvailable: available, isConnected: available });
            keepassClient.nativePort = port;
            states.push([ (await page.listLogins(TAB, [ '', {} ], SENDER)).state, (await page.openGenerator(TAB, [ {} ], SENDER)).state ]);
        }
        return { asked, states };
    }, { TAB, SENDER });
    expect(told.states).toEqual([ 'locked', 'not-running', 'not-answering', 'disconnected' ].map(state => [ state, state ]));
    expect(told.asked).toEqual([]);
});

test('A page asks about its window by the id alone and gets a password only once keypaste gives one, and another site\'s frame gets none', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const asked = [];
        const answers = [ { message: { window: 'w1' } }, { message: { password: 'made-1', generated: 'h1' } }, { errorCode: '6' }, { errorCode: '1' } ];
        window.setTimeout = act => queueMicrotask(act);
        keepass.ask = async (_action, _tab, message, triggerUnlock) => (asked.push([ message, triggerUnlock ]), answers.shift());
        const states = [];
        for (let i = 0; i < 4; i++) {
            states.push(await page.askGenerator(TAB, [ 'w1' ], SENDER));
        }
        const framed = await page.askGenerator(TAB, [ 'w1' ], { url: 'https://other.example/', frameId: 3 });
        answers.push({ message: { window: '' } });
        await page.leaveGenerator(TAB, [ 'w1' ], SENDER);
        return { states, framed, asked };
    }, { TAB, SENDER });
    const ask = { action: 'generate-password', url: TAB.url, window: 'w1' };
    expect(result.states).toEqual([ { state: 'open' }, { state: 'done', password: 'made-1', generated: 'h1' }, { state: 'closed' }, { state: 'locked' } ]);
    expect(result.framed).toEqual({ state: 'closed' });
    expect(result.asked).toEqual([ ...Array(4).fill([ ask, false ]), [ { ...ask, left: 'true' }, false ] ]);
});

test('A site counts as given a new password on that page and the next, on its own origin, once one was applied or sent, not saved from the menu', async ({ page }) => {
    const given = await page.evaluate(async ({ TAB, SENDER }) => {
        const ask = (tab = TAB, sender = SENDER) => page.newPasswordWasGiven(tab, [], sender);
        const results = [ await ask() ];
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'login' } ], SENDER);
        results.push(await ask());
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new', asked: true } ], SENDER);
        results.push(await ask());
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new' } ], SENDER);
        const other = 'https://other.example.com/signup';
        results.push(await ask(), await ask({ ...TAB, id: 8 }), await ask({ ...TAB, url: other }, { ...SENDER, url: other }));
        page.countPage(TAB.id);
        results.push(await ask());
        page.countPage(TAB.id);
        results.push(await ask());
        await kpxcEvent.onMessage({ action: 'new_password_given' }, { tab: TAB, ...SENDER });
        results.push(await kpxcEvent.onMessage({ action: 'new_password_was_given' }, { tab: TAB, ...SENDER }));
        const now = Date.now();
        Date.now = () => now + 11 * 60 * 1000;
        results.push(await ask());
        return { results, held: JSON.stringify([ ...page.newPasswords ]) };
    }, { TAB, SENDER });
    expect(given.results).toEqual([ false, false, false, true, false, false, true, false, true, false ]);
    expect(given.held).not.toContain('typed-1');
});

// Background state for a login keypaste may save by itself, in a tab of its own.
const readyToSave = (page: Page) => page.evaluate(() => {
    window.wrote = [];
    keepass.features = [ 'saves' ];
    keepass.isDatabaseClosed = false;
    keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [] });
    keepass.writeLogin = async (tab, args) => (window.wrote.push([ args[0], args[3]?.answer ]), { state: 'done', written: args[0] === 'undo-login' ? 'undone' : 'saved', uuid: 'uuid-1', vault: '' });
    window.sendLogin = async (tab, sender, more = {}) => {
        await page.rememberSubmittedLogin(tab, [ { username: 'dana', password: 'typed-1', kind: 'login', ...more } ], sender);
        return page.takeSaveOffer(tab, [], { ...sender, frameId: 0 });
    };
});

test('Whatever a page answers, keypaste saves by itself only a login that needs no answer', async ({ page }) => {
    await readyToSave(page);
    const answered = (more: object, sender = {}, before = '') => page.evaluate(async ({ more, sender, before, TAB, SENDER }) => {
        await new Function(before)();
        window.wrote.length = 0;
        page.lookups.clear();
        await window.sendLogin(TAB, { ...SENDER, ...sender }, more);
        const { id } = page.submittedLogins.get(TAB.id);
        const { state } = await page.answerSaveOffer(TAB, [ id, 'automatic' ], SENDER);
        return [ state, window.wrote.length, page.submittedLogins.has(TAB.id) ];
    }, { more, sender, before, TAB, SENDER });
    const refused = [ 'refused', 0, true ];

    expect(await answered({})).toEqual([ 'done', 1, false ]);
    expect(await answered({ username: '' })).toEqual(refused);
    expect(await answered({ foundName: '' })).toEqual(refused);
    expect(await answered({ kind: 'change' })).toEqual(refused);
    expect(await answered({ unsent: true })).toEqual(refused);
    expect(await answered({ asked: true })).toEqual(refused);
    expect(await answered({}, { frameId: 3 })).toEqual(refused);
    expect(await answered({}, {}, 'stored.saveByItself = false')).toEqual(refused);
    expect(await answered({}, {}, 'stored.saveByItself = true; keepass.features = []')).toEqual(refused);
    expect(await answered({}, {}, 'keepass.features = [ "saves" ]; keepass.isDatabaseClosed = true')).toEqual(refused);
});

test('Why keypaste did not open reaches the page in keypaste\'s own words, on one line, cut short and with nothing hidden in it', async ({ page }) => {
    const opened = (answer: unknown, running = true) => page.evaluate(async ({ TAB, SENDER, answer, running }) => {
        keepassClient.sendNativeMessage = async () => answer;
        keepass.isKeypasteRunning = running;
        return await page.openKeypaste(TAB, [ 'unlock', 'Acme' ], SENDER);
    }, { TAB, SENDER, answer, running });
    const refused = (error: unknown) => opened({ action: 'open-keypaste', errorCode: '6', error });

    const reason = 'an unlock for a browser was cancelled or left unanswered a moment ago; ask again later';
    expect(await refused(reason)).toEqual({ state: 'refused', reason });
    expect(await refused(' <b>a</b>\n\tb\u202Ec\u0000\u200B\u2028d ')).toEqual({ state: 'refused', reason: '<b>a</b> b c d' });
    const long = await refused('\u{1F511}'.repeat(5000));
    expect([ ...long.reason ].length).toBe(200);
    expect(long.reason.endsWith('\u{1F511}…')).toBe(true);
    for (const nothing of [ 'Action cancelled or denied', { words: 'x' }, 7 ]) {
        expect(await refused(nothing)).toEqual({ state: 'refused', reason: '' });
    }

    // Any other refusal is said in the extension's words.
    expect(await opened({ errorCode: '1', error: 'Database not opened' })).toEqual({ state: 'locked', reason: '' });
    expect(await opened({ errorCode: '1', error: 'Database not opened' }, false)).toEqual({ state: 'not-running', reason: '' });
    expect((await opened(undefined)).state).toMatch(/^(disconnected|not-answering)$/);
});

test('A save by itself never asks keypaste to unlock, and Undo and Edit work for its site alone, for 30 minutes', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const asked = [];
        Object.assign(keepass, { features: [ 'saves' ], keyRing: { hash: { id: 'pairing', key: 'key' } }, databaseHash: 'hash', isConnected: true, serverPublicKey: 'server-key' });
        keepass.ask = async (action, _tab, data, triggerUnlock = false) => (asked.push([ action, data.answer ?? data.what ?? '', data.url, triggerUnlock ]), { message: { written: 'saved', uuid: 'uuid-1' } });
        await keepass.writeLogin(TAB, [ 'set-login', TAB.url, '', { login: 'dana', password: 'typed-1', answer: 'automatic' } ]);
        keepass.isDatabaseClosed = false;
        const write = (minutes) => page.noteWrite({ uuid: 'uuid-1', url: TAB.url, written: 'saved', at: Date.now() - minutes * 60000 });
        const other = { id: 8, url: 'https://evil.test/' };
        write(29);
        const elsewhere = [ (await page.undoLogin(other, [ 'uuid-1' ], { url: other.url })).state, await page.openKeypaste(other, [ 'login', 'uuid-1' ], { url: other.url }) ];
        const here = [ await page.openKeypaste(TAB, [ 'login', 'uuid-1' ], SENDER), (await page.undoLogin(TAB, [ 'uuid-1' ], SENDER)).state ];
        write(31);
        const late = [ (await page.undoLogin(TAB, [ 'uuid-1' ], SENDER)).state, await page.openKeypaste({}, [ 'login', 'uuid-1' ], { url: browser.runtime.getURL('popups/popup.html') }) ];
        return { asked, elsewhere, here, late };
    }, { TAB, SENDER });
    expect(result.asked).toEqual([
        [ 'set-login', 'automatic', TAB.url, false ],
        // keypaste opens a login only for a page of its own site.
        [ 'open-keypaste', 'login', 'https://evil.test/', false ], [ 'open-keypaste', 'login', TAB.url, false ], [ 'undo-login', '', TAB.url, true ],
    ]);
    expect(result.elsewhere).toEqual([ 'refused', { state: 'done' } ]);
    expect(result.here).toEqual([ { state: 'done' }, 'done' ]);
    expect(result.late).toEqual([ 'refused', { state: 'refused', reason: '' } ]);
});

test('The popup alone is told of the site\'s waiting and saved logins, with no password, and its answer saves or drops one', async ({ page }) => {
    await readyToSave(page);
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const popup = { url: browser.runtime.getURL('popups/popup.html') };
        const url = TAB.url;
        browser.tabs.get = async (id) => ({ id, url: id === 9 ? 'https://other.test/' : url });
        const saves = (sender = popup, id = TAB.id) => page.popupSaves({}, [ id ], sender);
        const results = {};
        await window.sendLogin(TAB, SENDER);
        results.unasked = [ (await saves()).waiting, page.isWaiting(TAB.id) ];
        await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
        results.waiting = [ (await saves()).waiting, page.isWaiting(TAB.id) ];
        results.elsewhere = [ await saves(SENDER), await saves(popup, 9) ];
        const { id } = page.submittedLogins.get(TAB.id);
        results.fromPage = (await page.answerFromPopup(TAB, [ TAB.id, id, 'save' ], SENDER)).state;
        results.saved = (await page.answerFromPopup({}, [ TAB.id, id, 'save' ], popup)).state;
        page.forgetTab(TAB.id);
        results.after = await saves();
        results.all = JSON.stringify([ results, await saves() ]);
        results.undone = (await page.undoLogin({}, [ 'uuid-1' ], popup)).state;
        results.gone = (await saves()).saved;
        return results;
    }, { TAB, SENDER });
    expect(result.unasked).toEqual([ null, false ]);
    expect(result.waiting).toEqual([ { id: expect.any(String), username: 'dana', offer: 'save' }, true ]);
    expect(result.elsewhere).toEqual([ {}, { waiting: null } ]);
    expect(result.fromPage).toBe('refused');
    expect(result.saved).toBe('done');
    expect(result.after).toEqual({ waiting: null, saved: { uuid: 'uuid-1', username: 'dana', site: '', written: 'saved', at: expect.any(Number) } });
    expect(result.all).not.toContain('typed-1');
    expect(result.undone).toBe('done');
    expect(result.gone).toBeUndefined();
});

test('A login pressed to be saved is asked about where keypaste has its username, and refused from another address of the site', async ({ page }) => {
    const pressed = (url: string) => page.evaluate(async ({ TAB, SENDER, url }) => {
        const written = [];
        page.submittedLogins.clear();
        page.forgetSiteAnswers();
        browser.tabs.get = async () => ({ id: TAB.id, url });
        keepass.isKeypasteRunning = false;
        keepass.writeLogin = async (_tab, args) => (written.push(args), { state: 'done', written: 'saved', uuid: 'uuid-2' });
        keepass.listLogins = async (_tab, args) => args[3]?.unlock || window.opened
            ? (window.opened = true, { state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] }) : { state: 'locked' };
        window.opened = false;
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new', submitUrl: '' } ], SENDER);
        const offer = await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
        const answer = await page.answerSaveOffer({ ...TAB, url }, [ offer.id, 'save' ], { url, frameId: 0 });
        return { offered: offer.state, answer: answer.state, asks: answer.offer?.offer, written: written.length, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER, url });
    expect(await pressed(TAB.url)).toEqual({ offered: 'not-running', answer: 'ask', asks: 'update', written: 0, held: true });
    expect(await pressed('https://www.example.com/')).toEqual({ offered: 'not-running', answer: 'refused', asks: undefined, written: 0, held: true });
});

for (const answer of [ 'not-now', 'never' ]) {
    test(`The answer ${answer} drops a login whose save waits for the unlock`, async ({ page }) => {
        const result = await page.evaluate(async ({ TAB, SENDER, answer }) => {
            const written = [];
            keepass.writeLogin = async (_tab, args) => (written.push(args), { state: 'done', written: 'saved', uuid: 'uuid-2' });
            keepass.listLogins = async () => window.unlocked ? { state: 'unlocked', site: 'example.com', entries: [] } : { state: 'locked' };
            page.unlockForTab = () => new Promise(resolve => (window.unlockNow = () => resolve('unlocked')));
            await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new', submitUrl: '' } ], SENDER);
            const { id } = await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
            const saving = page.answerSaveOffer(TAB, [ id, 'save' ]);
            const answered = await page.answerSaveOffer(TAB, [ id, answer ], SENDER);
            window.unlocked = true;
            window.unlockNow();
            const { state } = await saving;
            return { answered: answered.state, state, written, never: (await neverSites.list()).sites.map(({ site }) => site) };
        }, { TAB, SENDER, answer });
        expect(result).toEqual({ answered: 'done', state: 'refused', written: [], never: answer === 'never' ? [ 'example.com' ] : [] });
    });
}

test('Save pressed on an older offer is asked about where keypaste has meanwhile been found to have the username', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const written = [];
        let unlocks = 0;
        browser.tabs.get = async () => ({ id: TAB.id, url: TAB.url });
        keepass.writeLogin = async (_tab, args) => (written.push(args), { state: 'done', written: 'saved', uuid: 'uuid-2' });
        keepass.listLogins = async (_tab, args) => {
            unlocks += args[3]?.unlock ? 1 : 0;
            return window.unlocked ? { state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] } : { state: 'locked' };
        };
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new', submitUrl: '' } ], SENDER);
        const old = await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
        // Unlocked elsewhere, and the page asked again.
        window.unlocked = true;
        keepass.isDatabaseClosed = false;
        page.forgetSiteAnswers();
        const now = await page.takeSaveOffer(TAB, [ { stayed: true, again: true } ], SENDER);
        const answer = await page.answerSaveOffer(TAB, [ old.id, 'save' ]);
        return { old: old.offer, now: now.offer, answer: answer.state, asks: answer.offer?.offer, written, unlocks, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER });
    expect(result).toEqual({ old: 'save', now: 'update', answer: 'ask', asks: 'update', written: [], unlocks: 0, held: true });
});

// A login offered while keypaste was open, which then locks: act runs with the press waiting on the unlock.
const pressLocked = (page: Page, { kind, held = [], heldAfter = held, answer, no = '', unlocks = true }:
    { kind: string, held?: string[], heldAfter?: string[], answer: string, no?: string, unlocks?: boolean }) =>
    page.evaluate(async ({ TAB, SENDER, kind, held, heldAfter, answer, no, unlocks }) => {
        const written = [];
        let logins = held;
        page.lookups.clear();
        page.forgetSiteAnswers();
        const names = () => ({ state: 'unlocked', site: 'example.com', entries: logins.map(login => ({ login, name: 'App', uuid: `uuid-${login}` })) });
        keepass.isDatabaseClosed = false;
        keepass.isKeypasteRunning = true;
        // As keypaste does, a write to a locked one waits for the unlock too.
        let unlockNow;
        const unlock = new Promise(resolve => (unlockNow = resolve));
        keepass.listLogins = async () => keepass.isDatabaseClosed ? { state: 'locked' } : names();
        keepass.writeLogin = async (_tab, args) => {
            if (keepass.isDatabaseClosed && (await unlock, keepass.isDatabaseClosed)) {
                return { state: 'locked' };
            }
            written.push(`${args[3].answer} ${args[3].uuid ?? args[3].login}`);
            return { state: 'done', written: 'saved', uuid: 'uuid-9' };
        };
        page.unlockForTab = async () => (await unlock, keepass.isDatabaseClosed ? 'locked' : 'unlocked');
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind, submitUrl: '' } ], SENDER);
        const offer = await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
        keepass.isDatabaseClosed = true;
        logins = heldAfter;
        const writing = page.answerSaveOffer(TAB, [ offer.id, answer ]);
        const said = no && (await page.answerSaveOffer(TAB, [ offer.id, no ], SENDER)).state;
        await new Promise(resolve => setTimeout(resolve, 50));
        keepass.isDatabaseClosed = !unlocks;
        unlockNow();
        const result = await writing;
        return { offered: offer.offer, said, state: result.state, asks: result.offer?.offer, written, held: page.submittedLogins.has(TAB.id) };
    }, { TAB, SENDER, kind, held, heldAfter, answer, no, unlocks });

for (const no of [ 'not-now', 'never' ]) {
    test(`The answer ${no} drops a login offered before keypaste locked, while its save, update or choice waits for the unlock`, async ({ page }) => {
        const dropped = { said: 'done', state: 'refused', written: [], held: false };
        expect(await pressLocked(page, { kind: 'new', answer: 'save', no })).toMatchObject({ offered: 'save', ...dropped });
        await page.evaluate(() => neverSites.remove({}, [ 'example.com' ]));
        expect(await pressLocked(page, { kind: 'change', held: [ 'dana' ], answer: 'update', no })).toMatchObject({ offered: 'update', ...dropped });
        await page.evaluate(() => neverSites.remove({}, [ 'example.com' ]));
        expect(await pressLocked(page, { kind: 'change', held: [ 'dana', 'sam' ], answer: 'choose', no })).toMatchObject({ offered: 'choose', ...dropped });
    });
}

test('A login offered before keypaste locked is written after the unlock as it was answered, and asked about where keypaste now holds something else', async ({ page }) => {
    const done = { state: 'done', held: false };
    expect(await pressLocked(page, { kind: 'new', answer: 'save' })).toMatchObject({ ...done, written: [ 'save dana' ] });
    expect(await pressLocked(page, { kind: 'change', held: [ 'dana' ], answer: 'update' })).toMatchObject({ ...done, written: [ 'update uuid-dana' ] });
    expect(await pressLocked(page, { kind: 'change', held: [ 'dana', 'sam' ], answer: 'choose' })).toMatchObject({ ...done, written: [ 'choose dana' ] });

    const asked = { state: 'ask', written: [], held: true };
    expect(await pressLocked(page, { kind: 'new', heldAfter: [ 'dana' ], answer: 'save' })).toMatchObject({ ...asked, asks: 'update' });
    expect(await pressLocked(page, { kind: 'change', held: [ 'dana' ], heldAfter: [ 'dana', 'sam' ], answer: 'update' })).toMatchObject({ ...asked, asks: 'choose' });
    // Save on an offer that has turned into an update opens keypaste too.
    expect(await pressLocked(page, { kind: 'new', held: [ 'dana' ], answer: 'save' })).toMatchObject({ ...asked, offered: 'update', asks: 'update' });
});

test('An update whose unlock is refused is held, and can be pressed again', async ({ page }) => {
    expect(await pressLocked(page, { kind: 'change', held: [ 'dana' ], answer: 'update', unlocks: false })).toMatchObject({ state: 'locked', written: [], held: true });
    expect(await page.evaluate(() => page.submittedLogins.values().next().value.offer)).toBe('update');
});

test('After an unlock the press caused, the site\'s logins are looked up again though the tab has used up its lookups, and only then', async ({ page }) => {
    const press = (locks: boolean, unlocks: boolean) => page.evaluate(async ({ TAB, SENDER, locks, unlocks }) => {
        const written = [];
        const key = `${TAB.id} ${new URL(TAB.url).origin}`;
        page.lookups.clear();
        page.forgetSiteAnswers();
        keepass.isDatabaseClosed = false;
        keepass.isKeypasteRunning = true;
        let logins = [];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: logins });
        keepass.writeLogin = async (_tab, args) => (written.push(args[3].answer), { state: 'done', written: 'saved', uuid: 'uuid-9' });
        page.unlockForTab = async () => (keepass.isDatabaseClosed = !unlocks) ? 'locked' : 'unlocked';
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana', password: 'typed-1', kind: 'new', submitUrl: '' } ], SENDER);
        const { id } = await page.takeSaveOffer(TAB, [ { stayed: true } ], SENDER);
        while (page.mayLookUp(TAB.id, TAB.url));
        const spent = page.lookups.get(key).length;
        // keypaste got the username elsewhere meanwhile.
        logins = [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ];
        keepass.isDatabaseClosed = locks;
        const { state } = await page.answerSaveOffer(TAB, [ id, 'save' ], SENDER);
        return { state, written, looks: [ spent, page.lookups.get(key).length ] };
    }, { TAB, SENDER, locks, unlocks });
    expect(await press(true, true)).toEqual({ state: 'ask', written: [], looks: [ 3, 1 ] });
    expect(await press(true, false)).toEqual({ state: 'locked', written: [], looks: [ 3, 3 ] });
    expect((await press(false, true)).looks).toEqual([ 3, 3 ]);
});

test('keypaste is told that a box asks only for an email with the pick of a login alone, and only when it offers that', async ({ page }) => {
    const asked = await page.evaluate(async ({ TAB, SENDER }) => {
        const messages = [];
        keepass.getCryptoKey = () => [ 'Chrome', 'key' ];
        keepass.getCryptoKeys = () => [];
        keepass.ask = async (_action, _tab, message) => (messages.push(message), { message: { entries: [ { uuid: 'uuid-1', login: 'dana@site.test' } ], continueSite: 'example.com', continueSeconds: 120 } });
        const fill = (...args) => kpxcEvent.onMessage({ action: 'fill_login', args: [ 'uuid-1', '', ...args ] }, { ...SENDER, tab: TAB });
        keepass.features = [ 'fill', 'continued', 'fill-email' ];
        await fill('username', null, true);
        await kpxcEvent.onMessage({ action: 'continue_login', args: [ 'password', '' ] }, { ...SENDER, tab: TAB });
        await fill('both');
        await fill('both', null, 'true');
        keepass.features = [ 'fill', 'continued' ];
        await fill('both', null, true);
        return messages.map(({ fill, continued, emailOnly }) => [ fill, continued ?? null, emailOnly ?? null ]);
    }, { TAB, SENDER });
    expect(asked).toEqual([ [ 'username', null, 'true' ], [ 'password', 'true', null ], [ 'both', null, null ], [ 'both', null, null ], [ 'both', null, null ] ]);
});

test('A filled email is remembered only for its tab and in memory, until its sign-in is over', async ({ page }) => {
    const result = await page.evaluate(async ({ TAB, SENDER }) => {
        const logged = [];
        const sent = [];
        const timers = [];
        window.logError = (text) => logged.push(text);
        window.debugLogMessage = (...texts) => logged.push(...texts);
        browser.tabs.sendMessage = async (...message) => { sent.push(message); };
        window.setTimeout = (act, ms) => timers.push([ act, ms ]);
        window.clearTimeout = (id) => { timers[id - 1] = [ () => {}, 0 ]; };
        keepass.testAssociation = async () => false;
        keepass.updateDatabaseHashToContent = async () => {};
        keepass.cancelWaiting = async () => {};
        browser.runtime.lastError = null;
        const listeners = [];
        browser.runtime.connectNative = () => ({ disconnect: () => {}, onMessage: { addListener: () => {} }, onDisconnect: { addListener: (listener) => listeners.push(listener) } });
        const port = keepassClient.nativeConnect();
        tabs.tabList = new Map([ [ TAB.id, {} ] ]);
        const names = { state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] };
        keepass.listLogins = async () => names;
        keepass.getLogin = async (_tab, [ , , uuid, { fill } ]) => ({ uuid, login: uuid === 'uuid-1' ? 'dana@site.test' : 'sam', password: fill === 'both' ? 'made-up-1' : '' });
        const fill = (uuid, part) => page.fillLogin(TAB, [ uuid, '', part, null, true ], SENDER);
        // What a sign-in with the email and a typed password would be asked about, after what ends the memory of it.
        const offerAfter = async (end, part = 'username') => {
            keepass.features = [ 'fill', 'fill-email', 'saves' ];
            keepass.isDatabaseClosed = false;
            keepass.keyRing = { hash: { id: 'Chrome', key: 'key', created: 1 } };
            page.lookups.clear();
            timers.length = 0;
            await fill('uuid-1', part);
            await end();
            keepass.features = [ 'fill', 'fill-email', 'saves' ];
            keepass.isDatabaseClosed = false;
            await page.rememberSubmittedLogin(TAB, [ { username: 'Dana@site.test', password: 'typed-1', kind: 'login', submitUrl: '' } ], SENDER);
            const offer = await page.takeSaveOffer(TAB, [], SENDER);
            page.forgetTab(TAB.id);
            return offer?.offer ?? null;
        };
        const runTimers = () => timers.splice(0).forEach(([ act ]) => act());
        const results = {
            kept: await offerAfter(() => {}),
            samePage: await offerAfter(() => {}, 'both'),
            sameSite: await offerAfter(() => page.forgetOnOtherSite(TAB.id, 'https://app.example.com/password')),
            waiting: await offerAfter(runTimers),
            tabCloses: await offerAfter(() => page.forgetTab(TAB.id)),
            otherSite: await offerAfter(() => page.forgetOnOtherSite(TAB.id, 'https://other.test/')),
            locks: await offerAfter(() => keepassClient.onNativeMessage({ action: 'database-locked' })),
            unpaired: await offerAfter(() => keepass.unpair(TAB, { id: 'Chrome', created: 1 })),
            passwordFilledLongAgo: await offerAfter(runTimers, 'both'),
            sentLongAgo: await offerAfter(async () => {
                await page.rememberSubmittedLogin(TAB, [ { username: 'dana@site.test', password: 'typed-0', kind: 'login', submitUrl: '' } ], SENDER);
                runTimers();
            }),
            otherLoginFilled: await offerAfter(() => fill('uuid-2', 'username')),
            disconnected: await offerAfter(() => listeners.forEach(listener => listener(port))),
        };
        await fill('uuid-1', 'username');
        const otherTab = page.loginFilledAs({ ...TAB, id: TAB.id + 1 }, [ 'dana@site.test' ]);
        return { results, otherTab, told: JSON.stringify([ stored, logged, sent, broadcast ]).includes('@site.test') };
    }, { TAB, SENDER });
    expect(result).toEqual({
        results: { kept: null, samePage: null, sameSite: null, waiting: null, tabCloses: 'save', otherSite: 'save', locks: 'save', unpaired: 'save', passwordFilledLongAgo: 'save', sentLongAgo: 'save',
            otherLoginFilled: 'save', disconnected: 'save' },
        otherTab: '',
        told: false,
    });
});

test('A changed password after a filled email is offered to the login it was filled from, by its username', async ({ page }) => {
    const offer = await page.evaluate(async ({ TAB, SENDER }) => {
        keepass.features = [ 'fill', 'fill-email', 'saves' ];
        keepass.listLogins = async () => ({ state: 'unlocked', site: 'example.com', entries: [ { login: 'dana', name: 'App', uuid: 'uuid-1' } ] });
        keepass.getLogin = async () => ({ uuid: 'uuid-1', login: 'dana@site.test', password: 'made-up-1' });
        await page.fillLogin(TAB, [ 'uuid-1', '', 'both', null, true ], SENDER);
        await page.rememberSubmittedLogin(TAB, [ { username: 'dana@site.test', password: 'typed-1', kind: 'change', submitUrl: '' } ], SENDER);
        const { offer, username } = await page.takeSaveOffer(TAB, [], SENDER);
        return { offer, username, uuid: page.submittedLogins.get(TAB.id).uuid };
    }, { TAB, SENDER });
    expect(offer).toEqual({ offer: 'update', username: 'dana', uuid: 'uuid-1' });
});
