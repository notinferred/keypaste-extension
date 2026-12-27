'use strict';

// What keypaste's word of its vaults, passed on by the background, tells a page.
const DatabaseNews = { LOCKED: 'locked', UNLOCKED: 'unlocked', UNKNOWN: 'unknown' };

const databaseNewsOf = function(locked) {
    if (locked === undefined) {
        return DatabaseNews.UNKNOWN;
    }

    return locked ? DatabaseNews.LOCKED : DatabaseNews.UNLOCKED;
};

// What the list says when it has no logins to show, with the way forward.
const STATE_ROWS = {
    unpaired: { kind: 'status', icon: 'info', text: tr('loginListNotPaired'), button: tr('loginListPair'), act: 'pair' },
    disconnected: { kind: 'status', icon: 'alert-triangle', text: tr('errorNotConnected'), button: tr('loginListTryAgain'), act: 'retry' },
    'not-answering': { kind: 'status', icon: 'alert-triangle', text: tr('loginListNotAnswering'), button: tr('loginListTryAgain'), act: 'retry' },
    'not-running': { kind: 'status', icon: 'alert-triangle', text: tr('popupNotRunning'), button: tr('loginListOpenKeypaste'), act: 'unlock-keypaste' },
    'still-closed': { kind: 'status', icon: 'alert-triangle', text: tr('loginListNotRunning'), button: tr('loginListTryAgain'), act: 'retry' },
    waiting: { kind: 'status', icon: 'info', text: tr('unlockingInKeypaste') },
    refused: { kind: 'status', icon: 'info', text: tr('loginListNotFilled'), button: tr('loginListTryAgain'), act: 'retry' },
    'not-unlocked': { kind: 'status', icon: 'info', text: tr('loginListNotFilled'), button: tr('loginListTryAgain'), act: 'unlock-keypaste' },
    'cut-off': { kind: 'notice', icon: 'info', title: tr('cutOffTitle'), text: tr('cutOffDetail'),
        buttons: [ { text: tr('cutOffReload'), act: 'reload', primary: true }, { text: tr('cutOffLater'), act: 'later' } ] },
    'not-filled': { kind: 'status', icon: 'info', text: tr('loginListNotFilled'), button: tr('loginListTryAgain'), act: 'pick-again' },
    'cannot-fill': { kind: 'status', icon: 'info', text: tr('loginListCannotFill') },
    'code-not-taken': { kind: 'notice', icon: 'alert-triangle', title: tr('codeNotTaken'), text: tr('fillTryOrCopy'), again: 'fill-again' },
    'login-not-taken': { kind: 'notice', icon: 'alert-triangle', title: tr('fillNotTaken'), text: tr('fillTryOrCopy'), again: 'fill-again' },
    'password-not-taken': { kind: 'notice', icon: 'alert-triangle', text: tr('fillPasswordNotTaken'), again: 'fill-password' },
    'username-not-taken': { kind: 'notice', icon: 'alert-triangle', title: tr('fillOnlyPassword'), text: tr('fillNameNotTaken'), again: 'fill-again' },
    'no-code': { kind: 'status', icon: 'alert-triangle', text: tr('codeNotFilled'), button: tr('loginListTryAgain'), act: 'pick-again' },
    'no-code-field': { kind: 'status', icon: 'info', text: tr('loginListNoCodeField') },
    frame: { kind: 'status', icon: 'info', text: tr('credentialsBlockedInIframe') },
    'frame-refused': { kind: 'status', icon: 'info', text: tr('loginListFrameRefused'), button: tr('loginListTryAgain'), act: 'retry' },
};

// What to call the username that was filled.
const nameFilled = (given) => tr(given.find(({ part }) => part === FillPart.USERNAME)?.value.includes('@') ? 'fillEmail' : 'fillUsername');

// Whether the person has gone on to another of the page's fields, or the page has taken this one away.
const hasLeft = function(field) {
    if (!field.isConnected) {
        return true;
    }

    // A shadow root says nothing of a focus outside it.
    let node = field;
    while (!node.getRootNode().activeElement && node.getRootNode().host) {
        node = node.getRootNode().host;
    }

    return node.getRootNode().activeElement?.contains(node) === false;
};

