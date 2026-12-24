'use strict';

/**
 * @Object kpxcAnswer
 * Reads from the page what a site made of the login a person sent: still asking for it, under way, or showing a clear sign that it
 * signed the person in. Only such a sign lets keypaste save a login with no question.
 */
const kpxcAnswer = {};

// The form that sent the login last on this page, { field, scope, button, lines, marks, signs }: the last three what the page then said.
kpxcAnswer.sent = null;
// Whether a login may still wait for the site's answer, as the page before may have left one, and whether the person has carried on
// from a page that still asked for it, by a press or by going back, after which it is only asked about.
kpxcAnswer.isAwaited = window.self === window.top;
kpxcAnswer.carriedOn = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
// Whether the person sent this page's one-time code by its own form.
kpxcAnswer.codeGiven = false;
// When the browser began to leave the page.
kpxcAnswer.leavingAt = -Infinity;

const Step = Object.freeze({
    // The form, another that signs in or up, a refusal, or a link to sign in: the login may be wrong.
    ASKS: 'asks',
    // A one-time code, which some sites ask for after a wrong password too.
    CODE: 'code',
    // Nothing yet, or a page on its way to another.
    PASSING: 'passing',
    // Another page, which does not say whether the person is signed in.
    UNCLEAR: 'unclear',
    SIGNED_IN: 'signed-in',
});

//--------------------------------------------------------------------------
// Words, in the languages most sites are in
//--------------------------------------------------------------------------

const startingWith = (...words) => new RegExp(`^(${words.join('|')})(?![\\p{L}])`, 'iu');
const holding = (...words) => new RegExp(`(?<![\\p{L}])(${words.join('|')})(?![\\p{L}])`, 'iu');
const only = (...words) => new RegExp(`^(${words.join('|')})[.!]?$`, 'iu');

// Not the words that also say to leave or exit, such as "Salir", which a page that refused the login may show.
const SIGN_OUT = only('(sign|log)[ -]?(out|off)( .{1,40})?', 'abmelden', 'ausloggen', 'cerrar sesión', '(se )?déconnecter', 'déconnexion',
    'disconnetti(ti)?', '(terminar|encerrar) sessão', 'uitloggen', 'wyloguj( się)?', 'logga ut', 'log(g)? (ud|ut)', 'ログアウト', 'サインアウト', '로그아웃', '退出登录', '登出');
const SIGN_OUT_ADDRESS = /[/_.-](sign|log)[-_]?(out|off)(?![a-z])/i;
const SIGN_IN = startingWith('((back|return|go) to |please )?(sign|log)[ -]?(in|on)(?! (activity|history|and|&|alerts|settings))', 'sign[ -]?up', 'register', 'create (an |your )?account',
    'forgot(ten)? (your |my )?password', 'anmelden', 'einloggen', 'registrieren', 'iniciar sesión', 'acceder', 'registrarse', '(se )?connecter', 'connexion', 's[\'’]inscrire',
    'accedi', 'registrati', 'entrar', 'iniciar sessão', 'inloggen', 'aanmelden', 'zaloguj', 'logga in', 'log(g)? (ind|inn)', 'войти', 'giriş', 'ログイン', 'サインイン', '로그인', '登录', '登入');
const SIGN_IN_ADDRESS = /[/_.-](sign|log)[-_]?(in|on)(?![a-z])/i;
// What a site says once it took a sign-up, but not when it asks for what was typed to be put right, as "Check your email address" does.
const SIGNED_UP = holding('(check|verify|confirm) your (e-?mail|inbox)(?! (address|is)|,? (and|or|&) )', 'account (has been |was |is )?created', 'konto (wurde )?(erstellt|angelegt)', 'cuenta creada',
    'compte (a été )?créé', 'account creato', 'conta criada');
const CORRECTS = holding('mis-?spel(t|led|ling)s?', 'mis-?typed', 'typos?', '(is|are) correct', 'spelling');

