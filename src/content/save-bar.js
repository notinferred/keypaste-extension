'use strict';

// How long Undo stays on the bar after a save or update.
const UNDO_SHOWN_MS = 30 * 1000;
// How long a bar that only reports stays.
const REPORT_SHOWN_MS = 8 * 1000;

/**
 * keypaste's card at the page's top right, under its toolbar button, which offers to save a submitted login or update a changed password: drawn in a closed
 * shadow root in the browser's top layer, so the page can neither read nor restyle it, and answering only a person's trusted
 * click or key on a bar seen whole, on top and unchanged for half a second (Sight). The bar sends only the answer; the submitted login waits in
 * the extension's background and goes to keypaste from there.
 */
class SaveBar {
    constructor() {
        this.wrapper = undefined;
        this.container = undefined;
        this.shadowRoot = undefined;
        this.sight = undefined;
        this.hideTimer = undefined;
        this.offering = false;
    }

    ensureContainer() {
        if (this.wrapper) {
            this.keepAttached();
            return;
        }

        const colorStyleSheet = createStylesheet('css/on-page.css');
        const styleSheet = createStylesheet('css/bar.css');
        this.wrapper = kpxcUI.createElement('div');
        this.wrapper.style.all = 'unset';
        this.wrapper.style.display = 'none';
        styleSheet.addEventListener('load', () => this.wrapper.style.display = 'block');

        this.container = kpxcUI.createElement('div', 'kpxc-bar', { popover: 'manual', role: 'region', 'aria-label': tr('popupTitle') });
        this.container.style.margin = 0;
        this.shadowRoot = this.wrapper.attachShadow({ mode: 'closed' });
        this.shadowRoot.append(colorStyleSheet, styleSheet, this.container);
        kpxcUI.barHome().append(this.wrapper);
        kpxcUI.observeWrapper(this.wrapper);
        this.sight = new Sight(this.container, this.wrapper, { place: () => this.keepAttached(), home: kpxcUI.barHome });
    }

    // Puts the bar back when the page replaced its body, as a sign-in that swaps the page in place does, or moved the bar into a box
    // that could clip it, or opened or closed a modal dialog, and says whether it had to. A move takes the bar out of the top layer.
    keepAttached() {
        if (!document.body) {
            return false;
        }

        const moved = kpxcUI.bringHome(this.wrapper, kpxcUI.barHome());
        const closed = this.isShown() && kpxcFields.popoverSupported && this.wrapper.isConnected && !this.container.matches(':popover-open');
        if (closed) {
            this.container.showPopover();
        }
        return moved || closed;
    }

    // Puts the bar back on top of top-layer content the page opened after it, keeping the keyboard on the button that had it, and has
    // it seen again before it answers.
    raise() {
        const focused = this.shadowRoot?.activeElement;
        if (!this.isShown() || !kpxcFields.popoverSupported || !this.keepAttached() && !this.container.matches(':popover-open')) {
            return;
        }

        this.container.hidePopover();
        this.container.showPopover();
        focused?.focus({ preventScroll: true });
        this.sight.check({ restart: true });
    }

    /**
     * Shows one message: its words, a line under them, and buttons, each { text, act, weight }, weight being primary, quiet or none, where act runs on a genuine click.
     * A bar replaces whatever the bar showed before, so proposals show one at a time.
     */
    show({ text, detail = '', address = '', icon = 'symbol', buttons = [], status = false }) {
        this.ensureContainer();
        clearTimeout(this.hideTimer);
        this.offering = false;

        this.container.classList.toggle('kp-on-dark', kpxcUI.isOnDarkBackground(document.body));
        const words = kpxcUI.createElement('div', 'kpxc-bar__words', { role: status ? 'status' : 'alert' });
        words.append(kpxcUI.createElement('div', 'kpxc-bar__text', {}, text));
        if (detail) {
            words.append(kpxcUI.createElement('div', 'kpxc-bar__detail', {}, detail));
        }
        if (address) {
            words.append(kpxcUI.createElement('div', 'kpxc-bar__detail kpxc-bar__address', {}, address));
        }

        const head = kpxcUI.createElement('div', 'kpxc-bar__head');
        head.append(icon === 'symbol' ? createSymbol() : createIcon(icon), words);
        head.firstElementChild.classList.add('kpxc-bar__mark', `kpxc-bar__mark--${icon}`);

        const actions = kpxcUI.createElement('div', 'kpxc-bar__actions');
        for (const button of buttons) {
            const element = kpxcUI.createElement('button', `kpxc-bar__button${button.weight ? ` kpxc-bar__button--${button.weight}` : ''}`, { type: 'button' }, button.text);
            element.addEventListener('click', e => {
                if (this.sight.counts(e, element)) {
                    e.stopPropagation();
                    button.act();
                }
            });
            element.addEventListener('mousedown', e => e.stopPropagation());
            actions.append(element);
        }

        this.container.replaceChildren(head, ...(buttons.length > 0 ? [ actions ] : []));
        if (kpxcFields.popoverSupported && !this.container.matches(':popover-open')) {
            this.container.showPopover();
        }
        this.container.classList.add('kpxc-bar--visible');
        // A bar with nothing to press, such as Saving…, never becomes ready, so a ready bar is always one that takes an answer.
        if (buttons.length > 0) {
            this.sight.start();
        } else {
            this.sight.stop();
        }
    }

