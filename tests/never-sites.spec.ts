import { test, expect, Page } from '@playwright/test';
import { background } from './relay-harness';

const OPTIONS = 'chrome-extension://keypaste/options/options.html';
const entry = (host: string, site = host) => ({ site, added: 1700000000000, url: `https://${host}` });

// What the extension keeps, what it asked keypaste, and what keypaste lists, once nothing is on its way.
const state = (bg: Page) => bg.evaluate(async () => {
    await new Promise(resolve => setTimeout(resolve, 60));
    await neverSites.queue;
    return { kept: (stored.neverSave ?? []).map(({ url }) => url), copy: stored.keypasteNeverSave?.sites, asked: relay.never.splice(0), listed: relay.sites };
});
// Looked for rather than awaited: Chromium's debugger can drop a promise it waits on as memory is cleared ("Promise was collected"), though the check ends.
const check = async (bg: Page) => {
    await bg.evaluate(() => { window.checked = false; keepass.testAssociation(null, [ true ]).finally(() => { window.checked = true; }); });
    await expect.poll(() => bg.evaluate(() => window.checked)).toBe(true);
};
const covers = (bg: Page, ...urls: string[]) => bg.evaluate(urls => Promise.all(urls.map(url => neverSites.has(url))), urls);
const chosen = (bg: Page, url: string) => bg.evaluate(url => neverSites.add(url), url);

test('A choice made while keypaste is locked holds at once, and goes to keypaste once it is unlocked', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { sites: [ 'shop.example' ] });
    await chosen(bg, 'https://login.example.com:8443/sign-in?next=1#top');
    expect(await covers(bg, 'https://example.com/')).toEqual([ true ]);
    expect(await state(bg)).toMatchObject({ kept: [ 'https://login.example.com' ], copy: undefined, asked: [] });
    await bg.evaluate(() => { unlockApp(); });
    await check(bg);
    expect(await state(bg)).toEqual({ kept: [], copy: [ 'example.com', 'shop.example' ], asked: [ 'https://login.example.com' ], listed: [ 'example.com', 'shop.example' ] });
    expect(await bg.evaluate(() => relay.held.length + relay.knocks)).toBe(0);
});

test('A choice made while keypaste is unlocked goes to it at once', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [] });
    await state(bg);
    await chosen(bg, 'http://site.test/');
    expect(await state(bg)).toMatchObject({ kept: [], copy: [ 'site.test' ], asked: [ 'http://site.test' ] });
});

test('keypaste\'s list is read when its name changed, not otherwise, and holds while keypaste is locked', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [ 'shop.example' ] });
    expect(await state(bg)).toMatchObject({ copy: [ 'shop.example' ], asked: [ 'read' ] });
    await check(bg);
    expect((await state(bg)).asked).toEqual([]);
    await bg.evaluate(() => { relay.sites = [ 'other.example' ]; });
    await check(bg);
    expect(await state(bg)).toMatchObject({ copy: [ 'other.example' ], asked: [ 'read' ] });
    await bg.evaluate(() => { lockApp(); });
    expect(await covers(bg, 'https://www.other.example/', 'https://shop.example/')).toEqual([ true, false ]);
});

test('A page is matched by its host as it is, not by the domain the extension would guess', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [ 'alice.fly.dev', '10.0.0.1', 'localhost' ] });
    await state(bg);
    const cases: [ string, boolean ][] = [
        [ 'https://alice.fly.dev/', true ], [ 'https://app.alice.fly.dev./', true ], [ 'http://10.0.0.1:8080/', true ], [ 'http://localhost/', true ],
        [ 'https://bob.fly.dev/', false ], [ 'https://notalice.fly.dev/', false ], [ 'https://fly.dev/', false ], [ 'http://app.localhost/', false ], [ 'http://10.0.0.10/', false ],
    ];
    expect(await covers(bg, ...cases.map(([ url ]) => url))).toEqual(cases.map(([ , covered ]) => covered));
});

