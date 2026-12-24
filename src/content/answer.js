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
// on a page that still asked for it, after which it is only asked about.
kpxcAnswer.isAwaited = window.self === window.top;
kpxcAnswer.carriedOn = false;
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

const SIGN_OUT = only('(sign|log)[ -]?(out|off)( .{1,40})?', 'abmelden', 'ausloggen', 'cerrar sesión', 'salir', '(se )?déconnecter', 'déconnexion',
    'esci', 'disconnetti(ti)?', 'sair', '(terminar|encerrar) sessão', 'uitloggen', 'afmelden', 'wyloguj( się)?', 'logga ut', 'log(g)? (ud|ut)',
    'выйти', 'выход', 'çıkış( yap)?', 'ログアウト', 'サインアウト', '로그아웃', '退出(登录)?', '登出');
const SIGN_OUT_ADDRESS = /[/_.-](sign|log)[-_]?(out|off)(?![a-z])/i;
const SIGN_IN = startingWith('((back|return|go) to |please )?(sign|log)[ -]?(in|on)(?! (activity|history|and|&|alerts|settings))', 'sign[ -]?up', 'register', 'create (an |your )?account',
    'forgot(ten)? (your |my )?password', 'anmelden', 'einloggen', 'registrieren', 'iniciar sesión', 'acceder', 'registrarse', '(se )?connecter', 'connexion', 's[\'’]inscrire',
    'accedi', 'registrati', 'entrar', 'iniciar sessão', 'inloggen', 'aanmelden', 'zaloguj', 'logga in', 'log(g)? (ind|inn)', 'войти', 'giriş', 'ログイン', 'サインイン', '로그인', '登录', '登入');
const SIGN_IN_ADDRESS = /[/_.-](sign|log)[-_]?(in|on)(?![a-z])/i;
const ACCOUNT = only('((open|view|your|my|the) )*(account|profile|user)( (navigation|settings|options|overview|home|details))?( menu)?',
    '(mein|ihr) (konto|profil)', 'mi (cuenta|perfil)', '(mon|votre) (compte|profil)', '(il mio|mio) (account|profilo)', '(minha conta|meu perfil)', 'mijn (account|profiel)',
    'moje konto', 'mitt konto', 'min (konto|profil|profile)', 'личный кабинет', 'мой профиль', 'hesabım', 'マイページ', 'アカウント', '내 계정', '我的(账户|帐户|账号)');
const GREETING = 'hi|hello|hey|welcome( back)?|(signed|logged) in as|hallo|willkommen( zurück)?|angemeldet als|hola|bienvenid[oa]|bonjour|bienvenue|ciao|benvenut[oa]|olá|bem-vind[oa]|welkom|witaj|привет';
// What a site says once it took a sign-up. "Welcome to" heads the pages of people who are not signed in too.
const SIGNED_UP = [ holding('(check|verify|confirm) your (e-?mail|inbox)( address)?', 'account (has been |was |is )?(created|ready)', 'thank(s| you) for (signing up|registering|joining)',
    'konto (wurde )?(erstellt|angelegt)', 'cuenta creada', 'compte (a été )?créé', 'account creato', 'conta criada'), startingWith(`(${GREETING})(?=[ ,!.]|$)(?! to)`) ];

const REFUSAL = holding('incorrect', 'invalid', 'wrong', 'fail(ed|ure)?', 'error', 'denied', 'expired', 'unsuccessful', 'locked', 'blocked', 'suspended', 'disabled', 'try again', 'too many',
    'no (such )?(account|user)', 'not (correct|found|match|recogni[sz]ed|registered|valid)', 'doesn[\'’]t (match|exist)', '(cannot|can[\'’]t|couldn[\'’]t|unable to) (find|log|sign|verify)', 'already (exists|in use|registered|taken|used)', 'falsch(es|er|e)?', 'ungültig(es|er|e)?', 'gesperrt', 'incorrect[oa]s?', 'incorrecte?', 'inválid[oa]s?', 'invalide',
    'erreur', 'errat[oa]', 'non valid[oa]', 'onjuist(e)?', 'ongeldig(e)?', 'nieprawidłow[yea]', 'неверн(ый|ая|ое)');
// What a refusal is about, without which its words are read as a page's own, such as "3 builds failed".
const LOGIN_WORDS = holding('pass(word|code|wort)', 'kennwort', 'contraseña', 'mot de passe', 'senha', 'wachtwoord', 'hasło', 'пароль', 'user ?name', 'user', 'e-?mail', 'account', 'credentials', 'details', 'konto', 'cuenta', 'compte',
    'benutzername', 'usuario', 'identifiant', '(log|sign)[ -]?(in|up)', 'try again');
const PASSING = /…$|\.\.\.$|^(loading|redirecting|please wait|one moment|just a moment|((signing|logging) (you )?in)|processing|verifying|checking)\b/i;
const SUCCESS = holding('success(fully)?', 'welcome', '(signed|logged) in');
const NEWSLETTER = /subscri|newsletter/i;

