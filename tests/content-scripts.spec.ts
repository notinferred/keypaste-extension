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

test('Every text the extension names is in its messages', async () => {
    const messages = JSON.parse(readFileSync('src/_locales/en/messages.json', 'utf8'));
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(file => /\.(js|html)$/.test(file));
    const named = files.flatMap(file => [ ...readFileSync(`src/${file}`, 'utf8').matchAll(/\btr\('(\w+)'|data-i18n(?:-\w+)*="(\w+)"/g) ].map(([ , call, mark ]) => call ?? mark));
    expect(named.length).toBeGreaterThan(100);
    expect(named.filter(name => !messages[name])).toEqual([]);
});
