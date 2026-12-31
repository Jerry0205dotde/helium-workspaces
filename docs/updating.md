# Updating and uninstalling

**English** · [Deutsch](./updating.de.md) · [Back to the README](../README.md)

## Updating

There is nothing to do. The Chrome Web Store updates the extension, usually a few days after a release because Google reviews it first. The extension then brings the KWin script to the same version.

To update the KWin script by hand:

```bash
~/.local/share/helium-workspaces/app/install.sh --update
```

This installs the latest release. Add a version, such as `--update 0.3.87`, to get exactly that one.

If you loaded the extension from a clone of the repository, see [Contributing](../CONTRIBUTING.md#running-from-the-repository).

> [!WARNING]
> Do not remove the extension to update it. The browser then deletes your workspaces and the backup inside the browser. Only your exports and the [automatic backups](./usage.md#automatic-backup) remain.

## Switching to the store version

The store version has a different ID than the unpacked extension from the repository and starts empty. Do not restart the browser before step 4 is done.

1. Export your workspaces in the unpacked extension.
2. Switch the unpacked extension off in `chrome://extensions`, but do not remove it yet. The stashes show up in the taskbar; leave them open.
3. Add the store version from the [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao).
4. Close the tabs you opened since step 1 (`chrome://extensions` and the store), then import the file in the store version with **Replace**. It takes over the open windows with their history.
5. Remove the unpacked extension.
6. Set the shortcuts at `chrome://extensions/shortcuts` if they are missing.

## Updating from old versions

### From before 0.3.0

Version 0.3.0 gave the unpacked extension a fixed ID. The browser treats it as a new extension with empty storage, so you have to take your workspaces along:

1. **Export first**, under **Export / import**. If you have no export, use the newest file in `Downloads/helium-workspaces/`.
2. Run `./install.sh --update` in the repository folder and click **Reload** in `chrome://extensions`. Do not restart Helium yet, or the old stashes come back as normal windows.
3. Close the `chrome://extensions` tab, then import the file with **Replace**. Windows that match a workspace in the file are kept with their history.
4. Under **Export / import → Key for install.sh**, copy the command and run it. It hides the stashes again and also lists the old key, which you can remove with `./install.sh --remove <old key>`.
5. Check your settings and set your own shortcuts again.
6. Quit Helium and run `./install.sh` in the repository folder. This removes the entry with the old ID, which would otherwise [keep the extension from loading](./troubleshooting.md#after-a-restart-the-extension-is-gone-and-stashes-show-err_blocked_by_client).

Versions that kept the key in `extension/token.js` also need step 4 after the update.

### Before updating to Helium 0.22

Update the extension first, then Helium. Old versions of the extension pinned the first tab of each stash, and Helium 0.22 shows pinned tabs in every window.

If it already happened, unpin and close the tabs with the address `chrome-extension://…/stash.html#…`, then update and reload the extension. If your workspaces are mixed up, import your newest backup with **Replace**.

## Uninstalling

Do it in this order so that no tabs keep running in hidden windows:

1. **Export** your workspaces if you want to keep them.
2. **Switch to every workspace once**, so that each one has a window. If the list shows "tabs not restored", click **Try again**.
3. **Remove the KWin script** in a terminal inside your Plasma session:

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   The stashes come back to the taskbar. The script then removes the KWin script, `native-host.sh` and itself.
4. **Remove the extension** "Workspaces for KDE Plasma" in `chrome://extensions`. This deletes the workspaces from the profile. Helium does not install it again.

The stashes stay minimized until you click them. Each one contains the tabs of one workspace. Empty tabs with the address `chrome-extension://…/stash.html#…` can be closed. If a window stays invisible, restart the browser.

The automatic backups in `~/.local/share/helium-workspaces/backups/` stay until you delete them.
