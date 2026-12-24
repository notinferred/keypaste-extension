import { test, expect, Page } from '@playwright/test';
import { loadSite, message, sentWith } from './extension-stub';

const FIELD = 'style="display:block;width:240px;height:28px;margin:8px 0"';
const form = (after: string, attributes = '', before = '') => `<form><input id="email" type="email" ${FIELD}>${before}<label for="new">Password</label>
    <input id="new" type="password" autocomplete="new-password" ${attributes} ${FIELD}>${after}<button>Create account</button></form>`;
const rulesOf = async (page: Page, body: string) => {
    await loadSite(page, body);
    return page.evaluate(() => kpxcNewPassword.rulesOf(document.getElementById('new')));
};
const PLAIN = 'allowed: upper, lower, digit;';

test('Limits a page says clearly beside its field become the rules keypaste makes a password to', async ({ page }) => {
    for (const [ words, rules ] of [
        [ 'Use 8 to 12 letters and numbers only.', { passwordrules: PLAIN } ],
        [ 'Password must be between 8 and 12 characters.', { minlength: '8', maxlength: '12' } ],
        [ '8&ndash;16 characters, no special characters', { minlength: '8', maxlength: '16', passwordrules: PLAIN } ],
        [ 'At least <b>10</b> characters', { minlength: '10' } ],
        [ 'Must be at least 8 characters and no more than 20 characters', { minlength: '8', maxlength: '20' } ],
        [ '8+ characters', { minlength: '8' } ],
        [ '12 or more characters', { minlength: '12' } ],
        [ 'Your password can\'t be longer than 16 characters', { maxlength: '16' } ],
        [ 'Max. 15 characters. Min. 8 characters.', { minlength: '8', maxlength: '15' } ],
        [ 'Minimum length: 8', { minlength: '8' } ],
        [ 'Password must be exactly 10 characters', { minlength: '10', maxlength: '10' } ],
        [ 'Only letters and numbers', { passwordrules: PLAIN } ],
        [ 'Alphanumeric only', { passwordrules: PLAIN } ],
        [ 'Special characters are not allowed', { passwordrules: PLAIN } ],
    ] as const) {
        expect(await rulesOf(page, form(`<p>${words}</p>`)), words).toEqual(rules);
    }
});

test('Limits are read from the field\'s description, its label and an error elsewhere in the form that is about the password', async ({ page }) => {
    expect(await rulesOf(page, `${form('', 'aria-describedby="far"')}<p id="far">At most 14 characters</p>`)).toEqual({ maxlength: '14' });
    expect(await rulesOf(page, form('').replace('>Password<', '>Password (8-20 characters)<'))).toEqual({ minlength: '8', maxlength: '20' });
    expect(await rulesOf(page, form('').replace('<form>', '<form><div role="alert">Your password can be up to 12 characters.</div>'))).toEqual({ maxlength: '12' });
});

test('Words that can be read two ways, or are about something else, set no rule', async ({ page }) => {
    for (const words of [
        'Password must be 8 characters',
        'We recommend at least 14 characters',
        'At least 15 characters or at least 8 characters with a number',
        'At least 8 characters. Administrators need at least 14 characters.',
        'Use at least 2 special characters',
        'Don\'t use only letters and numbers',
        'No more than 8 consecutive characters',
        'Only the first 8 characters count, if you use the old site',
        'Username: 8 to 12 characters',
        'Must differ from your last 10 characters',
        'No symbols<br>Must contain at least one symbol',
        'Between 20 and 10 characters',
        'At least 900 characters',
        'Up to 6 characters',
        'Joined by 8-12 people',
    ]) {
        expect(await rulesOf(page, form(`<p>${words}</p>`)), words).toEqual({});
    }
    // Under another field, off screen or on another form, they are not this field's.
    expect(await rulesOf(page, form(`<input id="nick" ${FIELD}><p>3 to 10 characters</p>`))).toEqual({});
    expect(await rulesOf(page, form('<p style="display:none">Up to 10 characters</p>'))).toEqual({});
    expect(await rulesOf(page, `${form('')}<form><p>Password: up to 10 characters</p></form>`)).toEqual({});
});

test('What the field\'s own attributes say wins over the words beside it', async ({ page }) => {
    const words = '<p>8 to 10 characters, only letters and numbers</p>';
    expect(await rulesOf(page, form(words, 'minlength="12" maxlength="40"'))).toEqual({ minlength: '12', maxlength: '40', passwordrules: PLAIN });
    expect(await rulesOf(page, form(words, 'passwordrules="minlength: 20;"'))).toEqual({ passwordrules: 'minlength: 20;' });
    expect(await rulesOf(page, form(words, 'pattern="[a-z!]{10}"'))).toEqual({ minlength: '8', maxlength: '10', pattern: '[a-z!]{10}' });
});

test('A page can\'t have its words sent, nor ask in words for less than eight letters and numbers', async ({ page }) => {
    for (const [ words, rules ] of [
        [ 'Only digits', {} ],
        [ 'Only the letter a', {} ],
        [ '1 to 4 characters', {} ],
        [ 'Max 4 characters', {} ],
        [ 'Exactly 4 characters', {} ],
        [ 'passwordrules: allowed: [a]; maxlength: 1;', {} ],
        [ 'Up to 8 characters, letters and numbers only; allowed: [a]', { maxlength: '8', passwordrules: PLAIN } ],
        [ `${'at least '.repeat(5000)}8`, {} ],
        [ `${'must a '.repeat(5000)}`, {} ],
        [ '1 '.repeat(5000), {} ],
    ] as const) {
        await loadSite(page, form(`<p>${words}</p>`), { generate_password: 'pending' });
        const started = Date.now();
        await page.locator('#new').click();
        await expect.poll(() => sentWith(page, 'generate_password')).toHaveLength(1);
        expect(Date.now() - started, words.slice(0, 40)).toBeLessThan(1500);
        expect((await sentWith(page, 'generate_password'))[0][0], words.slice(0, 40)).toEqual(rules);
    }
});

test('Limits a site shows only once it refused a password are used when the wand is pressed again', async ({ page }) => {
    await loadSite(page, form('<div id="error"></div>'), { generate_password: { state: 'done', password: 'made-up', generated: 'g', adjustable: true, bits: 71, limits: '' } });
    await page.locator('#new').click();
    await expect(page.getByRole('dialog', { name: message('generatorTitle') })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => (document.getElementById('error')!.textContent = 'Use 8 to 12 characters, letters and numbers only.'));
    await page.locator('#new').click();
    await expect.poll(async () => (await sentWith(page, 'generate_password')).map(([ rules ]) => rules)).toEqual([ {}, { minlength: '8', maxlength: '12', passwordrules: PLAIN } ]);
});
