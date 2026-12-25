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

// Words on a form's other button that sends a sign-in, sign-up or password change a script handles.
const SUBMIT_WORDS = /sign.?(in|up|on)|log.?in|regist|create|join|continue|next|submit|save|change|update|reset|confirm/i;
// A form sent twice in this time, by its button and Enter, is one submission.
const SUBMISSION_REPEAT_MS = 1500;

kpxcForm.lastSubmission = { scope: null, at: 0 };
// The last password field the person filled, and the one keypaste's password was applied to, until its form is sent.
kpxcForm.lastGiven = null;
kpxcForm.applied = null;
// The password fields whose value the person gave: typed, or a generated password they chose with Use.
kpxcForm.chosenByPerson = new WeakSet();
// A mark of each field's value at the last keystroke in it, which tells a script's change since without keeping the value.
kpxcForm.valueMarks = new WeakMap();
// The fields seen as the person filled their form, each with what it was then: { identity, password }, never a value.
kpxcForm.seenFields = new WeakMap();
// Every field that was ever a password's, which is never a username whatever the page makes of it since.
kpxcForm.heldPassword = new WeakSet();
// The fields each form showed at the person's last keystroke in it, and the last password field they typed in there.
kpxcForm.shownAtInput = new WeakMap();
kpxcForm.lastPassword = new WeakMap();
// The usernames the person typed or keypaste filled, by field, and the one each form otherwise showed at the last keystroke in it,
// { field, value }: a value a script put there since is not the person's.
kpxcForm.namesGiven = new WeakMap();
kpxcForm.namesShown = new WeakMap();

const MARK_SEED = crypto.getRandomValues(new Uint32Array(1))[0];
const markOf = (value) => Array.from(value).reduce((mark, char) => Math.imul(mark ^ char.codePointAt(0), 0x01000193) >>> 0, MARK_SEED);

const scopeOf = (input) => input.form ?? document;
const isTextType = (input) => [ 'text', null, undefined ].includes(input.getLowerCaseAttribute('type'));
kpxcForm.namesOf = (input) => [ ...[ 'id', 'name', 'placeholder', 'aria-label' ].map(name => input.getAttribute(name) ?? ''),
    ...Array.from(input.labels ?? []).map(label => label.textContent.trim()) ];

// A page that reuses one input for its next question describes it anew, so what was seen no longer holds for it.
const identityOf = (input) => JSON.stringify([ kpxcForm.namesOf(input), ...[ 'autocomplete', 'inputmode', 'maxlength' ].map(name => input.getAttribute(name)) ]);

// Whether a field or an ancestor is too faint to read.
kpxcForm.isFaded = (input) => Number(getComputedStyle(input).opacity) < MIN_OPACITY
    || kpxcFields.traverseParents(input, parent => Number(getComputedStyle(parent).opacity) < MIN_OPACITY);

// Whether the person can see and fill a field now.
kpxcForm.isShown = (input) => !input.disabled && kpxcFields.isVisible(input) && !kpxcForm.isFaded(input);

kpxcForm.isScrolledAway = function(input) {
    const rect = input.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && (rect.top < 0 || rect.bottom > document.documentElement.clientHeight);
};

// The inputs of a form, or of the page outside every form.
kpxcForm.inputsOf = (scope) => Array.from(scope.querySelectorAll('input')).filter(input => scope !== document || !input.form);

/**
 * Notes, as the person fills a field, the fields its form shows and the username among them. A keystroke in a field out of view
 * comes before the browser scrolls to it, always in Firefox, so what surrounds the field is noted once it has.
 */
kpxcForm.noteFilled = function(field) {
    kpxcForm.valueMarks.set(field, markOf(field.value));
    if (field.getLowerCaseAttribute('type') === 'password') {
        kpxcForm.lastGiven = field;
        kpxcForm.lastPassword.set(scopeOf(field), field);
    }

    const names = kpxcNewPassword.namesIn(scopeOf(field));
    noteShown(field, names);
    if (kpxcForm.isScrolledAway(field)) {
        requestAnimationFrame(() => noteShown(field, names));
    }
};