/**
 * The list a click on keypaste's field icon opens: the site, its logins in every open vault by username and the vaults that are
 * locked. It holds no password; a pick asks keypaste for that one login and fills it.
 */
class CredentialAutocomplete extends Autocomplete {
    constructor() {
        super();
        this.answer = { state: 'unlocked', entries: [], lockedVaults: [], site: '', warning: '' };
        this.part = FillPart.BOTH;
        // Where the form sent a login as keypaste was asked for the list, which its warning is about.
        this.address = null;
    }

    // Whether the form now sends a login to another origin than keypaste was told, whose warning the person has not seen.
    sendsElsewhere(combination) {
        const [ now, then ] = [ kpxc.getFormActionUrl(combination), this.address ].map(address => new URL(address));
        return now.protocol !== then.protocol || now.host !== then.host;
    }

    // What Enter does, by what the field the list opened in takes.
    hint() {
        return tr(this.part === FillPart.PASSWORD ? 'fillHintPassword' : 'fillHint');
    }

    // Names each login by its username, or its title where it has none, and adds the title only to tell apart two whose usernames
    // are the same or, since a long one is cut short, begin the same.
    choiceOf(entry, severalVaults) {
        const text = entry.login || entry.name;
        const isShared = this.elements.some(other => other !== entry && beginAlike(other.login || other.name, text));
        const vault = severalVaults ? entry.vault : '';
        return { kind: 'choice', icon: 'user', text, detail: entry.login && isShared ? entry.name : '', vault, ready: true, hint: this.hint(), act: 'pick',
            uuid: entry.uuid, label: [ `${this.hint()} ${text}`, entry.login && entry.name, vault ].filter(Boolean).join(', ') };
    }

    // What a pick in a field fills: the login keypaste recognised it in, or, where it recognised none, the field alone.
    async combinationFor(field) {
        const known = await kpxcFields.getCombination(field);
        const { chosen } = this;
        if (!chosen) {
            return known ?? kpxc.combinationAskedAt(field);
        }

        if (!kpxcForm.isShown(field) || field.readOnly) {
            return undefined;
        }

        // The person chose this very field, so a form known by its other fields is not what they mean.
        const takesIt = known?.username === field || known?.password === field && kpxcNewPassword.takesLogin(field, known);
        return takesIt ? known : field instanceof HTMLInputElement ? kpxc.combinationAskedAt(field, { chosen }) : undefined;
    }

    // Asks keypaste for the field's logins by name and shows the list beside it, whatever the answer, so its state is always said.
    // Reaching, the fill shortcut chose this frame, which the person never pointed at: keypaste asks no trust, and unless it served
    // the frame, as it does no frame it refuses and none while it is locked or out of reach, nothing shows. With openSince, the change of
    // keypaste's vaults the person's click on the icon came after, the page's one login is filled at once. Says whether it did anything.
    async open(field, { reaching = false, openSince, chosen = false } = {}) {
        const opening = this.opening = {};
        this.chosen = chosen;
        const combination = await this.combinationFor(field);
        if (!combination) {
            await this.take({ state: 'cannot-fill' });
            await this.showList(field);
            return true;
        }

        this.address = kpxc.submitUrl = kpxc.getFormActionUrl(combination);
        this.part = kpxcFill.partFor(combination);
        const asking = kpxc.listLogins({ askTrust: !reaching });
        const answer = await kpxc.answerInTime(asking, { mayAsk: window.self !== window.top, tellWaiting: true });
        // The answer can come minutes later, behind an unlock; a click elsewhere or another list meanwhile called this one off.
        if (this.opening !== opening || reaching && answer.state !== 'unlocked') {
            return false;
        }

        await this.take(answer);
        if (this.isSettled(combination, openSince)) {
            fieldMenus().forEach(menu => menu.closeList());
            await this.fill(field, this.elements[0].uuid);
        } else {
            await this.showList(field);
            await this.takeLate(field, asking);
        }
        return true;
    }

