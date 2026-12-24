'use strict';

/**
 * What a new-password field's key icon opens: a password keypaste generated to the field's rules, shown masked with Use,
 * Another one and Not now, which the arrow keys go through; Enter in the field uses it. Use fills the password and its confirmation and has keypaste keep a draft login with it; the
 * password is dropped once used or closed.
 */
class PasswordOffer extends Autocomplete {
    constructor() {
        super();
        this.offer = { state: 'asking' };
        this.form = undefined;
        this.minWidth = 340;
        this.label = tr('generatorOfferTitle');
    }

    async open(field) {
        this.form = this.formFor(field);

        this.offer = { state: kpxc.databaseState === DatabaseState.LOCKED ? 'unlocking' : 'asking' };
        await this.showList(field);
        await this.generate();
    }

    // The fields Use fills: the one asked in, with its confirmation or the new password it repeats, where the page shows neither as text
    // and the other holds nothing of its own, since sites mark unrelated secrets as new passwords too.
    formFor(field) {
        const { newField, confirmField } = kpxcNewPassword.formOf(field);
        const other = field === newField ? confirmField : newField;
        const takesBoth = [ newField, confirmField ].every(input => input?.getLowerCaseAttribute('type') === 'password')
            && kpxcNewPassword.sharesPassword(other, field) && [ '', field.value ].includes(other.value);
        return takesBoth ? { newField, confirmField } : { newField: field };
    }

    // Asks keypaste for a password to the new-password field's rules; a locked keypaste asks the person to unlock and then answers.
    async generate() {
        const field = this.input;
        const answer = await sendMessage('generate_password', [ kpxcNewPassword.rulesOf(this.form.newField) ]) ?? { state: 'refused' };
        if (this.input !== field) {
            return;
        }

        this.offer = answer;
        this.draw();
        this.updatePosition();
    }

    rows() {
        const rows = [ { kind: 'title', text: tr('generatorOfferTitle') } ];
        const { state } = this.offer;

        if (state === 'asking' || state === 'unlocking') {
            rows.push({ kind: 'status', icon: state === 'unlocking' ? 'lock' : 'key', text: tr(state === 'unlocking' ? 'unlockingInKeypaste' : 'generatorAsking') });
        } else if (state === 'done') {
            const fills = this.form.confirmField ? tr('generatorFillsBoth') : tr('generatorFillsOne');
            const detail = tr('generatorLength', [ this.offer.password.length ]) + ' · ' + fills;
            rows.push({ kind: 'offer', length: this.offer.password.length, detail });
            rows.push({ kind: 'choice', icon: 'check', text: tr('generatorUse'), act: 'use', ready: true, primary: true, label: `${tr('generatorUse')}, ${detail}` });
            rows.push({ kind: 'choice', icon: 'refresh-cw', text: tr('generatorAnother'), act: 'another' });
        } else if (state === 'locked') {
            rows.push({ kind: 'status', icon: 'lock', text: tr('loginListKeypasteLocked'), button: tr('popupReloadButton'), act: 'another' });
        } else if (state === 'disconnected') {
            rows.push({ kind: 'status', icon: 'alert-triangle', text: tr('errorNotConnected'), button: tr('popupReloadButton'), act: 'another' });
        } else if (state === 'unpaired') {
            rows.push({ kind: 'status', icon: 'info', text: tr('loginListNotPaired'), button: tr('loginListPair'), act: 'pair' });
        } else {
            rows.push({ kind: 'status', icon: 'alert-triangle', text: tr('generatorRefused'), button: tr('popupReloadButton'), act: 'another' });
        }

        rows.push({ kind: 'choice', icon: 'x', text: tr('generatorNotNow'), act: 'not-now', key: tr('generatorNotNowKey') });
        return rows;
    }

    drawRow(row) {
        if (row.kind !== 'offer') {
            return super.drawRow(row);
        }

        const offer = kpxcUI.createElement('div', 'kpxcAutocomplete-offer');
        offer.append(
            // Masked, so a page that captures the screen or a passer-by reads nothing; the length says what it is.
            kpxcUI.createElement('div', 'kpxcAutocomplete-offer__value', { role: 'img', 'aria-label': tr('generatorMasked') }, '•'.repeat(Math.min(row.length, 32))),
            kpxcUI.createElement('div', 'kpxcAutocomplete-offer__detail', {}, row.detail));
        return offer;
    }

    async act(row) {
        if (row.act === 'another') {
            this.offer = { state: 'asking' };
            this.draw();
            await this.generate();
        } else if (row.act === 'use' && this.offer.state === 'done') {
            await this.use();
        } else if (row.act === 'pair') {
            this.closeList();
            await sendMessage('open_options');
        } else {
            this.closeList();
        }
    }

    // Fills the password and its confirmation, then has keypaste keep it as a draft login, which the bar can cancel.
    async use() {
        const { password, generated } = this.offer;
        const { newField, confirmField } = this.form;
        const username = kpxcNewPassword.usernameFor(newField)?.value ?? '';
        this.closeList();

        // The page may have changed its form since the offer opened: fill only fields that are still the new password and its confirmation.
        const now = this.formFor(newField);
        if (!newField.isConnected || !kpxcNewPassword.isNewPasswordField(newField) || now.newField !== newField || now.confirmField !== confirmField) {
            return;
        }

        for (const field of [ newField, confirmField ].filter(Boolean)) {
            await kpxcFill.setValueWithChange(field, password);
            kpxcForm.chosenByPerson.add(field);
            kpxcForm.noteFilled(field);
        }

        const kept = await sendMessage('keep_draft', [ username, generated ]);
        kpxcSaveBar.showDraft(kept?.state === 'done' && kept.written === 'drafted');
    }

    // However the offer closes, the password it held is dropped.
    closeList(options) {
        if (this.offer?.password) {
            this.offer = { state: 'asking' };
        }
        super.closeList(options);
    }
}

const kpxcPasswordOffer = new PasswordOffer();
