'use strict';

// Words in a form's name, address, classes or submit button that make a lone password field a sign-up's.
const SIGN_UP_WORDS = /sign.?up|regist|create.?(an.?|your.?)?account|new.?account|join|enrol/i;

// Words that make it a sign-in's, there or in the page's title, address and headings, and those of a link beside one.
const SIGN_IN_WORDS = /\b(log|sign).?(in|on)\b|welcome back/i;
const FORGOT_WORDS = /(forgot|lost|reset)\b.*\b(password|passcode)/i;

/**
 * @Object kpxcNewPassword
 * Finds the fields that take a new password: autocomplete="new-password", the second of a password and its confirmation, a
 * sign-up form's password, and a change-password form's new password, and tells a sign-up, a password change and a sign-in apart.
 */
const kpxcNewPassword = {};

// Whether a field is laid out where the person can come to see it, whatever covers it, disables it or has scrolled it away.
const isRendered = function(input) {
    const rect = input.getBoundingClientRect();
    const reach = { x: rect.right, y: rect.bottom };
    for (let node = input.parentElement; node; node = node.parentElement ?? node.getRootNode().host) {
        reach.x += node.scrollLeft;
        reach.y += node.scrollTop;
    }

    return rect.width >= MIN_INPUT_FIELD_WIDTH_PX && rect.height >= MIN_INPUT_FIELD_WIDTH_PX && reach.x > 0 && reach.y > 0
        && getComputedStyle(input).visibility === 'visible' && !kpxcForm.isFaded(input);
};

// Whether a field out of view can come into it by scrolling down or as what covers it goes: not one disabled, clipped away, off to a side or
// drawn behind the page, as a trap for scripts or another panel's field is.
const isReachable = function(input) {
    const rect = input.getBoundingClientRect();
    if (input.disabled || input.checkVisibility?.() === false || rect.right <= 0 || rect.left >= document.documentElement.clientWidth) {
        return false;
    }

    for (let node = input; node; node = node.parentElement ?? node.getRootNode().host) {
        const { clipPath, overflowX, overflowY, zIndex } = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        const cuts = (overflow) => [ 'hidden', 'clip' ].includes(overflow);
        if (clipPath !== 'none' || Number(zIndex) < 0 || cuts(overflowX) && (rect.left >= box.right || rect.right <= box.left)
            || cuts(overflowY) && (rect.top >= box.bottom || rect.bottom <= box.top)) {
            return false;
        }
    }

    return true;
};

/**
 * The password fields that say what a field is for: its own, and in the page's order those of its form, or of the page or shadow root
 * outside any form, with those now shown as text. One the person cannot see or use counts only when it hints at a new password: it is
 * marked or named as one or as its repeat, or stands right beside one, neither saying what it is. A masked one-time code field is not
 * one, so a code is never offered as a password to save.
 */
kpxcNewPassword.passwordFields = function(field) {
    const inputs = Array.from(field.getRootNode().querySelectorAll('input')).filter(input => input.form === field.form && input.getLowerCaseAttribute('type') !== 'hidden');
    const passwords = inputs.filter(input => isPasswordLike(input) && isRendered(input) && !isCardField(input) && !kpxcCodeFields.isCodeField(input));
    const seen = passwords.filter(input => input === field || !input.disabled && kpxcFields.isVisible(input));
    const isBesideSeen = (input) => [ -1, 1 ].some(step => {
        const beside = inputs[inputs.indexOf(input) + step];
        return seen.includes(beside) && kpxcNewPassword.isUnlabelled(beside);
    });
    return passwords.filter(input => seen.includes(input) || isMarkedNew(input) || saysNew(input) || says(input, REPEAT_WORDS)
        || kpxcNewPassword.isUnlabelled(input) && isBesideSeen(input) && isReachable(input));
};

/**
 * Whether a generated password asked for in one field of a form goes into another of it too: into its repeat, named so, or saying nothing and
 * marked as new or right after it, or from the repeat into the new password. The mark alone is not enough, since sites put it on unrelated
 * secrets to stop the browser filling them, and may leave a stored one's field empty.
 */