const REFUSAL = holding('incorrect', 'invalid', 'wrong', 'fail(ed|ure)?', 'error', 'denied', 'expired', 'unsuccessful', 'locked', 'blocked', 'suspended', 'disabled', 'try again', 'too many',
    'no (such )?(account|user)', 'not (correct|found|match|recogni[sz]ed|registered|valid)', 'doesn[\'’]t (match|exist)', '(cannot|can[\'’]t|couldn[\'’]t|unable to) (find|log|sign|verify)', 'already (exists|in use|registered|taken|used)', 'falsch(es|er|e)?', 'ungültig(es|er|e)?', 'gesperrt', 'incorrect[oa]s?', 'incorrecte?', 'inválid[oa]s?', 'invalide',
    'erreur', 'errat[oa]', 'non valid[oa]', 'onjuist(e)?', 'ongeldig(e)?', 'nieprawidłow[yea]', 'неверн(ый|ая|ое)');
// What a refusal is about, without which its words are read as a page's own, such as "3 builds failed".
const LOGIN_WORDS = holding('pass(word|code|wort)', 'kennwort', 'contraseña', 'mot de passe', 'senha', 'wachtwoord', 'hasło', 'пароль', 'user ?name', 'user', 'e-?mail', 'account', 'credentials', 'details', 'konto', 'cuenta', 'compte',
    'benutzername', 'usuario', 'identifiant', '(log|sign)[ -]?(in|up)', 'try again');
const PASSING = /…$|\.\.\.$|^(loading|redirecting|please wait|one moment|just a moment|((signing|logging) (you )?in)|processing|verifying|checking)\b/i;
const SUCCESS = holding('success(fully)?', 'welcome', '(signed|logged) in');
const NEWSLETTER = /subscri|newsletter/i;
// A page that is not sure of the person, or knows them already, whatever else it shows.
const CHECKS = holding('(it is|it[\'’]?s|this is|you are) (really )?you', 'security check', '(are|you[\'’]re) (a )?human', 'verify (your identity|it|that)', 'confirm your identity', 'already have an account');
// An address a site gives for itself, which is no one's username.
const SITE_ADDRESS = /^(support|help(desk)?|info|contact|service|sales|privacy|hello|no-?reply|admin|office|team|security|feedback|press|jobs|billing|legal|abuse)@/;
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

// Marks a page puts on a refusal in any language.
const REFUSAL_MARKS = '[role=alert], [role=alertdialog], [aria-invalid=true], [class*=error i], [id*=error i], [class*=invalid i], [class*=alert-danger i]';
const CONTROLS = 'a, button, summary, [role=button], [role=link], [role=menuitem], input[type=submit], input[type=button]';
// What a page offers several names in.
const CHOICES = 'select, input[type=radio], [role=option], [role=radio], [role=listbox]';

// A page with less to say than this has nothing but its refusal to be read for, or nothing but that it is busy.
const SHORT_PAGE_CHARS = 300;
// Sign lines and labels are short; a longer one is prose.
const SIGN_CHARS = 80;
// Less of a sign than this in view, as of one clipped to a pixel for screen readers alone, is not shown.
const SEEN_PX = 4;
// A frame of another site smaller than this has no room for a form.
const FRAME_FORM_PX = { width: 150, height: 100 };

//--------------------------------------------------------------------------
// Reading the page
//--------------------------------------------------------------------------

const isDrawn = (element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility === 'visible' && !kpxcForm.isFaded(element);
};

kpxcAnswer.isDrawn = isDrawn;

const shadowRootOf = function(element) {
    try {
        return openOrClosedShadowRoot(element);
    } catch {
        return element.shadowRoot;
    }
};