// Notes the fields a form shows, and its username as names held it at the keystroke. A field noted before stays while it is only
// scrolled away or disabled, and goes once another panel covers it.
const noteShown = function(field, names) {
    const scope = scopeOf(field);
    const before = kpxcForm.shownAtInput.get(scope);
    const shown = kpxcForm.inputsOf(scope).filter(input => kpxcForm.isShown(input)
        || (before?.has(input) && !kpxcForm.isFaded(input) && (kpxcForm.isScrolledAway(input) || kpxcFields.isVisible(input))));
    kpxcForm.shownAtInput.set(scope, new Set(shown));
    for (const input of shown) {
        const identity = identityOf(input);
        const seen = kpxcForm.seenFields.get(input);
        const password = input.getLowerCaseAttribute('type') === 'password' || (seen?.identity === identity && seen.password);
        kpxcForm.seenFields.set(input, { identity: identity, password: password });
    }

    const form = kpxcNewPassword.sentFormOf(scope);
    const name = kpxcNewPassword.usernameFor(form?.currentField ?? form?.newField, { sent: true, kind: form?.kind });
    kpxcForm.namesShown.set(scope, { field: name, value: names.get(name) ?? '' });
};

// Whether a field takes a password: its type says so, or it did when seen and the page now shows it as text; one with nothing to
// tell it by may be reused for a code, so it counts only by its type.
kpxcForm.isPasswordField = function(input) {
    const seen = kpxcForm.seenFields.get(input);
    return input.getLowerCaseAttribute('type') === 'password'
        || (isTextType(input) && seen?.password === true && kpxcForm.namesOf(input).some(Boolean) && seen.identity === identityOf(input));
};

// Whether a field holds a password the person gave, as they left it.
kpxcForm.holdsGiven = (field) => Boolean(field.value) && kpxcForm.chosenByPerson.has(field) && kpxcForm.valueMarks.get(field) === markOf(field.value);

// A field emptied or given another value by a script while it shows as text starts over, perhaps as another question's, so what follows is not taken as a password.
kpxcForm.startOver = function(field) {
    const seen = kpxcForm.seenFields.get(field);
    if (seen) {
        seen.password = false;
    }
    kpxcForm.chosenByPerson.delete(field);
};

// Whether a field shown at the last keystroke in its form is still laid out in the page's width, if scrolled away, covered or disabled.
kpxcForm.wasSeen = function(input) {
    const rect = input.getBoundingClientRect();
    return Boolean(kpxcForm.shownAtInput.get(scopeOf(input))?.has(input)) && kpxcForm.seenFields.get(input)?.identity === identityOf(input)
        && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < document.documentElement.clientWidth
        && getComputedStyle(input).visibility === 'visible' && !kpxcForm.isFaded(input);
};

// Sites reformat a username as it is typed: a phone number's spaces and signs, or an address's capitals, which changes no one's name.
const isPhoneNumber = (name) => /^\+?[\d\s().-]+$/.test(name) && name.replace(/\D/g, '').length >= 7;
const plainName = (name) => isPhoneNumber(name.trim()) ? name.replace(/\D/g, '') : name.trim().toLowerCase();

// Whether a username field holds what the person typed or keypaste filled, or what the page showed at the last keystroke in the form.
kpxcForm.isNameKept = function(field) {
    const shown = kpxcForm.namesShown.get(scopeOf(field));
    const kept = kpxcForm.namesGiven.get(field) ?? (shown?.field === field ? shown.value : '');
    return plainName(field.value) === plainName(kept);
};

// What a button outside every form must say, and nothing more, to send each kind of form.
const OUTSIDE_WORDS = {
    login: /^(sign|log).?(in|on)$/i,
    new: /^(sign.?up|register|create( an?| your| my)?( new)? account)$/i,
    change: /^(change|update)( my| your| the)? password$/i,
};

// The kind of form a button says it sends, or undefined.
const kindSentBy = function(button) {
    const words = (button.textContent || button.value || '').trim().replace(/\s+/g, ' ');
    return Object.keys(OUTSIDE_WORDS).find(kind => OUTSIDE_WORDS[kind].test(words));
};

const SUBMIT_BUTTON = 'button:not([type]), button[type=submit], input[type=submit]';
// The button Enter presses in a form: its first submit button.
const buttonOfEnter = (scope) => scope === document ? null : Array.from(scope.elements).find(element => element.matches(SUBMIT_BUTTON));

// The form, or the page outside every form, that a button outside sends: the one with a password the person gave, or none when
// there are several.
kpxcForm.sentFromOutside = function() {
    const given = Array.from(document.querySelectorAll('input')).filter(input => kpxcForm.holdsGiven(input) && kpxcForm.isPasswordField(input));
    const scopes = new Set(given.map(scopeOf));
    return scopes.size === 1 ? [ ...scopes ][0] : null;
};

