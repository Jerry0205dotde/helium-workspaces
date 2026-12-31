# Workspaces for KDE Plasma

**English** · [Deutsch](./README.de.md)

Several sets of tabs in one browser window, like the workspaces in Opera. Made for [Helium](https://github.com/imputnet/helium-linux), also works in Google Chrome and Chromium. Tabs don't reload when you switch, so videos keep playing and forms stay filled in.

![Switching from “Me” to “Uni” and back in the workspace list](docs/switch-en.gif)

**[Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao)** · [Installation](#installation) · [Usage](#usage) · [Troubleshooting](./docs/troubleshooting.md)

## Why not profiles?

Profiles separate logins, history and extensions too, and each one needs its own window. I only wanted to separate the tabs and stay logged in everywhere.

## Installation

Run this in a terminal inside your Plasma session:

```bash
curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash
```

- **Helium:** quit and start it once. It then installs the extension by itself.
- **Chrome, Chromium and others:** add the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao).

The script sets up the KWin script that hides the background windows, a small helper for backups and updates, and the startup setting "Continue where you left off". [What exactly it changes](./docs/how-it-works.md#what-installsh-sets-up)

Updates arrive by themselves. To remove everything, follow [Uninstalling](./docs/updating.md#uninstalling) so that no tabs keep running in hidden windows.

### Requirements

- KDE Plasma 6, on Wayland or X11
- Helium (tested with 0.22), or Google Chrome or Chromium from version 139. Brave, Vivaldi and Edge are set up too, but untested. [Other browsers](./docs/how-it-works.md#other-browsers) have to be added by hand.
- `curl` or `wget`, `tar`, `kpackagetool6`, `kreadconfig6`, `kwriteconfig6` and `qdbus6`. If one is missing, the script says so and changes nothing. `python3` is needed to set the startup setting automatically.

## Usage

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/popup-en-dark.png">
  <img src="docs/popup-en-light.png" width="320" alt="The workspace list with the search field on top, the workspaces Me, Uni and Projects, and below them New and With this tab">
</picture>

| Action | How |
| --- | --- |
| Open the workspace list | <kbd>Alt</kbd>+<kbd>W</kbd> or the toolbar button |
| Next / previous workspace | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> / <kbd>↑</kbd> |
| Last used workspace | <kbd>Alt</kbd>+<kbd>Q</kbd> |
| Straight to a certain workspace | click it in the list or use [your own key](./docs/usage.md#your-own-keys) |
| Find a tab in any workspace | open the list and start typing |
| Move tabs or a tab group | right-click the page |
| Open a link in another workspace | right-click the link |

Everything else is in [Usage in detail](./docs/usage.md): your own keys, colors, muting, unloading, export and backup.

## Good to know

- Each workspace that is not shown lives in its own minimized window. The KWin script hides these windows from the taskbar and Alt+Tab; without it they are visible. [How it works](./docs/how-it-works.md)
- Tabs in the background keep using memory and playing sound. You can have them [unloaded](./docs/usage.md#unloading-stashes) or [muted](./docs/usage.md#sound).
- Pinned tabs belong to all workspaces.
- Workspaces and backups stay on your computer. [Privacy policy](./PRIVACY.md)

This is a hobby project, so expect bugs. Report them in the [issues](https://github.com/Jerry0205dotde/helium-workspaces/issues). To work on the code, see [Contributing](./CONTRIBUTING.md).

## License

[GPL-3.0-or-later](./LICENSE)
