'use strict';

/**
 * @Object kpxcFill
 * The class for filling credentials.
 */
const kpxcFill = {};

// What a field's form shows, and so what a pick there asks keypaste to release: only the fields the person can see and type in,
// since a fill skips a read-only one, as a page that reveals its password field after the username's keeps it until then.
kpxcFill.partFor = function(combination) {
    const shown = (input) => Boolean(input) && kpxcForm.isShown(input) && !input.readOnly;
    if (combination?.password && !kpxcNewPassword.takesLogin(combination.password, combination)) {
        return FillPart.USERNAME;
    }

    return fillFor(shown(combination?.username), shown(combination?.password));
};

// How long a page has to take, clear or change what was filled before keypaste looks at its fields.
const TAKING_MS = 500;

// The one login the person picked, asked of keypaste for the tab's address and filled into the field's form; nothing is kept. Gives what
// it put in which fields, or as refused the state a list shows when keypaste released nothing.
kpxcFill.fillPicked = async function(combination, uuid, { listedFor } = {}) {
    if (!combination || !uuid) {
        return { refused: 'cannot-fill' };
    }

    const part = kpxcFill.partFor(combination);
    if (part === FillPart.USERNAME && !combination.username) {
        return { refused: 'cannot-fill' };
    }

    kpxc.submitUrl = kpxc.getFormActionUrl(combination);
    const login = await kpxc.answerInTime(sendMessage('fill_login', [ uuid, kpxc.submitUrl, part, ...(listedFor ? [ listedFor ] : []) ]));
    if (login?.uuid !== uuid) {
        return { refused: login?.state ?? (login?.locked ? 'locked' : 'not-filled') };
    }

    await sendMessage('page_set_login_id', uuid);
    const given = await kpxcFill.fillLogin(combination, login);
    // The field may have stopped taking what was asked, or the login may have nothing for it.
    return given.length === 0 && combination.asked ? { refused: 'cannot-fill' } : { given };
};

// The field that stands where one was filled: itself, or, where the page drew its form again, the one drawn in its place.
kpxcFill.standInFor = function(field) {
    return field.isConnected ? field : Array.from(document.querySelectorAll('input')).find(input => areNamedNodeMapsEqual(field.attributes, input.attributes));
};

// Whether a field holds what was filled, or need not: one that is gone, hidden or closed took it and the page moved on. A site may
// write a username its own way, and a phone number without its country's.
const holdsFilled = function({ field, value, part }) {
    const now = kpxcFill.standInFor(field);
    if (!now || now.disabled || now.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false || now.value === value) {
        return true;
    }

    if (part === FillPart.TOTP) {
        return now.value.replace(/[\s-]/g, '') === value;
    }

    const [ shown, filled ] = [ now.value, value ].map(plainName);
    return part === FillPart.USERNAME && shown !== '' && (shown === filled || isPhoneNumber(now.value) && isPhoneNumber(value) && filled.endsWith(shown));
};

/**
 * Which of what was filled the page did not take, once it has had a moment. The person's next act ends the wait, since what they type or
 * send changes the fields: one that types says no more, as they are filling the field themselves.
 */
kpxcFill.notTaken = async function(given) {
    let typed = false;
    const waited = new Promise(resolve => setTimeout(resolve, TAKING_MS));
    const looking = new AbortController();
    const acted = new Promise(resolve => {
        for (const event of [ 'keydown', 'pointerdown' ]) {
            window.addEventListener(event, e => {
                if (e.isTrusted) {
                    typed = event === 'keydown' && e.key !== 'Enter' && e.key !== 'Tab';
                    resolve();
                }
            }, { capture: true, signal: looking.signal });
        }
    });
    await Promise.race([ waited, acted ]);
    looking.abort();
    const missing = given.filter(filled => !holdsFilled(filled));
    // Said once the act is over, whose click would close the list again.
    await waited;
    return typed ? [] : missing;
};

/**
 * Fills the next part of the tab's last fill into the field the person clicked, with no list and no pick, when keypaste continues
 * it here: the password into a password field, or the current one-time code into a code field.
 * @param {HTMLElement} field   The field the person clicked, or the fill shortcut chose
 * @param {Object} offer        What the field offers, and whether the person chose that in the menu
 * @returns {boolean}           Whether it filled; otherwise the list opens as usual
 */
