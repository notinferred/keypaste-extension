'use strict';

// Words that make a field a one-time code's, read from its names, labels and hints split into words, so mfaCode, mfa_code and
// "MFA code" read alike.
const CODE_WORDS = /one.?time|\botp\b|\b(otp|sms).?code\b|\botc\b|2fa|\btfa\b|two.?factor|2.?step|totp|\bmfa\b|verification.?(code|pin)|verify.?code|auth(entication|enticator)?.?code|passcode|log.?in.?code|sign.?in.?code|security.?key.?code|\bidv.?pin\b|\b2fpin\b/i;
// Words that say only "code", as Microsoft's (otc, "Code") and Nextcloud's (challenge) sign-ins do: a code field's only when the
// field is also shaped as one, numeric or limited to a code's length.
const BARE_CODE_WORDS = /\b(code|challenge|token|pin)\b/i;
// A card's code as often as a one-time one, which is longer than a card's three or four digits.
const SECURITY_CODE_WORDS = /\bsecurity.?code/i;
const LONGER_THAN_A_CARDS = /\b([5-8]|five|six|seven|eight).?digit/i;
// Words that make a field some other code's. A user's code is one, but a site's form may name each field after the user it signs in.
const OTHER_CODE_WORDS = /\b(bank|bar|coupon|post(al)?|username|zip|promo(tional)?|discount|gift|voucher|invite|invitation|referral|country|area|currency|language|captcha|comment|author|error|cc|cid|debit|atm|swift|bic|iban|routing|sort|branch|dial)\b|(en|de)cod(e|ed|er|ing)\b|\bcard(?!.?reader)|\b(3|three).?digit|\b(cvv|cvc|cvn|csc)|\buser\b(?!\W?(one.?time|t?otp\b|2fa|tfa|mfa|two.?factor))/i;
const CODE_FIELD_TYPES = [ 'text', 'tel', 'number', null, undefined ];
// The lengths a field may be limited to and hold a code: Steam's five characters up to ten.
const CODE_LENGTH = { min: 5, max: 10 };
// The longest limit on a text field whose words ask for a one-time code and say "code": some sites leave room to spare, as Amazon's twenty.
const LONGEST_CODE_LIMIT = 20;
// How many one-character boxes a site splits a code into.
const SPLIT_CODE_BOXES = { min: 4, max: 8 };

/**
 * @Object kpxcCodeFields
 * Finds one-time code fields wherever a site puts them: autocomplete="one-time-code", a field named or labelled as a code, and
 * one box per digit taken together as one field. A code is filled only into a field found here.
 */
const kpxcCodeFields = {};

// Words as they read: camelCase and snake_case split, so each part is a word of its own.
const asWords = (texts) => texts.filter(Boolean).map(text => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' '));

// What the page's code calls a field, and what the page tells the person it is.
kpxcCodeFields.namesOf = (input) => asWords([ input.name, input.id ]);
kpxcCodeFields.labelsOf = function(input) {
    const root = input.getRootNode();
    const labelledBy = (input.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => id && root.getElementById?.(id)?.textContent);
    return asWords([ ...[ 'placeholder', 'aria-label', 'title' ].map(name => input.getAttribute(name)), ...labelledBy, ...Array.from(input.labels ?? []).map(label => label.textContent) ]);
};

kpxcCodeFields.describedAs = (input) => [ ...kpxcCodeFields.namesOf(input), ...kpxcCodeFields.labelsOf(input) ].join(' ');

const isBox = (input) => CODE_FIELD_TYPES.includes(input.getLowerCaseAttribute('type')) && input.maxLength === 1 && !input.disabled;

// Whether a field is shaped as a code: numeric, or limited to a code's length.
const isCodeShaped = function(input) {
    const numeric = [ 'tel', 'number' ].includes(input.getLowerCaseAttribute('type')) || input.getLowerCaseAttribute('inputmode') === 'numeric';
    return numeric || (input.maxLength >= CODE_LENGTH.min && input.maxLength <= CODE_LENGTH.max);
};

/**
 * A code field of its own: marked one-time-code; or a text field whose words ask for a code, or say only "code" while it is shaped
 * as one; or a password field whose words ask for a code, as some sites mask theirs, which is then never taken for a password.
 */