    // An answer that comes after the list said keypaste is late with it takes that word's place, while it is still on screen.
    async takeLate(field, asking) {
        const said = this.answer;
        if (![ 'waiting', 'not-answering' ].includes(said.state)) {
            return;
        }

        const answer = await asking;
        if (this.input === field && this.answer === said) {
            await this.take(answer);
            this.draw();
            this.updatePosition();
        }
    }

    // Says the page must be loaded again, by the person's choice, since what they typed in it would go.
    async tellCutOff(field) {
        this.answer = { state: 'cut-off' };
        await this.showList(field);
    }

    // Whether a click on the icon leaves nothing for the person to choose, read or see again: one login, in a field known to take it, with
    // no warning, no locked vault that may hold another, no other site's frame, and no unlock since the click, as the page may have
    // changed while the person was in keypaste.
    isSettled(combination, openSince) {
        const { state, warning, lockedVaults, otherSite } = this.answer;
        return openSince !== undefined && openSince === kpxc.databaseChanges && kpxc.databaseState === DatabaseState.UNLOCKED && !combination.asked
            && state === 'unlocked' && this.elements.length === 1 && !warning && !lockedVaults?.length && !otherSite;
    }

    async take(answer) {
        this.answer = answer;
        this.elements = answer.entries ?? [];
        kpxc.credentials = this.elements;
    }

    // Asks for the page's logins again, naming this browser's pairing, so a locked keypaste unlocks for it, and a closed one first opens,
    // and the open list then shows them; a list closed meanwhile stays closed.
    async unlock() {
        const field = this.input;
        const asked = this.answer = { ...this.answer, state: this.answer.state === 'not-running' ? 'opening' : 'unlocking' };
        this.unlockAsked = true;
        this.draw();
        this.updatePosition();

        // The button that had the focus is gone, and the arrow keys and Enter work from the field.
        const answer = await kpxcHeldKeys.during(kpxc.listLogins({ unlock: true }), { back: field, ended: how => how === 'escape' && this.closeList() });
        if (this.input !== field || this.answer !== asked) {
            return;
        }

        await this.take({ ...answer, state: { locked: 'not-unlocked', 'not-running': 'still-closed' }[answer.state] ?? answer.state });
        this.draw();
        this.updatePosition();
    }

    // Whether the open list stays through news of keypaste: through an unlock's when it asked for that unlock or already shows an unlocked
    // keypaste's answer, since the news can come after it, and, while it still waits, through a check that could not tell. A lock closes it.
    outlives(news) {
        if (!this.isOpen()) {
            return false;
        }

        return news === DatabaseNews.UNLOCKED ? this.unlockAsked === true || this.answer.state === 'unlocked'
            : news === DatabaseNews.UNKNOWN && this.unlockAsked === true && [ 'unlocking', 'opening' ].includes(this.answer.state);
    }

    rows() {
        const answer = this.answer;
        if (answer.state === 'cut-off') {
            return [ STATE_ROWS[answer.state] ];
        }

        const vaults = new Set(this.elements.map(entry => entry.vault).filter(Boolean));
        const rows = [ { kind: 'title', text: answer.site || tr('popupTitle'), count: answer.state === 'unlocked' ? this.elements.length : 0 } ];

        if ([ 'unlocking', 'opening' ].includes(answer.state)) {
            rows.push({ kind: 'status', icon: 'lock', text: tr(answer.state === 'opening' ? 'openingKeypaste' : 'unlockingInKeypaste') });
            return rows;
        }

        if (answer.state === 'locked') {
            rows.push({ kind: 'status', icon: 'lock', text: tr('loginListKeypasteLocked'), button: tr('loginListUnlock'), act: 'unlock-keypaste' });
            return rows;
        }

        if (STATE_ROWS[answer.state]?.kind === 'notice') {
            const { again, ...row } = STATE_ROWS[answer.state];
            const buttons = [ { text: tr(again === 'fill-password' ? 'fillPassword' : 'loginListTryAgain'), act: again, primary: true } ];
            if (kpxc.features.includes(Feature.SAVES)) {
                buttons.push({ text: tr('fillOpenLogin'), act: 'open-login' });
            }
            return [ { ...row, title: row.title ?? tr('fillOnlyName', [ answer.named ]), buttons } ];
        }

        if (answer.state === 'not-opened') {
            rows.push({ kind: 'status', icon: 'alert-triangle', text: answer.words, isPrivate: true });
            return rows;
        }

        if (answer.state !== 'unlocked') {
            rows.push(STATE_ROWS[answer.state] ?? STATE_ROWS.disconnected);
            return rows;
        }

        if (answer.warning) {
            rows.push({ kind: 'warning', text: answer.warning });
        }

        rows.push(...this.elements.map(entry => this.choiceOf(entry, vaults.size > 1)));

        for (const vault of answer.lockedVaults ?? []) {
            rows.push({ kind: 'status', icon: 'lock', text: tr('loginListVaultLocked', [ vault ]), button: tr('loginListUnlock'), act: 'unlock', vault });
        }

        if (this.elements.length === 0) {
            rows.push({ kind: 'note', text: this.emptyNote() });
        }

        if (vaults.size === 1) {
            rows.push({ kind: 'footer', vaultName: [ ...vaults ][0] });
        }
        return rows;
    }

