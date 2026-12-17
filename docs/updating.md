# Updating and uninstalling

**English** · [Deutsch](./updating.de.md) · [Back to the README](../README.md)

How updates work is described in the [README](../README.md#updating). With the extension from the Chrome Web Store there is nothing to do.

## While reloading

When reloading, Chromium closes all pages of the extension, including the stash markers. The stash windows then show up in the taskbar briefly until the extension marks them again after one or two seconds. The tabs stay where they are.

## Uninstalling

Without the extension the stash windows lose their marker, but their tabs stay in the windows. To make sure no tabs keep running invisibly:

1. **Back up.** In the workspace list, open **Export / import** and save the export.
2. **Show every workspace once.** Switch through all workspaces once so that each one exists as a window. Workspaces that only exist in the backup (for example after a start with the new tab page) are created in the process. Resolve "tabs not restored" notices with **Try again**.
3. **Remove the KWin script.**

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   This brings the stash windows back to the taskbar and Alt+Tab, then unloads the script, removes it and deletes its entries from `kwinrc`. As with installing, run it in a terminal inside the Plasma session. If it cannot reach KWin, it stops without removing anything. Finally it deletes `~/.local/share/helium-workspaces/app/` including `install.sh` and `native-host.sh` and unregisters `native-host.sh` from the browsers.
4. **Remove the extension.** In `chrome://extensions`, click **Remove** on "Workspaces for KDE Plasma". This deletes the workspaces and the backup from the profile. Helium remembers this and does not install it again. A clone of the repository can be deleted afterwards. The automatic backups in `~/.local/share/helium-workspaces/backups/` stay until you delete them yourself.

The stash windows stay minimized until you click them. Each one contains the tabs of one workspace. Merge or close the tabs as you like. Leftover tabs with the address `chrome-extension://…/stash.html#…` are empty and can be closed. If a window still stays invisible, quit Helium and start it again.
