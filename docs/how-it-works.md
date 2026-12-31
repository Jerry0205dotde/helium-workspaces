# How it works

**English** · [Deutsch](./how-it-works.de.md) · [Back to the README](../README.md)

Every normal window shows one workspace. The tabs of the others live in **stashes**: minimized windows, one per workspace. Switching moves tabs between these windows instead of closing them, so they stay loaded.

- **The extension** moves the tabs and creates the stashes. The first tab of each stash is a page of the extension that sets the window title to `HWS-Ablage <key> · <workspace name>`.
- **The KWin script** looks for browser windows with that title and a known key. It keeps them minimized and out of the taskbar, Alt+Tab, the overview and the pager.
- **[`native-host.sh`](../native-host.sh)** connects the two. It registers the key, writes the automatic backups, reads the accent color of KDE and keeps the KWin script up to date.

From Helium 0.22 on, all windows share their pinned tabs. That is why each stash also contains unloaded copies of them.

## What `install.sh` sets up

- **The KWin script**, installed and enabled in the running session.
- **`native-host.sh`** in `~/.local/share/helium-workspaces/app/`, registered with Helium, Google Chrome, Chromium, Brave, Vivaldi and Edge. Only this extension can call it.
- **The extension in Helium**, from the Chrome Web Store, if no profile has it yet. Helium downloads it through its own services, which have to be turned on. It asks about them on its first start.
- **"Continue where you left off"** in every profile with the extension, so that the browser restores the stashes on startup. This happens once and only if the profile still has the default setting. If you chose specific start pages, they stay, and the script lists the profile.
- **The pinned toolbar button** in every profile with the extension.

The last two need `python3`. If the browser is running, a helper waits in the background until it quits and changes them then.

`~/.local/share/helium-workspaces/app/install.sh --help` lists all options (in German).

## The key

The key stops websites from posing as a stash and getting their window hidden. The extension generates it at random on its first start, so every browser profile has its own. Websites cannot read it. Other extensions with the `tabs` permission can, because it is in the window title.

The extension passes its key to `native-host.sh`, which adds it to `~/.config/kwinrc` for the KWin script. If a browser is not registered with `native-host.sh`, **Export / import → Key for install.sh** shows a command that adds the key by hand.

To remove a key you no longer need, for example from a deleted profile:

```bash
~/.local/share/helium-workspaces/app/install.sh --remove <key>
```

## Google Chrome and Chromium

The extension works the same there from version 139 on. CI tests it with the current Chrome Stable. Hiding the stashes was tested by hand with Google Chrome 157 and Chromium 157 under KWin 6.8.2, on Wayland and XWayland.

## Other browsers

The KWin script recognizes browsers by their window class (X11) or app ID (Wayland). By default these are:

`helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge`

To add one, first find its class. Run this in your Plasma session and click a window of the browser:

```bash
qdbus6 org.kde.KWin /KWin org.kde.KWin.queryWindowInfo | grep resourceClass
```

Then set the list. It replaces the default, so name every browser you use:

```bash
~/.local/share/helium-workspaces/app/install.sh --browsers helium,opera
```

`install.sh` does not know the profiles of other browsers, so do two more things there yourself:

- Run the command from **Export / import → Key for install.sh** once. Without the key, the stashes stay visible.
- Turn on "Continue where you left off" in the browser settings.

The automatic backup, the system color and the automatic repair of the KWin script do not work in these browsers.

Updates keep the list. `--browsers ''` restores the default. Flatpak versions may report a different class than the system package.
