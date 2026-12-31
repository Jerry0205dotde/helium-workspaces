# Contributing

**English** · [Deutsch](./CONTRIBUTING.de.md) · [Back to the README](./README.md)

## Running from the repository

```bash
git clone https://github.com/Jerry0205dotde/helium-workspaces.git
cd helium-workspaces
```

1. Open `chrome://extensions` and turn on **Developer mode**. Leave it on, or the browser disables the extension.
2. Click **Load unpacked** and choose the `extension/` folder.
3. Run `./install.sh`. It sets up everything except the store version of the extension.

The browser loads the extension from this folder on every start. If you move the folder, load it again from the new place. Your workspaces are kept, because the `key` in [`manifest.json`](./extension/manifest.json) always gives it the ID `jchklfejnmfphkbcpnhdejmeoncejjbe`.

To update, run `./install.sh --update` and click **Reload** in `chrome://extensions`.

## Tests

```bash
node --test test/*.test.js
```

This needs Node.js 22 or later. The extension runs against [replicated Chrome APIs](./test/fake-browser.js), and `install.sh` against stand-ins for the KDE commands.

Set `CHROME` to also run the tests in a real browser, in a fresh profile:

```bash
CHROME=/usr/bin/chromium node --test test/*.test.js
```

Two files are easy to trip over:

- [`calls.test.js`](./test/calls.test.js) fails if a frequent action makes more Chrome API calls than before.
- [`interrupt.test.js`](./test/interrupt.test.js) interrupts actions at every API call and checks that no tabs are lost. Known failures with an open issue are marked `todo`.

ESLint finds undefined names:

```bash
npx eslint@10.14.0 extension kwin
```

CI runs all of this on every pull request, plus `shellcheck`.

### Checking KWin by hand

The tests do not cover the real KWin. After changing the KWin script or the stash title:

1. Run `./install.sh`, reload the extension and open the workspace list.
2. Switch between two workspaces a few times. No stash may appear in the taskbar, Alt+Tab or the overview.
3. Reload the extension. The stashes must be hidden again after about a second.
4. Restart the browser. The stashes must stay hidden.

## Versions and releases

If you change anything in `extension/`, raise the version in both [`extension/manifest.json`](./extension/manifest.json) and [`kwin/metadata.json`](./kwin/metadata.json). The tests check that it is higher than on `origin/main` and the same in both files.

When a higher version lands on `main`, [`tag.yml`](./.github/workflows/tag.yml) creates the tag and the release. [`webstore.yml`](./.github/workflows/webstore.yml) submits the latest release to the Chrome Web Store every two days, see [Chrome Web Store](./docs/webstore.md).

## Structure

| Path | Contents |
| --- | --- |
| [`extension/background.js`](./extension/background.js) | the service worker, which loads the other background files |
| [`extension/switch.js`](./extension/switch.js), [`workspaces.js`](./extension/workspaces.js) | switching and managing workspaces |
| [`extension/backup.js`](./extension/backup.js), [`restore.js`](./extension/restore.js), [`reconcile.js`](./extension/reconcile.js) | backup, restoring from it, assigning windows after a restart |
| [`extension/popup.js`](./extension/popup.js), [`search.js`](./extension/search.js) | the workspace list and its search |
| [`extension/transfer.js`](./extension/transfer.js), [`exchange.js`](./extension/exchange.js) | the export and import page, the file format |
| [`extension/report.js`](./extension/report.js) | "Report on GitHub": the prefilled issue, without private data from the error message |
| [`extension/stash.js`](./extension/stash.js) | the page that marks a window as a stash |
| [`kwin/`](./kwin) | the KWin script that hides the stashes |
| [`install.sh`](./install.sh) | setup, updating and uninstalling |
| [`native-host.sh`](./native-host.sh) | the link between the extension and the system: key, backups, updates |

[How it works](./docs/how-it-works.md) explains how these parts fit together.
