'use strict';

// How long Undo stays on the bar after a save or update.
const UNDO_SHOWN_MS = 30 * 1000;
// How long a bar that only reports stays.
const REPORT_SHOWN_MS = 8 * 1000;

/**
 * keypaste's bar at the top of the page, which offers to save a submitted login or update a changed password: drawn in a closed
 * shadow root in the browser's top layer, so the page can neither read nor restyle it, and answering only a person's trusted
 * click on a bar that has been on screen half a second, unobscured. The bar sends only the answer; the submitted login waits in
 * the extension's background and goes to keypaste from there.
 */
class SaveBar {
    constructor() {
        this.wrapper = undefined;
        this.container = undefined;
        this.settling = new Settling();
        this.hideTimer = undefined;
    }

    ensureContainer() {
        if (this.wrapper) {
            return;
        }

        const colorStyleSheet = createStylesheet('css/colors.css');
        const styleSheet = createStylesheet('css/bar.css');
        this.wrapper = kpxcUI.createElement('div');
        this.wrapper.style.all = 'unset';
        this.wrapper.style.display = 'none';
        styleSheet.addEventListener('load', () => this.wrapper.style.display = 'block');

        this.container = kpxcUI.createElement('div', 'kpxc-bar', { popover: 'manual', role: 'region', 'aria-label': tr('popupTitle') });
        this.container.style.margin = 0;
        const shadowRoot = this.wrapper.attachShadow({ mode: 'closed' });
        shadowRoot.append(colorStyleSheet, styleSheet, this.container);
        document.body.append(this.wrapper);
        kpxcUI.observeWrapper(this.wrapper);
    }

    /**
     * Shows one message: its words, a line under them, and buttons, each { text, act, primary }, where act runs on a genuine click.
     * A bar replaces whatever the bar showed before, so proposals show one at a time.
     */
    show({ text, detail = '', icon = 'key-round', buttons = [], status = false }) {
        this.ensureContainer();
        clearTimeout(this.hideTimer);

        const mark = kpxcUI.createElement('img', 'kpxc-bar__mark', { src: browser.runtime.getURL('icons/keypaste.svg'), alt: '' });
        const words = kpxcUI.createElement('div', 'kpxc-bar__words', { role: status ? 'status' : 'alert' });
        const title = kpxcUI.createElement('div', 'kpxc-bar__text');
        title.append(kpxcUI.createIcon(icon), kpxcUI.createElement('span', '', {}, text));
        words.append(title);
        if (detail) {
            words.append(kpxcUI.createElement('div', 'kpxc-bar__detail', {}, detail));
        }

        const actions = kpxcUI.createElement('div', 'kpxc-bar__actions');
        for (const button of buttons) {
            const element = kpxcUI.createElement('button', `kpxc-bar__button${button.primary ? ' kpxc-bar__button--primary' : ''}`, { type: 'button' }, button.text);
            element.addEventListener('click', e => {
                if (this.isGenuine(e)) {
                    e.stopPropagation();
                    button.act();
                }
            });
            element.addEventListener('mousedown', e => e.stopPropagation());
            actions.append(element);
        }

        this.container.replaceChildren(mark, words, actions);
        if (kpxcFields.popoverSupported && !this.container.matches(':popover-open')) {
            this.container.showPopover();
        }
        this.container.classList.add('kpxc-bar--visible');
        // A bar with nothing to press, such as Saving…, never becomes ready, so a ready bar is always one that takes an answer.
        if (buttons.length > 0) {
            this.settling.start(this.wrapper);
        } else {
            this.settling.stop(this.wrapper);
        }
    }