test('A choice keypaste refuses is kept and asked again only once its list changed or it was locked', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { sites: [ 'shop.example' ], kept: { neverSave: [ entry('one.test'), entry('two.test') ] } });
    await bg.evaluate(() => { relay.full = true; unlockApp(); });
    await check(bg);
    const both = [ 'https://one.test', 'https://two.test' ];
    expect(await state(bg)).toMatchObject({ kept: both, copy: [ 'shop.example' ], asked: [ ...both, 'read' ] });
    await check(bg);
    await check(bg);
    expect((await state(bg)).asked).toEqual([]);
    expect(await covers(bg, 'https://one.test/')).toEqual([ true ]);

    await bg.evaluate(async () => { lockApp(); await new Promise(resolve => setTimeout(resolve, 100)); unlockApp(); });
    await check(bg);
    expect((await state(bg)).asked).toEqual(both);

    await bg.evaluate(() => { relay.full = false; relay.sites = []; });
    await check(bg);
    expect(await state(bg)).toMatchObject({ kept: [], copy: [ 'two.test', 'one.test' ], asked: both });
});

for (const [ what, set ] of [ [ 'cannot read its list', { unreadable: true } ], [ 'is older', { sites: undefined } ] ] as const) {
    test(`A keypaste that ${what} is asked nothing, and what the extension holds stands`, async ({ context }) => {
        const bg = await context.newPage();
        const copy = { fingerprint: '0123456789abcdef', sites: [ 'shop.example' ] };
        await background(bg, null, { sites: [], kept: { neverSave: [ entry('one.test') ], keypasteNeverSave: copy } });
        await bg.evaluate(set => { Object.assign(relay, { sites: set.sites, ...set }); unlockApp(); }, set);
        await check(bg);
        expect(await state(bg)).toMatchObject({ kept: [ 'https://one.test' ], copy: [ 'shop.example' ], asked: [] });
        expect(await covers(bg, 'https://one.test/', 'https://shop.example/')).toEqual([ true, true ]);
    });
}

test('A keypaste that locks before it answers leaves the choice kept', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [] });
    await state(bg);
    await bg.evaluate(() => { relay.locked = true; });
    await chosen(bg, 'https://one.test/');
    expect(await state(bg)).toMatchObject({ kept: [ 'https://one.test' ], listed: [] });
});

test('Unpair forgets the copy of keypaste\'s list, though its answer was on the way, and keeps what keypaste does not have', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [ 'shop.example' ] });
    await state(bg);
    await bg.evaluate(() => { relay.beforeNever = () => new Promise(resolve => (window.answerNever = resolve)); });
    await chosen(bg, 'https://one.test/');
    await expect.poll(() => bg.evaluate(() => Boolean(window.answerNever))).toBe(true);
    expect(await bg.evaluate(async () => {
        const unpaired = keepass.unpair(null, { id: 'Chrome', created: 1 });
        window.answerNever();
        return unpaired;
    })).toBe(true);
    expect(await state(bg)).toMatchObject({ kept: [ 'https://one.test' ], copy: undefined });
    expect(await covers(bg, 'https://one.test/', 'https://shop.example/')).toEqual([ true, false ]);
});

test('An unpair as keypaste\'s answer is being stored leaves neither the copy nor a lost choice', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [ 'shop.example' ] });
    await state(bg);
    await bg.evaluate(() => {
        const { local } = browser.storage;
        const read = local.get;
        // The first read after keypaste was asked is the one its answer is stored over.
        relay.beforeNever = () => (local.get = async defaults => {
            local.get = read;
            const found = await read(defaults);
            window.unpaired = await keepass.unpair(null, { id: 'Chrome', created: 1 });
            return found;
        });
    });
    await chosen(bg, 'https://one.test/');
    expect(await state(bg)).toMatchObject({ kept: [ 'https://one.test' ], copy: undefined });
    expect(await bg.evaluate(() => window.unpaired)).toBe(true);
});

