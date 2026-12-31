# Privacy policy

**English** · [Deutsch](./PRIVACY.de.md) · [Back to the README](./README.md)

This policy covers the Helium Workspaces browser extension (in the Chrome Web Store: "Workspaces for KDE Plasma"), its KWin script, `install.sh` and `native-host.sh`.

## In short

Everything stays on your computer. The extension has no server, makes no network requests, contains no analytics or advertising and shares no data with anyone on its own, not with the developer either. Only when you report a problem yourself does it open GitHub (see [Reporting problems](#reporting-problems)).

## What the extension stores

To keep your workspaces, the extension stores in the browser's extension storage (`chrome.storage.local`) of your profile:

- your workspaces with name, colour and emoji, and their tabs (address and title), tab groups (name, colour, collapsed) and pinned tabs
- the IDs of windows, tabs and tab groups, so it finds them again after a restart
- your settings, such as **Mute stashes**, **Unload stashes after** and **Automatic backup**
- a random key for the KWin script (24 hex digits), created by the extension on first start

Web pages cannot read this storage. It is removed when you remove the extension. Incognito tabs are not stored beyond the incognito session.

## Files on your computer

- **Export** saves a file with your workspaces, their tabs and settings where you choose, through the browser's download function.
- **Automatic backup** passes the same export to `native-host.sh` on your computer via native messaging. It writes it to `~/.local/share/helium-workspaces/backups/`, at most ten files per browser profile. This only works if `install.sh` is set up. It is then turned on daily by itself; turn it off under **Export / import**.
- The extension sends its key to `native-host.sh`, which writes it to `~/.config/kwinrc`. The KWin script uses it to recognise the stash windows of this profile and hide them. On startup and when the popup opens, the extension also asks `native-host.sh` whether the KWin script is running, knows the key, which version it has and which accent color KDE uses. If something is wrong, `native-host.sh` sets up the KWin script and itself again (see below), otherwise the popup points out the problem. The answer stays on your computer.
- `install.sh` sets "Continue where you left off" once in browser profiles with the extension and pins its button. For this it changes the profile's `Preferences` file, only while the browser is closed. In Helium it also creates the file `External Extensions/lgbjnmadobikjaclledhpooneefdojao.json`, through which Helium installs the extension from the Chrome Web Store.

None of this leaves your computer.

## Downloads from GitHub

`install.sh` downloads the release package from `github.com/Jerry0205dotde/helium-workspaces` when setting up and updating. `native-host.sh` does the same when the extension has a newer version than the KWin script. Only the request for the package goes to GitHub, no data of the extension. As with any download, GitHub sees your IP address. The downloaded program files contain no data of yours. The automatic backups, in contrast, can only be read by your own user account.

## Reporting problems

**Report a problem** and **Report on GitHub** open a prefilled issue on `github.com` in a new tab. This only happens when you click them. Opening it sends the details in it to GitHub: the error message, the extension's version, browser and operating system, and the state of the KWin script. Addresses, file paths, the key and names, such as those of workspaces, are removed from the error message first. The issue only becomes public when you submit it on GitHub; you can change everything before that.

## Use of the data

The data is used only to provide the extension's single purpose: keeping several sets of tabs in the same window and switching between them, including backing them up and restoring them. It is not sold, not used for advertising or to assess creditworthiness, and not read by any person.

The use of this data complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the [Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use) requirements.

## Changes

If this policy changes, the new version is published here, and the history of this file shows what changed. Should the extension ever send data off your computer, this is stated here and in the extension before it happens, and it asks for your consent.

## Contact

Questions go to the [issues on GitHub](https://github.com/Jerry0205dotde/helium-workspaces/issues).
