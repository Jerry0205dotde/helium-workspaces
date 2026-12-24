# Updating and uninstalling

**English** · [Deutsch](./updating.de.md) · [Back to the README](../README.md)

How updates work is described in the [README](../README.md#updating). With the extension from the Chrome Web Store there is nothing to do.

## While reloading

When reloading, Chromium closes all pages of the extension, including the stash markers. The stash windows then show up in the taskbar briefly until the extension marks them again after one or two seconds. The tabs stay where they are.

## Once: before updating to Helium 0.22

Helium 0.22 and later shares pinned tabs between all windows. Older versions of the extension pinned the stash marker, which Helium then puts into every window, so stashes and switching break. Update the extension and reload it in `chrome://extensions` first, and update Helium afterwards. If Helium 0.22 already shows stash markers (`chrome-extension://…/stash.html#…`) as pinned tabs in every window, unpin and close them, then update and reload the extension. If workspaces are mixed up after that, import your export or the newest automatic backup with **Replace**.

## Once: switching to the fixed extension ID (from version 0.3.0)

Up to version 0.2.23 the extension's ID depended on the path of its folder. Since 0.3.0 the `key` field in `manifest.json` fixes it. On the first reload after updating, the extension therefore gets the new ID `jchklfejnmfphkbcpnhdejmeoncejjbe` once, and Helium treats it as a newly installed extension with empty storage: workspaces, backup, settings and key are missing, and Chromium closes the stash pages. The tabs stay in their windows; the old stashes are now ordinary minimized windows. To get everything back:

1. **Export before updating:** open **Export / Import** in the settings of the workspace list and save the export. Without one, the newest file of the automatic backup in `Downloads/helium-workspaces/` works too, the one with the latest modification date.
2. **Update** as described in the [README](../README.md#updating): `./install.sh --update`, then **Reload** in `chrome://extensions`. This switch only exists with the unpacked extension from the repository folder. The workspace list then only shows "Default". Do not restart Helium until after the import, otherwise it restores the old stashes as normal windows and they stay visible afterwards.
3. **Import with Replace:** open **Export / Import**, choose the file from step 1, select **Replace** and click **Import** twice. The extension takes over windows whose tabs all belong to a workspace in the file, tabs and history included: the visible window shows its workspace again, the minimized ones become stashes again. Whatever is missing in them is added from the file.
4. **Enter the new key:** open **Export / import**, click **Copy** under **Key for install.sh** and run the command in a terminal. Until then the stash windows show up in the taskbar. `install.sh` then lists the old and the new key; `~/.local/share/helium-workspaces/app/install.sh --remove <old key>` removes the old one.
5. **Check the settings:** the import takes **Mute stashes**, **Unload stashes after** and **Automatic backup** from a file made by version 0.2.22 or later; otherwise set them again. Set any shortcuts you chose yourself in `chrome://extensions/shortcuts` again. The extension no longer cleans up automatic backups with a date in their name in `Downloads/helium-workspaces/`, made by versions before 0.3.5; they can be deleted by hand.

The profile's settings keep an entry with the old ID and the same folder. On the next start of Helium it keeps the extension from loading: the stash pages show "… is blocked" with `ERR_BLOCKED_BY_CLIENT`, and the extension's icon is missing. The entry does not show up in `chrome://extensions`. So after the import, quit Helium and run `./install.sh` in the repository folder (the keys are kept). It removes the old entry, see [Troubleshooting](./troubleshooting.md#after-a-restart-the-extension-is-gone-and-stashes-show-err_blocked_by_client).

## Once: from a version with `extension/token.js`

Once, when updating from a version that kept the key in `extension/token.js`: after the reload the extension creates a new key, and the stash windows are visible. So after reloading, open **Export / import**, click **Copy** under **Key for install.sh** and run the command in a terminal. `./install.sh` deletes an old `extension/token.js` in the repository folder the next time it runs there.

## Uninstalling

Without the extension the stash windows lose their marker, but their tabs stay in the windows. To make sure no tabs keep running invisibly:

1. **Back up.** In the settings of the workspace list, open **Export / import** and save the export.
2. **Show every workspace once.** Switch through all workspaces once so that each one exists as a window. Workspaces that only exist in the backup (for example after a start with the new tab page) are created in the process. Resolve "tabs not restored" notices with **Try again**.
3. **Remove the KWin script.**

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   This brings the stash windows back to the taskbar and Alt+Tab, then unloads the script, removes it and deletes its entries from `kwinrc`. As with installing, run it in a terminal inside the Plasma session. If it cannot reach KWin, it stops without removing anything. Finally it deletes `~/.local/share/helium-workspaces/app/` including `install.sh` and `native-host.sh` and unregisters `native-host.sh` from the browsers.
4. **Remove the extension.** In `chrome://extensions`, click **Remove** on "Workspaces for KDE Plasma". This deletes the workspaces and the backup from the profile. Helium remembers this and does not install it again. A clone of the repository can be deleted afterwards. The automatic backups in `~/.local/share/helium-workspaces/backups/` stay until you delete them yourself.

The stash windows stay minimized until you click them. Each one contains the tabs of one workspace. Merge or close the tabs as you like. Leftover tabs with the address `chrome-extension://…/stash.html#…` are empty and can be closed. If a window still stays invisible, quit Helium and start it again.
