# KeePassXC-Browser provenance

| Field | Value |
|---|---|
| Upstream repository | <https://github.com/keepassxreboot/keepassxc-browser> |
| Tag | `1.10.4.1` |
| Commit | `8b0b2c4347126f4983f59ea7dd6ca2a2a667cf48` |
| Archive | `https://codeload.github.com/keepassxreboot/keepassxc-browser/tar.gz/8b0b2c4347126f4983f59ea7dd6ca2a2a667cf48`, SHA-256 `9db127b0f2a63885091935d90b4cff58198aa4b2cce243e61cdb6459b2994a5b` |
| Forked on | 2026-11-14 |
| Original work | KeePassXC-Browser by the KeePassXC Team and its contributors |
| Licence | GPL-3.0; see `LICENSE` |

keypaste's browser extension is this fork. `src/` is upstream's `keepassxc-browser/`; `dist/`, `build.js`, `package.json`, `package-lock.json`, `eslint.config.mjs`, `keepassxc-protocol.md`, `tests/` and `playwright.config.ts` come from the repository's root. Upstream's [CHANGELOG](https://github.com/keepassxreboot/keepassxc-browser/blob/1.10.4.1/CHANGELOG) records its history.

## Licence

The extension is GPL-3.0 and a separate program from keypaste's AGPL-3.0-only code: it runs in the browser and reaches keypaste only through native messaging, as the host `com.keypaste.browser`, never by linking. Lucide's icons (ISC), which keypaste adds, keep their licence on the options page; TweetNaCl.js and webextension-polyfill come from upstream unchanged.

## Local modifications

The wire protocol is upstream's, with the same NaCl box, so keypaste's relay answers `change-public-keys`, `get-databasehash`, `associate`, `test-associate`, `lock-database`, and the `database-locked` and `database-unlocked` signals as KeePassXC does. These things are keypaste's own, which [keepassxc-protocol.md](keepassxc-protocol.md#keypastes-changes) records: the answers to `associate` and `test-associate` name the `features` keypaste offers beyond the extension's first version; `get-logins` answers each entry with an empty password, its vault, the open vaults that are locked, the page's site and why every fill there is asked, and a list matching nothing is an answer rather than error 15; `get-login` asks for the one login the person picked by its `uuid`, for only the parts of it the page shows, or for the next part of the tab's last fill; both take a frame's own address with the tab's as `topUrl`; and `open-keypaste` brings keypaste forward.

### Removed

| What | Files and paths |
|---|---|
| Saving and updating a login from a page | `content/banner.js`, `css/banner.css`, `background/credentials.js`; `set-login`, the Save context menu item and command, form-submit detection in `content/form.js`, which keeps only the submit button Auto-Submit presses |
| Password generator | `content/pwgen.js`, `css/pwgen.css`, `icons/key.svg`; `generate-password`, its command and context menu item |
| TOTP as upstream fills it | `content/totp-field.js`, `content/totp-autocomplete.js`, `css/totp.css`, `icons/otp.svg`; `get-totp`, which gives a code for any entry the extension names, segmented code fields and their site exception, the Fill TOTP command and context menu item, and filling a code with the login; keypaste fills a one-time code its own way (see Changed) |
| Custom login fields and string fields | `content/custom-fields-banner.js`, `css/define.css`, `css/button.css`, `icons/custom_login_fields.svg`; filling `KPH:` string fields and the Fill attribute context menu; a field whose `autocomplete` is `one-time-code` is never taken for a username |
| Passkeys | `content/passkeys*.js`; `passkeys-register`, `passkeys-get` |
| HTTP authentication | `background/httpauth.js`, `popups/popup_httpauth.*`, `options/http-auth-dialog.png`; `httpAuth` in `get-logins` |
| Other requests keypaste does not answer | `get-database-groups`, `create-new-group`, `request-autotype` and its context menu item, Fill password and its command, the WebSocket connection |
| Several databases | The keyring holds one pairing, which a new pairing replaces |
| Settings | `options/` (settings, shortcuts and getting-started pages), `managed_storage.json` and the `storage.managed_schema` key, site preferences (ignored sites, allowed cross-origin frames, username-only pages), the colour and monochrome toolbar icon choices with `offscreen/`; the remaining settings are fixed in `background/page.js`, and `options/` is one page with the pairing, where keypaste's settings are, and the version, origin and licences |
| Getting started and update checks | The first-install page, the popup's getting-started and troubleshooting alerts (one line in the popup instead), the KeePassXC update check against GitHub, its new-version toolbar icons, and every reading of the KeePassXC version |
| Locales | Every `_locales` folder but `en`, whose strings are cut to those still used |
| Bootstrap and Fork Awesome | `bootstrap/`, `fonts/fork-awesome.min.css`, `fonts/forkawesome-webfont.woff2` and their licence texts; every Bootstrap class and Fork Awesome glyph in the pages |
| KeePassXC's artwork | `icons/keepassxc*.png`, `icons/keepassxc.svg`, `icons/locked.svg`, `icons/disconnected.svg`, `icons/toolbar/` |
| Colour theme | `get_color_theme`, the `colorTheme` setting and the `data-bs-theme` attribute; the pages and the content scripts follow `prefers-color-scheme` |
| Assets no longer referenced | `bootstrap/bootstrap.min.js`, `common/global_ui.js`, `icons/help.svg`, `icons/keepassxc-dark_*.png`, the dark and light toolbar icon sets |
| Repository files | `.github`, `.tx`, `.vscode`, `dev-resources`, `CHANGELOG`, `README.md`, `jsconfig.json`, the Prettier files and `src/manifest.json`; `tests/page.spec.ts` and the TOTP, password-change, version, placeholder, URL-trimming and slash tests, whose code is removed; `@npmcli/fs` |

Permissions go from `activeTab`, `clipboardWrite`, `contextMenus`, `cookies`, `nativeMessaging`, `notifications`, `offscreen`, `storage`, `tabs`, `webNavigation`, `webRequest`, `webRequestAuthProvider` (Firefox `webRequestBlocking` and `https://api.github.com/`) and optional `privacy`, to `contextMenus`, `nativeMessaging`, `storage`, `tabs` and `webNavigation`, with the same host permissions.

### Changed

- `background/keepass.js` makes the identification key before `associate` sends it (`beginPairing`, the `begin_pairing` message) and derives six digits from it, the first four bytes of its SHA-256, big-endian, modulo a million; the popup's and the options page's Pair this browser… show them while keypaste asks, with "Pair in keypaste only if it shows this code.", and keypaste's confirmation shows the same digits from the key it receives, so the messages carry nothing new.
- Nothing asks keypaste for logins as a page loads: `content/keypaste.js` and `content/observer-helper.js` only draw the key icon, and `content/username-field.js` asks for the page's logins, by name, when the person clicks it. The extension holds no password but while it fills the one picked, and `content/fill.js` fills only that one, from `get-login`; the auto-fill of a single login, the reuse of a tab's logins and filling from the page's load are gone.
- `background/page.js` sends keypaste the tab's address as the browser reports it, never the page's own. A frame of the tab's origin asks for the tab's address. A frame of another origin is asked about only when keypaste offers `frames`, the frame is https and it is not sandboxed (`content/keypaste.js` checks its own origin, and `background/page.js` the browser's `sender.origin` where it gives one); it asks with its own address, as the browser reports it, and the tab's as `topUrl`, and keypaste lists only the frame's own logins: as its page for a frame of the tab's own site, and once the frame is trusted there for one of another site. keypaste, not the extension, decides which frames are trusted, so the extension cannot trust one itself; any other frame is refused before keypaste is asked.
- The Fill username and password command, ⌃⇧U on a Mac and Alt+Shift+U elsewhere, does what a click on the key icon does (`content/keypaste.js`): within a split sign-in's continuation it fills the part left with no list, and otherwise opens keypaste's list, in the field with the focus or, with none, in the page's first login field, its username or the password of a form that shows none. `background/init.js` sends it to every frame of the tab, where only the one holding the focus, or the top one while the browser's own window holds it, acts; when none does, it asks the top document and then each frame in the browser's order for its first login field until one acts. A frame it reaches that way asks keypaste with `askTrust` false and shows nothing unless keypaste serves it, so the shortcut never brings a trust question about a frame the person did not point at. Upstream's command fills from the focused field alone.
- A pick asks keypaste for only the fields its form shows (`content/fill.js`): the username alone on a page that shows only a username, so no password leaves keypaste there, the password alone on a password-only page, and both otherwise; the fill sets only the fields the answer carries.
- After a fill, keypaste names the registrable domain and the seconds within which the next click in that tab may continue it. `background/page.js` keeps that per tab, never a value, and forgets it when the tab closes, moves to another site, or keypaste locks; a click on the key icon in a password or one-time code field of a page on that domain then asks keypaste for that part alone with `continued`, with no list, and opens the list if keypaste refuses. keypaste decides and records each continued fill.
- A field that asks for a one-time code, by `autocomplete="one-time-code"` or, as upstream's `content/totp-field.js` read it, by its words and shape (`kpxcFields.isOneTimeCodeField`), gets the key icon while keypaste offers `totp`; a pick there, or a continued click, fills the item's current code, which keypaste computes. The extension never asks for or holds a seed.
- `common/sites.js` lists Apple's and iCloud's sign-in pages, `www.icloud.com`, `appleid.apple.com` and `account.apple.com`, beside `idmsa.apple.com`, whose exceptions are upstream's.
- `background/init.js` adds its message listener in the worker's first turn and has it wait for the worker's start, since the browser delivers the message that starts a stopped worker only to listeners added then; upstream adds it after reading storage, so a press of Connect, or any page's message, sent while the worker was starting was dropped.
- `background/client.js` times a request from when every request sent before it on the native port is answered, since keypaste answers one at a time: a status check queued behind a pairing the person is still confirming is no longer taken for keypaste being unreachable, which cleared the database hash the pairing's answer is verified against.
- `background/client.js` answers a request still waiting on the native port a reconnect closes as not connected at once, rather than at its timeout: the worker's first connect, overtaken by a Connect pressed while it starts, otherwise resynced every page five seconds later and closed a login list the person had open.

### Restyled

The popup, the login popup, the options page, the field icon, the drop-down and the page notifications follow keypaste's design system, light and dark, in hand-written CSS: `css/colors.css` holds the palette as variables for the pages and the shadow roots, and `css/page.css` the pages' type, buttons, fields, focus ring and notes. The content scripts' UI stays in closed shadow roots, as upstream's does.

- Icons are Lucide's, from `third_party/lucide/icons/`, inline in the pages and drawn by `kpxcUI.createIcon` in the content scripts.
- The palette is DESIGN's Native one with system blue as the accent, as keypaste.com's `brand.css` derives it, and the pages and the content scripts use the system's interface and monospace faces, bundling none.
- The field icon is Lucide's `key-round` on the brand's tile (`icons/field-key.svg`), the same in every state; its tooltip says when keypaste is locked or can't be reached, and the list says it too.
- `render-icons.js` draws `icons/` from `assets/brand/`'s two tiles, the mark as SVG and PNG at 16, 32, 48, 96 and 128 px, and the locked, disconnected and unpaired toolbar states as the favicon cut with a badge whose glyph says the state.
- The popup heads each state with its name, such as Paired and the pairing's name, Locked or Can't reach keypaste, keeps the lock button's place before Settings, says how many login fields Find login fields again found, and maps keypaste's protocol errors to "keypaste didn't answer" with the error as a tooltip. The login popup draws its logins as the list does, under the site, with a search field once there are several. The drop-down is keypaste's list (`content/autocomplete.js`, `content/credential-autocomplete.js`, `css/autocomplete.css`): opened only by the key icon, in a closed shadow root in the browser's top layer and kept inside the viewport, it heads with the site under a globe and any warning keypaste sends, lists each login as a `listbox` `option` with a tile on one of DESIGN's seven hues, picked from its UUID as the desktop picks it, its title, its username and, while several vaults are open, its vault, then a row for each locked vault with Unlock…, and New login… and Open keypaste. With nothing to list it says "No logins", "keypaste is locked" with Unlock…, "This browser isn't paired" with Pair…, which opens the options page, or "Can't reach keypaste" or "keypaste didn't answer" with Try again. A status line announces the login the arrow keys choose, since focus stays in the page's field. A pick counts only from a trusted click or key, half a second after the list appears, while the list is the topmost element under the pointer and neither it nor its ancestors is faded, filtered, masked or clipped. A notification names keypaste, carries a status icon and a Dismiss button, and is announced as a status or, for an error or warning, an alert; clicking the key icon while keypaste can't be reached leaves that to the list.
- Button names and words follow DESIGN's voice: Reload is Try again, and no message carries an exclamation mark.

### Renamed

- The native host `org.keepassxc.keepassxc_browser` is `com.keypaste.browser`.
- The extension is `keypaste`, described as "Fill your logins from keypaste", version `1.0.1`, homepage `https://keypaste.com`; Firefox's add-on ID is `browser@keypaste.com`, and the Chromium manifest's `key` is the Chrome Web Store item's public key, `keys/chrome.pub`.
- Strings that named KeePassXC as the app name keypaste, in keypaste's words: vault for database, and sentence case.
- `content/keepassxc-browser.js` is `content/keypaste.js`, and `isKeePassXCAvailable` and the status's `keePassXCAvailable` are `isKeypasteAvailable` and `keypasteAvailable`.
- `build.js` writes `artifacts/extension/keypaste-chromium.zip` and `keypaste-firefox.zip`, and an unpacked copy of each carrying `LICENSE`, byte for byte the same on every run, without Transifex and without changing `src/`. `tests/pair-in-browsers.js` is keypaste's, driven by `scripts/verify-extension-load.sh`.

Other identifiers, such as the `kpxc` prefixes, the `keepass` object and `keepassxc-protocol.md`, keep upstream's names.
