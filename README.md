# Helium Workspaces

**English** · [Deutsch](./README.de.md)

Helium Workspaces brings Opera-style workspaces to the [Helium browser](https://github.com/imputnet/helium-linux): several sets of tabs in the same window, switchable by click or keyboard shortcut. Nothing reloads when you switch, so videos and logins simply keep going.

![Switching from “Me” to “Uni” and back in the workspace list: the tabs of the other workspace appear, and “Me” comes back with the same tab open](docs/switch-en.gif)

It consists of a browser extension and a small KWin script for KDE Plasma. The extension speaks English and German and follows the language of the browser. The UI names in this README are the English ones.

## "Why not just use profiles?"

Profiles separate everything: logins, history, extensions, and every profile needs its own window. I only wanted to separate the tabs, for example "Me" and "Uni", and still stay logged in everywhere.

Helium doesn't have that built in, so I built it.

## How it works

Every normal window shows exactly one workspace. The tabs of the other workspaces live in hidden **stash windows**, one per workspace. Switching moves the tabs between the windows instead of closing them, so they stay loaded. The KWin script hides the stash windows from the taskbar and Alt+Tab. More in [How it works](./docs/how-it-works.md).

### Limitations

- Tabs in stashes stay loaded. They keep using memory, and videos or music keep playing in the background. With **Mute stashes** in the settings of the workspace list they at least play silently. With **Unload stashes after** they are unloaded after a chosen time (see [Unloading stashes](./docs/usage.md#unloading-stashes)).
- Pinned tabs belong to all workspaces and always stay in the main window.
- Several windows can show the same workspace, for example after <kbd>Ctrl</kbd>+<kbd>N</kbd>.
- The extension only runs in incognito windows if you allow it under `chrome://extensions` in its details with **Allow in Incognito**. Each incognito session then has its own workspaces: it starts with those of the normal profile, without their tabs, and changes stay within it. Incognito tabs are not backed up, not automatically either, and are gone with the last incognito window.
- The extension also works without the KWin script, but the stash windows are then visible as minimized windows. The automatic backup needs `install.sh` too.

## Requirements

- [Helium](https://github.com/imputnet/helium-linux) on Linux. Tested with Helium 0.22. Google Chrome and Chromium work too, from version 139 as set in the manifest; regular tests only cover the current Chrome Stable. `install.sh` and the KWin script also know Brave, Vivaldi and Microsoft Edge, but they are not tested. Other browsers first have to be added to the KWin script's list, see [Google Chrome, Chromium and other browsers](./docs/how-it-works.md#google-chrome-and-chromium).
- KDE Plasma 6 with KWin 6, on Wayland or X11. Other desktops do not hide the stash windows.
- For `install.sh`: `bash`, `sed`, `tr`, `tar` and `curl` or `wget` as well as `kpackagetool6`, `kreadconfig6`, `kwriteconfig6` and `qdbus6`. On Arch the packages are called `coreutils`, `tar`, `curl`, `kpackage`, `kconfig` and `qt6-tools`. Instead of `qdbus6`, `install.sh` also accepts `qdbus-qt6` (as on Fedora) or `qdbus`. If anything is missing, `install.sh` lists the programs and stops before it changes anything. With `python3`, `install.sh` also sets up how the browser starts (see below) and removes an old entry of the extension from before 0.3.0 (see [Troubleshooting](./docs/troubleshooting.md#after-a-restart-the-extension-is-gone-and-stashes-show-err_blocked_by_client)). `git` is only needed for `./install.sh --update` in a clone of the repository.
- A running Plasma session. `install.sh` loads the script straight into KWin over the D-Bus of that session. The safest way is to run it in a terminal inside the session.
- In the browser, under *Settings → On startup*, the option **"Continue where you left off"**. With any other startup setting the browser does not restore the stash windows on startup. The extension then rebuilds the workspaces from its backup, but the tabs reload and lose their history (see [What is preserved](./docs/usage.md#what-is-preserved)). `install.sh` sets this option once by itself in every profile with the extension, as long as the default "Open the New Tab page" is still set there. If you chose specific pages, you keep them; `install.sh` lists such profiles at the end.

## Installation

1. Run this command in a terminal inside the Plasma session:

   ```bash
   curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash
   ```

   That is all. The last line of output is `Done, KWin script <version> installed.`. `install.sh` answers in German if the session language is German (`LANGUAGE`, `LC_ALL`, `LC_MESSAGES` or `LANG`), otherwise in English. The command fetches the latest release and sets up, without asking:
   - the KWin script, installed, enabled and loaded,
   - `native-host.sh` in `~/.local/share/helium-workspaces/app/`, registered with Helium, Google Chrome, Chromium, Brave, Vivaldi and Edge. Through it the extension sets up its key (see [The key](./docs/how-it-works.md#the-key)), writes the daily backup and keeps the KWin script and the host at its own version,
   - in Helium, the extension **Workspaces for KDE Plasma** from the [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao) if no profile has it yet. Helium installs it on its next start without asking and keeps it up to date afterwards. If Helium is running, quit and start it once. Like any extension from the store, Helium downloads it through its services, which have to be turned on for that (Helium asks about them on its first start),
   - "Continue where you left off" (see [Requirements](#requirements)) and the pinned workspace button in every profile with the extension. If the browser is running, a small helper waits in the background until it quits and sets it then.
2. Only for Google Chrome and the other browsers: install **Workspaces for KDE Plasma** from the [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao) there with **Add to Chrome**. The extension does the rest itself on its first start.
3. To check, create a second workspace and switch back and forth. No additional browser window may appear in the taskbar.

Installed the extension first and not run the command yet? Then its popup shows the command with a button to copy it. `./install.sh --help` in the folder `~/.local/share/helium-workspaces/app/` shows all options (in German).

Already using the unpacked extension from the repository? The store version has a different ID and starts empty. Switch with an export and an import, as described under [The package](./docs/webstore.md#the-package). As long as the unpacked extension is in Helium, `install.sh` does not add the store version.

### Without the Chrome Web Store

The extension can also be loaded straight from the repository, for example to try a change before it is released. It then gets no automatic updates.

1. Clone the repository:

   ```bash
   git clone https://github.com/Jerry0205dotde/helium-workspaces.git
   cd helium-workspaces
   ```

2. Open `chrome://extensions` in Helium and turn on **Developer mode** in the top right.
3. Choose **Load unpacked** and select the folder `extension/` from the repository.
4. Run `./install.sh` in the repository folder. It sets up everything like the command above, just without the extension from the Chrome Web Store.

Helium loads the extension from exactly this folder on every start. If it is moved or cloned again somewhere else, choose the new `extension/` folder with **Load unpacked** in `chrome://extensions`. Workspaces, backup and key are kept, because the `key` field in [`manifest.json`](./extension/manifest.json) always gives the extension the ID `jchklfejnmfphkbcpnhdejmeoncejjbe`, regardless of the folder. Leave developer mode turned on. Without it Helium disables unpacked extensions.

### Updating

Nothing to do. The extension from the Chrome Web Store updates itself, usually a few days after a new release, because the store reviews every version first. It then asks `native-host.sh` which KWin script is running. If that is older, `native-host.sh` fetches the release with the extension's version and sets up the KWin script and itself again. The same happens if the KWin script is not loaded or does not know the extension's key. The key and the browser list are kept.

To do it by hand, run the command from [Installation](#installation) or `~/.local/share/helium-workspaces/app/install.sh --update`, which fetches the latest release. With a version after it, for example `--update 0.3.69`, it fetches exactly that one.

The unpacked extension gets no automatic updates. Helium loads it straight from the repository folder, so a new version only arrives when you fetch it yourself:

1. Run `./install.sh --update` in the repository folder. This runs `git pull --ff-only` and sets up everything again without asking.
2. In `chrome://extensions`, click **Reload** (the circular arrow) on "Workspaces for KDE Plasma", or restart Helium. At the end `install.sh` names the new version, the popup shows it at the top right of its settings.

When updating from version 0.2.23 or older, you need an export first: see [switching to the fixed extension ID](./docs/updating.md#once-switching-to-the-fixed-extension-id-from-version-030).

Do not remove and re-add the extension to update it. When it is removed, Helium deletes all workspaces and the backup in the browser. What is left are the automatic backups in `~/.local/share/helium-workspaces/backups/` and your own exports (see [Export and import](./docs/usage.md#export-and-import)).

## Usage

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/popup-en-dark.png">
  <img src="docs/popup-en-light.png" width="320" alt="The workspace list with the search field on top, the workspaces Me, Uni and Projects, and below them New and With this tab">
</picture>

| Action | How |
| --- | --- |
| Open the workspace list | Toolbar button or <kbd>Alt</kbd>+<kbd>W</kbd> |
| Next / previous workspace | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> / <kbd>↑</kbd>, or in the list <kbd>↓</kbd> / <kbd>↑</kbd> and <kbd>Enter</kbd> |
| Back to the last used workspace | <kbd>Alt</kbd>+<kbd>Q</kbd>, pressing it again jumps back (like Alt+Tab) |
| Straight to workspace 1–20 | set your own shortcuts at `chrome://extensions/shortcuts`, **Customize** in the settings of the list takes you there (Chromium suggests at most four), or give it a key for the open list under its pencil (turn on **Keys for workspaces** in the settings) |
| Find a tab in any workspace | start typing in the list or press <kbd>/</kbd>, <kbd>Enter</kbd> opens the first result, <kbd>↓</kbd> picks others |
| Move a tab out into a new workspace | in the list → **With this tab** |
| Create a workspace, rename it, change its color or emoji, delete it | in the list |
| Change the order | drag in the list |
| Move a tab to another workspace | Right-click anywhere on the page, including a link, an image or selected text → **Move tab to workspace**, right-click the tab in the tab strip → **Move to workspace** (Helium 0.22 and later), or click the arrow next to the target in the list, which appears on hover. At the bottom of each of the extension's context menus, including the link and group ones, **＋ New workspace** creates one and moves the tab, group or link straight into it |
| Move a tab by keyboard | set your own shortcuts for **Move tab to the next workspace**, **Move tab to the previous workspace** or **Move tab to workspace 1–9** at `chrome://extensions/shortcuts`, see [Usage in detail](./docs/usage.md#moving-tabs-by-keyboard) |
| Open a link in another workspace | Right-click the link → **Open link in workspace**. The tab opens in the background in a window showing that workspace, otherwise in its stash |
| Move several tabs at once | Select the tabs with <kbd>Ctrl</kbd> / <kbd>Shift</kbd>, then as above. Fully selected groups keep their title and color. |
| Move a whole tab group | In a tab of the group, right-click the page, or right-click one of its tabs in the tab strip (Helium 0.22 and later) → **Move group to workspace** |
| Export or import workspaces | in the settings of the list (sliders icon, top right) → **Export / import** |
| Mute a workspace | in the list, click the speaker next to the workspace (shown while something in it is audible) |
| Unmute it again | in the list, click the crossed-out speaker next to the workspace (shown while something in it would be audible but is muted) |
| Always mute workspaces that are not shown | in the settings of the list, switch on **Mute stashes**. Tabs get their sound back when they return; tabs muted by hand stay muted. |
| Unload the tabs of workspaces not shown | in the settings of the list → **Unload stashes after** |

Undo, unloading, export and import, automatic backup and what survives a restart: [Usage in detail](./docs/usage.md).

## More

- [Troubleshooting](./docs/troubleshooting.md): stash windows in the taskbar, `install.sh` aborts, missing tabs
- [Updating and uninstalling](./docs/updating.md): switching to the fixed extension ID and removing everything without tabs running on invisibly
- [How it works](./docs/how-it-works.md): stash windows, the key, Google Chrome, Chromium and other browsers
- [Contributing](./CONTRIBUTING.md): tests, versions and the structure of the code
- [Privacy policy](./PRIVACY.md): what the extension stores, all of it only on your computer
- [Chrome Web Store](./docs/webstore.md): the package for the store and what goes into the developer dashboard

This is a private hobby project. Expect bugs.

## License

[GPL-3.0-or-later](./LICENSE). You may use, change and share Helium Workspaces, as long as anything you pass on based on it is also under the GPL and comes with its source code.
