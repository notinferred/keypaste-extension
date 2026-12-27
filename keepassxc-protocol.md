## keepassxc-protocol

Transmitting messages between KeePassXC and keepassxc-browser is totally rewritten. This is still under development.
Now the requests are encrypted by [TweetNaCl.js](https://github.com/dchest/tweetnacl-js) box method and does the following:

1. keepassxc-browser generates a key pair (with public and secret key) and transfers the public key to KeePassXC
2. When KeePassXC receives the public key it generates its own key pair and transfers the public key to keepassxc-browser. Public key is transferred in plain-text. Secret keys are never transferred or used anywhere except when encrypting/decrypting.
3. All messages between the browser extension and KeePassXC are now encrypted.
4. When keepassxc-browser sends a message it is encrypted with KeePassXC's public key, a random generated nonce and keepassxc-browser's secret key.
5. When KeePassXC sends a message it is encrypted with keepassxc-browser's public key and an incremented nonce.
6. Databases are stored with newly created public key used with `associate`. A new key pair for data transfer is generated each time keepassxc-browser is launched. This saved key is not used again, as it's only used for identification.

Thus there are three key pairs involved in every communication:
- `host key` - A temporary key pair created by KeePassXC to encrypt the communication of the current session.
- `client key` - A temporary key pair created by keepassxc-browser to encrypt the communication of the current session.
- `identification key` - A permanent key pair created by keepassxc-browser used to authenticate the browser in later sessions after it was successfully *associated* with a database. This one should be stored safely by the browser. Note that only the public key part is ever used which might be a tiny flaw in the protocol since that part is also stored in the database.

Encrypted messages are built with these JSON parameters:
- action - `test-associate`, `associate`, `get-logins`, `get-logins-count`, `set-login`...
- message - Encrypted message, base64 encoded
- nonce - 24 bytes long random data, base64 encoded. This is incremented to the response.
- clientID - 24 bytes long random data, base64 encoded. This is used for a single session to identify different browsers if multiple are used with proxy application.
- requestID (optional) - A random 8 character string. Used to identify error responses. Currently used only with `generate-password`.

Currently these messages are implemented:
- `associate`: Request for associating a new client with KeePassXC.
- `change-public-keys`: Request for passing public keys from client to server and back.
- `create-new-group`: Request for creating a new group to database.
- `database-locked`: A signal from KeePassXC, the current active database is locked.
- `database-unlocked`: A signal from KeePassXC, the current active database is unlocked.
- `generate-password`: Request for generating a password. KeePassXC's settings are used.
- `get-database-groups`: Returns all groups from the active database.
- `get-databasehash`: Request for receiving the database hash (SHA256) of the current active database.
- `get-logins`: Requests for receiving credentials for the current URL match.
- `get-totp`: Request for receiving the current TOTP.
- `lock-database`: Request for locking the database from client.
- `passkeys-get`: Request for Passkeys authentication.
- `passkeys-register`: Request for Passkeys credential registration.
- `request-autotype`: Performs Global Auto-Type.
- `set-login`: Request for adding or updating credentials to the database.
- `test-associate`: Request for testing if the client has been associated with KeePassXC.

### associate
Unencrypted message:
```json
{
    "action": "associate",
    "key": "<client public key>",
    "idKey": "<a new identification public key>"
}
```

Request:
```json
{
    "action": "associate",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "hash": "29234e32274a32276e25666a42",
    "version": "2.7.0",
    "success": "true",
    "id": "testclient",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

### change-public-keys
Request:
```json
{
    "action": "change-public-keys",
    "publicKey": "<client public key>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response (success):
```json
{
    "action": "change-public-keys",
    "version": "2.7.0",
    "publicKey": "<host public key>",
    "success": "true"
}
```

### create-new-group
Unencrypted message:
```json
{
    "action": "create-new-group",
    "groupName": "<group name or path>"
}
```

Request:
```json
{
    "action": "create-new-group",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "name": "<group name>",
    "uuid": "<group UUID>"
}
```

### generate-password
Request (no unencrypted message is needed):
```json
{
    "action": "generate-password",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>",
    "requestID": "<request ID>"
}
```

Response message data (success, decrypted):
```json
{
    "version": "2.7.0",
    "password": "testclientpassword"
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

Response message data (success, decrypted, KeePassXC 2.7.0 and later):
```json
{
    "version": "2.7.0",
    "password": "thePassword",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

### get-database-groups
Unencrypted message:
```json
{
    "action": "get-database-groups"
}
```

Request:
```json
{
    "action": "get-database-groups",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "defaultGroup": "<default group name>",
    "defaultGroupAlwaysAllow": false,
    "groups": [
        {
            "name": "Root",
            "uuid": "<group UUID>",
            "children": [
                {
                    "name": "KeePassXC-Browser Passwords",
                    "uuid": "<group UUID>",
                    "children": []
                },
                {
                    "name": "SecondRoot",
                    "uuid": "<group UUID>",
                    "children": [
                        {
                            "name": "Child",
                            "uuid": "<group UUID>",
                            "children": [
                                {
                                    "name": "GrandChild",
                                    "uuid": "<group UUID>",
                                    "children": []
                                }
                            ]
                        }
                    ]
                },
                {
                    "name": "ThirdRoot",
                    "uuid": "<group UUID>",
                    "children": [
                        {
                            "name": "Child2",
                            "uuid": "<group UUID>",
                            "children": []
                        }
                    ]
                },
                {
                    "name": "Child2",
                    "uuid": "<group UUID>",
                    "children": []
                }
            ]
        }
    ]
}
```

### get-databasehash
Unencrypted message:
```json
{
    "action": "get-databasehash"
}
```

Request:
```json
{
    "action": "get-databasehash",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "action": "hash",
    "hash": "29234e32274a32276e25666a42",
    "version": "2.2.0"
}
```

### get-logins
Unencrypted message:
```json
{
    "action": "get-logins",
    "url": "<snip>",
    "submitUrl": "<optional>",
    "httpAuth": "<optional>",
    "keys": [
        {
            "id": "<saved database identifier received from associate>",
            "key": "<saved identification public key>"
        },
        ...
    ]
}
```

Request:
```json
{
    "action": "get-logins",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "count": "2",
    "entries" : [
    {
        "login": "user1",
        "name": "user1",
        "password": "passwd1"
    },
    {
        "login": "user2",
        "name": "user2",
        "password": "passwd2",
        "expired": "true"
    }],
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "success": "true",
    "hash": "29234e32274a32276e25666a42",
    "version": "2.2.0"
}
```

### get-totp (KeePassXC 2.6.1 and newer)
Request (no unencrypted message is needed):
```json
{
    "action": "get-totp",
    "uuid": "<entry UUID>"
}
```

Response message data (success, decrypted):
```json
{
    "totp": "<TOTP>",
    "version": "2.2.0",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

### lock-database
Unencrypted message:
```json
{
    "action": "lock-database"
}
```

Request:
```json
{
    "action": "lock-database",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success always returns an error, decrypted):
```json
{
    "action": "lock-database",
    "errorCode": 1,
    "error": "Database not opened",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

### request-autotype (KeePassXC 2.7.0 and newer)
Request (no unencrypted message is needed):
```json
{
    "action": "request-autotype",
    "search": "<base domain of URL>"
}
```

Response message data (success, decrypted):
```json
{
    "version": "2.7.0",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
}
```

### set-login
Unencrypted message (downloadFavicon supported in KeePassXC 2.7.0 and later, but not when updating credentials):
```json
{
    "action": "set-login",
    "url": "<snip>",
    "submitUrl": "<snip>",
    "id": "testclient",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "login": "user1",
    "password": "passwd1",
    "group": "<group name>",
    "groupUuid": "<group UUID>",
    "uuid": "<entry UUID>",
    "downloadFavicon": "true"
}
```

Request:
```json
{
    "action": "set-login",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "count": null,
    "entries" : null,
    "error": "",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "success": "true",
    "hash": "29234e32274a32276e25666a42",
    "version": "2.2.0"
}
```

### test-associate
Unencrypted message:
```json
{
    "action": "test-associate",
    "id": "<saved database identifier received from associate>",
    "key": "<saved identification public key>"
}
```

Request:
```json
{
    "action": "test-associate",
    "message": "<encrypted message>",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "clientID": "<clientID>"
}
```

Response message data (success, decrypted):
```json
{
    "version": "2.7.0",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "hash": "29234e32274a32276e25666a42",
    "id": "testclient",
    "success": "true"
}
```

### passkeys-get (decrypted, KeePassXC 2.7.7 and newer)
Unencrypted message:
```json
{
    "action": "passkeys-get",
    "publicKey": PublicKeyCredentialRequestOptions,
    "origin": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "keys: [
        {
            "id": "<saved database identifier received from associate>",
            "key": "<saved identification public key>"
        },
        ...
    ]
}
```

Response (success, decrypted):
```json
{
    "version": "2.7.7",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "response": PublicKeyCredential
}
```

Response (error, decrypted):
```json
{
    "version": "2.7.7",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "response": {
        "errorCode": "<error code>"
    }
}
```

### passkeys-register (decrypted, KeePassXC 2.7.7 and newer)
Unencrypted message:
```json
{
    "action": "passkeys-register",
    "publicKey": PublicKeyCredentialCreationOptions,
    "origin": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "groupName": "<optional, KeePassXC 2.7.10 and newer>",
    "keys: [
        {
            "id": "<saved database identifier received from associate>",
            "key": "<saved identification public key>"
        },
        ...
    ]
}
```

Response (success, decrypted):
```json
{
    "version": "2.7.7",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q"
    "response": PublicKeyCredential
}
```

Response (error, decrypted):
```json
{
    "version": "2.7.7",
    "success": "true",
    "nonce": "tZvLrBzkQ9GxXq9PvKJj4iAnfPT0VZ3Q",
    "response": {
        "errorCode": "<error code>"
    }
}
```

### keypaste's changes

keypaste's relay answers `get-logins` with names only, and actions of its own fill the one login the person picked, bring keypaste forward, and keep or remove a draft login and undo a save. The relay sends the vault's owner each as a typed request, never this JSON, and only under the pairing the last `test-associate` proved.

`get-databasehash`'s error 1 carries `keypaste`: `locked` when keypaste runs with every vault locked, `not-running` when no keypaste answers, which the popup tells apart.

A request the person started that writes or releases (`set-login`, `get-totp`, `keep-draft`, `discard-draft` and `undo-login`), or that asks for a page's logins or a password as the person presses Unlock (`get-logins`, `generate-password`), carries `triggerUnlock` in the outer message and the pairing's `id` and identification `key` in the message. With every vault locked, keypaste holds that one request while the person unlocks in keypaste's own window, then checks the pairing and finishes it, so its answer can take up to two minutes; the extension sends no other request meanwhile and its popup says "Waiting for keypaste…". The popup's Cancel closes the native port, which ends the request for the extension, and opens a new one; no message says so, and keypaste's app may hold its unlock, and refuse another, until that wait ends.

`generate-password` sends the tab's `url` and the field's `passwordrules`, `minlength`, `maxlength` and `pattern`, each a string when the field has it, or, once the site has asked again after it was given a new password, for the lengths and a limit to letters and numbers that the page says clearly beside the field (before that nothing is read from its words, which are never sent), and is answered with `password` and `generated`, the generator history's id a draft names. With feature `generator` it may also carry one of two members:

- `settings`, what the person chose in the popup, as words of a fixed list: `password length=20 upper lower digits symbols no-lookalikes`, or `passphrase words=6 separator=. capitals number`, where the separator is `.`, `_` or `,`. keypaste holds them to what the site takes and refuses what can't fit. It keeps the password only in memory, and `generated` then names it there. The answer adds `bits`, its estimated strength, and, when the site states rules, `limits`, such as `min=8 max=16 upper lower digits`. To a locked keypaste, whose features are not known yet, `settings` is sent too; an answer without `bits` did not follow them.
- `used`, the id of such a password the person applied or copied. keypaste writes it to the generator history, and answers with an empty `password` and the history's id as `generated`.

`set-login` sends `answer`: `save`, `update` with the one matching login's `uuid`, `choose`, which opens keypaste's window to pick among several, or, with feature `saves`, `automatic`, which saves a new login the person sent on a site whose next page then showed a clear sign that the person is signed in, with no question asked: it carries no `triggerUnlock`, and keypaste refuses it when the site has a login of that username or none is given, and the extension then asks. With feature `email`, `save`, `automatic` and `choose` carry `email`, the address a sign-up took beside its username, which keypaste keeps on the new login; it is left out where it is the username or is no plain address of at most 320 characters, since keypaste refuses a save with one. `set-login` is answered with `written` (`saved`, `updated` or `none`) and the login's `uuid`. `get-totp` sends the picked login's `uuid` and the tab's `url`, and is answered with `totp`, with `continueSite` and `continueSeconds` as `get-login`'s; with `continued` (feature `continued`), `"true"`, it asks for the current code of the tab's last fill, `uuid` naming that fill's login, with no list and no pick, and with `topUrl` (feature `frames`) it is sent from a frame of another origin, as `get-logins` is.

Every member below that the extension's first version, 1.0.0, did not send is optional, and each needs a feature keypaste offers. The answers to `associate` and `test-associate` carry them in `features`, those the vault's owner offers and the relay forwards:

```json
{
    "features": [ "fill", "continued", "frames" ],
    "hash": "<database hash>",
    "id": "<pairing>",
    "nonce": "<incremented nonce>",
    "success": "true",
    "version": "2.6.0"
}
```

With no `features`, the extension does as 1.0.0 did: a pick fills both fields, every frame of another origin is refused, and no continued fill is asked for. The relay refuses with error 6 any member whose feature the owner did not offer, so an older keypaste never releases more than it was asked for.

`test-associate` also sends `version`, the extension's own manifest version, such as `"1.0.3"`, from 1.0.3 on. It goes out before the extension knows the features, so the relay does not refuse the check over it: to an owner that offers `version` it forwards the version, or an empty one when the extension sent none or one that is not one to four numbers from 0 to 65535 with no leading zero, joined by dots, and to any other owner nothing. keypaste's Settings shows the version beside the pairing, and an empty one as an extension too old to say. When the version is older than the one keypaste expects, the answer carries `"checkUpdate": "true"`; the extension then asks the browser to check its store (`runtime.requestUpdateCheck`, which Firefox lacks), at most once an hour, and restarts to apply an update found once it holds nothing a restart would lose: no request waiting on keypaste, on an unlock or on the person's answer, no login waiting for its bar, no Undo still open, no draft login and no fill the next click may continue; until then it looks again each minute. Nothing comes back from that check: the next `test-associate` names the version running.

`get-logins` is sent only when the person clicks keypaste's field icon or its field, presses the fill shortcut, chooses to fill from the browser's right-click menu or opens the toolbar popup, with the tab's address as the browser reports it. Its answer carries each matching login of every open vault with an empty `password`, with feature `codes` whether it has a one-time code in `hasCode`, `"true"` or `"false"`, the vault's name in `vault` while several vaults are open, the open vaults that are locked, the page's `site` and, for an `http` page, a single-label host or a form posting to another site, a `warning` the list shows before a pick. A login without `hasCode` may have a code or not, and a code field's list leaves out only one that has `"false"`. A list matching nothing is this answer with no entries, not error 15. Error 1 means no vault is unlocked. When a click on the field icon or the shortcut is answered with exactly one login, no locked vault and no warning, on the tab's own site and with no unlock since the click, the extension asks for that login with `get-login` at once, as if the person had picked it.

A frame whose origin is not the tab's sends its own address in `url` and the tab's in `topUrl`, both as the browser reports them, and only when keypaste offers `frames` and the frame is https and not sandboxed. keypaste lists only the frame's own logins, never the tab's. An https frame of the tab's own site, the same registrable domain and scheme, is answered as that site's page; one of another site only when keypaste trusts it: one of its own short list of known sign-in frames, such as Apple's `idmsa.apple.com` on iCloud's pages, or one the person trusted for this pairing, top site and frame site when keypaste asked them, which Settings can remove. The request waits while keypaste asks. With `askTrust` `"false"`, which the fill shortcut sends for a frame it reached with no field focused, keypaste asks nobody and refuses a frame of another site it neither knows nor was told to trust. Error 6 is keypaste's refusal of the frame.

Response message data (success, decrypted):
```json
{
    "count": 1,
    "entries": [
        { "login": "maya@acme.dev", "name": "GitHub", "password": "", "uuid": "0123456789abcdef0123456789abcdef", "vault": "Personal" }
    ],
    "lockedVaults": [ "Acme" ],
    "site": "github.com",
    "warning": "",
    "id": "<pairing>",
    "nonce": "<incremented nonce>",
    "success": "true",
    "version": "2.6.0"
}
```

### get-login (keypaste)
Asks for the one login the person picked, which keypaste fills at once, or the next part of the tab's last fill; error 6 is a refusal by keypaste's rules, a login that does not match the page or a fill keypaste does not continue among them, error 15 a request naming no login, and error 1 a locked keypaste.

- `fill` (feature `fill`) names what the page shows, so only that is released: `username` on a page showing a username and no password, where no password leaves keypaste; `password` on a page showing a password and no username; `both`, as a request without `fill` asks. A one-time code is asked for with `get-totp`, never here.
- `emailOnly` (feature `fill-email`), `"true"`, says that the box asks only for an email. keypaste then answers in `login` with the address in the login's Email field in place of its username, and with the username where that is an email itself or the login has no one valid address there. It comes only with a pick whose `fill` is `username` or `both`: keypaste refuses it, with error 6, with `password`, with `continued` and on any other message. The extension sends it as the box's type, autocomplete or label says so and no label asks for a username, a phone number or the like too.
- `continued` (feature `continued`), `"true"`, asks for the next part of the tab's last fill with no list and no pick, `uuid` naming that fill's login. After each fill keypaste allows, for that pairing, one fill of each part not yet filled of the same login, its username, password or current one-time code (`get-totp`), within the seconds and on pages of the registrable domain the answer names, once; a new pick replaces it. A code fill leaves the rest the same way, so a code picked first lets the password follow. The extension keeps the continuation per tab and forgets it when the tab closes, leaves the site or keypaste locks; keypaste does not know tabs, and checks the pairing, the login, the registrable domain and scheme, the window and the parts left. The extension sends it only on a click on keypaste's field icon, the fill shortcut or a choice in the browser's right-click menu, never on a click in the field itself.
- `topUrl` (feature `frames`), for a frame of another origin, as in `get-logins`.

Unencrypted message:
```json
{
    "action": "get-login",
    "url": "<the tab's address, or a frame's own>",
    "submitUrl": "<optional>",
    "uuid": "<the picked entry's uuid>",
    "fill": "username",
    "emailOnly": "true",
    "topUrl": "<the tab's address, for a frame of another origin>",
    "keys": [ { "id": "<pairing>", "key": "<identification public key>" } ]
}
```

Response message data (success, decrypted): `login` is empty unless the username was released, and `password` unless the password was. `continueSite` is the registrable domain on whose pages the next click in this tab may continue the fill, and `continueSeconds` for how long, 120; they are empty and 0 when nothing is left to continue.
```json
{
    "count": 1,
    "entries": [ { "login": "maya@acme.dev", "name": "GitHub", "password": "", "uuid": "0123456789abcdef0123456789abcdef" } ],
    "continueSite": "github.com",
    "continueSeconds": 120,
    "id": "<pairing>",
    "nonce": "<incremented nonce>",
    "success": "true",
    "version": "2.6.0"
}
```

### open-keypaste (keypaste)
Brings keypaste's window forward for what the person pressed: `open`, `unlock` with the locked vault's name in `vault`, or, where keypaste announces the feature `saves`, `login` with the tab's `url` and the login's `uuid`, which opens that login. It releases nothing; the answer carries only `success`. A refusal is error `6`, whose `error` may be keypaste's reason in words for the person. A reason never names a vault or an item, since it is shown in the page, which could find it there.

Unencrypted message:
```json
{
    "action": "open-keypaste",
    "what": "unlock",
    "vault": "Acme"
}
```

`start` has the relay start a keypaste that isn't running, for a browser that holds no pairing yet, whose requests can name none. It carries nothing else, and no `triggerUnlock`:
```json
{
    "action": "open-keypaste",
    "what": "start"
}
```

The answer carries only `success`: keypaste was started, is starting or already runs. The relay answers without waiting for it to open, though on macOS it may take up to 10 seconds to hand the request to the system, and starts it at most once every 30 seconds. A refusal is error `6` with no reason, the same for every cause, and a relay from before `start` refuses it too, so the extension treats any refusal, a disconnect and no answer within 12 seconds alike. No feature announces it, since the features come only with a pairing. The extension sends it only on the person's own press on Open keypaste in the toolbar popup or on its setup page, and only while the relay says that keypaste isn't running and the browser holds no pairing. A website's page, its content script and the settings page can't have it sent, and are answered nothing that tells whether keypaste is there.

### keep-draft, discard-draft and undo-login (keypaste)
`keep-draft` has keypaste keep a draft login for the tab's site with the password `generate-password` answered, named by its `generated` id, and the form's `login`, once the person filled it. `discard-draft` removes the site's draft, which the person cancelled. `undo-login` takes back the save or update `uuid` names, for 30 seconds after it, or 30 minutes with feature `saves`. Each carries the tab's `url` and is answered as `set-login` is, with `written` (`drafted`, `discarded`, `undone` or `none`).

Unencrypted message:
```json
{
    "action": "keep-draft",
    "url": "<the tab's address>",
    "login": "maya@acme.dev",
    "generated": "<generator history id>",
    "id": "<pairing>",
    "key": "<identification public key>"
}
```

### never-sites (keypaste)
Reads keypaste's list of the sites where the extension never offers to save, one for every browser paired on the computer, first adding the one the person chose when the message names one. It needs feature `never-sites` and the pairing the last `test-associate` proved, and never asks for an unlock. `url` is the scheme and host of the tab's address, with no port, path or query, and `added` when the person chose it, in milliseconds since 1970 written as a string; a reading leaves both out. keypaste works out the site.

Unencrypted message:
```json
{
    "action": "never-sites",
    "url": "https://login.example.com",
    "added": "1766620800000"
}
```

Response message data (success, decrypted): `sites` has the last added first, and `neverSites` names exactly these sites. With the feature, the answer to `test-associate` carries `neverSites` too, unless keypaste can't read its list, so the extension reads the list only when it changed.
```json
{
    "neverSites": "0123456789abcdef",
    "sites": [ "example.com" ],
    "nonce": "<incremented nonce>",
    "success": "true",
    "version": "2.6.0"
}
```

Error 6 is an address or time keypaste can't take, a full list or one it can't read, error 8 a pairing not proven, error 1 a locked keypaste and error 12 one that doesn't know the message. The extension keeps the choice itself on every error. A site covers its own host and those under it; a single label or an address covers itself alone. No message takes a site off the list, which only the person does in keypaste. On a listed site, `set-login` with `automatic` writes nothing and is answered with `written` as `none`, and is refused with error 6 when the list can't be read, so the extension asks.

### has-code (keypaste)
Asks whether a login of the page has a one-time code, so that a code field gets no icon where none has. It needs feature `has-code` and the pairing the last `test-associate` proved, and never asks for an unlock or shows anything. `url` is the tab's address as the browser reports it. The extension sends it once for a page of the tab's own site that shows a one-time code field, again after a vault locked or unlocked, and again when the person returns to a page that was told `"false"`, as keypaste sends no word of a code saved meanwhile; at most three times a minute for a tab's site, past which that tab's last answer for the site stands.

Unencrypted message:
```json
{
    "action": "has-code",
    "url": "<the tab's address>"
}
```

Response message data (success, decrypted):
```json
{
    "hasCode": "false",
    "nonce": "<incremented nonce>",
    "success": "true",
    "version": "2.6.0"
}
```

`hasCode` is `"true"` when a login `get-logins` would list for the address has a code, as its own `hasCode` says, `"false"` when none has, and is left out when none was found but keypaste couldn't look in every open vault, as one that is locked. Error 1 is a locked keypaste, error 6 an address that is no web page or a request with `topUrl`, error 8 a pairing not proven, error 12 a keypaste that doesn't know the message and error 14 a request without `url`. Only `"false"` leaves the field without its icon: without `hasCode`, on every error and with no answer within a second, the field has it. The person's own shortcut, menu and toolbar work there either way. The page's script is given that yes or no alone, never a name or a number.
