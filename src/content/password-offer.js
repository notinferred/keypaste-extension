'use strict';

// How long a slider rests before keypaste is asked for a password of its new length.
const ADJUST_PAUSE_MS = 150;
// The lengths the sliders cover; the number beside each goes on to what keypaste makes.
const SLIDER_LENGTH = 64;
const SLIDER_WORDS = 12;
const LENGTHS = { min: 8, max: 256 };
const WORDS = { min: 6, max: 32 };
// The strength that fills the meter, and where keypaste rates a password good and strong.
const FULL_BITS = 128;
const GOOD_BITS = 64;
const STRONG_BITS = 100;

const KINDS = {
    upper: { shown: 'A–Z', name: 'generatorUpper', in: /[A-Z]/ },
    lower: { shown: 'a–z', name: 'generatorLower', in: /[a-z]/ },
    digits: { shown: '0–9', name: 'generatorDigits', in: /[0-9]/ },
    symbols: { shown: '!@#', name: 'generatorSymbols', in: /[^A-Za-z0-9]/ },
};
const SEPARATORS = { '.': 'generatorPoint', '_': 'generatorLine', ',': 'generatorComma' };

const START = Object.freeze({ passphrase: false, length: 20, upper: true, lower: true, digits: true, symbols: true, noLookalikes: false,
    words: 6, separator: '.', capitals: false, number: false });

// The states of a password that is made but not in the page.
const NOT_IN = [ 'not-taken', 'page-changed' ];

const clamp = (value, { min, max }) => Math.min(max, Math.max(min, value));

/**
 * What a new-password field's icon opens: a password keypaste made to the field's rules, with Apply and Close. Its length and characters
 * open in the same popup, and More adds its strength and passphrases. Apply fills the password and its confirmation and has keypaste keep
 * a draft login with it. keypaste keeps a password only once it is applied or copied; the popup drops it when it closes. Chosen in the
 * menu, it opens on any field: one that shows what is typed asks first, and where nothing can be filled Copy takes Apply's place.
 */
class PasswordOffer extends Autocomplete {
    constructor() {
        super();
        this.offer = { state: 'asking' };
        this.form = undefined;
        this.minWidth = 320;
        this.label = tr('generatorTitle');
    }

    async open(field, { chosen = false } = {}) {
        // Before what this opening starts with, since showing a list closes the one that is open.
        this.closeList();
        this.chosen = chosen;
        this.form = this.formFor(field);
        this.type = field.type;
        this.canFill = field instanceof HTMLInputElement && !field.readOnly && !field.disabled;
        this.settings = { ...START };
        this.level = 'ready';
        this.told = '';
        this.offer = { state: 'asking' };
        if (!this.canFill && !navigator.clipboard) {
            this.offer = { state: 'no-way-out' };
        } else if (this.canFill && this.type !== 'password') {
            this.offer = { state: 'readable' };
        }
        await this.showList(field);
        if (![ 'no-way-out', 'readable' ].includes(this.offer.state)) {
            await this.generate();
        }
    }