/**
 * Listens for the person sending a form: a trusted click on its submit control, or a trusted Enter in one of its fields. A
 * submit event alone, which a page script can raise with dispatchEvent or requestSubmit, sends keypaste nothing.
 */
kpxcForm.watchSubmits = function() {
    if (kpxcForm.watching) {
        return;
    }
    kpxcForm.watching = true;

    // Each comes before the page's own handler can show a password as text.
    for (const event of [ 'pointerdown', 'keydown', 'focusin', 'input' ]) {
        document.addEventListener(event, e => {
            const root = e.composedPath()[0]?.getRootNode?.() ?? document;
            root.querySelectorAll?.('input[type=password]').forEach(input => kpxcForm.heldPassword.add(input));
        }, true);
    }
    document.addEventListener('beforeinput', e => {
        const field = e.composedPath()[0];
        if (e.isTrusted && field instanceof HTMLInputElement && isTextType(field)
            && (field.value === '' || (kpxcForm.chosenByPerson.has(field) && !kpxcForm.holdsGiven(field)))) {
            kpxcForm.startOver(field);
        }
    }, true);
    document.addEventListener('input', e => {
        const field = e.composedPath()[0];
        if (!e.isTrusted || !(field instanceof HTMLInputElement)) {
            return;
        }

        if (field.getLowerCaseAttribute('type') === 'password') {
            kpxcForm.chosenByPerson.add(field);
        } else {
            kpxcForm.namesGiven.set(field, field.value);
            kpxcNewPassword.noteName(field);
            if (field.value === '') {
                kpxcForm.startOver(field);
            }
        }
        kpxcForm.noteFilled(field);
        if (kpxcForm.applied && scopeOf(field) === scopeOf(kpxcForm.applied)) {
            kpxcForm.holdApplied();
        }
    }, true);
    document.addEventListener('click', e => {
        const button = e.isTrusted ? e.composedPath()[0]?.closest?.('button, input[type=submit], input[type=button], [role=button]') : null;
        if (!button) {
            return;
        }

        // A form's own submit button sends it; any other button, such as one that shows the password, only when it says it sends.
        const form = button.form ?? button.closest('form');
        const sends = button.matches(SUBMIT_BUTTON);
        if (form && (sends || SUBMIT_WORDS.test(button.textContent || button.value || ''))) {
            kpxcForm.submitted(form, { button: button });
        } else if (!form && kindSentBy(button)) {
            kpxcForm.submitted(kpxcForm.sentFromOutside(), { kind: kindSentBy(button), button: button });
        }
    }, true);
    document.addEventListener('keydown', e => {
        const field = e.composedPath()[0];
        if (e.isTrusted && e.key === 'Enter' && field instanceof HTMLInputElement) {
            // Outside every form the browser sends nothing by itself, so Enter sends only the login its field belongs to.
            kpxcForm.submitted(field.form ?? document, { from: field.form ? undefined : field });
        }
    }, true);
};

// Whether Enter in a field outside every form sends a login: from one of its passwords, or from its username or its last name field when marked as one.
const sendsLogin = (from, form, name) => [ form.currentField, form.newField, form.confirmField ].includes(from)
    || ((from === name || kpxcNewPassword.isNearestName(from, form.currentField ?? form.newField)) && kpxcNewPassword.isMarkedUsername(from));

/**
 * Hands the background the login a form is sending, when its password is one the person gave: a sign-up's or a change's new
 * password with its confirmation equal, or a sign-in's password with its username. A password the page or keypaste's fill put
 * in the field sends nothing, nor does a form that can be read two ways or is not of the kind its button names.
 */
