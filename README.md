# keypaste for your browser

Fill your logins and one-time codes from [keypaste](https://keypaste.com), the password manager that keeps your vault in a KeePass file on your computer.

<p align="center"><img src=".github/readme.png" width="820" alt="A sign-in page with keypaste's list open under the email field, offering two logins"></p>

## Install

You need the [keypaste app](https://keypaste.com/download/) on the same computer. Then add the extension:

| Browser | Where |
|---|---|
| **Chrome, Brave** | [Chrome Web Store](https://chromewebstore.google.com/detail/keypaste/kabnajpeogcbndlfgibmhiichfkgpdla) |
| **Edge** | [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/fnecgepocmpbfaplbgmoolfkaphlbfpc) |
| **Firefox, LibreWolf** | [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/keypaste/) |

[Pair it with keypaste](https://keypaste.com/docs/fill-a-password-in-your-browser/) once, and it works with every vault you unlock.

## How it works

- **Your vault stays in the app.** The extension asks the keypaste app on your computer for the login you pick. It talks to nothing else.
- **It fills only on the site a login is for.** A login for `example.com` isn't offered on a look-alike.
- **It can't protect a filled password from the page.** Once a password is in a page, that page can read it. [What keypaste protects, and what it doesn't](https://keypaste.com/security/)

## Build it

You need Node.js.

```sh
npm ci
npm run build    # writes a zip for each browser, and an unpacked copy, to ../artifacts/extension
npm run lint
npm run tests    # Playwright
```

[keepassxc-protocol.md](keepassxc-protocol.md) describes the messages between the extension and the app.

## Help

Report a bug or suggest something in [keypaste's issues](https://github.com/notinferred/keypaste/issues). Report a security problem [privately](https://github.com/notinferred/keypaste/blob/main/SECURITY.md#reporting-a-vulnerability).

## Licence

GPL-3.0. This is a fork of [KeePassXC-Browser](https://github.com/keepassxreboot/keepassxc-browser) by the KeePassXC Team and its contributors. It isn't their project, so please don't report its bugs to them. [UPSTREAM.md](UPSTREAM.md) lists every change.