    emptyNote() {
        return tr('noLoginYet');
    }

    async act(row) {
        if (row.act === 'pick') {
            await this.pick(row.uuid);
            return;
        }

        if (row.act === 'unlock-keypaste') {
            await this.unlock();
            return;
        }

        const { input: field, chosen, answer } = this;
        this.closeList();
        if (row.act === 'later') {
            return;
        }

        if (row.act === 'pick-again') {
            await this.open(field, { chosen });
        } else if (row.act === 'retry') {
            await kpxc.reconnect();
            await this.open(field, { chosen });
        } else if (row.act === 'fill-again') {
            await this.fill(field, answer.uuid);
        } else if (row.act === 'fill-password') {
            await this.fill(field, answer.uuid, { passwordOnly: true });
        } else if (row.act === 'open-login') {
            await this.openKeypaste(field, [ 'login', answer.uuid ], tr('fillLoginNotOpened'));
        } else if (row.act === 'reload') {
            location.reload();
        } else if (row.act === 'pair') {
            await sendMessage('open_options');
        } else {
            await this.openKeypaste(field, [ row.act, row.vault ?? '' ]);
        }
    }

    // Brings keypaste forward for what the person pressed, or says why it did not come.
    async openKeypaste(field, args, otherwise) {
        // The button that had the focus is gone, and the word of a failure belongs beside the field.
        field.focus({ preventScroll: true });
        const opened = await kpxc.answerInTime(sendMessage('open_keypaste', args).catch(() => undefined));
        if (opened?.state !== 'done') {
            await this.tellRefused(field, 'not-opened', location.hostname, notOpenedWords(opened, otherwise));
        }
    }

    async pick(uuid) {
        const field = this.input;
        this.closeList();
        await this.fill(field, uuid);
    }

    // Fills one login into the field's form, or only its password where the username is in already, which keypaste releases at once.
    async fill(field, uuid, { passwordOnly = false } = {}) {
        const { site } = this.answer;

        const picked = this.opening = {};
        const combination = await this.combinationFor(field);
        if (combination && this.sendsElsewhere(combination)) {
            await this.open(field, { chosen: this.chosen });
            return;
        }

        await kpxcFill.during(field, kpxcIcons.iconTypes.DEFAULT, async (letGo) => {
            const { refused, given } = await kpxcFill.fillPicked(passwordOnly && combination ? { ...combination, username: null } : combination, uuid);
            if (refused && (hasLeft(field) || this.opening === picked)) {
                await this.tellRefused(field, refused, site);
                return;
            }

            field?.focus();
            await this.tellNotTaken(field, given ?? [], { uuid, letGo });
        });
    }

    // Says why nothing was filled, beside the field, or in a notification where the person has gone elsewhere.
    async tellRefused(field, state, site, words) {
        if (hasLeft(field)) {
            kpxcUI.createNotification('warning', words ?? STATE_ROWS[state]?.text ?? tr('loginListKeypasteLocked'));
            return;
        }

        this.answer = { state, site, words };
        await this.showList(field);
    }

