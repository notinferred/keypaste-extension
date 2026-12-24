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
    disconnected: { kind: 'status', icon: 'triangle-alert', text: tr('errorNotConnected'), button: tr('popupReloadButton'), act: 'retry' },
    refused: { kind: 'status', icon: 'triangle-alert', text: tr('loginListRefused'), button: tr('popupReloadButton'), act: 'retry' },
    frame: { kind: 'status', icon: 'info', text: tr('credentialsBlockedInIframe') },
    'frame-refused': { kind: 'status', icon: 'info', text: tr('loginListFrameRefused') },
};

// What a pick fills followed by whose login it is, so logins of one title stay apart; a login with no username shows the kind alone.
const withUsername = (kind, entry) => (entry.login ? `${kind} · ${entry.login}` : kind);

/**
 * The list a click on keypaste's field icon opens: the site, the names of its logins in every open vault and the vaults that are
 * locked, then New login and Open keypaste. It holds no password; a pick asks keypaste for that one login and fills it.
 */
class CredentialAutocomplete extends Autocomplete {
    constructor() {
        super();
        this.answer = { state: 'unlocked', entries: [], lockedVaults: [], site: '', warning: '' };
        this.part = FillPart.BOTH;
    }

    // What a pick does, from the field the list opened in: the list's header says it and each login's second line names what goes in.
    heading() {
        return this.part === FillPart.PASSWORD
            ? { icon: 'key-round', text: tr('fillListPassword') }
            : { icon: 'key-round', text: tr('fillListLogin') };
    }

    // Names what a pick fills of a login, never a value: its username, or where the page shows only a password, Password and whose.
    fills(entry) {
        return this.part === FillPart.PASSWORD ? withUsername(tr('fillRowPassword'), entry) : entry.login || tr('credentialsNoUsername');
    }

    // Asks keypaste for the field's logins by name and shows the list beside it, whatever the answer, so its state is always said.
    // Reaching, the fill shortcut chose this frame, which the person never pointed at: keypaste asks no trust, and unless it served
    // the frame, as it does no frame it refuses and none while it is locked or out of reach, nothing shows. Says whether it showed.
    async open(field, { reaching = false } = {}) {
        const opening = this.opening = {};
        const combination = await kpxcFields.getCombination(field);
        kpxc.submitUrl = kpxc.getFormActionUrl(combination);
        this.part = kpxcFill.partFor(combination);
        const answer = await kpxc.listLogins({ askTrust: !reaching });
        // The answer can come minutes later, behind an unlock; a click elsewhere or another list meanwhile called this one off.
        if (this.opening !== opening || reaching && answer.state !== 'unlocked') {
            return false;
        }

        await this.take(answer);
        await this.showList(field);
        return true;
    }

    async take(answer) {
        this.answer = answer;
        this.elements = answer.entries ?? [];
        kpxc.credentials = this.elements;
    }

    // Asks for the page's logins again, naming this browser's pairing, so a locked keypaste unlocks for it and the open list then shows
    // them; a list closed meanwhile stays closed.
    async unlock() {
        const field = this.input;
        const asked = this.answer = { ...this.answer, state: 'unlocking' };
        this.unlockAsked = true;
        this.draw();
        this.updatePosition();
        // The button that had the focus is gone, and the arrow keys and Enter work from the field.
        field.focus({ preventScroll: true });

        const answer = await kpxc.listLogins({ unlock: true });
        if (this.input !== field || this.answer !== asked) {
            return;
        }

        await this.take(answer);
        this.draw();
        this.updatePosition();
    }

    // Whether the list that asked for an unlock stays through news of keypaste: through the unlock's, and, while it still waits, through
    // a check that could not tell. A lock closes it.
    outlives(news) {
        return this.isOpen() && this.unlockAsked === true
            && (news === DatabaseNews.UNLOCKED || news === DatabaseNews.UNKNOWN && this.answer.state === 'unlocking');
    }