kpxcFill.fillContinued = async function(field, { iconType, chosen }) {
    if (!kpxc.features.includes(Feature.CONTINUED)) {
        return false;
    }

    if (iconType === kpxcIcons.iconTypes.ONE_TIME_CODE) {
        const codeFields = kpxcCodeFields.fieldsFor(field, { chosen });
        const submitUrl = kpxc.getFormActionUrl({ form: kpxc.getForm(field), username: field, password: null });
        const answer = await sendMessage('continue_login', [ FillPart.TOTP, submitUrl ]);
        return answer?.state === 'done' && await kpxcCodeFields.fill(codeFields, answer.totp, { chosen });
    }

    const combination = await kpxcFields.getCombination(field);
    if (!combination?.password || combination.password !== field || !kpxcNewPassword.takesLogin(field)) {
        return false;
    }

    const login = await sendMessage('continue_login', [ FillPart.PASSWORD, kpxc.getFormActionUrl(combination) ]);
    if (!login?.uuid) {
        return false;
    }

    kpxcUserAutocomplete.closeList();
    const given = await kpxcFill.fillLogin(combination, login);
    kpxcUserAutocomplete.tellNotTaken(field, given, { uuid: login.uuid });
    return true;
};

// The form the toolbar popup's Fill fills, and where it posts now.
kpxcFill.popupForm = function() {
    const combination = kpxcFields.getCombinationFromAllInputs();
    return { combination, submitUrl: kpxc.getFormActionUrl(combination) };
};

// Picked in the toolbar popup, whose list was made for listedFor; without it, the background refuses.
kpxcFill.fillFromPopup = async function(uuid, listedFor = {}) {
    if (kpxc.combinations.length === 0) {
        logDebug('Error: No login fields on this page.');
        return;
    }

    kpxcUserAutocomplete.closeList();
    const { combination } = kpxcFill.popupForm();
    const { refused, given } = await kpxcFill.fillPicked(combination, uuid, { listedFor });
    if (refused) {
        kpxcUI.createNotification('warning', STATE_ROWS[refused]?.text ?? tr('loginListKeypasteLocked'));
        return;
    }

    await kpxcUserAutocomplete.tellNotTaken(combination.password ?? combination.username, given, { uuid });
};

/**
 * Fills one released login into a form
 * @param {Object} combination  The form's username and password fields
 * @param {Object} login        The login keypaste released: login, password, name and uuid
 * @returns {Array}             What was put where, each { field, value, part }
 */
kpxcFill.fillLogin = async function(combination, login) {
    const usernameValue = login.login;
    const given = [];

    // Additional checks
    checkIdenticalPasswordFields(combination);
    checkReadOnlyUsernameField(combination);

    // The page may have changed its form since the pick, and may again as the fill focuses the field.
    const takesPassword = () => kpxcForm.isShown(combination.password) && kpxcNewPassword.takesLogin(combination.password, combination);
    if (combination.password && login.password && matchesWithNodeName(combination.password, 'INPUT') && takesPassword()) {
        // Show a notification if password length exceeds the length defined in input
        if (combination.password.maxLength
            && combination.password.maxLength > 0
            && login.password.length > combination.password.maxLength) {
            kpxcUI.createNotification('warning', tr('errorMessagePaswordLengthExceeded'));
        }

        await kpxcFill.setValueWithChange(combination.password, login.password, takesPassword);
        await kpxc.setPasswordFilled(combination.password.value === login.password);
        given.push({ field: combination.password, value: login.password, part: FillPart.PASSWORD });
    }

    if (combination.username && usernameValue && combination.username !== combination.password && !combination.username.readOnly) {
        if (combination.username.value !== usernameValue) {
            await kpxcFill.setValueWithChange(combination.username, usernameValue);
        }
        given.push({ field: combination.username, value: usernameValue, part: FillPart.USERNAME });
    }

    if (given.every(holdsFilled)) {
        await kpxcFill.performAutoSubmit(combination, false);
    }
    return given;
};

