'use strict';

import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEST = 'src/tests';

let page;

test.describe('Content script tests', () => {
    test.beforeAll(async ({ browser }) => {
        page = await browser.newPage();
        await page.goto(pathToFileURL(`${DEST}/tests.html`).toString());
    });

    test('Input field matching tests', async() => {
        await verifyResults('input-field-results');
    });

    test('Search field tests', async () => {
        await verifyResults('search-field-results');
    });

    test('One-time code field tests', async () => {
        await verifyResults('totp-field-results');
    });

    test('Fill shortcut tests', async () => {
        await verifyResults('fill-shortcut-results');
    });
});

const verifyResults = async(selector) => {
    const resultCount = await page.locator(`css=#${selector} >> css=.fa`).count();
    await expect.soft(resultCount).toBeGreaterThan(0);

    for (let i = 0; i < resultCount; i++) {
        const elem = await page.locator(`css=#${selector} >> css=.fa`).nth(i);
        const id = await elem.getAttribute('id');
        await expect.soft(elem, id).toHaveClass('fa fa-check');
    }
};

// What a call to tr() may name: the text itself, or each side of a choice between two.
const namedIn = (code: string) => [ ...code.matchAll(/\btr\(/g) ].flatMap(({ index }) => {
    let depth = 0;
    let end = index;
    do {
        end = code.slice(end + 1).search(/[(),]/) + end + 1;
        depth += { '(': 1, ')': -1, ',': 0 }[code[end]]!;
    } while (depth > 0 && !(depth === 1 && code[end] === ','));
    return [ ...code.slice(index, end).matchAll(/(?:\btr\(|[?:]\s*)'(\w+)'/g) ].map(([ , name ]) => name);
});

test('Every text the extension names is in its messages', async () => {
    const messages = JSON.parse(readFileSync('src/_locales/en/messages.json', 'utf8'));
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(file => /\.(js|html)$/.test(file) && !file.startsWith('tests/'));
    const named = files.flatMap(file => {
        const text = readFileSync(`src/${file}`, 'utf8');
        return file.endsWith('.js') ? namedIn(text) : [ ...text.matchAll(/data-i18n(?:-\w+)*="(?:\[\w+\])?(\w+)"/g) ].map(([ , mark ]) => mark);
    });
    expect(named.length).toBeGreaterThan(100);
    expect(named.filter(name => !messages[name])).toEqual([]);
});

test('Every text a browser\'s manifest names is in the messages, since Chromium refuses the whole extension over a missing one', async () => {
    const messages = JSON.parse(readFileSync('src/_locales/en/messages.json', 'utf8'));
    for (const browser of [ 'chromium', 'firefox' ]) {
        const named = [ ...readFileSync(`dist/manifest_${browser}.json`, 'utf8').matchAll(/__MSG_(\w+?)__/g) ].map(([ , name ]) => name);
        expect(named.length).toBeGreaterThan(0);
        expect(named.filter(name => !messages[name]), browser).toEqual([]);
    }
});