// A document with the shadow roots and the frames of its own origin in it, which the person sees as one page; keypaste's bar is not of it.
const rootsIn = (root) => [ root, ...Array.from(root.querySelectorAll('*'))
    .map(element => element === kpxcSaveBar.wrapper ? null : element.matches('iframe, frame') ? isDrawn(element) && element.contentDocument : shadowRootOf(element))
    .filter(Boolean).flatMap(rootsIn) ];

const readPage = function() {
    const roots = rootsIn(document);
    const all = (selector) => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
    const text = roots.flatMap(root => Array.from(root.children)).filter(element => element.checkVisibility()).map(element => element.innerText ?? '').join('\n');
    return { roots, all, lines: text.split('\n').map(line => line.trim()).filter(Boolean) };
};

const labelOf = (control) => (control.getAttribute('aria-label') || control.innerText || control.value || control.title || control.querySelector('img')?.alt || '')
    .trim().replace(/\s+/g, ' ');
const addressOf = (control) => control.getAttribute('href') ?? '';
const signsOut = (control) => SIGN_OUT.test(labelOf(control)) || SIGN_OUT_ADDRESS.test(addressOf(control));
const signsIn = (control) => !signsOut(control) && (SIGN_IN.test(labelOf(control)) || SIGN_IN_ADDRESS.test(addressOf(control)));

// Whether the person can bring an element into view: on the page, and not cut off by what holds it, as an entry of a closed menu is.
const isInReach = function(element) {
    if (!isDrawn(element) || !element.checkVisibility()) {
        return false;
    }

    const { defaultView: view, documentElement: html, body } = element.ownerDocument;
    let { left, top, right, bottom } = element.getBoundingClientRect();
    const cut = (area) => ([ left, top, right, bottom ] = [ Math.max(left, area.left), Math.max(top, area.top), Math.min(right, area.right), Math.min(bottom, area.bottom) ]);
    let isFixed = false;
    for (let node = element; node; node = node.parentElement ?? node.getRootNode().host) {
        const { overflowX, overflowY, clipPath, position } = view.getComputedStyle(node);
        isFixed ||= position === 'fixed';
        if (clipPath !== 'none') {
            return false;
        }
        if (node !== html && node !== body && [ overflowX, overflowY ].some(overflow => [ 'hidden', 'clip' ].includes(overflow))) {
            cut(node.getBoundingClientRect());
        }
    }
    cut({ left: 0, right: html.clientWidth, top: isFixed ? 0 : -view.scrollY, bottom: isFixed ? view.innerHeight : html.scrollHeight - view.scrollY });
    return right - left >= SEEN_PX && bottom - top >= SEEN_PX && (view === window || isInReach(view.frameElement));
};

// Whether the line of a way to sign out has words that are neither the username nor another control's, which may name someone else.
const isBesideOther = function(control, username) {
    const { parentElement: parent } = control;
    const words = control.innerText.trim();
    const line = (words && parent?.innerText.split('\n').find(text => text.includes(words))) || '';
    const rest = Array.from(parent?.querySelectorAll(CONTROLS) ?? []).reduce((text, { innerText }) => text.replace(innerText.trim(), ''), line);
    return /\p{L}/u.test(rest) && !(username && rest.includes(username));
};

// The words on a page that say the site took a sign-up, outside links and buttons.
const signUpWords = ({ all, lines }, isShown) => (lines.some(line => CORRECTS.test(line)) ? [] : lines.filter(line => line.length <= SIGN_CHARS && SIGNED_UP.test(line)))
    .filter(line => all('*').some(element => element.textContent.length <= SIGN_CHARS * 2 && element.innerText?.trim() === line && isShown(element)
        && !element.closest(CONTROLS) && !element.querySelector(CONTROLS)));

/**
 * The signs on a page that the person is signed in, each by its words: a control to sign out, and after a sign-up what a site says once
 * it took one. isShown says which elements count as shown.
 */
