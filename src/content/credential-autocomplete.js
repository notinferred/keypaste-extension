'use strict';

// What the list says when it has no logins to show, with the way forward.
const STATE_ROWS = {
    unpaired: { kind: 'status', icon: 'info', text: tr('loginListNotPaired'), button: tr('loginListPair'), act: 'pair' },
    disconnected: { kind: 'status', icon: 'triangle-alert', text: tr('errorNotConnected'), button: tr('popupReloadButton'), act: 'retry' },
    refused: { kind: 'status', icon: 'triangle-alert', text: tr('loginListRefused'), button: tr('popupReloadButton'), act: 'retry' },
    frame: { kind: 'status', icon: 'info', text: tr('credentialsBlockedInIframe') },
    'frame-refused': { kind: 'status', icon: 'info', text: tr('loginListFrameRefused') },
};

/**
 * The list a click on keypaste's key icon opens: the site, the names of its logins in every open vault and the vaults that are
 * locked, then New login and Open keypaste. It holds no password; a pick asks keypaste for that one login and fills it.
 */
class CredentialAutocomplete extends Autocomplete {
    constructor() {
        super();
        this.answer = { state: 'unlocked', entries: [], lockedVaults: [], site: '', warning: '' };
    }

    // Asks keypaste for the field's logins by name and shows the list beside it, whatever the answer, so its state is always said.
    // Reaching, the fill shortcut chose this frame, which the person never pointed at: keypaste asks no trust, and unless it served
    // the frame, as it does no frame it refuses and none while it is locked or out of reach, nothing shows. Says whether it showed.
    async open(field, { reaching = false } = {}) {
        const combination = await kpxcFields.getCombination(field);
        kpxc.submitUrl = kpxc.getFormActionUrl(combination);
        const answer = await kpxc.listLogins({ askTrust: !reaching });
        if (reaching && answer.state !== 'unlocked') {
            return false;
        }

        this.answer = answer;
        this.elements = this.answer.entries ?? [];
        kpxc.credentials = this.elements;
        await this.showList(field);
        return true;
    }

    rows() {
        const answer = this.answer;
        const rows = [];

        if (answer.site) {
            rows.push({ kind: 'site', text: answer.site });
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
            rows.push({ kind: 'login', uuid: entry.uuid, title: entry.name, username: entry.login, vault: entry.vault });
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
        const field = this.input;
        this.closeList();

        if (row.act === 'retry') {
            await kpxc.reconnect();
            await this.open(field);
        } else if (row.act === 'pair') {
            await sendMessage('open_options');
        } else if (row.act === 'unlock-keypaste') {
            await sendMessage('get_database_hash', [ false, true ]); // Asks keypaste to show its unlock
        } else {
            await sendMessage('open_keypaste', [ row.act, row.vault ?? '' ]);
        }
    }

    // Fills the one login picked into the field's form, which keypaste releases at once.
    async pick(uuid) {
        const field = this.input;
        this.closeList();

        const combination = await kpxcFields.getCombination(field);
        await kpxcFill.fillPicked(combination, uuid, field);
        field?.focus();
    }
}

const kpxcUserAutocomplete = new CredentialAutocomplete();
