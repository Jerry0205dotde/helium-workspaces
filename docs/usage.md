# Usage in detail

**English** · [Deutsch](./usage.de.md) · [Back to the README](../README.md)

The keyboard shortcuts and the most important actions are in the [README](../README.md#usage).

## The workspace list

- The list can be used entirely by keyboard: <kbd>Tab</kbd> to move, <kbd>↑</kbd> / <kbd>↓</kbd> picks a workspace, <kbd>Enter</kbd> switches to it, <kbd>Esc</kbd> closes the editor. Reordering works in the editor with the arrow buttons.
- Typing, <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>F</kbd> searches the names of the workspaces and the titles and addresses of the tabs of all workspaces, including those that are only in the backup after a start. <kbd>Enter</kbd> opens the first result, <kbd>↓</kbd> / <kbd>↑</kbd> picks others, <kbd>Esc</kbd> clears the search. A tab from another workspace appears in this window, which switches to that workspace for it. If another window already shows it, that window comes to the front. If nothing matches, you can create a workspace with the name you searched for.
- Your own keys: with **Keys for workspaces** in the settings, the pencil gets a **Key** field for one letter or digit. Only workspaces that get one show it on the right of the list, and pressing it in the open list switches there at once. It then no longer starts a search; use <kbd>/</kbd> for that. Under the pointer or with the focus, the row shows the number of tabs and the buttons for moving and editing.
- The pencil next to a workspace changes its name, emoji and color. The rainbow circle after the preset colors opens a color picker and a field for a hex code such as `#ff8800`.
- **With this tab** creates a workspace and moves the current tab, together with the tabs selected with it, straight into it.
- The sliders icon at the top right opens the settings and an overview of the keys. **Customize** leads to the browser page where every shortcut can be changed, including your own for workspaces 1–20.
- **Color** in the settings tints the popup and the export page: **Default**, **System color** (the accent color of KDE, only if `install.sh` is set up) or **Custom** with a color picker and hex code. Light or dark always follows the system.
- **Report a problem** in the settings and **Report on GitHub** next to an unexpected error message open a prefilled issue on GitHub, with the error message, version, browser and state of the KWin script. It is only submitted there, which needs a GitHub account.
- Pinned tabs belong to all workspaces and always stay in the window.
- Tab groups survive switching.
- If you pick a tab from a stash window, for example via the tab search, the last used main window shows its workspace with the selected tab.
- Several windows may show the same workspace, for example after <kbd>Ctrl</kbd>+<kbd>N</kbd>. Clicking a workspace in the list that another window shows brings that window to the front. If one of these windows switched away, its tabs of that workspace stay in the stash: clicking the workspace, also your own, brings them into the window that shows it.
- A deleted workspace can be brought back with **Undo** at the top of the list until the browser restarts, tabs included. Its tabs then open again from the backup when you switch to it. The same goes for the workspaces removed by **Replace** on import.

## Moving tabs by keyboard

The extension does not suggest a shortcut for moving tabs, because Chromium suggests at most four per extension. At `chrome://extensions/shortcuts` you can set your own for **Move tab to the next workspace**, **Move tab to the previous workspace** and **Move tab to workspace 1–9**. They move the active tab, together with the tabs selected with it, like the arrow in the list; next and previous count from the workspace the window shows and wrap around at the end of the list.

## Unloading stashes

**Unload stashes after** (default: **never**) unloads the tabs in a stash once they have been there for that long. The time counts from switching away from the workspace, and for a tab that only arrives later through **Move tab to workspace** or **Open link in workspace**, from its arrival. Unloaded tabs free their memory and keep their address, title, group and back history. When you switch back they reload; playing videos, scroll position and unsaved input are gone then. Tabs whose sound can be heard, or could be heard within that time, stay loaded, such as a video call in which nobody is talking right now; muted ones are unloaded too. Tabs the browser may not discard automatically (`autoDiscardable: false`), for example because another extension excludes them, also stay loaded.

## Closing the last window

If the last window is closed with the X button, or its last tab is closed, the extension closes the stash windows as well, and the browser quits. On the next start it rebuilds the workspaces from its backup. The pages then reload and have no back history (see [What is preserved](#what-is-preserved)). With "Continue where you left off", Helium brings back the window closed last, including its history. So the extension closes the stash of the workspace shown before the current one last, otherwise the one with the most tabs. If you quit Helium from the menu, the windows come back with their history.

If several windows show different workspaces and one of them is closed with the X button, its tabs go with it on purpose, and its workspace is empty afterwards. Unlike with the last window, they do not come back on the next start. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> reopens the window with its history in its workspace. Until the browser restarts, **Undo** in the popup also brings the tabs back: as after deleting a workspace, they then come from the backup and open when you switch there. If another window shows the same workspace, the tabs stay there.

## Export and import

The export is a JSON file with all workspaces including order, colors, emoji, tabs, tab groups and pinned tabs, plus the settings **Mute stashes**, **Unload stashes after** and **Automatic backup**, for example for another device or a new profile. The page reports the export only once the file is saved; a canceled save dialog or a blocked download shows an error instead. For this the extension needs the `downloads` permission. On import the file is first checked and summarized; the summary names the settings that change. Both kinds of import apply them. **Merge** only adds what is missing: a workspace with the same ID or the same name gets the tabs it does not have yet. **Replace** deletes the existing workspaces including their tabs and therefore asks for confirmation. A window whose tabs all belong to a workspace in the file and make up more than half of that workspace's tabs stays open and shows that workspace; if it is minimized, it becomes that workspace's stash. The same goes for a stash: it stays open as the stash of that workspace, so a workspace that has not changed keeps its tabs even when restoring an earlier state. Its tabs keep their history that way and get their order and tab groups from the file. Missing tabs are added, grouped ones to their group, the others at the end.

## Automatic backup

Under **Export / Import → Automatic backup** the extension saves an export daily or weekly to a folder of its own outside of Downloads and the browser profile, `~/.local/share/helium-workspaces/backups/<key>/` (below `XDG_DATA_HOME` if that is set). Each profile and each browser has its own subfolder there, named after its key, so several profiles do not overwrite each other. In it the extension keeps the last 10: it writes `helium-workspaces-auto-1.json` to `helium-workspaces-auto-10.json` in turn and overwrites the oldest. The date is in the file and in its modification date. The page names the folder, and after the first backup the file written last. The default is **daily** once `native-host.sh` is set up, **never** before that. These files survive removing the extension, `install.sh --uninstall` and a broken profile; the workspaces then come back by importing with **Replace**.

Extensions themselves can only write to the Downloads folder. That is why [`native-host.sh`](../native-host.sh) writes the files; `install.sh` registers it as a native messaging host (see [The key](./how-it-works.md#the-key)). Without `install.sh` there is no automatic backup. The popup then shows the command that sets everything up; collapsed, the notice stays small. The folders and files are readable only by your own user. Older versions backed up to `Downloads/helium-workspaces/`. Those files stay where they are and can be deleted by hand. If a backup fails, the popup shows a notice with **Back up now**.

The export and the automatic backup contain the full addresses and titles of all tabs in plain text, including any access tokens or sharing and password reset links in them. Syncing the backup folder or passing on a file passes those on too.

## What is preserved

The extension stores permanently in the profile:

- the workspaces with name, color, emoji and order as well as the workspace used last,
- a backup of all tabs with address, title and tab group, plus the pinned tabs and which tab was last active in each workspace,
- the last three states of these (workspaces and backup) from before a browser start. If a start assigns tabs wrongly and so overwrites the backup, **Export / Import → Import** brings one of them back like a file, with **Replace** preselected.

Only within the running browser session:

- which window shows which workspace,
- the state of the loaded pages: playing videos, scroll position, form input and the back history of every tab, as long as it is not created anew.

After a restart with "Continue where you left off", Helium itself restores all windows including the stashes, with history. During the first 20 seconds the extension assigns the windows back to the workspaces based on their addresses. The pages reload as they do after any browser restart.

A workspace is rebuilt from the backup when its window is missing: after a start with a different startup setting, after closing the last window with the X button or closing its last tab, or on import. Then only address, title, group and pinned tabs come back, plus the last active tab except on import. The pages reload, have no back history, and unsaved input is gone. So that not all of these pages load at once, the extension creates the tabs in batches: at most six load at the same time, and the next one follows as soon as one has finished, at the latest after 15 seconds. So that not all of these pages stay loaded, it unloads every tab created this way as soon as it has finished loading, except the active one. It reloads when you click it. Logins stay, because cookies belong to the profile.

Helium (or rather Chromium) occasionally loses a tab on restart if it was being moved between two windows at the very moment the session file was rewritten. The extension detects this on startup and recreates missing tabs in the same position. Such tabs then reload and no longer have a back history.