kpxcNewPassword.sharesPassword = function(field, asked) {
    if (says(field, OTHER_SECRET_WORDS)) {
        return false;
    }

    const inputs = Array.from(asked.getRootNode().querySelectorAll('input')).filter(input => input.getLowerCaseAttribute('type') !== 'hidden');
    const distance = inputs.indexOf(field) - inputs.indexOf(asked);
    return saysNew(field) || (distance > 0 && says(field, REPEAT_WORDS))
        || (kpxcNewPassword.isUnlabelled(field) && (isMarkedNew(field) || Math.abs(distance) === 1));
};

const autocompleteOf = (input) => input.getLowerCaseAttribute('autocomplete') ?? '';
const isMarkedNew = (input) => autocompleteOf(input).split(/\s+/).includes('new-password');
const isCardField = (input) => autocompleteOf(input).split(/\s+/).some(token => token.startsWith('cc-'));
// Whether a field holds, held or says it takes a password, whatever its type is now.
const isPasswordLike = (input) => kpxcForm.isPasswordField(input) || kpxcForm.chosenByPerson.has(input) || kpxcForm.heldPassword.has(input)
    || [ 'current-password', 'new-password' ].includes(autocompleteOf(input));

const NAME_TYPES = [ 'text', 'email', 'tel', 'username', null, undefined ];
// Whether a field may take a username: a text, email or tel field that is not a code, a card's nor ever a password's, nor, outside
// every form, a search box.
const isNameField = (input) => NAME_TYPES.includes(input.getLowerCaseAttribute('type')) && !isPasswordLike(input) && !isCardField(input)
    && !kpxcCodeFields.isCodeField(input) && (input.form || !kpxcFields.isSearchField(input));

kpxcNewPassword.isNameField = isNameField;

// As isNameField, with the number, address and search fields a form may take a name in, which are never sent as a username.
const mayHoldName = (input) => isNameField(input) || ([ 'number', 'url', 'search' ].includes(input.getLowerCaseAttribute('type')) && !isCardField(input)
    && !kpxcCodeFields.isCodeField(input) && (input.form || !kpxcFields.isSearchField(input)));

// The value of each field of a form that may take a username.
kpxcNewPassword.namesIn = (scope) => new Map(kpxcForm.inputsOf(scope).filter(isNameField).map(input => [ input, input.value ]));

// The name fields the person typed in, by the form they were in and by each field then beside them.
const namesBeside = new WeakMap();
// Each name field's place at the last keystroke in it, { order, above }: when it was typed among them all, and the fields above it.
const typedPlaces = new WeakMap();
let namesTyped = 0;

kpxcNewPassword.noteName = function(field) {
    if (!mayHoldName(field)) {
        return;
    }

    const inputs = kpxcForm.inputsOf(field.form ?? document);
    typedPlaces.set(field, { order: ++namesTyped, above: new WeakSet(inputs.slice(0, inputs.indexOf(field))) });
    for (const beside of [ field.form, ...inputs ].filter(Boolean)) {
        namesBeside.set(beside, (namesBeside.get(beside) ?? new Set()).add(field));
    }
};

// The name fields the person typed in, other than the one sent, in the form of any of these fields or beside it. The page may since
// have removed, hidden or moved them.
const otherNamesTyped = (name, ...fields) => fields.filter(Boolean).flatMap(field => [ field.form, field ]).filter(Boolean)
    .flatMap(beside => Array.from(namesBeside.get(beside) ?? [])).filter(input => input !== name);

// Whether a name field was below another as the person typed in it, wherever the page has put it since.
const wasBelow = (input, other) => typedPlaces.get(input).above.has(other);
const isBelow = (input, other) => Boolean(other.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING);

// Whether a name typed beside the one sent is still there to see, on the same side of it: on screen, scrolled away
// before it, or, when the page has just disabled or covered the form, as seen at the last keystroke.
const isStillThere = (input, name) => mayHoldName(input) && wasBelow(input, name) === isBelow(input, name) && (kpxcForm.isShown(input)
    || (kpxcForm.wasSeen(input) && (!kpxcForm.isShown(name) || (kpxcForm.isScrolledAway(input) && !wasBelow(input, name)))));

// Whether a name typed beside the one sent may be the login's own, which the page has since taken away: one typed later or placed
// nearer the password. One typed earlier and placed before it was another step's, or a sign-in's under this sign-up.
const isNameLost = (input, name) => !isStillThere(input, name)
    && (typedPlaces.get(input).order > (typedPlaces.get(name)?.order ?? 0) || wasBelow(input, name));