test('A site keypaste is taking is not removed here, and the settings page is told so', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [] });
    await state(bg);
    await bg.evaluate(() => { relay.beforeNever = () => new Promise(resolve => (window.answerNever = resolve)); });
    await chosen(bg, 'https://one.test/');
    await expect.poll(() => bg.evaluate(() => Boolean(window.answerNever))).toBe(true);
    const removed = await bg.evaluate(async OPTIONS => {
        const removing = kpxcEvent.messageHandlers['remove_never_site']({}, [ 'one.test' ], { url: OPTIONS });
        window.answerNever();
        return removing;
    }, OPTIONS);
    expect(removed).toBe(false);
    expect(await state(bg)).toMatchObject({ kept: [], copy: [ 'one.test' ] });
});

test('Only the extension\'s own pages read or change what it keeps, never its scripts in a site', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { kept: { neverSave: [ entry('one.test') ], keypasteNeverSave: { fingerprint: '0123456789abcdef', sites: [ 'shop.example' ] } } });
    const asked = (url: string) => bg.evaluate(async url => {
        const from = action => kpxcEvent.messageHandlers[action]({ id: 7 }, [ 'one.test' ], { url, tab: { id: 7 } });
        return { sites: await from('get_never_sites') ?? 'nothing', removed: await from('remove_never_site') ?? 'nothing', left: stored.neverSave.length };
    }, url);
    expect(await asked('https://one.test/')).toEqual({ sites: 'nothing', removed: 'nothing', left: 1 });
    expect(await asked(OPTIONS)).toEqual({ sites: { sites: [ { site: 'one.test', added: 1700000000000 } ], inKeypaste: true }, removed: true, left: 0 });
});

test('A choice that could not be upgraded stays here and asks keypaste nothing over and over', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { locked: false, sites: [ 'shop.example' ], kept: { neverSave: [ { site: 'old.test', added: 1 }, entry('one.test') ] } });
    await bg.waitForTimeout(300);
    expect((await state(bg)).asked).toEqual([ 'https://one.test' ]);
    expect(await covers(bg, 'https://old.test/')).toEqual([ true ]);
    expect(await bg.evaluate(OPTIONS => kpxcEvent.messageHandlers['remove_never_site']({}, [ 'old.test' ], { url: OPTIONS }), OPTIONS)).toBe(true);
    expect((await state(bg)).kept).toEqual([]);
});

test('Two hosts that look like one site here are both handed over, and shown and removed as one until then', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { sites: [] });
    await bg.evaluate(() => { relay.siteFor = { 'https://alice.fly.dev': 'alice.fly.dev', 'https://bob.fly.dev': 'bob.fly.dev' }; });
    const choose = async () => {
        await chosen(bg, 'https://alice.fly.dev/');
        await chosen(bg, 'https://bob.fly.dev/');
        await chosen(bg, 'https://bob.fly.dev/again');
    };
    await choose();
    expect(await bg.evaluate(async () => (await neverSites.list()).sites.map(({ site }) => site))).toEqual([ 'fly.dev' ]);
    expect(await bg.evaluate(() => neverSites.remove({}, [ 'fly.dev' ]))).toBe(true);
    expect((await state(bg)).kept).toEqual([]);

    await choose();
    await bg.evaluate(() => { unlockApp(); });
    await check(bg);
    expect(await state(bg)).toMatchObject({ kept: [], copy: [ 'bob.fly.dev', 'alice.fly.dev' ], asked: [ 'https://alice.fly.dev', 'https://bob.fly.dev' ] });
});

test('Choices kept by an earlier version gain the address keypaste asks for, once', async ({ context }) => {
    const bg = await context.newPage();
    await background(bg, null, { kept: { neverSave: [ { site: 'www.shop.co.uk', added: 1 }, { site: 'shop.co.uk', added: 2 }, { site: 'alice.github.io', added: 3 } ] } });
    const upgraded = [ { site: 'shop.co.uk', added: 1, url: 'https://www.shop.co.uk' }, { site: 'alice.github.io', added: 3, url: 'https://alice.github.io' } ];
    for (const _time of [ 1, 2 ]) {
        expect(await bg.evaluate(async () => { await neverSites.upgrade(); return stored.neverSave; })).toEqual(upgraded);
    }
});