    // Says beside the field what of a fill the page did not take, with the way on, or in a notification where the person has gone elsewhere.
    // Try again goes by the address the fill went to, so a form that has since changed it shows the list with its warning.
    async tellNotTaken(field, given, { uuid, address = this.address, chosen = this.chosen, letGo }) {
        const opening = this.opening;
        const missing = (await kpxcFill.notTaken(given, letGo)).map(({ part }) => part);
        if (missing.length === 0) {
            return;
        }

        const state = missing.includes(FillPart.TOTP) ? 'code-not-taken' : missing.length === given.length ? 'login-not-taken'
            : missing.includes(FillPart.PASSWORD) ? 'password-not-taken' : 'username-not-taken';
        const answer = { state, uuid, named: nameFilled(given) };
        const beside = kpxcFill.standInFor(field);
        if (!beside || beside === field && hasLeft(field) || this.opening !== opening || fieldMenus().some(menu => menu.isOpen())) {
            const { title, text } = STATE_ROWS[state];
            kpxcUI.createNotification('warning', `${title ?? tr('fillOnlyName', [ answer.named ])}. ${text}`);
            return;
        }

        Object.assign(this, { address, chosen, answer });
        await this.showList(beside);
    }
}

const kpxcUserAutocomplete = new CredentialAutocomplete();

/**
 * The list a one-time code field opens: the page's logins by name, without those keypaste says have no code, the one last filled here first, and a pick fills that login's
 * current code, and nothing else of it, into the code field it was opened in.
 */
class CodeAutocomplete extends CredentialAutocomplete {
    hint() {
        return tr('fillHintCode');
    }

    emptyNote() {
        // The page can still lack keypaste's features just after an unlock, but not the mark on a login left out.
        const leftOut = this.answer.entries?.some(({ codeless }) => codeless);
        return leftOut || kpxc.features.includes(Feature.CODES) ? tr('noCodeYet') : super.emptyNote();
    }

    async combinationFor(field) {
        return this.combinationOf(field);
    }

    combinationOf(field) {
        return { form: kpxc.getForm(field), username: field, password: null };
    }

    async open(field, { chosen = false } = {}) {
        this.chosen = chosen;
        this.codeFields = kpxcCodeFields.fieldsFor(field, { chosen });
        if (this.codeFields.length === 0) {
            await this.take({ state: 'no-code-field' });
            await this.showList(field);
            return;
        }

        const opening = this.opening = {};
        this.address = kpxc.submitUrl = kpxc.getFormActionUrl(this.combinationOf(field));
        const asking = kpxc.listLogins();
        const answer = await kpxc.answerInTime(asking, { mayAsk: window.self !== window.top, tellWaiting: true });
        if (this.opening !== opening) {
            return;
        }

        await this.take(answer);
        await this.showList(field);
        await this.takeLate(field, asking);
    }

    async take(answer) {
        const filled = await sendMessage('page_get_login_id');
        this.answer = answer;
        this.elements = (answer.entries ?? []).filter(entry => !entry.codeless).sort((a, b) => (b.uuid === filled) - (a.uuid === filled));
    }

    async pick(uuid) {
        const field = this.input;
        this.closeList();
        await this.fill(field, uuid);
    }

    async fill(field, uuid) {
        const { codeFields: fields, chosen } = this;
        const combination = this.combinationOf(field);
        if (this.sendsElsewhere(combination)) {
            await this.open(field, { chosen });
            return;
        }

        const { site } = this.answer;
        await kpxcFill.during(field, kpxcIcons.iconTypes.ONE_TIME_CODE, async (letGo) => {
            const answer = await kpxc.answerInTime(sendMessage('fill_totp', [ uuid, kpxc.getFormActionUrl(combination) ]));
            const given = answer?.state === 'done' ? kpxcFill.givingCode(fields, answer.totp) : [];
            if (given.length === 0 || !await kpxcCodeFields.fill(fields, answer.totp, { chosen })) {
                await this.tellRefused(field, [ undefined, 'done', 'refused' ].includes(answer?.state) ? 'no-code' : answer.state, site);
                return;
            }

            await sendMessage('page_set_login_id', uuid);
            fields.at(-1)?.focus();
            await this.tellNotTaken(field, given, { uuid, letGo });
        });
    }
}

const kpxcCodeAutocomplete = new CodeAutocomplete();
