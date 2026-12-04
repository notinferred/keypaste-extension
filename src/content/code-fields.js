'use strict';

// Names, labels and hints that make a text field a one-time code's.
const CODE_WORDS = /one.?time|\botp\b|2fa|two.?factor|totp|\bmfa\b|verification.?code|verify.?code|auth(entication|enticator)?.?code|passcode|log.?in.?code|sign.?in.?code|security.?key.?code/i;
const CODE_FIELD_TYPES = [ 'text', 'tel', 'number', null, undefined ];
// How many one-character boxes a site splits a code into.
const SPLIT_CODE_BOXES = { min: 4, max: 8 };

/**
 * @Object kpxcCodeFields
 * Finds one-time code fields wherever a site puts them: autocomplete="one-time-code", a field named or labelled as a code, and
 * one box per digit taken together as one field. A code is filled only into a field found here.
 */
const kpxcCodeFields = {};

const describedAs = function(input) {
    const labels = Array.from(input.labels ?? []).map(label => label.textContent);
    return [ input.name, input.id, input.getAttribute('placeholder'), input.getAttribute('aria-label'), input.getAttribute('title'), ...labels ]
        .filter(Boolean).join(' ');
};

const isBox = (input) => CODE_FIELD_TYPES.includes(input.getLowerCaseAttribute('type')) && input.maxLength === 1 && !input.disabled;

// A code field of its own: marked one-time-code, or a text field named or labelled as a code.
const isSingleCodeField = function(input) {
    if (input.getLowerCaseAttribute('autocomplete') === 'one-time-code') {
        return true;
    }

    return CODE_FIELD_TYPES.includes(input.getLowerCaseAttribute('type')) && input.maxLength !== 1 && CODE_WORDS.test(describedAs(input));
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
kpxcCodeFields.fill = async function(fields, code) {
    const group = kpxcCodeFields.groupOf(fields[0]);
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
