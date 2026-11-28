'use strict';

// Words in a form's name, address, classes or submit button that make a lone password field a sign-up's.
const SIGN_UP_WORDS = /sign.?up|regist|create.?(an.?|your.?)?account|new.?account|join|enrol/i;

/**
 * @Object kpxcNewPassword
 * Finds the fields that take a new password: autocomplete="new-password", the second of a password and its confirmation, a
 * sign-up form's password, and a change-password form's new password, and tells a sign-up, a password change and a sign-in apart.
 */
const kpxcNewPassword = {};

// The visible password fields of a field's form, or of the page outside any form, in the page's order; a masked one-time code
// field is not one, so a code is never offered as a password to save.
kpxcNewPassword.passwordFields = function(field) {
    const scope = field?.form ?? document;
    return Array.from(scope.querySelectorAll('input[type=password]'))
        .filter(input => !input.disabled && (scope !== document || !input.form) && kpxcFields.isVisible(input) && !kpxcCodeFields.isCodeField(input));
};

const autocompleteOf = (input) => input.getLowerCaseAttribute('autocomplete') ?? '';

const isSignUpForm = function(form) {
    if (!form) {
        return false;
    }

    const button = kpxcForm.getFormSubmitButton(form);
    const words = [ form.id, form.name, form.className, form.getAttribute('action'), button?.textContent, button?.value ]
        .filter(word => typeof word === 'string').join(' ');
    return SIGN_UP_WORDS.test(words);
};

/**
 * What the password fields around a field are for: kind is new for a sign-up, change for a password change and login for a
 * sign-in; newField takes the new password, confirmField repeats it and currentField holds the old one.
 */
kpxcNewPassword.formOf = function(field) {
    const fields = kpxcNewPassword.passwordFields(field);
    if (fields.length === 0) {
        return { kind: 'login', fields: [] };
    }

    const current = fields.find(input => autocompleteOf(input) === 'current-password');
    const marked = fields.filter(input => autocompleteOf(input) === 'new-password');
    const fresh = fields.filter(input => input !== current);

    if ((current && marked.length > 0) || fields.length >= 3 || (current && fields.length === 2)) {
        const currentField = current ?? fields[0];
        const rest = fields.filter(input => input !== currentField);
        return { kind: 'change', fields, currentField, newField: marked[0] ?? rest[0], confirmField: marked[1] ?? rest.find(input => input !== (marked[0] ?? rest[0])) };
    }

    if (marked.length > 0 || fields.length === 2 || (fields.length === 1 && !current && isSignUpForm(fields[0].form))) {
        return { kind: 'new', fields, newField: marked[0] ?? fresh[0], confirmField: marked[1] ?? fresh.find(input => input !== (marked[0] ?? fresh[0])) };
    }

    return { kind: 'login', fields, currentField: fields[0] };
};

// Whether a field takes a new password, which keypaste's key icon offers to generate.
kpxcNewPassword.isNewPasswordField = function(field) {
    if (field?.getLowerCaseAttribute('type') !== 'password') {
        return false;
    }

    const form = kpxcNewPassword.formOf(field);
    return form.kind !== 'login' && (field === form.newField || field === form.confirmField);
};

// The username a form sends with its password: the last visible text, email or tel field before the password that is not a code.
kpxcNewPassword.usernameFor = function(passwordField) {
    const scope = passwordField?.form ?? document;
    const candidates = Array.from(scope.querySelectorAll('input'))
        .filter(input => [ 'text', 'email', 'tel', 'username', null, undefined ].includes(input.getLowerCaseAttribute('type'))
            && !input.disabled
            && input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING
            && !kpxcCodeFields.isCodeField(input)
            && kpxcFields.isVisible(input));
    return candidates.at(-1);
};

// The rules a page states for a new password, which keypaste generates to: passwordrules, minlength, maxlength and pattern.
kpxcNewPassword.rulesOf = function(field) {
    const rules = {};
    for (const name of [ 'passwordrules', 'minlength', 'maxlength', 'pattern' ]) {
        const value = field?.getAttribute(name);
        if (value) {
            rules[name] = value;
        }
    }
    return rules;
};
