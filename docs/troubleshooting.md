# Troubleshooting

**English** · [Deutsch](./troubleshooting.de.md) · [Back to the README](../README.md)

In most cases, running the [install command](../README.md#installation) again and restarting the browser helps. Your workspaces and settings are kept.

## Stash windows are visible in the taskbar or Alt+Tab

These windows have a title like `HWS-Ablage 3f9c… · Uni`.

> [!CAUTION]
> Do not close them. That closes the tabs of the workspace.

1. If the workspace list shows a notice with a command, copy it and run it in a terminal. If "Stashes not set up yet" is collapsed, expand it first. Otherwise run the [install command](../README.md#installation) again. Then restart the browser.
2. If they are still visible, open **Export / import**, copy the command under **Key for install.sh** and run it. The stashes should disappear after one or two seconds.
3. Check whether the KWin script is running. This must print `true`:

   ```bash
   qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces
   ```

4. Compare the keys. The output must contain the key from the window title:

   ```bash
   kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token
   ```

   If the title contains no key (`HWS-Ablage · Uni`), turn the extension off and right back on in `chrome://extensions`.

Right after the extension is turned on or reloaded, the stashes are visible for a second or two. That is normal.

If you use a browser that is not in the default list, [add it](./how-it-works.md#other-browsers).

## `install.sh` aborts

| Message | What to do |
| --- | --- |
| `Programs that install.sh needs are missing` | Install the programs it lists. On Arch the packages are `coreutils`, `tar`, `curl`, `kpackage`, `kconfig` and `qt6-tools`. Instead of `qdbus6`, `qdbus-qt6` (Fedora) or `qdbus` also work. |
| `Download failed` | GitHub was not reachable. Try again later. |
| `Invalid key` | The key was incomplete. Copy the whole command from **Export / import → Key for install.sh**. |
| `Could not connect to D-Bus server`, `Service 'org.kde.KWin' does not exist.` or `Cannot find 'org.kde.kwin.Scripting.isScriptLoaded' …` | KWin is not reachable, for example over SSH. Run the command in a terminal inside your Plasma session. |
| `KWin script was not loaded` | Run the command again. If that does not help, check in System Settings under *Window Management → KWin Scripts* whether the script can be turned on. It is listed there as “Helium Workspaces”. |

Except for the last one, nothing was changed when these messages appear.

## Tabs are missing after a restart

Wait 20 seconds first; the extension needs that long to assign all windows. If the list shows "… tabs not restored", click **Try again**.

If tabs are still missing, **Export / import → Import** offers the last three states from before a browser start.

## A shortcut does not work

Set it at `chrome://extensions/shortcuts`. The browser only assigns the default shortcuts on installation, and only if no other extension uses them.

If the key press does not arrive there, a Plasma shortcut catches it. Look in System Settings under *Keyboard → Shortcuts*.

## The extension does not respond

In `chrome://extensions`, turn "Workspaces for KDE Plasma" off and right back on with its switch. Your tabs stay loaded. While it is off, the stashes show up in the taskbar; leave them open.

If you loaded it from the repository and it is switched off, turn on **Developer mode** and enable it again.

For a bug report, copy the messages that start with `[workspaces]`. With **Developer mode** on, you find them under **Errors** or **service worker**.

## After a restart the extension is gone and stashes show `ERR_BLOCKED_BY_CLIENT`

This only affects unpacked extensions installed before version 0.3.0. An entry with the old ID keeps the extension from loading.

1. Do not close the windows with the error page. Their tabs belong to your workspaces.
2. Quit Helium.
3. Run `./install.sh` in the repository folder. It needs `python3` for this and reports "Removed old entries of the extension".
4. Start Helium. Your workspaces are back.