const signsOn = (page, kind, isShown) => [ ...page.all(CONTROLS).filter(control => signsOut(control) && isShown(control)).map(control => labelOf(control) || addressOf(control)),
    ...(kind === 'new' ? signUpWords(page, isShown) : []) ].map(sign => sign.toLowerCase().slice(0, SIGN_CHARS));

const addressesIn = (texts) => [ ...new Set(texts.flatMap(text => text.match(ADDRESS) ?? []).map(address => address.toLowerCase())) ];

// Whether a page with a way to sign out shows someone else signed in: another address than the one sent, or other words beside it.
const showsOther = function({ all, lines }, username = '') {
    const controls = all(CONTROLS).filter(isDrawn);
    const waysOut = controls.filter(signsOut);
    const addresses = addressesIn([ ...lines, ...controls.map(labelOf) ]);
    return waysOut.length > 0 && (addresses.some(address => address !== username.toLowerCase()) || waysOut.some(control => isBesideOther(control, username)));
};

// Notes the page a login is sent from, to tell it from what the site shows next, and answers the signs it already had, which prove nothing.
kpxcAnswer.waitFor = function({ field, scope, button, kind }) {
    const page = readPage();
    kpxcAnswer.sent = { field, scope, button, lines: new Set(page.lines), marks: new Map(page.all(REFUSAL_MARKS).map(mark => [ mark, mark.textContent ])),
        signs: [ ...new Set(signsOn(page, kind, isDrawn)) ] };
    kpxcAnswer.carriedOn = false;
    kpxcAnswer.codeGiven = false;
    kpxcAnswer.watchLeaving();
    return kpxcAnswer.sent.signs;
};

/**
 * The one address the page names as the username a password is for, which the background holds against the one typed in a step before.
 * None when it shows another, offers a choice, or shows it only in a link or button, which may lead to another account.
 */
kpxcAnswer.namedAddress = function() {
    const { all, lines } = readPage();
    const controls = all(CONTROLS).filter(isDrawn);
    const inputs = all('input').filter(input => [ 'text', 'email' ].includes(input.type) && isDrawn(input));
    const addresses = addressesIn([ ...lines, ...inputs.map(input => input.value), ...controls.map(labelOf) ]);
    const holds = (text) => text.toLowerCase().includes(addresses[0]);
    if (addresses.length !== 1 || controls.some(control => holds(`${labelOf(control)} ${control.textContent}`)) || all(CHOICES).some(isDrawn)) {
        return '';
    }

    const isNamed = inputs.some(input => holds(input.value))
        || all('*').some(element => element.textContent.length <= SIGN_CHARS * 2 && holds(element.textContent) && isInReach(element));
    return isNamed ? addresses[0] : '';
};

/**
 * The addresses the page shows above a password, in its words or fields, or else in its links and buttons, where the person chooses among
 * them. The background names the login by them when it asks whether to save it; none of them makes it save one without asking.
 */
kpxcAnswer.namesAbove = function(field) {
    const { roots, all } = readPage();
    const { bottom } = field.getBoundingClientRect();
    const isAbove = (element) => element.checkVisibility() && isDrawn(element) && element.getBoundingClientRect().top < bottom;
    const [ words, choices ] = [ [], [] ];
    for (const root of roots.filter(root => (root.ownerDocument ?? root) === document)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            let element = walker.currentNode.parentElement;
            if (!walker.currentNode.data.includes('@') || !element || element.closest('script, style, noscript, textarea, option') || !isAbove(element)) {
                continue;
            }

            const choice = element.closest(`${CONTROLS}, ${CHOICES}`);
            // An address can be split into parts, each in its own element, so the whole line is read.
            while (!choice && element.parentElement && getComputedStyle(element).display.startsWith('inline')) {
                element = element.parentElement;
            }
            (choice ? choices : words).push(choice ? choice.innerText : Array.from(element.querySelectorAll(CONTROLS)).reduce((text, { innerText }) => text.replace(innerText, ' '), element.innerText));
        }
    }
    words.push(...all('input').filter(input => [ 'text', 'email' ].includes(input.type) && isAbove(input)).map(({ value }) => value));
    const isPerson = (address) => !SITE_ADDRESS.test(address);
    const [ said, offered ] = [ words, choices ].map(texts => addressesIn(texts).filter(isPerson));
    return said.length > 0 ? { said } : { offered };
};