// Words in a field's names, labels and hints that mark it as a username.
const USERNAME_WORDS = /user|log.?in|e.?mail|phone|mobile/i;

kpxcNewPassword.isMarkedUsername = (input) => /\b(username|email|tel)\b/.test(autocompleteOf(input))
    || [ 'email', 'tel' ].includes(input.getLowerCaseAttribute('type')) || USERNAME_WORDS.test(kpxcForm.namesOf(input).join(' '));

// What a label that asks for an email says, and what one says that asks for something else, or for either, as a slash between words does.
const EMAIL_LABEL = /\be ?mail|\bmail ?adres|courriel|correo electr|\be ?post(a|adress?e?)?\b|(электронн|эл\.? ?)[\p{L}]* ?почт|メール|이메일|邮箱|邮件|電子郵件|電郵|電子信箱/iu;
const OTHER_NAME_LABEL = new RegExp([ 'user', 'phone', 'mobil', 'skype', '(?<!\\p{L})(cell|tel|id|number|handle|nick ?name|or|oder|ou|eller|lub|veya)(?!\\p{L})', '(?<!\\p{L})o(?!\\p{L}| (seu|teu|e.?mail|endere))', '\\p{L}\\s*[/／|]\\s*\\p{L}', 'login name', 'nummer', 'num[ée]r', 'número', 't[eé]l[eéè]fon', 'celular',
    'móvil', 'handy', 'identifi', 'usu[aá]rio', 'utilisateur', 'utilizador', 'nutzer', 'anmeldename', 'utente', 'gebruiker', 'użytkownik', 'användar', 'bruger', 'bruker', 'kullanıcı', 'пользовател', 'логин', 'телефон', 'номер', 'или',
    'ユーザー?', '電話', '携帯', '番号', 'または', '아이디', '사용자', '전화', '휴대', '또는', '用户', '用戶', '使用者', '手机', '手機', '电话', '账号', '帳號', '或' ].join('|'), 'iu');

/**
 * Whether a field asks for an email and nothing else: by its type, its autocomplete or its label, unless a label, placeholder or title the
 * person reads asks for a username, a phone number or the like too. An example address there asks for an email. The name the page's code
 * gives a field says nothing here.
 */
kpxcNewPassword.asksOnlyEmail = function(input) {
    const labels = kpxcCodeFields.labelsOf(input).map(text => text.replace(/\S+@\S+/g, 'email').replace(/\be ?mail ?id\b/gi, 'email'));
    const isMarked = input.getLowerCaseAttribute('type') === 'email' || autocompleteOf(input).split(/\s+/).includes('email');
    return (isMarked || labels.some(text => EMAIL_LABEL.test(text))) && !labels.some(text => OTHER_NAME_LABEL.test(text));
};

const wordsOfForm = function(form) {
    const button = kpxcForm.getFormSubmitButton(form);
    return [ form.id, form.name, form.className, form.getAttribute('action'), button?.textContent, button?.value ].filter(word => typeof word === 'string').join(' ');
};

const isSignUpForm = (form) => Boolean(form) && SIGN_UP_WORDS.test(wordsOfForm(form));

/**
 * Whether a password field could be a sign-in's or a sign-up's: the only one there, with nothing in the field, its form or the page that
 * says which. In a page of another language, whose words say nothing here, it stays what it was taken for.
 */
kpxcNewPassword.isEitherField = function(field) {
    const { kind, fields } = kpxcNewPassword.formOf(field);
    const { lang } = document.documentElement;
    if (kind !== 'login' || fields.length !== 1 || autocompleteOf(field) === 'current-password' || says(field, CURRENT_WORDS) || !/^(en\b|$)/i.test(lang)) {
        return false;
    }

    const texts = (selector) => Array.from(document.querySelectorAll(selector)).map(element => element.textContent || element.value || '');
    const saysSignIn = [ field.form ? wordsOfForm(field.form) : '', document.title, location.pathname, ...texts('h1, h2, h3, legend, button, input[type=submit]') ]
        .some(text => SIGN_IN_WORDS.test(text));
    return !saysSignIn && !texts('a, button').some(text => FORGOT_WORDS.test(text));
};

