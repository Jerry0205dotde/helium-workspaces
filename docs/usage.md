# Usage in detail

**English** · [Deutsch](./usage.de.md) · [Back to the README](../README.md)

A **stash** is the hidden window that holds the tabs of a workspace you are not looking at.

## The workspace list

Open it with <kbd>Alt</kbd>+<kbd>W</kbd> or the toolbar button. Point at a workspace to see its number of tabs and its buttons. The pencil renames it, changes its color or emoji, or deletes it. Drag workspaces to reorder them, or use the arrow buttons behind the pencil. The sliders icon at the top right opens the settings and an overview of the keys.

| Key | Effect |
| --- | --- |
| <kbd>↑</kbd> / <kbd>↓</kbd>, then <kbd>Enter</kbd> | pick a workspace and switch to it |
| Typing, <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>F</kbd> | search |
| <kbd>Tab</kbd> | move through the controls |
| <kbd>Esc</kbd> | clear the search, close the editor or the settings |

**Search** covers workspace names and the titles and addresses of all tabs. If the tab you pick is in another workspace, this window switches to it. If another window already shows that workspace, that window comes to the front instead. If no workspace name matches, you can create a workspace named after your search.

**Undo** at the top of the list brings back a deleted workspace until the browser restarts. Its tabs reload when you switch to it.

## Colors

- **Workspace:** behind the pencil. The rainbow circle next to the preset colors opens a color picker and a field for a hex code such as `#ff8800`.
- **Popup and export page:** **Color** in the settings. Choose **Default**, **System color** (the accent color of KDE, needs the setup by `install.sh`) or **Custom**. Light or dark always follows the system.

## Moving tabs

- **By mouse:** right-click the page → **Move tab to workspace** or **Move group to workspace**. From Helium 0.22 and Chromium 150 on you can also right-click the tab itself → **Move to workspace**. In the list, use the arrow next to the target workspace.
- **Several tabs:** select them with <kbd>Ctrl</kbd> or <kbd>Shift</kbd> first. Groups you select completely stay groups.
- **To a new workspace:** **＋ New workspace** in the context menu, or **With this tab** in the list.
- **Links:** right-click → **Open link in workspace**. The tab opens in the background.

## Your own keys

**In the open list:** turn on **Keys for workspaces** in the settings, then enter a letter or digit under **Key** behind the pencil. The key then shows to the right of the workspace and switches there at once instead of starting a search. You can still search with <kbd>/</kbd>. If you turn the setting off, the keys you assigned stay saved.

**Anywhere in the browser:** at `chrome://extensions/shortcuts` you can set shortcuts for switching straight to workspace 1–20 and for moving the current tab to the next workspace, the previous one or workspace 1–9. **Customize** in the settings takes you there. They are not preset because Chromium allows an extension to suggest only four.

## Several windows

Several windows can show the same workspace, for example after <kbd>Ctrl</kbd>+<kbd>N</kbd>. Clicking a workspace that another window shows brings that window to the front.

If one of these windows switches away, its tabs of that workspace go to the stash. Click the workspace again in the window that still shows it to bring them in.

## Sound

- The speaker next to a workspace mutes it. It appears while something in it plays sound.
- **Mute stashes** in the settings mutes every workspace that is not shown. Tabs get their sound back when you return; tabs you muted by hand stay muted.

## Unloading stashes

**Unload stashes after** in the settings frees the memory of tabs that have been in a stash for that long. The default is **never**.

Unloaded tabs keep their address, title, group and back history. They reload once you view them, which loses scroll position, unsaved input and playing videos.

These tabs stay loaded:

- tabs that played sound within that time, such as a video call, unless they are muted
- tabs the browser may not discard (`autoDiscardable: false`), for example because another extension excludes them

## Closing windows

**The last window:** the stashes close too, and the browser quits. The workspaces come back from the extension's backup on the next start. Those pages reload and lose their back history. If you quit from the browser menu instead, all windows come back with their history.

**One of several windows with different workspaces:** its tabs are closed with it, and its workspace is empty. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> reopens the window with its history. **Undo** in the list restores the tabs from the backup until the browser restarts. After that they are gone. If another window shows the same workspace, the tabs in that window stay.

## Export and import

In the settings under **Export / import**. The export is a JSON file with all workspaces, their tabs, groups and pinned tabs, and the settings for muting, unloading, backup, keys and color. Use it to move to another device or profile.

Before importing, the page shows what is in the file and which settings will change. Then choose:

- **Merge** adds missing workspaces and tabs. Workspaces with the same name are combined, as are those you renamed since the export.
- **Replace** deletes the current workspaces first and asks before it does. Windows whose tabs match a workspace in the file stay open and keep their history. Until the browser restarts, **Undo** brings the deleted workspaces back.

> [!WARNING]
> Exports and automatic backups contain the full addresses of all tabs in plain text, including any access tokens, sharing links or password reset links. Keep that in mind before you share or sync them.

## Automatic backup

The extension saves an export every day to `~/.local/share/helium-workspaces/backups/<key>/`. You can change this to weekly or never under **Export / import → Automatic backup**. Each browser profile has its own folder, which keeps the last 10 backups.

- To restore one, import the file with **Replace**.
- The backups survive removing the extension, `install.sh --uninstall` and a broken profile.
- They need the setup by `install.sh`, because extensions can only write to the Downloads folder themselves. Without it, the list shows a notice with the command to run. You can collapse it.
- Only your own user can read the files.
- If `XDG_DATA_HOME` is set, the folder is below that instead of `~/.local/share`.

Old versions saved to `Downloads/helium-workspaces/`. You can delete that folder.

## What is preserved

| | Switching | Restart with "Continue where you left off" | Rebuilt from the backup |
| --- | --- | --- | --- |
| Tabs, groups, pinned tabs | yes | yes | yes |
| Logins | yes | yes | yes |
| Back history | yes | yes | no |
| Page stays loaded | yes | no | no |

Workspaces are rebuilt from the backup when their windows are missing: after closing the last window with the X button, after a start with a different startup setting, or on import. The extension then loads at most six tabs at a time and unloads each one afterwards, except the active one. They reload when you click them.

After a restart it can take up to 20 seconds until all windows are assigned to their workspaces. If something ends up in the wrong place, **Export / import → Import** offers the last three states from before a browser start.

## Reporting problems

**Report a problem** in the settings and **Report on GitHub** next to an unexpected error message open a prefilled issue. Names, addresses and paths in the message are removed first. It is only submitted on GitHub, where you need an account.

## Incognito windows

Turn on **Allow in Incognito** in the details of the extension at `chrome://extensions`. Each incognito session starts with your workspaces but without their tabs, and changes stay within it. Incognito tabs are never backed up and are gone when you close the last incognito window.