const noteLeaving = () => (kpxcAnswer.leavingAt = performance.now());

kpxcAnswer.watchLeaving = function() {
    kpxcAnswer.leavingAt = -Infinity;
    window.addEventListener('beforeunload', noteLeaving, { once: true });
};

// Whether the page refuses the login: by an error status, a mark or words that were not there as it was sent.
const isRefused = function({ all }, fresh, isShort) {
    const { sent } = kpxcAnswer;
    const isMark = (mark) => !mark.matches('button, a, body, html') && isDrawn(mark) && sent?.marks.get(mark) !== mark.textContent
        && (mark.matches('[aria-invalid=true]') || (mark.textContent.trim() !== '' && !SUCCESS.test(mark.textContent)));
    return fresh.some(line => CHECKS.test(line) || (REFUSAL.test(line) && (isShort || LOGIN_WORDS.test(line)))) || all(REFUSAL_MARKS).some(isMark)
        || all('img[alt]').some(img => REFUSAL.test(img.alt) && LOGIN_WORDS.test(img.alt) && isDrawn(img))
        || (!sent && performance.getEntriesByType('navigation')[0]?.responseStatus >= 400);
};

const isCode = (input) => kpxcCodeFields.isCodeField(input);
kpxcAnswer.isNewsletter = (form) => NEWSLETTER.test(form?.textContent);

/**
 * What the page shows now for a login: a refusal, a form or a link to sign in wins over any sign that the person is signed in. offer
 * names the login's username, its kind and the signs the page it was sent from already had.
 */
kpxcAnswer.read = function({ username, kind, signs: signsBefore = [] } = {}) {
    const { sent } = kpxcAnswer;
    const page = readPage();
    const { all, lines } = page;
    const fresh = lines.filter(line => !sent?.lines.has(line));
    const isShort = lines.join('').length < SHORT_PAGE_CHARS;
    const refused = isRefused(page, fresh, isShort);
    const drawn = all('input').filter(isDrawn);
    // keypaste's own reading of fields does not reach into a frame's document, so any text field there counts as a sign-in's.
    const isFramed = (input) => input.ownerDocument !== document;
    const inputs = drawn.filter(input => !isFramed(input));

    if (drawn.some(input => isFramed(input) && [ 'text', 'email', 'tel', 'password' ].includes(input.type))
        || inputs.some(input => !isCode(input) && (input === sent?.field || input.type === 'password'))) {
        // The form left as it was sent is one whose site has not answered yet.
        const isUntouched = sent && inputs.includes(sent.field) && kpxcForm.holdsGiven(sent.field) && fresh.every(line => PASSING.test(line));
        return isUntouched && !refused ? Step.PASSING : Step.ASKS;
    }

    if (inputs.some(isCode)) {
        return Step.CODE;
    }

    const asksName = (input) => kpxcNewPassword.isNameField(input) && kpxcNewPassword.isMarkedUsername(input) && !kpxcAnswer.isNewsletter(input.form);
    if (refused || inputs.some(asksName) || all(CONTROLS).some(control => signsIn(control) && isDrawn(control))) {
        return Step.ASKS;
    }

    const isBusy = document.querySelector('meta[http-equiv=refresh i]')
        || (isShort && (lines.some(line => PASSING.test(line)) || all('[aria-busy=true], [role=progressbar], progress').some(isDrawn)));
    if (isBusy || fresh.length === 0) {
        return Step.PASSING;
    }

    // A frame of another site may hold a form keypaste cannot see.
    const isUnseen = (frame) => frame.contentDocument === null && isDrawn(frame) && frame.clientWidth >= FRAME_FORM_PX.width && frame.clientHeight >= FRAME_FORM_PX.height;
    const before = [ ...signsBefore, ...(sent?.signs ?? []) ];
    const isClear = !all('iframe, frame').some(isUnseen) && !showsOther(page, username)
        && signsOn(page, kind, isInReach).some(sign => !before.includes(sign));
    return isClear ? Step.SIGNED_IN : Step.UNCLEAR;
};

