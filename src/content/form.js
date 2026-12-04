'use strict';

/**
 * @Object kpxcForm
 * Finds a form's submit button for Auto-Submit, and notices a person sending a form with a password, which keypaste's bar may
 * offer to save.
 */
const kpxcForm = {};
kpxcForm.formButtonQuery = 'button[type=button], button[type=submit], input[type=button], input[type=submit], button:not([type]), div[role=button]';

// Get the form submit button instead if action URL is same as the page itself
kpxcForm.getFormSubmitButton = function(form) {
    if (!form || !form.action || typeof form.action !== 'string') {
        return;
    }

    const hasPasswordClassOrId = (button) => button
        && (button?.classList.value?.toLowerCase()?.includes('password')
            || button?.id?.toLowerCase()?.includes('password'));
    const action = kpxc.submitUrl || form.action;

    // Check if the site needs a special handling for retrieving the form submit button
    const exceptionButton = kpxcSites.formSubmitButtonExceptionFound(form);
    if (exceptionButton) {
        return exceptionButton;
    }

    if (action.includes(document.location.origin + document.location.pathname)) {
        for (const i of form.elements) {
            if (i.type === 'submit') {
                return i;
            }
        }
    }

    // Try to find another button. Select the last one.
    // If any formaction overriding the default action is set, ignore those buttons.
    const buttons = Array.from(form.querySelectorAll(kpxcForm.formButtonQuery)).filter(
        b => !b.getAttribute('formAction')
    );
    if (buttons.length > 0) {
        const lastButton = buttons.at(-1);
        // Accept button if it has no indication for password
        if (!hasPasswordClassOrId(lastButton)) {
            return buttons.at(-1);
        }
    }

    // Try to find similar buttons outside the form which are added via 'form' property
    for (const e of form.elements) {
        const isSubmitButton = matchesWithNodeName(e, 'BUTTON')
            && (e.type === 'button' || e.type === 'submit' || e.type === '');
        const isInputButton = matchesWithNodeName(e, 'INPUT') && (e.type === 'button' || e.type === 'submit');
        if ((isSubmitButton || isInputButton) && !hasPasswordClassOrId(e)) {
            return e;
        }
    }

    logDebug('No form submit button found.');
    return undefined;
};

// Words on a button outside a form that sends a sign-in, sign-up or password change a script handles.
const SUBMIT_WORDS = /sign.?(in|up|on)|log.?in|regist|create|join|continue|next|submit|save|change|update|reset|confirm/i;
// A form sent twice in this time, by its button and Enter, is one submission.
const SUBMISSION_REPEAT_MS = 1500;

kpxcForm.lastSubmission = { scope: null, at: 0 };
// The password fields whose value the person gave: typed, or a generated password they chose with Use.
kpxcForm.chosenByPerson = new WeakSet();

/**
 * Listens for the person sending a form: a trusted click on its submit control, or a trusted Enter in one of its fields. A
 * submit event alone, which a page script can raise with dispatchEvent or requestSubmit, sends keypaste nothing.
 */
kpxcForm.watchSubmits = function() {
    if (kpxcForm.watching) {
        return;
    }
    kpxcForm.watching = true;

    document.addEventListener('input', e => {
        const field = e.composedPath()[0];
        if (e.isTrusted && field?.getLowerCaseAttribute?.('type') === 'password') {
            kpxcForm.chosenByPerson.add(field);
        }
    }, true);
    document.addEventListener('click', e => {
        const button = e.isTrusted ? e.composedPath()[0]?.closest?.('button, input[type=submit], input[type=button], [role=button]') : null;
        if (!button) {
            return;
        }

        // A form's own submit button sends it; any other button, such as one that shows the password, only when it says it sends.
        const form = button.form ?? button.closest('form');
        const sends = button.matches('button:not([type]), button[type=submit], input[type=submit]');
        if ((form && sends) || SUBMIT_WORDS.test(button.textContent || button.value || '')) {
            kpxcForm.submitted(form ?? document);
        }
    }, true);
    document.addEventListener('keydown', e => {
        const field = e.composedPath()[0];
        if (e.isTrusted && e.key === 'Enter' && field instanceof HTMLInputElement) {
            kpxcForm.submitted(field.form ?? document);
        }
    }, true);
};

/**
 * Hands the background the login a form is sending, when its password is one the person gave: a sign-up's or a change's new
 * password with its confirmation equal, or a sign-in's password with its username. A password the page or keypaste's fill put
 * in the field sends nothing.
 */
kpxcForm.submitted = function(scope) {
    if (!scope || (kpxcForm.lastSubmission.scope === scope && performance.now() - kpxcForm.lastSubmission.at < SUBMISSION_REPEAT_MS)) {
        return;
    }

    const first = (scope === document ? Array.from(document.querySelectorAll('input[type=password]')).find(input => !input.form) : scope.querySelector?.('input[type=password]'));
    if (!first) {
        return;
    }

    const form = kpxcNewPassword.formOf(first);
    const field = form.kind === 'login' ? form.currentField : form.newField;
    if (!field?.value || !kpxcForm.chosenByPerson.has(field) || (form.confirmField && form.confirmField.value !== field.value)) {
        return;
    }

    kpxcForm.lastSubmission = { scope: scope, at: performance.now() };
    const username = kpxcNewPassword.usernameFor(form.currentField ?? field)?.value ?? '';
    const submitUrl = kpxc.getFormActionUrl({ form: field.form ?? null, username: null, password: field });
    sendMessage('remember_submitted_login', [ { username: username, password: field.value, kind: form.kind, submitUrl: submitUrl } ]);
};