    ensureContainer(field) {
        const drawn = Boolean(this.wrapper);
        super.ensureContainer(field);
        if (drawn) {
            return;
        }

        this.container.classList.add('kpxcAutocomplete-container--popup');
        this.container.setAttribute('role', 'dialog');
        this.container.setAttribute('aria-label', this.label);
        this.list.removeAttribute('role');
        this.list.removeAttribute('aria-label');
        this.container.addEventListener('keydown', e => this.keyInside(e));
        // What is typed in the popup is not the page's; a listener of the page's own would take a digit for a shortcut.
        // Nor is the focus, which a page's dialog that keeps it would take back.
        for (const event of [ 'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'pointerdown', 'mousedown', 'focusin', 'focusout' ]) {
            this.container.addEventListener(event, e => e.stopPropagation());
        }
        this.container.addEventListener('pointerdown', e => e.target.closest('button') && this.holdPress());
        this.container.addEventListener('focusin', () => (this.hasKeyboard = true));
        this.container.addEventListener('focusout', e => (this.hasKeyboard &&= !e.relatedTarget || this.container.contains(e.relatedTarget)));
    }

    // While a button is pressed no answer redraws the popup, which would take the button away before its click.
    holdPress() {
        this.pressed = new Promise(resolve => {
            const release = () => setTimeout(resolve);
            for (const event of [ 'pointerup', 'pointercancel' ]) {
                window.addEventListener(event, release, { capture: true, once: true });
            }
        });
    }

    // The popup has the keyboard also while a redraw or a press left it on nothing, and not once the page took it.
    get holdsKeyboard() {
        return Boolean(this.shadowRoot?.activeElement) || (this.hasKeyboard && document.activeElement === document.body);
    }

    // Close gives nothing away, so it counts however short the popup has been seen as it is.
    isGenuine(e, element) {
        return (e.isTrusted && element === this.part('close')) || super.isGenuine(e, element);
    }

    // As wide as it is drawn, whatever the field's width.
    widthsFor() {
        return { least: this.minWidth, most: this.minWidth };
    }

    // The fields Apply fills: the one asked in, with its confirmation or the new password it repeats, where the page shows neither as text
    // and the other holds nothing of its own, since sites mark unrelated secrets as new passwords too. tried is a password Apply put in before.
    formFor(field, { tried } = {}) {
        const { newField, confirmField } = kpxcNewPassword.formOf(field);
        if (field !== newField && field !== confirmField) {
            return { newField: field };
        }

        const other = field === newField ? confirmField : newField;
        const takesBoth = [ newField, confirmField ].every(input => input?.getLowerCaseAttribute('type') === 'password')
            && kpxcNewPassword.sharesPassword(other, field) && [ '', field.value, tried ].includes(other.value);
        return takesBoth ? { newField, confirmField } : { newField: field };
    }

    // The settings as keypaste reads them: words of its fixed list.
    settingsText() {
        const { passphrase, length, words, separator, capitals, number, noLookalikes } = this.settings;
        if (passphrase) {
            return [ 'passphrase', `words=${words}`, `separator=${separator}`, capitals && 'capitals', number && 'number' ].filter(Boolean).join(' ');
        }

        return [ 'password', `length=${length}`, ...Object.keys(KINDS).filter(kind => this.settings[kind]), noLookalikes && 'no-lookalikes' ].filter(Boolean).join(' ');
    }

    // Asks keypaste for a password to the field's rules and the settings; a locked keypaste asks the person to unlock only once they
    // pressed Unlock, and then answers. Only the last one asked for is shown.
    async generate({ unlock = false } = {}) {
        clearTimeout(this.adjusting);
        // Taking a typed number out of a closing popup still reports it changed.
        if (!this.isOpen()) {
            return;
        }

        const field = this.input;
        const asked = this.asked = Symbol('asked');
        this.waiting = true;
        const asking = sendMessage('generate_password', [ await kpxcNewPassword.rulesOf(this.form.newField), this.settingsText(), ...(unlock ? [ { unlock } ] : []) ])
            .catch(() => undefined);
        const answer = await (unlock ? asking : kpxc.answerInTime(asking)) ?? { state: 'refused' };
        await this.pressed;
        if (this.input !== field || this.asked !== asked) {
            return;
        }

        this.waiting = false;
        const adjustable = this.offer.adjustable;
        this.offer = unlock && answer.state === 'not-running' ? { state: 'still-closed' } : { ...answer };
        if (answer.state === 'done') {
            this.takeLimits(answer.limits ?? '');
        } else if (adjustable && answer.state === 'refused') {
            // The settings stay open, so what this site can't take can be changed.
            this.offer = { state: 'refused', adjustable, limits: answer.limits };
            this.told = tr(this.settings.passphrase ? 'generatorPassphraseRefused' : 'generatorRefused');
        }
        this.draw();
        this.updatePosition();
    }

    // Shows the settings as keypaste could follow them: a length the site takes, and each kind of character the password came with.
    takeLimits(said) {
        const parts = said.split(' ').filter(Boolean);
        const number = name => Number(parts.find(part => part.startsWith(`${name}=`))?.slice(name.length + 1)) || undefined;
        this.limits = parts.length === 0 ? undefined : { min: number('min'), max: number('max'), kinds: Object.keys(KINDS).filter(kind => parts.includes(kind)) };
        this.told = '';
        if (this.settings.passphrase) {
            return;
        }

        this.settings.length = this.offer.password.length;
        const back = Object.keys(KINDS).filter(kind => !this.settings[kind] && KINDS[kind].in.test(this.offer.password));
        for (const kind of back) {
            this.settings[kind] = true;
        }
        if (back.length > 0) {
            this.told = tr('generatorNeeds', [ this.kindsSaid(back) ]);
        }
    }

    kindsSaid(kinds) {
        const letters = kinds.includes('upper') && kinds.includes('lower');
        const names = [ ...letters ? [ tr('generatorLetters') ] : [], ...kinds.filter(kind => !letters || ![ 'upper', 'lower' ].includes(kind)).map(kind => tr(`${KINDS[kind].name}Said`)) ];
        return names.length < 2 ? names.join('') : tr('generatorAnd', [ names.slice(0, -1).join(', '), names.at(-1) ]);
    }

    // What the site takes, where that leaves something out.
    limitsSaid() {
        const { min, max, kinds } = this.limits ?? { kinds: Object.keys(KINDS) };
        const all = kinds.length === Object.keys(KINDS).length;
        const least = min > LENGTHS.min ? min : undefined;
        if (all && !least && !max) {
            return '';
        }

        const what = all ? tr('generatorCharacters') : this.kindsSaid(kinds);
        if (max) {
            return min ? tr('generatorTakesBetween', [ min, max, what ]) : tr('generatorTakesUpTo', [ max, what ]);
        }
        return least ? tr('generatorTakesAtLeast', [ least, what ]) : tr('generatorTakesOnly', [ what ]);
    }

    get canApply() {
        return [ 'done', ...NOT_IN ].includes(this.offer.state) && !this.waiting && !this.keeping;
    }

    draw() {
        const { holdsKeyboard } = this;
        const focused = this.shadowRoot.activeElement?.dataset.part;
        this.choices = [];
        this.index = -1;
        this.header.replaceChildren();
        this.putBody(this.drawBody());
        this.footer.replaceChildren(this.drawActions());
        this.followOffer();
        if (holdsKeyboard) {
            (this.part(focused) ?? this.first() ?? this.part('close'))?.focus({ preventScroll: true });
        }

        // What the open popup now says must itself be seen before an act on it counts.
        this.sight.check({ restart: true });
    }

    // Puts the body in place around a slider the pointer still holds or a number being typed, which a new one would take from the person.
    putBody(body) {
        const held = this.sliding && this.part(this.sliding)?.parentElement;
        const at = held ? body.findIndex(row => row.querySelector(`[data-part="${this.sliding}"]`)) : -1;
        if (at < 0) {
            this.list.replaceChildren(...body);
            return;
        }

        [ ...this.list.children ].filter(row => row !== held).forEach(row => row.remove());
        held.before(...body.slice(0, at));
        held.after(...body.slice(at + 1));
    }

    part(name) {
        return this.container.querySelector(`[data-part="${name}"]`);
    }

    drawBody() {
        const { state, adjustable } = this.offer;
        if (NOT_IN.includes(state)) {
            return [ this.drawNotice(this.noticeRow(state)) ];
        }

        if (state !== 'done' && !adjustable) {
            return [ this.drawStatus(this.statusRow(state)) ];
        }

        const body = [ this.drawValue() ];
        if (this.level === 'more') {
            body.push(this.drawStrength(), this.drawTabs());
        }
        if (this.level !== 'ready') {
            body.push(...this.settings.passphrase ? this.drawPassphrase() : this.drawPassword());
        }
        const note = this.settings.passphrase ? '' : this.limitsSaid();
        if (note) {
            body.push(kpxcUI.createElement('div', 'kpxcPopup-note', {}, note));
        }
        if (this.told) {
            body.push(kpxcUI.createElement('div', `kpxcPopup-note${state === 'done' && !this.failed ? '' : ' kpxcPopup-note--problem'}`, { role: 'alert' }, this.told));
        }
        if (this.level === 'ready' && adjustable) {
            body.push(this.link('settings', tr('generatorChange'), () => this.goTo('settings')));
        }
        return body;
    }

    // Why the password did not go in, with the ways on, and never the password itself.
    noticeRow(state) {
        const again = { text: tr('loginListTryAgain'), act: state === 'not-taken' ? 'apply' : 'reopen' };
        const copy = navigator.clipboard ? { text: tr('generatorCopyPassword'), act: 'copy' } : { text: tr('loginListOpenKeypaste'), act: 'open' };
        return { icon: 'alert-triangle', title: tr(state === 'not-taken' ? 'generatorNotTaken' : 'generatorPageChanged'), buttons: [ { ...copy, primary: true }, again ],
            text: this.told || tr(navigator.clipboard ? 'generatorCopyAndPaste' : 'generatorInHistory') };
    }

    statusRow(state) {
        return {
            asking: { icon: 'key', text: tr('generatorAsking') },
            unlocking: { icon: 'lock', text: tr('unlockingInKeypaste') },
            locked: { icon: 'lock', text: tr('loginListKeypasteLocked') },
            disconnected: { icon: 'alert-triangle', text: tr('errorNotConnected'), button: tr('loginListTryAgain'), act: 'another' },
            'not-answering': { icon: 'alert-triangle', text: tr('loginListNotAnswering'), button: tr('loginListTryAgain'), act: 'another' },
            opening: { icon: 'lock', text: tr('openingKeypaste') },
            'not-running': { icon: 'alert-triangle', text: tr('popupNotRunning'), button: tr('loginListOpenKeypaste'), act: 'unlock' },
            'still-closed': { icon: 'alert-triangle', text: tr('loginListNotRunning'), button: tr('loginListTryAgain'), act: 'another' },
            unpaired: { icon: 'info', text: tr('loginListNotPaired'), button: tr('loginListPair'), act: 'pair' },
            readable: { icon: 'alert-triangle', text: tr('generatorReadable') },
            'no-way-out': { icon: 'info', text: this.told || tr('generatorNoWayOut'), button: tr('loginListOpenKeypaste'), act: 'open' },
        }[state] ?? { icon: 'alert-triangle', text: tr('generatorNoneMade'), button: tr('loginListTryAgain'), act: 'another' };
    }

    drawValue() {
        const box = kpxcUI.createElement('div', `kpxcPopup-value${this.level === 'ready' ? '' : ' kpxcPopup-value--steady'}`);
        const text = kpxcUI.createElement('div', 'kpxcPopup-value__text', { 'data-part': 'value', tabindex: '0', role: 'group', 'aria-label': tr('generatorValue') });
        // Drawn by the stylesheet from an attribute, since a page can search the text of a closed shadow root, and select and read it.
        // Each run in its own colour, and a passphrase breaks after what stands between its words.
        for (const [ run ] of (this.offer.password ?? '').matchAll(/[A-Za-z]+|[0-9]+|[^A-Za-z0-9]/g)) {
            const kind = /[0-9]/.test(run) ? 'digit' : /[A-Za-z]/.test(run) ? 'letter' : 'symbol';
            text.append(kpxcUI.createElement('span', `kpxcPopup-run kpxcPopup-${kind}`, { 'data-run': run }));
            if (this.settings.passphrase && run === this.settings.separator) {
                text.append(document.createElement('wbr'));
            }
        }

        box.append(text, this.button({ part: 'another', icon: 'refresh-cw', label: tr('generatorAnother'), act: 'another' }));
        // A page that isn't secure has no clipboard to write to.
        if (navigator.clipboard && this.canFill) {
            box.append(this.button({ part: 'copy', icon: 'copy', label: tr('generatorCopy'), act: 'copy' }));
        }
        return box;
    }

    drawStrength() {
        const { bits } = this.offer;
        const box = kpxcUI.createElement('div', 'kpxcPopup-strength');
        if (bits === undefined) {
            return box;
        }

        const level = bits >= STRONG_BITS ? 'Strong' : bits >= GOOD_BITS ? 'Good' : 'Weak';
        const bar = kpxcUI.createElement('div', 'kpxcPopup-meter', { 'aria-hidden': 'true' });
        const filled = kpxcUI.createElement('div', `kpxcPopup-meter__${level.toLowerCase()}`);
        filled.style.width = `${Math.min(100, bits / FULL_BITS * 100)}%`;
        bar.append(filled);
        const words = kpxcUI.createElement('div', 'kpxcPopup-strength__words');
        words.append(kpxcUI.createElement('span', '', {}, tr('generatorQuality', [ tr(`generator${level}`) ])), kpxcUI.createElement('span', '', {}, tr('generatorBits', [ bits ])));
        box.append(bar, words);
        return box;
    }

    drawTabs() {
        const tabs = kpxcUI.createElement('div', 'kpxcPopup-chips', { role: 'radiogroup', 'aria-label': tr('generatorTitle') });
        for (const passphrase of [ false, true ]) {
            const name = passphrase ? 'passphrase' : 'password';
            tabs.append(this.chip(name, tr(passphrase ? 'generatorPassphrase' : 'generatorPassword'), { role: 'radio', on: this.settings.passphrase === passphrase }, () => this.change({ passphrase })));
        }
        return tabs;
    }

    drawPassword() {
        const { min, max, kinds } = this.limits ?? {};
        const range = { min: Math.max(min ?? 0, LENGTHS.min), max: Math.min(max ?? LENGTHS.max, LENGTHS.max) };
        const chips = kpxcUI.createElement('div', 'kpxcPopup-chips', { role: 'group', 'aria-label': tr('generatorCharactersUse') });
        for (const [ kind, { shown, name } ] of Object.entries(KINDS)) {
            const refused = kinds !== undefined && !kinds.includes(kind);
            chips.append(this.chip(kind, shown, { role: 'checkbox', on: this.settings[kind] && !refused, disabled: refused, label: tr(name) }, () => this.change({ [kind]: !this.settings[kind] })));
        }

        const body = [ this.slider('length', tr('generatorLengthLabel'), range, SLIDER_LENGTH), this.row(tr('generatorCharactersUse'), chips) ];
        return this.level === 'more' ? [ ...body, this.check('noLookalikes', tr('generatorNoLookalikes')) ] : body;
    }

    drawPassphrase() {
        const chips = kpxcUI.createElement('div', 'kpxcPopup-chips', { role: 'radiogroup', 'aria-label': tr('generatorBetween') });
        for (const [ separator, name ] of Object.entries(SEPARATORS)) {
            chips.append(this.chip(name, separator, { role: 'radio', on: this.settings.separator === separator, label: tr(name) }, () => this.change({ separator })));
        }
        return [ this.slider('words', tr('generatorWords'), WORDS, SLIDER_WORDS), this.row(tr('generatorBetween'), chips),
            this.check('capitals', tr('generatorCapitals')), this.check('number', tr('generatorNumber')) ];
    }

    drawActions() {
        const actions = kpxcUI.createElement('div', 'kpxcPopup-actions');
        const showsSettings = this.offer.state === 'done' || this.offer.adjustable && !NOT_IN.includes(this.offer.state);
        if (this.level === 'settings' && showsSettings) {
            actions.append(this.link('more', tr('generatorMore'), () => this.goTo('more')));
        }
        actions.append(kpxcUI.createElement('span', 'kpxcPopup-actions__space'), this.button({ part: 'close', text: tr('generatorClose'), act: 'close' }));
        if (this.offer.state === 'readable') {
            actions.append(this.button({ part: 'make', text: tr('contextMenuMakePassword'), act: 'another', primary: true }));
        } else if (this.offer.state === 'locked') {
            actions.append(this.button({ part: 'unlock', text: tr('loginListUnlock'), act: 'unlock', primary: true }));
        } else if (showsSettings && !this.canFill) {
            actions.append(this.button({ part: 'copy', text: tr('generatorCopyShort'), label: tr('generatorCopy'), act: 'copy', primary: true }));
        } else if (showsSettings) {
            const fills = tr(this.form.confirmField ? 'generatorFillsBoth' : 'generatorFillsOne');
            actions.append(this.button({ part: 'apply', text: tr('generatorApply'), label: `${tr('generatorApply')}, ${fills}`, act: 'apply', primary: true }));
        }
        return actions;
    }

    row(label, control) {
        const row = kpxcUI.createElement('div', 'kpxcPopup-row');
        row.append(kpxcUI.createElement('span', 'kpxcPopup-row__label', {}, label), control);
        return row;
    }

    // What a genuine click answers, as a list's rows are: the password leaves the popup only by one of these.
    button({ part, icon, text = '', label = text, act, primary = false }) {
        const button = kpxcUI.createElement('button', icon ? 'kpxcPopup-icon' : `kpxcAutocomplete-button${primary ? ' kpxcAutocomplete-button--primary' : ''}`,
            { type: 'button', 'data-part': part, 'aria-label': label }, text);
        if (icon) {
            button.append(createIcon(icon));
            button.title = label;
        }
        // The page's field keeps the keyboard when the pointer presses a button, and a number still being typed is taken before the press counts.
        button.addEventListener('mousedown', e => {
            e.preventDefault();
            if (this.sliding && act !== 'close') {
                this.shadowRoot.activeElement?.blur();
            }
        });
        return this.answering(button, button, { kind: 'button', text, label, act, primary });
    }

    link(part, text, go) {
        const link = kpxcUI.createElement('button', 'kpxcPopup-link', { type: 'button', 'data-part': part }, text);
        link.addEventListener('click', e => e.isTrusted && go());
        return link;
    }

    chip(part, text, { role, on, disabled = false, label = text }, press) {
        const chip = kpxcUI.createElement('button', 'kpxcPopup-chip', { type: 'button', 'data-part': part, role, 'aria-checked': String(on), 'aria-label': label }, text);
        chip.title = label;
        chip.disabled = disabled;
        chip.addEventListener('click', e => e.isTrusted && !(role === 'radio' && on) && press());
        return chip;
    }

    check(name, text) {
        const label = kpxcUI.createElement('label', 'kpxcPopup-check');
        const box = kpxcUI.createElement('input', '', { type: 'checkbox', 'data-part': name });
        box.checked = this.settings[name];
        box.addEventListener('change', e => e.isTrusted && this.change({ [name]: box.checked }));
        label.append(box, kpxcUI.createElement('span', '', {}, text));
        return label;
    }

    // A slider with its number, which typing takes further than the slider goes.
    slider(name, text, range, reach) {
        const row = kpxcUI.createElement('div', 'kpxcPopup-row');
        const value = this.settings[name];
        const top = Math.max(range.min, Math.min(reach, range.max));
        const slide = kpxcUI.createElement('input', 'kpxcPopup-slider', { type: 'range', min: range.min, max: top, step: 1, 'aria-label': text, 'data-part': `${name}-slider` });
        const typed = kpxcUI.createElement('input', 'kpxcPopup-number', { type: 'number', min: range.min, max: range.max, step: 1, 'aria-label': text, 'data-part': `${name}-number` });
        const show = shown => {
            slide.value = shown;
            slide.style.backgroundSize = `${top === range.min ? 100 : (slide.value - range.min) / (top - range.min) * 100}% 3px, 100% 3px`;
        };
        show(value);
        typed.value = value;
        slide.addEventListener('pointerdown', () => (this.sliding = slide.dataset.part));
        for (const end of [ 'pointerup', 'pointercancel', 'change' ]) {
            slide.addEventListener(end, () => (this.sliding = undefined));
        }
        slide.addEventListener('input', e => {
            if (e.isTrusted) {
                typed.value = slide.value;
                show(slide.value);
                this.change({ [name]: Number(slide.value) }, { rest: true });
            }
        });
        const taken = () => clamp(Math.round(Number(typed.value)) || this.settings[name], range);
        typed.addEventListener('input', e => {
            if (!e.isTrusted) {
                return;
            }

            this.sliding = typed.dataset.part;
            if (Number(typed.value) === taken()) {
                show(taken());
                this.change({ [name]: taken() }, { rest: true });
            } else {
                // Half a number: what is on screen no longer is what the person asks for.
                clearTimeout(this.adjusting);
                this.asked = undefined;
                this.waiting = true;
                this.followOffer();
            }
        });
        typed.addEventListener('change', e => {
            this.sliding = undefined;
            if (!e.isTrusted || !this.isOpen()) {
                return;
            }

            const wanted = taken();
            typed.value = wanted;
            show(wanted);
            if (this.waiting || wanted !== this.settings[name]) {
                this.change({ [name]: wanted });
            }
        });
        row.append(kpxcUI.createElement('span', 'kpxcPopup-row__label', {}, text), slide, typed);
        return row;
    }

    goTo(level) {
        this.level = level;
        this.draw();
        this.updatePosition();
        this.first()?.focus({ preventScroll: true });
    }

    // The button that goes on, such as Apply, which Enter presses.
    get primary() {
        return this.choices.find(({ row }) => row.primary);
    }

    // The first setting of the open step, or what goes on.
    first() {
        if (this.level === 'ready') {
            return this.primary?.element;
        }

        return this.part(this.level === 'settings' ? 'length-slider' : this.settings.passphrase ? 'passphrase' : 'password');
    }

    // Takes a setting and asks for a password with it. While a slider moves, its row stays as it is so the pointer keeps it.
    async change(settings, { rest = false } = {}) {
        if (!this.isOpen()) {
            return;
        }

        Object.assign(this.settings, settings);
        this.failed = false;
        this.told = '';
        this.waiting = true;
        this.asked = undefined;
        clearTimeout(this.adjusting);
        if (!this.settings.passphrase && !Object.keys(KINDS).some(kind => this.settings[kind] && (this.limits?.kinds.includes(kind) ?? true))) {
            this.waiting = false;
            this.offer = { state: 'refused', adjustable: true };
            this.told = tr('generatorNoKinds');
            this.draw();
            this.updatePosition();
            return;
        }

        this.followOffer();
        if (rest) {
            this.adjusting = setTimeout(() => this.generate(), ADJUST_PAUSE_MS);
        } else {
            await this.generate();
        }
    }

    // Apply and Copy hold only while the password on screen is the one they give.
    followOffer() {
        for (const name of [ 'apply', 'copy' ]) {
            // Not disabled, which would take the keyboard from it.
            this.part(name)?.setAttribute('aria-disabled', String(!this.canApply));
        }
        const ready = this.canApply && this.offer.state === 'done' && this.level === 'ready';
        this.announcer.textContent = ready && this.canFill ? tr(this.offer.adjustable ? 'generatorReadySettings' : 'generatorReady') : '';
    }

    async act({ act }) {
        if (act === 'another') {
            this.failed = false;
            this.told = '';
            if (this.offer.state !== 'done') {
                this.offer = { ...this.offer, state: 'asking' };
            }
            this.waiting = true;
            this.followOffer();
            await this.generate();
        } else if (act === 'unlock') {
            this.offer = { state: this.offer.state === 'not-running' ? 'opening' : 'unlocking' };
            this.draw();
            this.updatePosition();
            await kpxcHeldKeys.during(this.generate({ unlock: true }), { ended: how => how === 'escape' && this.closeList() });
        } else if (act === 'apply' && this.canApply) {
            await this.use();
        } else if (act === 'copy' && this.canApply) {
            await this.copy();
        } else if (act === 'pair') {
            this.closeList();
            await sendMessage('open_options');
        } else if (act === 'reopen') {
            await this.open(this.input, { chosen: this.chosen });
        } else if (act === 'open') {
            const { input } = this;
            const { state } = this.offer;
            const opened = await sendMessage('open_keypaste', [ 'open' ]).catch(() => undefined);
            if (this.input !== input) {
                return;
            }
            if (opened?.state === 'done') {
                this.closeList();
                return;
            }
            // Where the password is, or is to be made, stays said beside the reason.
            this.told = `${tr(state === 'no-way-out' ? 'generatorNoWayOut' : 'generatorInHistory')} ${notOpenedWords(opened)}`;
            this.draw();
            this.updatePosition();
        } else if (act === 'close') {
            this.closeList();
        }
    }

    // Has keypaste keep the password on screen before it goes anywhere, and answers with its id in the history, or undefined when it
    // couldn't. An older keypaste kept it as it made it, and one kept already is not kept again.
    async keep() {
        const { offer, input } = this;
        if (!offer.adjustable || offer.kept) {
            return offer.kept ?? offer.generated;
        }

        this.keeping = offer;
        this.followOffer();
        const kept = await sendMessage('use_generated', [ offer.generated ]).catch(() => undefined);
        if (this.keeping === offer) {
            this.keeping = undefined;
        }
        if (kept?.state === 'done') {
            offer.kept = kept.generated;
        }
        if (this.input !== input || this.offer !== offer) {
            return undefined;
        }

        if (!offer.kept) {
            this.failed = true;
            this.told = tr(kept?.state === 'locked' ? 'generatorNotKeptLocked' : 'generatorNotKept');
            this.draw();
            this.updatePosition();
        }
        return offer.kept;
    }

    // Whether a field still takes the password: as a new one, or as what it was when the person chose it.
    stillNew(field) {
        return field.isConnected && (this.chosen ? field.type === this.type && !field.readOnly && !field.disabled : kpxcNewPassword.isNewPasswordField(field));
    }

    // Whether the fields the popup was opened for are still the new password and its confirmation, which the page may have changed.
    // Asked once the popup has closed, since a field it covers is not seen.
    stillFills({ newField, confirmField }, password) {
        const now = this.formFor(newField, { tried: password });
        return this.stillNew(newField) && now.newField === newField && now.confirmField === confirmField;
    }

    // Fills the password and its confirmation, then has keypaste keep it as a draft login, which the bar can cancel.
    async use() {
        const { form, offer } = this;
        const { password } = offer;
        if (!this.stillNew(form.newField)) {
            await this.tellNotIn('page-changed', form, offer);
            return;
        }

        const generated = await this.keep();
        if (generated === undefined) {
            return;
        }

        this.closeList();
        if (!this.stillFills(form, password)) {
            await this.tellNotIn('page-changed', form, offer);
            return;
        }

        const fields = [ form.newField, form.confirmField ].filter(Boolean);
        const given = fields.map(field => kpxcFill.giving(field, password, FillPart.PASSWORD));
        for (const field of fields) {
            await kpxcFill.setValueWithChange(field, password);
            kpxcForm.chosenByPerson.add(field);
            kpxcForm.noteFilled(field);
        }

        sendMessage('new_password_given');
        const missing = await kpxcFill.notTaken(given);
        if (missing.length > 0) {
            fields.forEach(field => kpxcForm.chosenByPerson.delete(field));
            await this.tellNotIn('not-taken', form, offer);
            return;
        }

        const kept = await sendMessage('keep_draft', [ kpxcNewPassword.draftNameFor(form.newField), generated ]);
        kpxcSaveBar.showDraft(kept?.state === 'done' && kept.written === 'drafted');
    }

    // Opens the popup again on why the password on offer is not in the page, which Copy still gives.
    async tellNotIn(state, form, offer) {
        this.closeList();
        const field = kpxcFill.standInFor(form.newField);
        if (!field || fieldMenus().some(menu => menu.isOpen())) {
            kpxcUI.createNotification('warning', `${tr(state === 'not-taken' ? 'generatorNotTaken' : 'generatorPageChanged')}. ${tr('generatorInHistory')}`);
            return;
        }

        this.form = { ...form, newField: field };
        this.level = 'ready';
        this.offer = { ...offer, state };
        await this.showList(field);
    }

    async copy() {
        const { password } = this.offer;
        if (await this.keep() === undefined) {
            return;
        }

        const copied = await navigator.clipboard.writeText(password).then(() => true, () => false);
        if (this.offer.password === password) {
            this.failed = !copied;
            this.told = tr(copied ? 'generatorCopied' : 'generatorNotCopied');
            this.draw();
            this.updatePosition();
        }
    }

    // Keys while the page's field has the keyboard: Enter applies, Tab goes into the popup, Escape closes it.
    async keyDown(e) {
        if (!e.isTrusted || !this.isOpen()) {
            return;
        }

        if (e.key === 'Enter') {
            cancelEvent(e);
            if (!e.repeat && this.primary) {
                keepHeldEnter();
                await this.respond(e, this.primary);
            }
        } else if (e.key === 'Escape') {
            // The key closes the popup and not also the page's dialog around it.
            e.preventDefault();
            this.closeList();
        } else if (e.key === 'Tab' && !e.shiftKey) {
            cancelEvent(e);
            (this.primary?.element ?? this.reachable()[0])?.focus({ preventScroll: true });
        } else if (e.key === 'Tab') {
            this.closeList();
        }
    }

    // Keys inside the popup: Escape closes it, and Tab goes round it, the page's field being where it started.
    keyInside(e) {
        if (!e.isTrusted) {
            return;
        }

        if (e.key === 'Escape') {
            cancelEvent(e);
            this.closeList();
        } else if (e.key === 'Tab') {
            const reachable = this.reachable();
            const at = reachable.indexOf(this.shadowRoot.activeElement);
            cancelEvent(e);
            reachable.at((at + (e.shiftKey ? -1 : 1)) % reachable.length)?.focus();
        }
    }

    reachable() {
        return [ ...this.container.querySelectorAll('button, input, [tabindex]') ].filter(element => !element.disabled);
    }

    // However the popup closes, the password it held is dropped, and the field gets back a keyboard the popup had.
    closeList(options) {
        const field = this.input;
        const { holdsKeyboard } = this;
        if (!field) {
            return;
        }

        clearTimeout(this.adjusting);
        this.sliding = undefined;
        this.asked = undefined;
        this.keeping = undefined;
        this.hasKeyboard = false;
        this.offer = { state: 'asking' };
        this.failed = false;
        this.told = '';
        this.limits = undefined;
        super.closeList(options);
        this.list?.replaceChildren();
        this.footer?.replaceChildren();
        if (holdsKeyboard) {
            field?.focus({ preventScroll: true });
        }
    }
}

const kpxcPasswordOffer = new PasswordOffer();
