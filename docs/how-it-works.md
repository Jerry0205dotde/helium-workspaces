# How it works

**English** · [Deutsch](./how-it-works.de.md) · [Back to the README](../README.md)

Every normal window shows exactly one workspace. The tabs of the workspaces that are not shown live in hidden **stash windows**, one per workspace. Switching moves the tabs between the windows instead of closing them. That is why they stay loaded.

Three parts work together:

- **The extension** (folder `extension/`) moves the tabs and creates the stash windows. The first tab of every stash is a page of the extension. It sets the window title to `HWS-Ablage <key> · <workspace name>`. It is not pinned, because Helium 0.22 and later shares pinned tabs between all windows. For the same reason, every stash there also holds unloaded copies of your pinned tabs in front of it.
- **The key** is created on the first start of the extension and kept in its storage in the Helium profile. `install.sh` writes it to the KWin settings (`kwinrc`).
- **The KWin script** (folder `kwin/`) looks for browser windows whose title contains `HWS-Ablage` followed by this key. It removes them from the taskbar, Alt+Tab, the overview and the pager and keeps them minimized. A website therefore cannot pose as a stash, because it does not know the key.

## The key

On its first start the extension generates a random key and keeps it in its storage in the Helium profile. Websites cannot read it there. It does appear in the title of the stash tabs, though, and any other installed extension with the `tabs` permission can read that title. So the key protects against websites, not against other extensions. That way every device and every browser profile has its own key. If the key is not in `kwinrc`, the stash windows stay visible.

It gets into `kwinrc` by itself: `install.sh` registers [`native-host.sh`](../native-host.sh) with Helium, Google Chrome, Chromium, Brave, Vivaldi and Edge as a native messaging host, only for the extension with the ID `jchklfejnmfphkbcpnhdejmeoncejjbe` (unpacked) and `lgbjnmadobikjaclledhpooneefdojao` (from the Chrome Web Store). Other extensions and websites cannot call it. The extension sends it its key on startup and whenever the popup opens, until it has arrived once per browser session. If writing it fails, startup tries again only after ten minutes, the popup right away. If the key is missing from `kwinrc`, `native-host.sh` writes it with `install.sh`, which also reloads the KWin script. On startup the extension also asks whether the KWin script is loaded, knows its key and is as new as the extension. If not, `native-host.sh` fetches the matching release and sets up the KWin script and itself again (see [Updating](../README.md#updating)). If that fails, the extension tries again ten minutes later at the earliest. For this the extension needs the `nativeMessaging` permission. Without a registered host, for example in a browser that `install.sh` does not know, the **Export / import** page shows a command with the key under **Key for install.sh** that writes it when run in a terminal. The same host also writes the automatic backups (see [Automatic backup](./usage.md#automatic-backup)), for each profile into a folder named after its key.

Several browsers or profiles with the extension, such as Helium and Chromium or two Helium profiles, each have their own key. Each one is added to the ones already set up. `~/.local/share/helium-workspaces/app/install.sh --remove <key>` removes a key that is no longer needed, for example after removing the extension from a profile. The stashes with that key then come back to the taskbar. If the extension is still installed in that profile, it writes the key again on the next browser start.

To bring workspaces to another device, use the [export](./usage.md#export-and-import). It does not contain the key.

## Google Chrome and Chromium

The extension also runs in Google Chrome and Chromium. You add it there by hand from the Chrome Web Store (in Helium, `install.sh` does that), and the [startup setting](../README.md#requirements) applies there too. It needs version 139 or newer; older versions refuse to install it. Two parts have to be told apart:

- **Extension:** creating, renaming, switching and deleting workspaces, moving tabs, pinned tabs and the keyboard shortcuts. This works the same as in Helium. Tested with Google Chrome 157.0.8103.78 and Chromium 160.0.8158.0.
- **Desktop integration:** the KWin script only hides stash windows of browsers it knows by their window class (X11) or app ID (Wayland): `helium`, `google-chrome`, `chromium`, `chromium-browser`, `google-chrome-beta`, `google-chrome-unstable`, `brave-browser`, `vivaldi-stable` and `microsoft-edge`. Tested with Google Chrome 157.0.8103.78 and Chromium 157.0.8103.38 under KWin 6.8.2, as native Wayland windows and as X11 windows via XWayland. Brave, Vivaldi and Edge are on the list but not tested. Other browsers such as Opera are only recognized once they are added to the list, see below. Until then their stash windows stay visible as minimized windows.

## Other browsers

`install.sh --browsers` sets which window classes (X11) or app IDs (Wayland) the KWin script recognizes, separated by commas and not case-sensitive. The list replaces the default list `helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge`, so it has to name every browser you use:

```bash
~/.local/share/helium-workspaces/app/install.sh --browsers helium,opera
```

The setting is kept for later runs of `install.sh` without `--browsers`. `--browsers ''` restores the default list.

To find a browser's window class, run this in a terminal inside the Plasma session and then click a window of the browser:

```bash
qdbus6 org.kde.KWin /KWin org.kde.KWin.queryWindowInfo | grep resourceClass
```

Alternatively in System Settings under **Window Management → Window Rules**: click **Add New…**, then **Detect Window Properties** and click a window of the browser. **Window class (application)** shows the same value. Flatpak versions may report a different class than the system package.