// Performs Auto-Submit. If filling single credentials is enabled, a 5 second timeout will be needed for fill
kpxcFill.performAutoSubmit = async function(combination, skipAutoSubmit) {
    if (!kpxc.settings.autoSubmit) {
        return;
    }

    const isAutoSubmitPerformed = await sendMessage('page_get_autosubmit_performed');
    if (isAutoSubmitPerformed && kpxc.settings.autoFillSingleEntry) {
        return;
    }

    if (!skipAutoSubmit) {
        await sendMessage('page_set_autosubmit_performed');

        const submitButton = kpxcForm.getFormSubmitButton(combination.form);
        if (submitButton !== undefined) {
            submitButton.click();
        } else if (combination.form) {
            combination.form.submit();
        }
    } else {
        (combination.username || combination.password).focus();
    }
};

// Sets a new value to input field and triggers necessary events, unless the page answers the focus so that the field no longer takes it
kpxcFill.setValueWithChange = async function(field, value, stillTakes = () => true) {
    if (!field || field?.readOnly) {
        return;
    }

    // Check for overlays before fill
    kpxcFields.discoverOverlays();
    const rect = field.getBoundingClientRect();
    if (kpxcFields.isOverlayOnTop(rect)) {
        return;
    }

    const dispatchLegacyEvent = function(elem, eventName) {
        const legacyEvent = elem.ownerDocument.createEvent('Event');
        legacyEvent.initEvent(eventName, true, false);
        elem.dispatchEvent(legacyEvent);
    };

    field.focus();

    // Use a delay to allow focus events to trigger and to give some
    // breathing room to frameworks that rely on promises to update their
    // state, like React. Not doing so can break OTP input, see issue #2215.
    await Promise.resolve();

    field.dispatchEvent(new FocusEvent('focus', { bubbles: false, cancelable: false }));
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true, cancelable: false }));
    if (!stillTakes()) {
        return;
    }

    // https://w3c.github.io/uievents/#keypress-event-order
    field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: false, key: value }));
    field.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: false, inputType: 'insertText', data: value }));
    field.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, cancelable: false, key: value }));
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true, cancelable: false }));
    field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: false, key: value }));
    field.dispatchEvent(new Event('change', { bubbles: true, cancelable: false }));

    // Some pages will not accept the value change without dispatching events directly to the document
    dispatchLegacyEvent(field, 'input');
    dispatchLegacyEvent(field, 'change');

    // A value keypaste filled is not one the person gave, so sending it offers no save (form.js).
    kpxcForm.chosenByPerson.delete(field);
    kpxcForm.namesGiven.set(field, value);
};


// Update the password field if form has been updated with a new identical element (Moodle).
// If found, replace the new input field to the combination.
const checkIdenticalPasswordFields = function(combination) {
    if (combination?.form && combination?.password && !combination.form.contains(combination.password)) {
        const newPasswordField = getPasswordFieldFromForm(combination);
        if (newPasswordField && areNamedNodeMapsEqual(combination.password.attributes, newPasswordField.attributes)) {
            combination.password = newPasswordField;
        }
    }
};

// Sometimes username field is changed to readOnly. Look for a password field instead inside the form.
const checkReadOnlyUsernameField = function(combination) {
    if (combination?.username && combination?.username?.readOnly && combination?.form && !combination?.password) {
        const passwordField = getPasswordFieldFromForm(combination);
        if (kpxcFields.isVisible(passwordField)) {
            combination.password = passwordField;
        }
    }
};

// Checks if two NamedNodeMaps (attribute lists) are equal
const areNamedNodeMapsEqual = function(currentNodeMap, newNodeMap) {
    if (!currentNodeMap || !newNodeMap) {
        return false;
    }

    const fieldAttributes = Array.from(currentNodeMap);
    const newFieldAttributes = Array.from(newNodeMap);

    if (fieldAttributes.length !== newFieldAttributes.length) {
        return false;
    }

    for (const attr of fieldAttributes) {
        const newAttr = newFieldAttributes.find((newAttr) => newAttr?.name === attr?.name);
        if (!newAttr || newAttr?.value !== attr?.value) {
            return false;
        }
    }

    return true;
};

const getPasswordFieldFromForm = function(combination) {
    if (!combination) {
        return undefined;
    }

    const formInputs = kpxcObserverHelper.getInputs(combination.form);
    return formInputs?.find(
        formInput => formInput?.getLowerCaseAttribute('type') === 'password' && !formInput?.readOnly && kpxcNewPassword.takesLogin(formInput)
    );
};