const isSingleCodeField = function(input) {
    const autocomplete = (input.getLowerCaseAttribute('autocomplete') ?? '').split(/\s+/);
    if (autocomplete.includes('one-time-code')) {
        return true;
    }

    const words = kpxcCodeFields.describedAs(input);
    const type = input.getLowerCaseAttribute('type');
    const longest = type !== 'password' && CODE_WORDS.test(words) && /\bcode\b/i.test(words) ? LONGEST_CODE_LIMIT : CODE_LENGTH.max;
    const limited = input.maxLength > 0;
    if ((limited && (input.maxLength < CODE_LENGTH.min || input.maxLength > longest)) || input.readOnly || autocomplete.some(token => token.startsWith('cc-')) || OTHER_CODE_WORDS.test(words)) {
        return false;
    }

    if (type === 'password') {
        return ![ 'current-password', 'new-password' ].some(token => autocomplete.includes(token)) && CODE_WORDS.test(words);
    }

    const isCards = SECURITY_CODE_WORDS.test(words) && !limited && !LONGER_THAN_A_CARDS.test(words);
    return CODE_FIELD_TYPES.includes(type) && (CODE_WORDS.test(words) || (BARE_CODE_WORDS.test(words) && isCodeShaped(input) && !isCards));
};

// The boxes a code is split into that hold input, in the page's order: siblings, or each the only field of sibling wrappers.
kpxcCodeFields.boxesOf = function(input) {
    if (!isBox(input)) {
        return [];
    }

    for (let container = input.parentElement, depth = 0; container && depth < 3; container = container.parentElement, depth++) {
        const inputs = Array.from(container.querySelectorAll('input')).filter(other => other.getLowerCaseAttribute('type') !== 'hidden');
        if (inputs.length > SPLIT_CODE_BOXES.max) {
            return [];
        }

        if (inputs.length >= SPLIT_CODE_BOXES.min && inputs.every(isBox)) {
            return inputs;
        }
    }

    return [];
};

// The code field input belongs to, as the fields a code fills in order; empty when it is not a code field.
kpxcCodeFields.groupOf = function(input) {
    if (!(input instanceof HTMLInputElement)) {
        return [];
    }

    const boxes = kpxcCodeFields.boxesOf(input);
    if (boxes.length > 0) {
        return boxes;
    }

    return isSingleCodeField(input) ? [ input ] : [];
};

// The fields a code goes in from where the person asked: a code's own, or the one field they chose Fill one-time code for in the menu.
kpxcCodeFields.fieldsFor = function(input, { chosen = false } = {}) {
    const group = kpxcCodeFields.groupOf(input);
    return group.length === 0 && chosen && input instanceof HTMLInputElement && !input.readOnly && kpxcForm.isShown(input) ? [ input ] : group;
};

kpxcCodeFields.isCodeField = function(input) {
    return kpxcCodeFields.groupOf(input).length > 0;
};

// The page's visible code fields, each as its fields in order; the key icon sits on a split code's last box.
kpxcCodeFields.find = function(root = document) {
    const groups = [];
    for (const input of root.querySelectorAll('input')) {
        if (groups.some(group => group.includes(input)) || !kpxcFields.isVisible(input)) {
            continue;
        }

        const group = kpxcCodeFields.groupOf(input);
        if (group.length > 0) {
            groups.push(group);
        }
    }
    return groups;
};

/**
 * Fills a code into the fields it was found in, one character per box for a split code, after checking again that they are a
 * code field; a code that does not fit the boxes fills nothing.
 */
kpxcCodeFields.fill = async function(fields, code, { chosen = false } = {}) {
    const group = kpxcCodeFields.fieldsFor(fields[0], { chosen });
    if (group.length === 0 || group.length !== fields.length || group.some((field, i) => field !== fields[i]) || !/^[0-9A-Za-z]{4,10}$/.test(code)) {
        return false;
    }

    if (group.length === 1) {
        await kpxcFill.setValueWithChange(group[0], code);
        return true;
    }

    if (code.length !== group.length) {
        return false;
    }

    for (const [ i, box ] of group.entries()) {
        await kpxcFill.setValueWithChange(box, code[i]);
    }
    return true;
};
