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

// The last fill being asked for or put in, by the field and the icon it was asked at; once it is in, a click there asks anew.
kpxcFill.underWay = undefined;
kpxcFill.during = async function(field, iconType, fill) {
    const underWay = kpxcFill.underWay = { field, iconType };
    // Ends this fill's hold on its icon, and never that of another fill begun since.
    const letGo = () => {
        if (kpxcFill.underWay === underWay) {
            kpxcFill.underWay = undefined;
        }
    };
    try {
        return await fill(letGo);
    } finally {
        letGo();
    }
};

// The one login the person picked, asked of keypaste for the tab's address and filled into the field's form; nothing is kept. Gives what
// it put in which fields and where their form then sent them, or as refused the state a list shows when keypaste released nothing.
kpxcFill.fillPicked = async function(combination, uuid, { listedFor } = {}) {
    if (!combination || !uuid) {
        return { refused: 'cannot-fill' };
    }

    const part = kpxcFill.partFor(combination);
    if (part === FillPart.USERNAME && !combination.username) {
        return { refused: 'cannot-fill' };
    }

    const address = kpxc.submitUrl = kpxc.getFormActionUrl(combination);
    const { username } = combination;
    const emailOnly = part !== FillPart.PASSWORD && Boolean(username) && kpxcForm.isShown(username) && kpxcNewPassword.asksOnlyEmail(username);
    const login = await kpxc.answerInTime(sendMessage('fill_login', [ uuid, address, part, ...(listedFor || emailOnly ? [ listedFor ] : []), ...(emailOnly ? [ true ] : []) ]));
    if (login?.uuid !== uuid) {
        return { refused: login?.state ?? (login?.locked ? 'locked' : 'not-filled') };
    }

    await sendMessage('page_set_login_id', uuid);
    const given = await kpxcFill.fillLogin(combination, login, part);
    return isNothingIn(given) ? { refused: 'cannot-fill' } : { given, address };
};

// Whether a fill put nothing in: its fields may have stopped taking what was asked, or the login may have nothing for them.
const isNothingIn = (given) => given.every(({ withheld }) => withheld);

// The field that stands where one was filled: itself, or, where the page drew its form again, the one drawn in its place.
kpxcFill.standInFor = function(field) {
    return field.isConnected ? field : Array.from(document.querySelectorAll('input')).find(input => areNamedNodeMapsEqual(field.attributes, input.attributes));
};

// What is about to be put in a field, with the field as it is before, which tells later whether it is still the one that was filled.
kpxcFill.giving = function(field, value, part) {
    const giving = { field, value, part, type: field.type, identity: identityOf(field), sent: false, withheld: false };
    field.form?.addEventListener('submit', () => (giving.sent = true), { capture: true, once: true });
    return giving;
};

// The same of a code, one character to each box where it is split.
kpxcFill.givingCode = (fields, code) => fields.map((box, i) => kpxcFill.giving(box, fields.length === 1 ? code : code[i], FillPart.TOTP));

// What stands in place of characters a page hides.
const MASK = /[*•●∙·]/;
// Letters and digits alone, and a number without the zeros it is dialled with.
const bareName = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/^0+(?=\d+$)/, '');
const endsAlike = (one, other) => one !== '' && other !== '' && (one.endsWith(other) || other.endsWith(one));

// Whether a page wrote a username or a code its own way: hidden in part, other signs, a country's code or an address's domain more or less.
const isWrittenAnew = function(shown, filled) {
    if (MASK.test(shown) && !MASK.test(filled)) {
        return true;
    }

    const [ one, other ] = [ shown, filled ].map(bareName);
    const [ name, otherName ] = [ shown, filled ].map(text => bareName(text.split('@')[0]));
    return endsAlike(one, other) || shown.includes('@') !== filled.includes('@') && name !== '' && name === otherName;
};

// Whether the page keeps the value in a field of the same form that the person doesn't see, as one that empties the visible field does.
const isKeptUnseen = ({ field, value }) => Array.from(field.form?.elements ?? []).some(input => input instanceof HTMLInputElement && input !== field && input.value === value
    && (input.type === 'hidden' || input.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false));

// Whether a field holds what was filled, or need not: one that is gone, hidden, closed or now asks something else took it and the page moved
// on, as did a form that was sent. Whatever can be read either way counts as taken, since a false word costs more than a missed one.
const holdsFilled = function(filled) {
    const { field, value, part, type, identity, sent, withheld } = filled;
    if (withheld && !sent) {
        return false;
    }

    const now = kpxcFill.standInFor(field);
    if (sent || !now || now.disabled || now.type !== type || identityOf(now) !== identity || now.value === value
        || now.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false || isKeptUnseen(filled)) {
        return true;
    }

    // A password's stars are as many as its characters.
    return part === FillPart.PASSWORD ? now.value.length === value.length : isWrittenAnew(now.value, value);
};