/**
 * Watches the page for changes, so that it is read again only after one: isDue says whether it changed since the last look, once the
 * time given and twenty times what the last look took have passed.
 */
kpxcAnswer.watchChanges = function() {
    const options = { attributes: true, childList: true, subtree: true, characterData: true };
    let changed = true;
    let lookedAt = -Infinity;
    let tookMs = 0;
    const observer = new MutationObserver(() => (changed = true));
    return {
        isDue: (ms) => changed && performance.now() - lookedAt >= Math.max(ms, tookMs * 20),
        read: (offer) => {
            changed = false;
            lookedAt = performance.now();
            rootsIn(document).forEach(root => observer.observe(root, options));
            const step = kpxcAnswer.read(offer);
            tookMs = performance.now() - lookedAt;
            return step;
        },
        stop: () => observer.disconnect(),
    };
};

const carryOn = function() {
    if (kpxcAnswer.isAwaited && !kpxcAnswer.carriedOn) {
        kpxcAnswer.carriedOn = true;
        sendMessage('login_stayed');
    }
};

// Whether the person gives a page its one-time code: types in its field, or sends its form.
const givesCode = function(e, target) {
    const isField = target instanceof HTMLInputElement;
    const holdsCode = (isField && isCode(target)) || Array.from(target.closest?.('form')?.querySelectorAll('input') ?? []).some(isCode);
    return holdsCode && (e.type === 'pointerdown' ? target.closest('button, input')?.type === 'submit' : isField && (e.type === 'input' ? isCode(target) : e.key === 'Enter'));
};

// The person pressing or typing something on a page that still asks for the login may sign in another way, and leaving a page that asks
// for a code by anything but its form gives no code, so what the site shows next no longer says that this login was right.
for (const event of [ 'pointerdown', 'keydown', 'input' ]) {
    document.addEventListener(event, e => {
        if (!e.isTrusted || !kpxcAnswer.isAwaited || kpxcAnswer.carriedOn) {
            return;
        }

        const target = e.composedPath()[0];
        const { sent } = kpxcAnswer;
        const isResend = event === 'keydown' ? e.key === 'Enter' && target instanceof HTMLInputElement && (target.form ?? document) === sent?.scope
            : Boolean(sent?.button?.contains(target));
        if (isResend || (event === 'keydown' && (e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.key.length > 1 && ![ 'Enter', 'Escape' ].includes(e.key))))) {
            return;
        }

        if (givesCode(e, target)) {
            if (!kpxcAnswer.codeGiven) {
                kpxcAnswer.codeGiven = true;
                sendMessage('code_awaited', [ false ]);
            }
            return;
        }

        const isPress = event !== 'input' && (e.key === 'Escape' || Boolean(target.closest?.(CONTROLS)));
        const step = isPress && sent && isDrawn(sent.field) ? Step.ASKS : event === 'input' ? undefined : kpxcAnswer.read();
        if (step === Step.ASKS || (step === Step.CODE && isPress)) {
            carryOn();
        }
    }, true);
}

// Going back leaves a page unanswered too. A browser that can't tell it from a script's move within the page asks after either.
if (window.navigation) {
    window.navigation.addEventListener('navigate', e => e.navigationType === 'traverse' && carryOn());
} else {
    window.addEventListener('popstate', carryOn);
}
window.addEventListener('pageshow', e => e.persisted && carryOn());
