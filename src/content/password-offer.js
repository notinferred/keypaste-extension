'use strict';

// The states of a password that left keypaste but is not in the page.
const NOT_IN = [ 'not-taken', 'page-changed' ];

/**
 * What a new-password field offers: keypaste's own generator, which opens in its window over the browser. The popup says only that it is
 * open, or why it isn't; the page gets a password once the person applies one there, for the field asked in and its confirmation, and
 * keypaste keeps a draft login with it. Closing the popup ends the wait. A click in the field itself, which a page can disguise, only
 * offers the button; the icon, the shortcut and the menu open the window at once.
 */
class PasswordOffer extends Autocomplete {
    constructor() {
        super();
        this.offer = { state: 'asking' };
        this.form = undefined;
        this.label = tr('generatorTitle');
    }

    // One width and one left edge whatever it says, the field's own, or enough for a button beside its words.
    widthsFor(rect) {
        const width = Math.max(rect.width, this.minWidth);
        return { least: width, most: width - 2 };
    }

    async open(field, { direct = false, chosen = false } = {}) {
        // Before what this opening starts with, since showing a list closes the one that is open.
        this.closeList();
        this.chosen = chosen;
        this.form = this.formFor(field);
        this.type = field.type;
        const canFill = field instanceof HTMLInputElement && !field.readOnly && !field.disabled;
        const state = !canFill ? 'cannot-fill' : this.type !== 'password' ? 'readable' : direct || chosen ? 'asking' : 'offer';
        this.offer = { state };
        await this.showList(field);
        if (state === 'asking') {
            await this.make();
        }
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

    // Whether the field still takes what was asked for in it.
    get isWaitedFor() {
        const field = this.form.newField;
        return field.isConnected && field.type === this.type && !field.readOnly && !field.disabled;
    }

    // Has keypaste open its generator for this field, and says what came of it. A locked keypaste asks the person to unlock only once they
    // pressed Unlock. Only the last one asked for counts.
    async make({ unlock = false } = {}) {
        const { form } = this;
        const asked = this.asked = Symbol('asked');
        const asking = sendMessage('open_generator', [ await kpxcNewPassword.rulesOf(form.newField), ...(unlock ? [ { unlock } ] : []) ]).catch(() => undefined);
        const answer = await (unlock ? asking : kpxc.answerInTime(asking)) ?? { state: 'refused' };
        if (this.asked !== asked || answer.state !== 'open') {
            // A window that comes up once the popup has gone, or has said keypaste doesn't answer, waits for nobody.
            asking.then(late => late?.state === 'open' && leaveGenerator(late.window));
        }
        if (this.asked !== asked) {
            return;
        }

        this.show(unlock && answer.state === 'not-running' ? { state: 'still-closed' } : answer);
        if (answer.state === 'open') {
            this.generator = answer.window;
            this.waitFor(form, asked);
        }
    }

    // Waits for what the person applies in keypaste's window, while the popup is open and the field still takes it.
    async waitFor(form, asked) {
        let answer = { state: 'open' };
        while (answer.state === 'open') {
            if (!this.isWaitedFor) {
                this.closeList();
                return;
            }

            answer = await sendMessage('ask_generator', [ this.generator ]).catch(() => undefined) ?? { state: 'closed' };
            if (this.asked !== asked) {
                return;
            }
        }

        this.generator = undefined;
        if (answer.state === 'locked') {
            this.show(answer);
            return;
        }

        this.closeList();
        if (answer.state === 'done') {
            await this.use(form, answer);
        } else {
            form.newField.focus({ preventScroll: true });
        }
    }

    show(offer) {
        this.offer = offer;
        this.draw();
        this.updatePosition();
    }

    rows() {
        const { state } = this.offer;
        return [ NOT_IN.includes(state) ? this.noticeRow(state) : { kind: 'status', ...this.statusRow(state) } ];
    }

    // Why the password did not go in, with the ways on, and never the password itself.
    noticeRow(state) {
        const again = { text: tr('loginListTryAgain'), act: state === 'not-taken' ? 'apply' : 'make' };
        const copy = navigator.clipboard ? { text: tr('generatorCopyPassword'), act: 'copy' } : { text: tr('loginListOpenKeypaste'), act: 'open' };
        return { kind: 'notice', icon: 'alert-triangle', title: tr(state === 'not-taken' ? 'generatorNotTaken' : 'generatorPageChanged'), buttons: [ { ...copy, primary: true }, again ],
            text: this.offer.told || tr(navigator.clipboard ? 'generatorCopyAndPaste' : 'generatorInHistory') };
    }

    statusRow(state) {
        const again = { button: tr('loginListTryAgain'), act: 'make' };
        return {
            offer: { icon: 'dice', text: tr('generatorTitle'), button: tr('generatorOpen'), act: 'make', ready: true },
            readable: { icon: 'alert-triangle', text: tr('generatorReadable'), button: tr('generatorOpen'), act: 'make' },
            asking: { icon: 'dice', text: tr('generatorAsking') },
            open: { icon: 'dice', text: tr('generatorIsOpen'), button: tr('generatorClose'), act: 'close' },
            outdated: { icon: 'alert-triangle', text: tr('generatorOutdated'), button: tr('loginListOpenKeypaste'), act: 'open' },
            locked: { icon: 'lock', text: tr('loginListKeypasteLocked'), button: tr('loginListUnlock'), act: 'unlock' },
            unlocking: { icon: 'lock', text: tr('unlockingInKeypaste') },
            opening: { icon: 'lock', text: tr('openingKeypaste') },
            disconnected: { icon: 'alert-triangle', text: tr('errorNotConnected'), ...again },
            'not-answering': { icon: 'alert-triangle', text: tr('loginListNotAnswering'), ...again },
            'not-running': { icon: 'alert-triangle', text: tr('popupNotRunning'), button: tr('loginListOpenKeypaste'), act: 'unlock' },
            'still-closed': { icon: 'alert-triangle', text: tr('loginListNotRunning'), ...again },
            unpaired: { icon: 'info', text: tr('loginListNotPaired'), button: tr('loginListPair'), act: 'pair' },
            'cannot-fill': { icon: 'info', text: tr('generatorNoField'), button: tr('loginListOpenKeypaste'), act: 'open' },
            'not-opened': { icon: 'alert-triangle', text: this.offer.told },
        }[state] ?? { icon: 'alert-triangle', text: tr('generatorNoneMade'), ...again };
    }

    async act({ act }) {
        if (act === 'make') {
            // The button that had the focus is gone, and Escape works from the field.
            this.input.focus({ preventScroll: true });
            this.show({ state: 'asking' });
            await this.make();
        } else if (act === 'unlock') {
            this.show({ state: this.offer.state === 'not-running' ? 'opening' : 'unlocking' });
            await kpxcHeldKeys.during(this.make({ unlock: true }), { ended: how => how === 'escape' && this.closeList() });
        } else if (act === 'apply') {
            const { form, offer } = this;
            this.closeList();
            await this.use(form, offer);
        } else if (act === 'copy') {
            const { offer } = this;
            const copied = await navigator.clipboard.writeText(offer.password).then(() => true, () => false);
            if (this.offer === offer) {
                this.show({ ...offer, told: tr(copied ? 'generatorCopied' : 'generatorNotCopied') });
            }
        } else if (act === 'pair') {
            this.closeList();
            await sendMessage('open_options');
        } else if (act === 'open') {
            const { offer } = this;
            const opened = await sendMessage('open_keypaste', [ 'open' ]).catch(() => undefined);
            if (this.offer !== offer) {
                return;
            }
            if (opened?.state === 'done') {
                this.closeList();
            } else {
                // Where the password is stays said beside the reason.
                this.show(NOT_IN.includes(offer.state) ? { ...offer, told: `${tr('generatorInHistory')} ${notOpenedWords(opened)}` } : { state: 'not-opened', told: notOpenedWords(opened) });
            }
        } else if (act === 'close') {
            const { input } = this;
            this.closeList();
            input.focus({ preventScroll: true });
        }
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

    // Fills the password the person applied and its confirmation, then has keypaste keep it as a draft login, which the bar can cancel.
    async use(form, offer) {
        const { password, generated } = offer;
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

        form.newField.focus({ preventScroll: true });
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

    // Opens the popup again on why the password is not in the page, which Copy still gives.
    async tellNotIn(state, form, { password, generated }) {
        const field = kpxcFill.standInFor(form.newField);
        if (!field || fieldMenus().some(menu => menu.isOpen())) {
            kpxcUI.createNotification('warning', `${tr(state === 'not-taken' ? 'generatorNotTaken' : 'generatorPageChanged')}. ${tr('generatorInHistory')}`);
            return;
        }

        this.form = { ...form, newField: field };
        this.offer = { state, password, generated };
        await this.showList(field);
    }

    // However the popup closes, a password it held is dropped, and keypaste's window is told that the page waits no more.
    closeList(options) {
        if (this.generator) {
            leaveGenerator(this.generator);
        }
        this.generator = undefined;
        this.asked = undefined;
        if (this.input) {
            this.offer = { state: 'asking' };
        }
        super.closeList(options);
    }
}

const leaveGenerator = (generator) => sendMessage('leave_generator', [ generator ]).catch(() => undefined);

const kpxcPasswordOffer = new PasswordOffer();

// A page left with the popup open waits no more, even where the browser keeps it to come back to.
window.addEventListener('pagehide', () => kpxcPasswordOffer.closeList());