kpxcForm.submitted = function(scope, { kind, from, button } = {}) {
    if (!scope || (kpxcForm.lastSubmission.scope === scope && performance.now() - kpxcForm.lastSubmission.at < SUBMISSION_REPEAT_MS)) {
        return;
    }

    noteNameStep(scope);
    const form = kpxcNewPassword.sentFormOf(scope);
    if (!form || (kind && form.kind !== kind)) {
        return;
    }

    // The password the person typed last is part of what they send, so a reading without it is of another login.
    const last = kpxcForm.lastPassword.get(scope);
    if (last?.value && !form.fields.includes(last) && kpxcForm.inputsOf(scope).includes(last)) {
        return;
    }

    const field = form.kind === 'login' ? form.currentField : form.newField;
    if (!field || !kpxcForm.holdsGiven(field) || (form.confirmField && form.confirmField.value !== field.value)) {
        return;
    }

    const name = kpxcNewPassword.usernameFor(form.currentField ?? field, { sent: true, kind: form.kind });
    const sentBy = button ?? buttonOfEnter(scope);
    const signsIn = Boolean(sentBy) && kindSentBy(sentBy) === 'login';
    if ((name && !kpxcForm.isNameKept(name)) || !kpxcNewPassword.isOneLogin(scope, form, name, { signsIn: signsIn }) || (from && !sendsLogin(from, form, name))) {
        return;
    }

    kpxcForm.lastSubmission = { scope: scope, at: performance.now() };
    kpxcForm.applied = null;
    const username = name?.value ?? '';
    const signs = kpxcAnswer.waitFor({ field, scope, button, kind: form.kind });
    kpxcAnswer.isAwaited = window.self === window.top;
    const email = kpxcNewPassword.emailBeside(form.currentField ?? field, name, form.kind);
    // A username typed in a step before, on this page or another, is taken for this password's only when the page names it.
    const isTyped = username !== '' && kpxcForm.namesGiven.has(name) && kpxcAnswer.isDrawn(name);
    sendMessage('remember_submitted_login', [ { ...loginFrom(field, username, form.kind), ...(email ? { email } : {}), ...(signs.length > 0 ? { signs } : {}),
        ...(isTyped ? {} : { foundName: kpxcAnswer.namedAddress(), ...(form.kind === 'change' ? {} : { above: kpxcAnswer.namesAbove(field) }) }) } ]);
};

// The username a form with no password asks for first, as a sign-in in two steps does, which the background joins to the password sent next.
const noteNameStep = function(scope) {
    const name = kpxcForm.inputsOf(scope).find(input => kpxcForm.isShown(input) && kpxcForm.namesGiven.get(input) && kpxcNewPassword.isNameField(input)
        && kpxcNewPassword.isMarkedUsername(input) && kpxcForm.isNameKept(input));
    if (name && !kpxcAnswer.isNewsletter(name.form) && !kpxcForm.inputsOf(scope).some(input => kpxcForm.isPasswordField(input) && kpxcForm.isShown(input))) {
        sendMessage('remember_username', [ name.value, kpxcNewPassword.isSignUpStep(name) ]);
    }
};

const loginFrom = (field, username, kind) => ({ username: username, password: field.value, kind: kind,
    submitUrl: kpxc.getFormActionUrl({ form: field.form ?? null, username: null, password: field }) });

// The username a form shows with a password, when it is the person's.
const givenName = function(password, kind) {
    const name = kpxcNewPassword.usernameFor(password, { sent: true, kind: kind });
    return name && kpxcForm.isNameKept(name) ? name.value : '';
};

/**
 * The login in a field's form now, for the person who asks to save it: its new or only password, or the one typed last, when they typed
 * or applied it. Without one, says whether the form has a password that is not theirs.
 */
kpxcForm.givenIn = function(field) {
    const scope = scopeOf(field);
    const form = kpxcNewPassword.sentFormOf(scope);
    const passwords = kpxcForm.inputsOf(scope).filter(input => kpxcForm.isPasswordField(input) && !kpxcCodeFields.isCodeField(input));
    const password = [ form?.kind === 'login' ? form.currentField : form?.newField, kpxcForm.lastPassword.get(scope), field ]
        .find(input => passwords.includes(input) && kpxcForm.holdsGiven(input));
    return password ? { login: loginFrom(password, givenName(password, form?.kind ?? 'login'), form?.kind ?? 'login') } : { notGiven: passwords.some(input => input.value) };
};

// keypaste's password was applied, so the login is held as the person fills in the rest, in case the form's sending is not seen.
kpxcForm.noteApplied = async function() {
    const field = kpxcForm.lastGiven;
    if (field && kpxcForm.holdsGiven(field)) {
        kpxcForm.applied = field;
        kpxcAnswer.isAwaited = false;
        kpxcAnswer.waitFor({ field, scope: scopeOf(field), kind: 'new' });
        await kpxcForm.holdApplied();
    }
};

kpxcForm.holdApplied = async function() {
    const field = kpxcForm.applied;
    if (kpxcForm.holdsGiven(field)) {
        await sendMessage('remember_submitted_login', [ { ...loginFrom(field, givenName(field, 'new'), 'new'), unsent: true } ]);
    }
};