    hide() {
        clearTimeout(this.hideTimer);
        this.settling.stop(this.wrapper);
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

    // As the list's picks: a trusted click, once the bar has been shown a moment, on a bar the page has not faded or covered.
    isGenuine(e) {
        if (!e.isTrusted || !this.settling.settled || isTampered(this.wrapper) || isTampered(this.container)) {
            return false;
        }

        if (e.detail > 0) {
            return document.elementFromPoint(e.clientX, e.clientY) === this.wrapper;
        }

        return true;
    }

    // Asks the background for the tab's submitted login and offers it, once.
    async offerSubmitted() {
        const offer = await sendMessage('take_save_offer');
        if (offer) {
            this.offerSave(offer);
        }
    }

    offerSave(offer) {
        const answer = (act) => () => this.answer(offer, act);
        const notNow = { text: tr('barNotNow'), act: answer('not-now') };

        if (offer.offer === 'update') {
            this.show({ text: tr('barUpdateTitle', [ offer.username || tr('credentialsNoUsername'), offer.site ]), detail: tr('barUpdateDetail'),
                buttons: [ { text: tr('barUpdate'), act: answer('update'), primary: true }, notNow ] });
        } else if (offer.offer === 'choose') {
            this.show({ text: tr('barChooseTitle', [ offer.site ]), detail: offer.count > 1 ? tr('barChooseDetail', [ offer.count ]) : tr('barChooseDetailLocked'),
                buttons: [ { text: tr('barChoose'), act: answer('choose'), primary: true }, notNow ] });
        } else {
            this.show({ text: tr('barSaveTitle', [ offer.site ]), detail: offer.username || tr('credentialsNoUsername'),
                buttons: [ { text: tr('barSave'), act: answer('save'), primary: true }, notNow, { text: tr('barNever'), act: answer('never') } ] });
        }
    }

    async answer(offer, act) {
        if (act === 'not-now' || act === 'never') {
            this.hide();
            await sendMessage('answer_save_offer', [ offer.id, act ]);
            return;
        }

        const locked = kpxc.databaseState !== DatabaseState.UNLOCKED;
        this.show({ text: tr(locked ? 'unlockingInKeypaste' : act === 'choose' ? 'barChoosing' : 'barSaving'), icon: locked ? 'lock' : 'key-round', status: true });
        const result = await sendMessage('answer_save_offer', [ offer.id, act ]) ?? { state: 'refused' };
        this.showWritten(result);
    }

    // What keypaste wrote, with Undo for 30 seconds after a save or an update.
    showWritten(result) {
        const dismiss = { text: tr('notificationDismiss'), act: () => this.hide() };

        if (result.state === 'done' && (result.written === 'saved' || result.written === 'updated')) {
            const undo = { text: tr('barUndo'), act: () => this.undo(result.uuid) };
            this.show({ text: tr(result.written === 'saved' ? 'barSaved' : 'barUpdated'), detail: result.written === 'updated' ? tr('barUpdateDetail') : '',
                icon: 'circle-check', status: true, buttons: [ undo, dismiss ] });
            this.hideAfter(UNDO_SHOWN_MS);
        } else if (result.state === 'done') {
            this.hide();
        } else {
            this.show({ text: tr(result.state === 'locked' ? 'loginListKeypasteLocked' : 'barNotSaved'), icon: 'triangle-alert', buttons: [ dismiss ] });
            this.hideAfter(REPORT_SHOWN_MS);
        }
    }

    async undo(uuid) {
        const result = await sendMessage('undo_login', [ uuid ]) ?? { state: 'refused' };
        this.show({ text: tr(result.state === 'done' ? 'barUndone' : 'barNotUndone'), icon: result.state === 'done' ? 'circle-check' : 'triangle-alert', status: true,
            buttons: [ { text: tr('notificationDismiss'), act: () => this.hide() } ] });
        this.hideAfter(REPORT_SHOWN_MS);
    }

    // After Use filled a generated password: keypaste keeps it as a draft login until it is saved, and Cancel removes the draft.
    showDraft(kept) {
        if (!kept) {
            this.show({ text: tr('barDraftNotKept'), icon: 'triangle-alert', buttons: [ { text: tr('notificationDismiss'), act: () => this.hide() } ] });
            this.hideAfter(REPORT_SHOWN_MS);
            return;
        }

        this.show({ text: tr('barDraftKept'), detail: tr('barDraftDetail'), icon: 'circle-check', status: true, buttons: [
            { text: tr('barCancelDraft'), act: () => this.cancelDraft() },
            { text: tr('notificationDismiss'), act: () => this.hide() },
        ] });
        this.hideAfter(UNDO_SHOWN_MS);
    }

    async cancelDraft() {
        const result = await sendMessage('discard_draft') ?? { state: 'refused' };
        this.show({ text: tr(result.state === 'done' ? 'barDraftRemoved' : 'barNotUndone'), icon: result.state === 'done' ? 'circle-check' : 'triangle-alert', status: true,
            buttons: [ { text: tr('notificationDismiss'), act: () => this.hide() } ] });
        this.hideAfter(REPORT_SHOWN_MS);
    }
}

const kpxcSaveBar = new SaveBar();