/**
 * Which of what was filled the page did not take, once it has had a moment. The person's next act ends the wait, since what they type or
 * send changes the fields: one that types says no more, as they are filling the field themselves.
 */
kpxcFill.notTaken = async function(given, letGo) {
    // It is in, so the look at it holds back no click.
    letGo?.();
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
 * @param {Object} offer        What the field offers, whether the person chose that in the menu, and whether they have gone on since
 * @returns {boolean}           Whether it filled, said why not or was called off; otherwise the list opens as usual
 */
kpxcFill.fillContinued = async function(field, { iconType, chosen, isCalledOff }) {
    if (!kpxc.features.includes(Feature.CONTINUED)) {
        return false;
    }

    const takesCode = iconType === kpxcIcons.iconTypes.ONE_TIME_CODE;
    const combination = takesCode ? kpxcCodeAutocomplete.combinationOf(field) : await kpxcFields.getCombination(field);
    if (!takesCode && (!combination?.password || combination.password !== field || !kpxcNewPassword.takesLogin(field))) {
        return false;
    }

    const menu = takesCode ? kpxcCodeAutocomplete : kpxcUserAutocomplete;
    const codeFields = takesCode ? kpxcCodeFields.fieldsFor(field, { chosen }) : [];
    const address = kpxc.getFormActionUrl(combination);
    return await kpxcFill.during(field, iconType, async (letGo) => {
        const answer = await kpxc.answerInTime(sendMessage('continue_login', [ takesCode ? FillPart.TOTP : FillPart.PASSWORD, address ]));
        if (isCalledOff()) {
            return true;
        }

        if (answer?.state === 'not-answering') {
            menu.chosen = chosen;
            await menu.tellRefused(field, answer.state, location.hostname);
            return true;
        }

        if (!answer?.uuid) {
            return false;
        }

        menu.closeList();
        const given = takesCode ? kpxcFill.givingCode(codeFields, answer.totp) : await kpxcFill.fillLogin(combination, answer, FillPart.PASSWORD);
        if (takesCode) {
            if (!await kpxcCodeFields.fill(codeFields, answer.totp, { chosen })) {
                return false;
            }

            // What Try again fills.
            menu.codeFields = codeFields;
        }

        if (isNothingIn(given)) {
            menu.chosen = chosen;
            await menu.tellRefused(field, 'cannot-fill', location.hostname);
            return true;
        }

        field.focus();
        await menu.tellNotTaken(field, given, { uuid: answer.uuid, address, chosen, letGo });
        return true;
    });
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
    const { refused, given, address } = await kpxcFill.fillPicked(combination, uuid, { listedFor });
    if (refused) {
        kpxcUI.createNotification('warning', STATE_ROWS[refused]?.text ?? tr('loginListKeypasteLocked'));
        return;
    }

    await kpxcUserAutocomplete.tellNotTaken(combination.password ?? combination.username, given, { uuid, address, chosen: false });
};

/**
 * Fills one released login into a form
 * @param {Object} combination  The form's username and password fields
 * @param {Object} login        The login keypaste released: login, password, name and uuid
 * @param {string} part         What keypaste was asked for; an older one gives the password with a username asked for alone
 * @returns {Array}             What was put where, as giving notes it, with a password asked for that its field no longer took
 */
kpxcFill.fillLogin = async function(combination, login, part) {
    const usernameValue = login.login;
    const given = [];

    // Additional checks
    checkIdenticalPasswordFields(combination);
    checkReadOnlyUsernameField(combination);

    // The page may have changed its form since the pick, and may again as the fill focuses the field.
    const takesPassword = () => kpxcForm.isShown(combination.password) && kpxcNewPassword.takesLogin(combination.password, combination);
    const hasPassword = part !== FillPart.USERNAME && combination.password && login.password && matchesWithNodeName(combination.password, 'INPUT');
    if (hasPassword && takesPassword()) {
        // Show a notification if password length exceeds the length defined in input
        if (combination.password.maxLength
            && combination.password.maxLength > 0
            && login.password.length > combination.password.maxLength) {
            kpxcUI.createNotification('warning', tr('errorMessagePaswordLengthExceeded'));
        }

        const giving = kpxcFill.giving(combination.password, login.password, FillPart.PASSWORD);
        given.push(giving);
        await kpxcFill.setValueWithChange(combination.password, login.password, () => {
            giving.withheld = !takesPassword();
            return !giving.withheld;
        });
    } else if (hasPassword) {
        given.push({ ...kpxcFill.giving(combination.password, login.password, FillPart.PASSWORD), withheld: true });
    }

    if (combination.username && usernameValue && combination.username !== combination.password && !combination.username.readOnly) {
        given.push(kpxcFill.giving(combination.username, usernameValue, FillPart.USERNAME));
        if (combination.username.value !== usernameValue) {
            await kpxcFill.setValueWithChange(combination.username, usernameValue);
        }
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
