# Aktualisieren und deinstallieren

[English](./updating.md) · **Deutsch** · [Zurück zur README](../README.de.md)

## Aktualisieren

Es ist nichts zu tun. Der Chrome Web Store aktualisiert die Erweiterung, meist ein paar Tage nach einem Release, weil Google sie erst prüft. Die Erweiterung bringt danach das KWin-Skript auf dieselbe Version.

Von Hand aktualisierst du das KWin-Skript so:

```bash
~/.local/share/helium-workspaces/app/install.sh --update
```

Das installiert das neueste Release. Mit einer Version dahinter, etwa `--update 0.3.87`, kommt genau diese.

Hast du die Erweiterung aus einem Klon des Repositorys geladen, steht das Vorgehen unter [Mitmachen](../CONTRIBUTING.de.md#aus-dem-repository-starten).

> [!WARNING]
> Entferne die Erweiterung nicht, um sie zu aktualisieren. Der Browser löscht dabei deine Workspaces und die Sicherung im Browser. Übrig bleiben nur deine Exporte und die [automatischen Sicherungen](./usage.de.md#automatisch-sichern).

## Umstieg auf die Store-Version

Die Store-Version hat eine andere ID als die entpackte Erweiterung aus dem Repository und beginnt leer. Den Browser erst nach Schritt 4 wieder neu starten.

1. Die Workspaces in der entpackten Erweiterung exportieren.
2. Die entpackte Erweiterung in `chrome://extensions` ausschalten, aber noch nicht entfernen. Die Ablagen tauchen in der Taskleiste auf, lass sie offen.
3. Die Store-Version aus dem [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao) hinzufügen.
4. Die seit Schritt 1 geöffneten Tabs (`chrome://extensions` und den Store) schließen, dann die Datei in der Store-Version mit **Ersetzen** importieren. Sie übernimmt die offenen Fenster samt Verlauf.
5. Die entpackte Erweiterung entfernen.
6. Fehlen Tastenkürzel, sie unter `chrome://extensions/shortcuts` festlegen.

## Update von alten Versionen

### Von vor 0.3.0

Version 0.3.0 hat der entpackten Erweiterung eine feste ID gegeben. Der Browser behandelt sie wie eine neue Erweiterung mit leerem Speicher, deshalb musst du deine Workspaces mitnehmen:

1. **Zuerst exportieren**, unter **Exportieren / Importieren**. Ohne Export geht auch die neueste Datei aus `Downloads/helium-workspaces/`.
2. Im Repository-Ordner `./install.sh --update` ausführen und in `chrome://extensions` auf **Neu laden** klicken. Helium noch nicht neu starten, sonst kommen die alten Ablagen als normale Fenster wieder.
3. Den Tab mit `chrome://extensions` schließen, dann die Datei mit **Ersetzen** importieren. Fenster, die zu einem Workspace der Datei passen, bleiben samt Verlauf erhalten.
4. Unter **Exportieren / Importieren → Schlüssel für install.sh** den Befehl kopieren und ausführen. Er versteckt die Ablagen wieder und nennt auch den alten Schlüssel, den `./install.sh --remove <alter Schlüssel>` austrägt.
5. Einstellungen prüfen und eigene Tastenkürzel neu festlegen.
6. Helium beenden und im Repository-Ordner `./install.sh` ausführen. Das entfernt den Eintrag mit der alten ID, der sonst [verhindert, dass die Erweiterung lädt](./troubleshooting.de.md#nach-einem-neustart-ist-die-erweiterung-weg-und-ablagen-zeigen-err_blocked_by_client).

Auch Versionen, die den Schlüssel in `extension/token.js` hatten, brauchen nach dem Update Schritt 4.

### Vor dem Update auf Helium 0.22

Zuerst die Erweiterung aktualisieren, dann Helium. Alte Versionen der Erweiterung haben den ersten Tab jeder Ablage angeheftet, und Helium 0.22 zeigt angeheftete Tabs in jedem Fenster.

Ist es schon passiert, die Tabs mit der Adresse `chrome-extension://…/stash.html#…` lösen und schließen, dann die Erweiterung aktualisieren und neu laden. Sind die Workspaces durcheinander, die neueste Sicherung mit **Ersetzen** importieren.

## Deinstallieren

In dieser Reihenfolge, damit keine Tabs in versteckten Fenstern weiterlaufen:

1. **Exportieren**, wenn du deine Workspaces behalten willst.
2. **Einmal zu jedem Workspace wechseln**, damit jeder ein Fenster hat. Zeigt die Liste „Tabs nicht wiederhergestellt“, auf **Erneut versuchen** klicken.
3. **Das KWin-Skript entfernen**, in einem Terminal in der Plasma-Sitzung:

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   Die Ablagen kommen zurück in die Taskleiste. Danach entfernt das Skript das KWin-Skript, `native-host.sh` und sich selbst.
4. **Die Erweiterung entfernen**: „Workspaces für KDE Plasma“ in `chrome://extensions`. Das löscht die Workspaces aus dem Profil. Helium installiert sie nicht wieder.

Die Ablagen bleiben minimiert, bis du sie anklickst. Jede enthält die Tabs eines Workspace. Leere Tabs mit der Adresse `chrome-extension://…/stash.html#…` können zu. Bleibt ein Fenster unsichtbar, den Browser neu starten.

Die automatischen Sicherungen unter `~/.local/share/helium-workspaces/backups/` bleiben, bis du sie löschst.