    rows() {
        const answer = this.answer;
        const rows = [ { kind: 'heading', ...this.heading() } ];

        if (answer.site) {
            rows.push({ kind: 'site', text: answer.site });
        }

        if (answer.state === 'unlocking') {
            rows.push({ kind: 'status', icon: 'lock', text: tr('unlockingInKeypaste') });
            return rows;
        }

        if (answer.state === 'locked') {
            rows.push({ kind: 'status', icon: 'lock', text: tr('loginListKeypasteLocked'), button: tr('loginListUnlock'), act: 'unlock-keypaste' });
            return rows;
        }

        if (answer.state !== 'unlocked') {
            rows.push(STATE_ROWS[answer.state] ?? STATE_ROWS.disconnected);
            return rows;
        }

        if (answer.warning) {
            rows.push({ kind: 'warning', text: answer.warning });
        }

        for (const entry of this.elements) {
            rows.push({ kind: 'login', uuid: entry.uuid, title: entry.name, fills: this.fills(entry), vault: entry.vault });
        }

        for (const vault of answer.lockedVaults ?? []) {
            rows.push({ kind: 'status', icon: 'lock', text: tr('loginListVaultLocked', [ vault ]), button: tr('loginListUnlock'), act: 'unlock', vault });
        }

        if (this.elements.length === 0) {
            rows.push({ kind: 'note', text: tr('loginListNoLogins') });
        }

        rows.push({ kind: 'action', icon: 'plus', text: tr('loginListNewLogin'), act: 'new-login', vault: this.elements[0]?.vault ?? '' });
        if (this.elements.length > 0 || (answer.lockedVaults ?? []).length > 0) {
            rows.push({ kind: 'action', icon: 'external-link', text: tr('loginListOpenKeypaste'), act: 'open' });
        }

        return rows;
    }

    async itemClick(e, row) {
        if (!this.isGenuine(e)) {
            return;
        }

        e.stopPropagation();
        await this.pick(row.uuid);
    }

    async itemEnter(e, uuid) {
        if (!this.isGenuine(e)) {
            return;
        }

        await this.pick(uuid);
    }

    async actionClick(e, row) {
        if (!this.isGenuine(e)) {
            return;
        }

        e.stopPropagation();
        if (row.act === 'unlock-keypaste') {
            await this.unlock();
            return;
        }

        const field = this.input;
        this.closeList();

        if (row.act === 'retry') {
            await kpxc.reconnect();
            await this.open(field);
        } else if (row.act === 'pair') {
            await sendMessage('open_options');
        } else {
            await sendMessage('open_keypaste', [ row.act, row.vault ?? '' ]);
        }
    }

    // Fills the one login picked into the field's form, which keypaste releases at once.
    async pick(uuid) {
        const field = this.input;
        this.closeList();

        const combination = await kpxcFields.getCombination(field);
        await kpxcFill.fillPicked(combination, uuid);
        field?.focus();
    }
}

const kpxcUserAutocomplete = new CredentialAutocomplete();

/**
 * The list a one-time code field opens: the page's logins by name, the one last filled here first, and a pick fills that login's
 * current code, and nothing else of it, into the code field it was opened in.
 */
class CodeAutocomplete extends CredentialAutocomplete {
    heading() {
        return { icon: 'timer', text: tr('fillListCode') };
    }

    fills(entry) {
        return withUsername(tr('fillRowCode'), entry);
    }

    async open(field) {
        this.codeFields = kpxcCodeFields.groupOf(field);
        if (this.codeFields.length === 0) {
            return;
        }

        const opening = this.opening = {};
        const combination = { form: kpxc.getForm(field), username: field, password: null };
        kpxc.submitUrl = kpxc.getFormActionUrl(combination);
        const answer = await kpxc.listLogins();
        if (this.opening !== opening) {
            return;
        }

        await this.take(answer);
        await this.showList(field);
    }

    async take(answer) {
        const filled = await sendMessage('page_get_login_id');
        this.answer = answer;
        this.elements = [ ...(answer.entries ?? []) ].sort((a, b) => (b.uuid === filled) - (a.uuid === filled));
    }

    rows() {
        return super.rows().filter(row => row.act !== 'new-login');
    }

    async pick(uuid) {
        const fields = this.codeFields;
        this.closeList();

        const answer = await sendMessage('fill_totp', [ uuid, kpxc.submitUrl ]);
        if (answer?.state !== 'done' || !await kpxcCodeFields.fill(fields, answer.totp)) {
            const words = { locked: 'loginListKeypasteLocked', disconnected: 'errorNotConnected' }[answer?.state] ?? 'codeNotFilled';
            kpxcUI.createNotification('warning', tr(words));
            return;
        }

        await sendMessage('page_set_login_id', uuid);
        fields.at(-1)?.focus();
    }
}

const kpxcCodeAutocomplete = new CodeAutocomplete();