// Words in a password field's names, labels and hints that say whether it takes the password in use, a new one or a repeat of it.
const CURRENT_WORDS = /\b(current|old|existing|previous)/i;
// "new" says so only beside the word for a password or as all there is: New York Library's password is not a new one.
const NEW_WORDS = /\bnew\s*(pass|pwd|pw\b|pin\b)|\b(pass\w*?|pwd|pw|pin)\s?new\d*$|^\W*new\W*$/i;
const REPEAT_WORDS = /\b(confirm|repeat|re.?(type|enter)|again|verif)/i;
const OTHER_SECRET_WORDS = /\b(secret|token|key|api|smtp|sender|webhook)\b/i;

const says = (input, words) => [ ...kpxcCodeFields.namesOf(input), ...kpxcCodeFields.labelsOf(input) ].some(text => words.test(text));
// A label says so with a word between too, which a field's own name does not: new_login_password may be a sign-in's.
const NEW_LABEL = /\bnew\s+(master|log.?in|account|admin)\s+(pass|pin\b)|\bpass\w*\W+new\W*$/i;
const saysNew = (input) => says(input, NEW_WORDS) || kpxcCodeFields.labelsOf(input).some(text => NEW_LABEL.test(text));

// Whether what a field shows beside it says nothing, or just "password".
kpxcNewPassword.isUnlabelled = (input) => kpxcCodeFields.labelsOf(input).every(text => /^\W*((pass(word|code)?|pwd|pin)\W*)?$/i.test(text));

/**
 * The field of several that takes the password in use, when they say so: the one marked or named as it, or a first field that says
 * nothing before one marked or named as the new password. undefined when they do not, since a password and its confirmation, and
 * three fields in an order of the page's own, look the same.
 */
const currentAmong = function(fields) {
    const marked = fields.filter(input => autocompleteOf(input) === 'current-password');
    if (marked.length === 1) {
        return marked[0];
    }

    const candidates = marked.length > 0 ? marked : fields.filter(input => !isMarkedNew(input));
    const named = candidates.filter(input => says(input, CURRENT_WORDS) && !saysNew(input));
    if (named.length > 0) {
        return named.length === 1 ? named[0] : undefined;
    }

    const isPlain = (input) => !isMarkedNew(input) && !saysNew(input) && !says(input, REPEAT_WORDS);
    const hasNew = fields.some(input => isMarkedNew(input) || (saysNew(input) && !says(input, REPEAT_WORDS)));
    return marked.length === 0 && hasNew && isPlain(fields[0]) && !fields.slice(1).some(isPlain) ? fields[0] : undefined;
};

/**
 * What the password fields around a field are for: kind is new for a sign-up, change for a password change and login for a
 * sign-in; newField takes the new password, confirmField repeats it and currentField holds the old one.
 */
kpxcNewPassword.formOf = function(field) {
    const form = readForm(kpxcNewPassword.passwordFields(field));
    const [ only ] = form.fields;
    // A page may ask for the new password alone, with its confirmation still to come.
    return form.kind === 'login' && only && !currentAmong(form.fields) && saysNew(only) ? { kind: 'new', fields: form.fields, newField: only } : form;
};

