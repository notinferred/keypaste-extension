'use strict';

// How long Undo stays on the bar after a save or update.
const UNDO_SHOWN_MS = 30 * 1000;
// How long a bar that only reports stays.
const REPORT_SHOWN_MS = 8 * 1000;
// How soon after it changed a page is looked at again for the site's answer, more seldom while a code is awaited or the form is still
// being filled in.
const LOOK_MS = 250;
const LOOK_SELDOM_MS = 1000;
// How long a page must show the same answer to be believed, and stay unchanged when it gives none; one that never does is waited for this long.
const STEP_SETTLE_MS = 2000;
const UNSETTLED_MS = 10 * 1000;
// How long a page the browser began to leave is left alone, since a slow site keeps it on screen.
const LEAVING_MS = 30 * 1000;
// How long before a held login is dropped it is asked about, whatever the page shows.
const ASK_BEFORE_END_MS = 30 * 1000;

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
        // The offer of a login not saved yet that the bar shows, or what its button began, as text; empty with none.
        this.offered = '';
        // The page being watched for the site's answer; another watch takes its place.
        this.watching = undefined;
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
        styleSheet.addEventListener('load', () => {
            this.wrapper.style.display = 'block';
            this.makeWay();
        });

        this.container = kpxcUI.createElement('div', 'kpxc-bar', { popover: 'manual', role: 'region', 'aria-label': tr('popupTitle') });
        this.container.style.margin = 0;
        this.shadowRoot = this.wrapper.attachShadow({ mode: 'closed' });
        this.shadowRoot.append(colorStyleSheet, styleSheet, this.container);
        kpxcUI.barHome().append(this.wrapper);
        kpxcUI.observeWrapper(this.wrapper, () => {
            this.hide();
            this.wrapper.remove();
        });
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
     * Shows one message: its words, a line under them, the login's username, its site and vault, and buttons, each { text, act, weight },
     * weight being primary, quiet or none, where act runs on a genuine click. A bar replaces whatever the bar showed before, so
     * proposals show one at a time.
     */
    show({ text, detail = '', name = '', address = '', vault = '', icon = 'symbol', buttons = [], status = false }) {
        this.ensureContainer();
        clearTimeout(this.hideTimer);
        this.offered = '';

        this.container.classList.toggle('kp-on-dark', kpxcUI.isOnDarkBackground(document.body));
        const words = kpxcUI.createElement('div', 'kpxc-bar__words', { role: status ? 'status' : 'alert' });
        words.append(kpxcUI.createElement('div', 'kpxc-bar__text', {}, text));
        if (detail) {
            words.append(kpxcUI.createElement('div', 'kpxc-bar__detail', {}, detail));
        }
        if (name) {
            words.append(this.createPrivateLine('kpxc-bar__name', name));
        }
        if (vault) {
            words.append(this.createPrivateLine('kpxc-bar__address', tr('barInVault', [ address, vault ])));
        } else if (address) {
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
        this.makeWay();
        // A bar with nothing to press, such as Saving…, never becomes ready, so a ready bar is always one that takes an answer.
        if (buttons.length > 0) {
            this.sight.start();
        } else {
            this.sight.stop();
        }
    }

    makeWay() {
        if (this.isShown()) {
            kpxcUI.keepOffFields(this.container, 'kpxc-bar--below');
        }
    }

    // A line only the person may read, such as a username, named and drawn by the stylesheet: a page's own search finds the text of a
    // closed shadow root.
    createPrivateLine(className, text) {
        return kpxcUI.createElement('div', `kpxc-bar__detail kpxc-bar__private ${className}`, { role: 'img', 'aria-label': text, 'data-text': text });
    }

    hide() {
        clearTimeout(this.hideTimer);
        this.offered = '';
        this.sight?.stop();
        if (!this.container) {
            return;
        }

        this.container.classList.remove('kpxc-bar--visible', 'kpxc-bar--below');
        this.container.replaceChildren();
        if (kpxcFields.popoverSupported && this.container.matches(':popover-open')) {
            this.container.hidePopover();
        }
    }

    isShown() {
        return Boolean(this.container?.classList.contains('kpxc-bar--visible'));
    }

    // Gives a check that the bar still shows what it shows now: an answer that comes after it was dismissed or replaced changes nothing.
    whileShowing() {
        const { firstChild } = this.container;
        return () => this.isShown() && this.container.firstChild === firstChild;
    }

    // Hides the bar once the person has had it before them this long, however long the page is in the background first.
    hideAfter(ms) {
        clearTimeout(this.hideTimer);
        if (document.hidden) {
            const { firstChild } = this.container;
            document.addEventListener('visibilitychange', () => firstChild === this.container.firstChild && this.hideAfter(ms), { once: true });
        } else {
            this.hideTimer = setTimeout(() => this.hide(), ms);
        }
    }

    // Asks the background for the tab's login: watches for the site's answer when it may save by itself, and otherwise offers it, or
    // takes down an offer the background no longer holds, whose buttons would save nothing. stayed says the login may be wrong.
    async offerSubmitted({ stayed = false, moved = false, again = false } = {}) {
        this.watching = undefined;
        const offer = await sendMessage('take_save_offer', [ { stayed: stayed || kpxcAnswer.carriedOn, moved, again } ]);
        if (offer?.automatic || offer?.unsent) {
            await this.watchAnswer(offer);
            return;
        }

        kpxcAnswer.isAwaited = false;
        if (offer?.saved) {
            this.showWritten({ state: 'done', ...offer.saved }, offer.saved);
        } else if (offer) {
            // Drawn anew, a bar takes no press until it has been seen again, so one that shows this offer already is left alone.
            if (again || JSON.stringify(offer) !== this.offered) {
                this.offerSave(offer);
            }
        } else if (this.offered) {
            this.hide();
        }
    }

    // Watches the page until the site has answered the login. One keypaste may save by itself is saved once the page shows a clear sign
    // that the person is signed in, and asked about when it settles on anything else; one whose sending was not seen is only asked
    // about, once the site has moved on.
    async watchAnswer(offer) {
        const watching = this.watching = {};
        const inPlace = kpxcAnswer.sent !== null;
        const page = kpxcAnswer.watchChanges();
        const askAt = offer.until - ASK_BEFORE_END_MS;
        let step;
        let [ started, since, changedAt ] = Array(3).fill(performance.now());
        if (!inPlace) {
            kpxcAnswer.watchLeaving();
        }

        try {
            while (this.watching === watching && Date.now() < offer.until) {
                const now = performance.now();
                if (page.isDue(offer.unsent || step === Step.CODE ? LOOK_SELDOM_MS : LOOK_MS)) {
                    const shown = page.read(offer);
                    since = shown === step ? since : now;
                    changedAt = now;
                    if (shown === Step.CODE && step !== shown && !kpxcAnswer.codeGiven && !offer.unsent) {
                        sendMessage('code_awaited', [ true ]);
                    }
                    step = shown;
                }
                // What a page shows while no one sees it may not be all it has to show, and one being left shows nothing new.
                if (document.hidden || now - kpxcAnswer.leavingAt < LEAVING_MS) {
                    started = since = changedAt = now;
                }

                const isLate = !offer.unsent && Date.now() >= askAt;
                const isOver = now - started >= UNSETTLED_MS;
                const isSettled = now - since >= STEP_SETTLE_MS && (step !== Step.UNCLEAR || isOver || now - changedAt >= STEP_SETTLE_MS);
                const isAnswered = isSettled && ([ Step.ASKS, Step.UNCLEAR, Step.SIGNED_IN ].includes(step) || (step === Step.PASSING && isOver && !offer.unsent));
                if (kpxcAnswer.carriedOn && !offer.unsent || isLate || isAnswered) {
                    // What styles alone change, such as a form fading out, is no change to the document, so it is read once more.
                    const shown = page.read(offer);
                    if (shown === step && await this.settleOffer(offer, step, inPlace)) {
                        return;
                    }
                    step = shown;
                    since = changedAt = now;
                }
                await new Promise(resolve => setTimeout(resolve, LOOK_MS));
            }
        } finally {
            page.stop();
        }
    }

    // Does what the site's answer calls for, and says whether that ends the watch.
    async settleOffer(offer, step, inPlace) {
        const hasMoved = step === Step.UNCLEAR || step === Step.SIGNED_IN;
        if (offer.unsent) {
            if (hasMoved) {
                await this.offerSubmitted({ moved: true });
            }
            return hasMoved || !inPlace;
        }

        await (step === Step.SIGNED_IN && !kpxcAnswer.carriedOn ? this.saveByItself(offer) : this.offerSubmitted({ stayed: true }));
        return true;
    }

    async saveByItself(offer) {
        const result = await sendMessage('answer_save_offer', [ offer.id, 'automatic' ]);
        if (result?.state === 'done') {
            kpxcAnswer.isAwaited = false;
            this.showWritten(result, offer);
        } else {
            await this.offerSubmitted({ stayed: true });
        }
    }

    // Shows a login that is not saved, until it is answered or the background drops it, which the bar then says.
    showUnsaved(offer, bar) {
        this.show(bar);
        this.offered = JSON.stringify(offer);
        this.hideTimer = setTimeout(() => this.showExpired(offer), Math.max(0, offer.until - Date.now()));
    }

    showExpired(offer) {
        this.show({ text: tr(offer.asks === 'finished' ? 'barStaysDraft' : 'barExpired'), name: offer.username, address: offer.site,
            icon: offer.asks === 'finished' ? 'symbol' : 'alert-triangle', buttons: [ this.dismiss() ] });
    }

    dismiss() {
        return { text: tr('notificationDismiss'), act: () => this.hide(), weight: 'quiet' };
    }

    offerSave(offer) {
        const answer = (act) => () => this.answer(offer, act);
        const notNow = { text: tr('barNotNow'), act: answer('not-now') };
        const username = offer.username || tr('credentialsNoUsername');
        const site = offer.typedOn ? tr('barTypedOn', [ offer.typedOn ]) : offer.site;

        if (offer.refused) {
            this.showUnsaved(offer, { text: tr('barNotSaved'), detail: tr(offer.refused), name: username, address: site, icon: 'alert-triangle',
                buttons: [ { ...this.dismiss(), act: answer('not-now') } ] });
        } else if (offer.state === 'not-running') {
            this.showUnsaved(offer, { text: tr('barNotSavedYet'), detail: tr('barOpenToSave'), icon: 'alert-triangle',
                buttons: [ { text: tr('loginListOpenKeypaste'), act: () => this.unlock(offer), weight: 'primary' }, notNow ] });
        } else if (offer.state === 'disconnected') {
            this.showUnsaved(offer, { text: tr('barNotSavedYet'), detail: tr('barNotRunning'), icon: 'alert-triangle',
                buttons: [ { text: tr('loginListTryAgain'), act: () => this.tryAgain(offer), weight: 'primary' }, notNow ] });
        } else if (offer.offer === 'update') {
            this.showUnsaved(offer, { text: tr('barUpdateTitle'), name: username, address: site,
                buttons: [ { text: tr('barUpdate'), act: answer('update'), weight: 'primary' }, notNow ] });
        } else if (offer.offer === 'choose') {
            this.showUnsaved(offer, { text: tr('barChooseTitle', [ offer.site ]), detail: offer.count > 1 ? tr('barChooseDetail', [ offer.count ]) : tr('barChooseDetailLocked'),
                buttons: [ { text: tr('barChoose'), act: answer('choose'), weight: 'primary' }, notNow ] });
        } else if (offer.state === 'locked') {
            this.showUnsaved(offer, { text: tr('barLocked'), name: username, address: site, icon: 'lock',
                buttons: [ { text: tr('popupUnlock'), act: () => this.unlock(offer), weight: 'primary' }, notNow ] });
        } else if (offer.asks === 'finished') {
            this.showUnsaved(offer, { text: tr('barFinishedTitle'), detail: tr('barFinishedDetail', [ offer.site ]),
                buttons: [ { text: tr('barSaveLogin'), act: answer('save'), weight: 'primary' }, { text: tr('barNotYet'), act: answer('not-yet') } ] });
        } else {
            this.showUnsaved(offer, { text: tr('barSaveTitle'), name: username, address: offer.length ? tr('barPasswordLength', [ site, offer.length ]) : site,
                buttons: [ { text: tr('barSave'), act: answer('save'), weight: 'primary' }, notNow,
                    ...(offer.length ? [] : [ { text: tr('barNever'), act: answer('never'), weight: 'quiet' } ]) ] });
        }
    }

    async answer(offer, act) {
        if ([ 'not-now', 'never', 'not-yet' ].includes(act)) {
            this.hide();
            await sendMessage('answer_save_offer', [ offer.id, act ]);
            return;
        }

        const locked = kpxc.databaseState !== DatabaseState.UNLOCKED;
        this.show({ text: tr(locked ? 'unlockingInKeypaste' : act === 'choose' ? 'barChoosing' : 'barSaving'), icon: locked ? 'lock' : 'symbol', status: true });
        const answering = sendMessage('answer_save_offer', [ offer.id, act ]);
        const result = await (locked ? kpxcHeldKeys.during(answering) : answering) ?? { state: 'refused' };
        if (result.state === 'done') {
            this.showWritten(result, offer);
        } else if (result.state === 'ask') {
            this.offerSave(result.offer);
        } else {
            this.showNotSaved(offer, act, result.state);
        }
    }

    // What stopped keypaste from saving, and what the person can do while the login is still held.
    showNotSaved(offer, act, state, detail = tr('barNotTaken')) {
        if (Date.now() >= offer.until) {
            this.showExpired(offer);
        } else if ([ 'locked', 'not-running', 'disconnected' ].includes(state)) {
            this.offerSave({ ...offer, state });
        } else if (state === 'unpaired') {
            this.showUnsaved(offer, { text: tr('barNotSavedYet'), detail: tr('loginListNotPaired'), icon: 'alert-triangle',
                buttons: [ { text: tr('loginListPair'), act: () => sendMessage('open_options'), weight: 'primary' }, this.dismiss() ] });
        } else {
            this.showUnsaved(offer, { text: tr('barNotSaved'), detail: detail, icon: 'alert-triangle', buttons: [
                { text: tr('loginListTryAgain'), act: () => this.answer(offer, act), weight: 'primary' },
                { text: tr('loginListOpenKeypaste'), act: () => this.openKeypaste(offer, act, state) },
                this.dismiss(),
            ] });
        }
    }

    // Brings keypaste forward for the person to see what stopped it, or says why it did not come, the login still held.
    async openKeypaste(offer, act, state) {
        const isShowing = this.whileShowing();
        const opened = await sendMessage('open_keypaste', [ 'open' ]).catch(() => undefined);
        if (opened?.state !== 'done' && isShowing()) {
            this.showNotSaved(offer, act, state, notOpenedWords(opened));
        }
    }

    // Reaches again for a keypaste that was not running, whose logins say anew what to offer.
    async tryAgain(offer) {
        this.showUnsaved(offer, { text: tr('unlockingInKeypaste'), status: true });
        await sendMessage('reconnect');
        await this.offerSubmitted({ stayed: true, again: true });
    }

    // Opening or unlocking keypaste to save a login saves it, unless keypaste then turns out to have one of that username. One that could
    // not be opened is left to the person to open.
    async unlock(offer) {
        this.showUnsaved(offer, { text: tr(offer.state === 'not-running' ? 'openingKeypaste' : 'unlockingInKeypaste'), icon: 'lock', status: true });
        await kpxcHeldKeys.during(sendMessage('unlock_keypaste'));
        const now = await sendMessage('take_save_offer', [ { stayed: true, again: true } ]);
        if (now?.id === offer.id && now.offer === 'save' && now.state === 'unlocked') {
            await this.answer(now, 'save');
        } else if (now) {
            this.offerSave(now.state === 'not-running' ? { ...now, state: 'disconnected' } : now);
        } else if (Date.now() < offer.until) {
            this.report('barNotTaken', false);
        } else {
            this.showExpired(offer);
        }
    }

    // What keypaste wrote, with Undo, which the toolbar's popup keeps for longer.
    showWritten({ written, uuid, vault }, { username, site }) {
        if (written !== 'saved' && written !== 'updated') {
            this.hide();
            return;
        }

        const isSaved = written === 'saved';
        const dismissed = () => sendMessage('notice_dismissed', [ uuid ]);
        const edit = { text: tr('barEdit'), act: () => this.edit(uuid) };
        const undo = { text: tr('barUndo'), act: () => this.undo(uuid, isSaved) };
        const dismiss = { ...this.dismiss(), act: () => (this.hide(), dismissed()) };
        this.show({ text: tr(isSaved ? 'barSaved' : 'barUpdated'), ...(isSaved ? { name: username || tr('credentialsNoUsername'), address: site, vault } : { detail: tr('barUpdateDetail') }), icon: 'circle-check', status: true,
            buttons: [ ...(isSaved && kpxc.features.includes(Feature.SAVES) ? [ edit ] : []), undo, dismiss ] });
        this.hideAfter(UNDO_SHOWN_MS);
        this.tellOnceSeen(uuid);
    }

    // Tells the background once the person had the notice before them, which the toolbar otherwise marks.
    tellOnceSeen(uuid) {
        const { firstChild } = this.container;
        const look = setInterval(() => {
            const isGone = this.container.firstChild !== firstChild;
            const isSeen = !isGone && !document.hidden && this.sight.settling.settled;
            if (isSeen) {
                sendMessage('notice_seen', [ uuid ]);
            }
            if (isGone || isSeen) {
                clearInterval(look);
            }
        }, LOOK_MS);
    }

    async edit(uuid) {
        const isShowing = this.whileShowing();
        const opened = await sendMessage('open_keypaste', [ 'login', uuid ]).catch(() => undefined);
        if (opened?.state === 'done') {
            if (isShowing()) {
                this.hide();
            }
            sendMessage('notice_dismissed', [ uuid ]);
        } else if (isShowing()) {
            this.show({ text: tr('barNotOpened'), detail: opened ? notOpenedWords(opened, '') : notOpenedWords(), icon: 'alert-triangle', status: true, buttons: [ this.dismiss() ] });
            this.hideAfter(REPORT_SHOWN_MS);
        }
    }

    async undo(uuid, isSaved) {
        const result = await sendMessage('undo_login', [ uuid ]) ?? { state: 'refused' };
        if (result.state !== 'done') {
            this.report('barNotUndone', false);
        } else if (isSaved) {
            this.report('barRemoved', true, { text: tr('barNever'), act: () => (this.hide(), sendMessage('never_save_here')) });
        } else {
            this.report('barUpdateUndone', true);
        }
    }

    // Says what came of a press, for a while.
    report(text, done, ...buttons) {
        this.show({ text: tr(text), icon: done ? 'circle-check' : 'alert-triangle', status: true, buttons: [ ...buttons, this.dismiss() ] });
        this.hideAfter(REPORT_SHOWN_MS);
    }

    // Asks to save the login now in a field's form, for the person who chose Save this login there, or says why it can't.
    async offerFrom(field) {
        const { login, notGiven } = kpxcForm.givenIn(field);
        const held = login && await sendMessage('remember_submitted_login', [ { ...login, asked: true } ]);
        if (held) {
            // The top frame shows the bar, as for a login sent from a frame.
            return;
        }

        this.show({ text: tr(login ? 'barFrameNotSaved' : 'barNothingToSave'), detail: tr(login ? 'barFrameNotSavedDetail' : notGiven ? 'barPasswordNotTyped' : 'barNoPassword'),
            icon: 'info', buttons: [ this.dismiss() ] });
        this.hideAfter(UNDO_SHOWN_MS);
    }

    // After Apply filled a generated password: keypaste keeps it as a draft login until it is saved, and Cancel removes the draft.
    showDraft(kept) {
        if (!kept) {
            this.report('barDraftNotKept', false);
            return;
        }

        this.show({ text: tr('barDraftKept'), detail: tr('barDraftDetail'), icon: 'circle-check', status: true,
            buttons: [ { text: tr('barCancelDraft'), act: () => this.cancelDraft() }, this.dismiss() ] });
        this.hideAfter(UNDO_SHOWN_MS);
        kpxcForm.noteApplied().then(() => this.offerSubmitted());
    }

    async cancelDraft() {
        const result = await sendMessage('discard_draft') ?? { state: 'refused' };
        this.report(result.state === 'done' ? 'barDraftRemoved' : 'barNotUndone', result.state === 'done');
    }
}

const kpxcSaveBar = new SaveBar();