// Marks a page puts on a refusal in any language.
const REFUSAL_MARKS = '[role=alert], [role=alertdialog], [aria-invalid=true], [class*=error i], [id*=error i], [class*=invalid i], [class*=alert-danger i]';
const CONTROLS = 'a, button, summary, [role=button], [role=link], [role=menuitem], input[type=submit], input[type=button]';

// A page with less to say than this has nothing but its refusal to be read for, or nothing but that it is busy.
const SHORT_PAGE_CHARS = 300;
// Sign lines and labels are short; a longer one is prose.
const SIGN_CHARS = 80;
// Shorter names turn up on a page by chance.
const NAME_CHARS = 4;
const NAME_PART_CHARS = 5;
// A frame of another site smaller than this has no room for a form.
const FRAME_FORM_PX = { width: 150, height: 100 };

//--------------------------------------------------------------------------
// Reading the page
//--------------------------------------------------------------------------

const isDrawn = (element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility === 'visible' && !kpxcForm.isFaded(element);
};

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

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

// Whether a line is a username alone or a greeting to it, since any other sentence with it may be a refusal, as "No account for dana" is.
const namesPerson = function(username) {
    const names = [ [ username, NAME_CHARS ], [ username.includes('@') ? username.split('@')[0] : '', NAME_PART_CHARS ] ]
        .filter(([ name, least ]) => name.length >= least).map(([ name ]) => escaped(name));
    return names.length > 0 ? new RegExp(`^((${GREETING})[,:]? )?@?(${names.join('|')})[.!]?$`, 'iu') : null;
};

/**
 * The signs on a page that the person is signed in, each by its words: a control to sign out, one for their account, their username,
 * and after a sign-up what a site says once it took one.
 */
const signsOn = function({ all, lines }, { username = '', kind = '' }) {
    const named = namesPerson(username);
    const isSign = (line) => line.length <= SIGN_CHARS && (named?.test(line) || (kind === 'new' && !REFUSAL.test(line) && SIGNED_UP.some(words => words.test(line))));
    return [ ...all(CONTROLS).filter(control => (signsOut(control) || ACCOUNT.test(labelOf(control))) && isDrawn(control)).map(control => labelOf(control) || addressOf(control)),
        ...lines.filter(isSign) ].map(sign => sign.toLowerCase().slice(0, SIGN_CHARS));
};

// Notes the page a login is sent from, to tell it from what the site shows next, and answers the signs it already had, which prove nothing.
kpxcAnswer.waitFor = function({ field, scope, button, username, kind }) {
    const page = readPage();
    kpxcAnswer.sent = { field, scope, button, lines: new Set(page.lines), marks: new Map(page.all(REFUSAL_MARKS).map(mark => [ mark, mark.textContent ])),
        signs: [ ...new Set(signsOn(page, { username, kind })) ] };
    kpxcAnswer.carriedOn = false;
    kpxcAnswer.watchLeaving();
    return kpxcAnswer.sent.signs;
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
    return fresh.some(line => REFUSAL.test(line) && (isShort || LOGIN_WORDS.test(line))) || all(REFUSAL_MARKS).some(isMark)
        || all('img[alt]').some(img => REFUSAL.test(img.alt) && LOGIN_WORDS.test(img.alt) && isDrawn(img))
        || (!sent && performance.getEntriesByType('navigation')[0]?.responseStatus >= 400);
};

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
    const isCode = (input) => kpxcCodeFields.isCodeField(input);

    if (drawn.some(input => isFramed(input) && [ 'text', 'email', 'tel', 'password' ].includes(input.type))
        || inputs.some(input => !isCode(input) && (input === sent?.field || input.type === 'password'))) {
        // The form left as it was sent is one whose site has not answered yet.
        const isUntouched = sent && inputs.includes(sent.field) && kpxcForm.holdsGiven(sent.field) && fresh.every(line => PASSING.test(line));
        return isUntouched && !refused ? Step.PASSING : Step.ASKS;
    }

    if (inputs.some(isCode)) {
        return Step.CODE;
    }

    const asksName = (input) => kpxcNewPassword.isNameField(input) && kpxcNewPassword.isMarkedUsername(input) && !NEWSLETTER.test(input.form?.textContent);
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
    return !all('iframe, frame').some(isUnseen) && signsOn(page, { username, kind }).some(sign => !before.includes(sign)) ? Step.SIGNED_IN : Step.UNCLEAR;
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

// The person pressing or typing something on a page that still asks for the login may sign in another way, so what the site shows next
// no longer says that this login was right.
for (const event of [ 'pointerdown', 'keydown' ]) {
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

        const isElsewhere = Boolean(sent && isDrawn(sent.field) && target.closest?.(CONTROLS));
        if (isElsewhere || kpxcAnswer.read() === Step.ASKS) {
            kpxcAnswer.carriedOn = true;
            sendMessage('login_stayed');
        }
    }, true);
}