const readForm = function(fields) {
    if (fields.length === 0) {
        return { kind: 'login', fields: [] };
    }

    const current = currentAmong(fields) ?? fields.find(input => autocompleteOf(input) === 'current-password');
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

/**
 * What a form's password fields are for as the person sends it, as formOf says: read from those on screen, and only with none
 * there from those the person last saw, which the page has scrolled away, covered or disabled. null when it can be read two ways:
 * a field that was a password's is now something else, or one scrolled away would make it a password change.
 */
kpxcNewPassword.sentFormOf = function(scope) {
    const inputs = kpxcForm.inputsOf(scope);
    if (inputs.some(input => input.value && input.getLowerCaseAttribute('type') !== 'password' && isPasswordLike(input)
        && !kpxcForm.isPasswordField(input) && kpxcForm.isShown(input))) {
        return null;
    }

    const passwords = inputs.filter(input => kpxcForm.isPasswordField(input) && !kpxcCodeFields.isCodeField(input) && !isCardField(input));
    const shown = passwords.filter(kpxcForm.isShown);
    if (shown.length === 0) {
        return readForm(passwords.filter(kpxcForm.wasSeen));
    }

    const form = readForm(shown);
    const whole = readForm(passwords.filter(input => shown.includes(input) || (kpxcForm.isScrolledAway(input) && kpxcForm.wasSeen(input))));
    return whole.kind === 'change' && form.kind !== 'change' ? null : form;
};

/**
 * Whether what is sent is one login and not a sign-in and a sign-up side by side: no username sits among its passwords and no other
 * login's password between its username and them, the page has taken away no name typed after its username or below it, unless its
 * button says it signs in, and a password change has its old password, is not in a sign-up's form, has no text the person typed after it and no other name they typed.
 */
kpxcNewPassword.isOneLogin = function(scope, form, name, { signsIn = false } = {}) {
    const inputs = kpxcForm.inputsOf(scope);
    const counts = (input) => kpxcForm.isShown(input) || kpxcForm.wasSeen(input)
        || Boolean(input.value) && (kpxcForm.namesGiven.has(input) || kpxcForm.chosenByPerson.has(input));
    const places = [ form.currentField, form.newField, form.confirmField ].filter(Boolean).map(input => inputs.indexOf(input));
    const first = Math.min(...places);
    const last = Math.max(...places);
    if (inputs.slice(first, last).some(input => mayHoldName(input) && counts(input))) {
        return false;
    }

    const target = inputs.indexOf(form.currentField ?? form.newField);
    if (name && inputs.slice(inputs.indexOf(name), target)
        .some(input => isPasswordLike(input) && input !== form.newField && input !== form.confirmField && counts(input))) {
        return false;
    }

    if (name && !(form.kind === 'login' && signsIn) && otherNamesTyped(name, name, form.currentField ?? form.newField).some(input => isNameLost(input, name))) {
        return false;
    }

    return form.kind !== 'change' || (Boolean(form.currentField.value) && !isSignUpForm(form.currentField.form) && otherNamesTyped(name, form.currentField).length === 0
        && !inputs.slice(last).some(input => isNameField(input) && input.value && kpxcForm.namesGiven.has(input)));
};

// Whether a login's password may go into a field: a password's as it is now, the only one of its form, or the one its form says takes
// the password in use, never one named as new or repeating it, and none when the form does not say, unless the person asked in that very field. Chosen, they picked Fill login for it in the menu, and any password field takes it.
kpxcNewPassword.takesLogin = function(field, { asked = false, chosen = false } = {}) {
    if (chosen) {
        return field.getLowerCaseAttribute('type') === 'password';
    }

    const fields = kpxcNewPassword.passwordFields(field);
    if (field.getLowerCaseAttribute('type') !== 'password' || !fields.includes(field)) {
        return false;
    }

    const current = currentAmong(fields);
    if (current || saysNew(field)) {
        return current === field;
    }

    return fields.length === 1 || (asked && !isMarkedNew(field) && !says(field, REPEAT_WORDS) && !kpxcNewPassword.isNewPasswordField(field));
};

// Whether a field takes a new password, which keypaste's key icon offers to generate.
kpxcNewPassword.isNewPasswordField = function(field) {
    if (field?.getLowerCaseAttribute('type') !== 'password') {
        return false;
    }

    const form = kpxcNewPassword.formOf(field);
    return form.kind !== 'login' && (field === form.newField || field === form.confirmField);
};

// Labels that ask for the login's username. In English "username" may stand among other words, and a login or a handle must be all it asks for,
// as the words of the other languages must.
const LABELLED_USERNAME = /\buser ?name\b|^\W*((your|choose|pick|enter|create|an?|the|new) )*(log ?in|handle)( (name|id))?\W*$/i;
const OTHER_LANGUAGES_USERNAME = new RegExp(`^[^\\p{L}]*(${[ '(dein |ihr )?(benutzer|nutzer|anmelde)name', '(tu |su )?(nombre de )?usuario', '(votre |ton )?nom d[\'’ ]utilisateur', '(votre |ton )?identifiant',
    '(il tuo )?nome utente', '(seu )?nome de (usuário|utilizador)', '(uw |je )?gebruikersnaam', '(twoja )?nazwa użytkownika', '(ditt )?användarnamn', '(dit )?brugernavn', '(ditt )?brukernavn',
    'имя пользователя', 'логин', 'kullanıcı adı(nız)?', 'ユーザー?(名|ネーム|id)', 'ログイン(名|id)?', '사용자 ?(이름|명)', '아이디', '用户名', '用戶名稱?', '使用者名稱' ].join('|')})[^\\p{L}]*([(（].*)?$`, 'iu');
// Labels of a person's own name, and names of another person's or another site's username.
const PERSON_WORDS = /\b(display|full|first|last|middle|given|family|real|sur|nick) ?(name)?\b|^\W*(your )?name\W*$/i;
const LEADS_WITH_USERNAME = /^\W*((your|choose|pick|select|enter|create|an?|the|new) )*user ?name\b/i;
const OTHERS_WORDS = /\b(github|gitlab|twitter|discord|instagram|telegram|facebook|linkedin|steam|skype|slack|reddit|tiktok|youtube|twitch|mastodon|refer\w*|invit\w*|friend\w*|sponsor\w*)\b/i;
// What a field for a group's name, or for someone who answers for the person, says: never the username of who signs up.
const GROUP_WORDS = /\b(company|business|employer|agency|workspaces?|teams?|tenant|organi[sz]ation|org|shop|store|merchant|vendor|brand|(sub ?)?domain|school|group|parent[\w'’]*|guardian|mother|father|spouse)\b/i;

const isAddress = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

// Whether the person reads that a field is for a group's name. An email field is their own whatever it is called, as "School email" is.
// What a label adds in brackets says nothing of it, nor does a hint beside a label that asks for a username.
const isGroupsField = function(input) {
    const labels = kpxcCodeFields.labelsOf(input);
    const takesEmail = input.getLowerCaseAttribute('type') === 'email' || autocompleteOf(input).split(/\s+/).includes('email') || isAddress(input.value)
        || labels.some(text => /\be-?mail/i.test(text));
    const asked = labels.map(text => text.replace(/[(（].*/s, ''));
    return !takesEmail && asked.some(text => GROUP_WORDS.test(text)) && !asked.some(text => LEADS_WITH_USERNAME.test(text) && !GROUP_WORDS.test(text));
};

// Whether a field says it takes the login's username: by its autocomplete or its label, never by the name the page's code alone gives it.
const saysUsername = function(input) {
    const labels = kpxcCodeFields.labelsOf(input);
    return !isGroupsField(input) && (autocompleteOf(input).split(/\s+/).includes('username') || !says(input, OTHERS_WORDS)
        && (labels.some(text => LEADS_WITH_USERNAME.test(text)) || !labels.some(text => PERSON_WORDS.test(text)))
        && labels.some(text => LABELLED_USERNAME.test(text) || OTHER_LANGUAGES_USERNAME.test(text)));
};

// The fields before a password that may take a name with it: those on screen, or as the form is sent and none is, those the person saw.
const namesBefore = function(passwordField, sent) {
    const candidates = !passwordField ? [] : kpxcForm.inputsOf(passwordField.form ?? document)
        .filter(input => input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING && isNameField(input));
    const shown = candidates.filter(kpxcForm.isShown);
    return shown.length > 0 || !sent ? shown : candidates.filter(kpxcForm.wasSeen);
};

// Of those, and any the person has scrolled away, the ones they gave a value the page has left as it was, past any other login's password.
const namesGivenBefore = function(passwordField, sent) {
    const inputs = passwordField ? kpxcForm.inputsOf(passwordField.form ?? document) : [];
    const ownFrom = inputs.slice(0, inputs.indexOf(passwordField)).findLastIndex(isPasswordLike) + 1;
    const near = namesBefore(passwordField, sent);
    return inputs.slice(ownFrom).filter(input => (near.includes(input) || sent && near.length > 0 && isNameField(input) && isBelow(passwordField, input) && kpxcForm.wasSeen(input) && kpxcForm.isScrolledAway(input))
        && input.value && kpxcForm.namesGiven.has(input) && kpxcForm.isNameKept(input));
};

// Whether a field asks for a person's own name.
const isPersonsName = (input) => !saysUsername(input) && kpxcCodeFields.labelsOf(input).some(text => PERSON_WORDS.test(text));

/**
 * The username a form sends with its password: the last name field before it. In a sign-up, one the person filled whose label or autocomplete
 * asks for the username comes first, one for a group's name counts only where there is no other, and an email address comes before a person's own name. In a sign-in
 * and a password change only autocomplete="username" comes first.
 */
kpxcNewPassword.usernameFor = function(passwordField, { sent = false, kind = 'new' } = {}) {
    const signsUp = kind === 'new';
    const names = namesBefore(passwordField, sent);
    const nearest = names.filter(input => !signsUp || !isGroupsField(input)).at(-1) ?? names.at(-1);
    const given = namesGivenBefore(passwordField, sent);
    const saying = given.filter(input => saysUsername(input) && (signsUp || autocompleteOf(input).split(/\s+/).includes('username')));
    return saying.filter(input => !isAddress(input.value)).at(-1) ?? saying.at(-1) ?? (signsUp && nearest && isPersonsName(nearest) ? given.filter(input => isAddress(input.value)).at(-1) : undefined) ?? nearest;
};

/**
 * The username a draft gets as keypaste's password goes in: the one the form would send now, or none when that is a person's own name or
 * the person typed one that can't be seen. keypaste makes a draft with no username the login of any, and one with another a second login.
 */
kpxcNewPassword.draftNameFor = function(passwordField) {
    const name = kpxcNewPassword.usernameFor(passwordField, { sent: true });
    const isUnseen = kpxcForm.inputsOf(passwordField.form ?? document).some(input => isBelow(passwordField, input) && isNameField(input) && input.value
        && kpxcForm.namesGiven.has(input) && saysUsername(input) && !kpxcForm.isShown(input) && !kpxcForm.isScrolledAway(input));
    return name && !isUnseen && !isPersonsName(name) && kpxcForm.isNameKept(name) ? name.value : '';
};

// Whether a field is the last name field before a password, from which Enter sends a login outside every form.
kpxcNewPassword.isNearestName = (input, passwordField) => namesBefore(passwordField, true).at(-1) === input;

// Whether a field typed in on a page with no password is a sign-up's username: it says it takes one, and its form or page says it signs up and not in.
kpxcNewPassword.isSignUpStep = function(field) {
    const texts = [ document.title, location.pathname, ...Array.from(document.querySelectorAll('h1, h2, h3, legend')).map(element => element.textContent) ];
    return saysUsername(field) && !isAddress(field.value) && !texts.some(text => SIGN_IN_WORDS.test(text))
        && (isSignUpForm(field.form) || texts.some(text => SIGN_UP_WORDS.test(text)));
};

// The one email address the person typed beside the username sent, or none when that is one itself or they typed several. A sign-in or a
// password change has one only where its username is not the last name field, which would else have been sent.
kpxcNewPassword.emailBeside = function(passwordField, username, kind) {
    if (!username || isAddress(username.value) || (kind !== 'new' && kpxcNewPassword.isNearestName(username, passwordField))) {
        return '';
    }

    const addresses = new Set(namesGivenBefore(passwordField, true).filter(input => isAddress(input.value) && !says(input, OTHERS_WORDS)).map(input => input.value.trim()));
    return addresses.size === 1 ? [ ...addresses ][0] : '';
};

// The rules a page states for a new password, which keypaste generates to: passwordrules, minlength, maxlength and pattern. What the
// field's own attributes leave open is read from the limits said beside it, once the site has asked again after a new password was given.
kpxcNewPassword.rulesOf = async function(field) {
    const rules = {};
    for (const name of [ 'passwordrules', 'minlength', 'maxlength', 'pattern' ]) {
        const value = field?.getAttribute(name);
        if (value) {
            rules[name] = value;
        }
    }

    // passwordrules says all of it, and a pattern which characters.
    if (!field || rules.passwordrules) {
        return rules;
    }

    const said = kpxcPasswordLimits.saidOf(field);
    if (Object.keys(said).length === 0 || await sendMessage('new_password_was_given').catch(() => false) !== true) {
        return rules;
    }

    const { passwordrules, ...lengths } = said;
    return { ...lengths, ...(passwordrules && !rules.pattern ? { passwordrules } : {}), ...rules };
};