    hide() {
        clearTimeout(this.hideTimer);
        this.offering = false;
        this.sight?.stop();
        if (!this.container) {
            return;
        }

        this.container.classList.remove('kpxc-bar--visible');
        this.container.replaceChildren();
        if (kpxcFields.popoverSupported && this.container.matches(':popover-open')) {
            this.container.hidePopover();
        }
    }

    isShown() {
        return Boolean(this.container?.classList.contains('kpxc-bar--visible'));
    }

    hideAfter(ms) {
        clearTimeout(this.hideTimer);
        this.hideTimer = setTimeout(() => this.hide(), ms);
    }

    // Asks the background for the tab's submitted login and offers it, or takes down an offer the background no longer holds, whose
    // buttons would save nothing.
    async offerSubmitted() {
        const offer = await sendMessage('take_save_offer');
        if (offer) {
            this.offerSave(offer);
            this.offering = true;
        } else if (this.offering) {
            this.hide();
        }
    }

    offerSave(offer) {
        const answer = (act) => () => this.answer(offer, act);
        const notNow = { text: tr('barNotNow'), act: answer('not-now') };
        const address = offer.typedOn ? tr('barTypedOn', [ offer.typedOn ]) : '';

        if (offer.offer === 'update') {
            this.show({ text: tr('barUpdateTitle', [ offer.username || tr('credentialsNoUsername'), offer.site ]), detail: tr('barUpdateDetail'),
                buttons: [ { text: tr('barUpdate'), act: answer('update'), weight: 'primary' }, notNow ] });
        } else if (offer.offer === 'choose') {
            this.show({ text: tr('barChooseTitle', [ offer.site ]), detail: offer.count > 1 ? tr('barChooseDetail', [ offer.count ]) : tr('barChooseDetailLocked'),
                buttons: [ { text: tr('barChoose'), act: answer('choose'), weight: 'primary' }, notNow ] });
        } else {
            this.show({ text: tr('barSaveTitle', [ offer.site ]), detail: offer.username || tr('credentialsNoUsername'),
                address, buttons: [ { text: tr('barSave'), act: answer('save'), weight: 'primary' }, notNow, { text: tr('barNever'), act: answer('never'), weight: 'quiet' } ] });
        }
    }

    async answer(offer, act) {
        if (act === 'not-now' || act === 'never') {
            this.hide();
            await sendMessage('answer_save_offer', [ offer.id, act ]);
            return;
        }

        const locked = kpxc.databaseState !== DatabaseState.UNLOCKED;
        this.show({ text: tr(locked ? 'unlockingInKeypaste' : act === 'choose' ? 'barChoosing' : 'barSaving'), icon: locked ? 'lock' : 'symbol', status: true });
        const result = await sendMessage('answer_save_offer', [ offer.id, act ]) ?? { state: 'refused' };
        this.showWritten(result);
    }

    // What keypaste wrote, with Undo for 30 seconds after a save or an update.
    showWritten(result) {
        const dismiss = { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' };

        if (result.state === 'done' && (result.written === 'saved' || result.written === 'updated')) {
            const undo = { text: tr('barUndo'), act: () => this.undo(result.uuid) };
            this.show({ text: tr(result.written === 'saved' ? 'barSaved' : 'barUpdated'), detail: result.written === 'updated' ? tr('barUpdateDetail') : '',
                icon: 'circle-check', status: true, buttons: [ undo, dismiss ] });
            this.hideAfter(UNDO_SHOWN_MS);
        } else if (result.state === 'done') {
            this.hide();
        } else {
            this.show({ text: tr(result.state === 'locked' ? 'loginListKeypasteLocked' : 'barNotSaved'), icon: 'alert-triangle', buttons: [ dismiss ] });
            this.hideAfter(REPORT_SHOWN_MS);
        }
    }

    async undo(uuid) {
        const result = await sendMessage('undo_login', [ uuid ]) ?? { state: 'refused' };
        this.show({ text: tr(result.state === 'done' ? 'barUndone' : 'barNotUndone'), icon: result.state === 'done' ? 'circle-check' : 'alert-triangle', status: true,
            buttons: [ { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' } ] });
        this.hideAfter(REPORT_SHOWN_MS);
    }

    // After Use filled a generated password: keypaste keeps it as a draft login until it is saved, and Cancel removes the draft.
    showDraft(kept) {
        if (!kept) {
            this.show({ text: tr('barDraftNotKept'), icon: 'alert-triangle', buttons: [ { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' } ] });
            this.hideAfter(REPORT_SHOWN_MS);
            return;
        }

        this.show({ text: tr('barDraftKept'), detail: tr('barDraftDetail'), icon: 'circle-check', status: true, buttons: [
            { text: tr('barCancelDraft'), act: () => this.cancelDraft() },
            { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' },
        ] });
        this.hideAfter(UNDO_SHOWN_MS);
    }

    async cancelDraft() {
        const result = await sendMessage('discard_draft') ?? { state: 'refused' };
        this.show({ text: tr(result.state === 'done' ? 'barDraftRemoved' : 'barNotUndone'), icon: result.state === 'done' ? 'circle-check' : 'alert-triangle', status: true,
            buttons: [ { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' } ] });
        this.hideAfter(REPORT_SHOWN_MS);
    }
}

const kpxcSaveBar = new SaveBar();
