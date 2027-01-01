# Mitmachen

[English](./CONTRIBUTING.md) · **Deutsch** · [Zurück zur README](./README.de.md)

## Aus dem Repository starten

```bash
git clone https://github.com/Jerry0205dotde/helium-workspaces.git
cd helium-workspaces
```

1. `chrome://extensions` öffnen und den **Entwicklermodus** einschalten. Er muss an bleiben, sonst deaktiviert der Browser die Erweiterung.
2. **Entpackte Erweiterung laden** anklicken und den Ordner `extension/` wählen.
3. `./install.sh` ausführen. Es richtet alles ein außer der Store-Version der Erweiterung.

Der Browser lädt die Erweiterung bei jedem Start aus diesem Ordner. Verschiebst du ihn, lade sie vom neuen Ort noch einmal. Deine Workspaces bleiben erhalten, weil der `key` in [`manifest.json`](./extension/manifest.json) ihr immer die ID `jchklfejnmfphkbcpnhdejmeoncejjbe` gibt.

Zum Aktualisieren `./install.sh --update` ausführen und in `chrome://extensions` auf **Neu laden** klicken.

## Tests

```bash
node --test test/*.test.js
```

Dafür reicht Node.js ab Version 22. Die Erweiterung läuft gegen [nachgebildete Chrome-APIs](./test/fake-browser.js), `install.sh` gegen Nachbildungen der KDE-Befehle.

Mit `CHROME` laufen zusätzlich die Tests in einem echten Browser, in einem frischen Profil:

```bash
CHROME=/usr/bin/chromium node --test test/*.test.js
```

Über zwei Dateien stolpert man leicht:

- [`calls.test.js`](./test/calls.test.js) schlägt fehl, wenn eine häufige Aktion mehr Chrome-APIs aufruft als bisher.
- [`interrupt.test.js`](./test/interrupt.test.js) bricht Aktionen an jedem API-Aufruf ab und prüft, dass keine Tabs verloren gehen. Bekannte Fehler mit offenem Issue stehen dort als `todo`.

ESLint findet undefinierte Namen:

```bash
npx eslint@10.14.0 extension kwin
```

Die CI führt das alles bei jedem Pull Request aus, dazu `shellcheck`.

### KWin von Hand prüfen

Das echte KWin prüfen die Tests nicht. Nach Änderungen am KWin-Skript oder am Titel der Ablagen:

1. `./install.sh` ausführen, die Erweiterung neu laden und die Workspace-Liste öffnen.
2. Ein paar Mal zwischen zwei Workspaces wechseln. Keine Ablage darf in Taskleiste, Alt+Tab oder Übersicht auftauchen.
3. Die Erweiterung neu laden. Nach etwa einer Sekunde müssen die Ablagen wieder versteckt sein.
4. Den Browser neu starten. Die Ablagen müssen versteckt bleiben.

## Versionen und Releases

Die Version änderst du nie von Hand. Gib deinem PR stattdessen ein Label, es bestimmt, welche Stelle steigt:

| Label | Bedeutung | Beispiel |
| --- | --- | --- |
| `breaking` | großer Umbruch, oder Nutzer müssen selbst etwas tun | 1.2.3 → 2.0.0 |
| `enhancement` | neue Funktion | 1.2.3 → 1.3.0 |
| `bug` oder keines | Fix oder Feinschliff | 1.2.3 → 1.2.4 |

Alle zwei Tage bündelt [`release.yml`](./.github/workflows/release.yml) alles seit dem letzten Release zu einer Version, das höchste Label zählt. Hat sich an `extension/`, `kwin/`, `install.sh` und `native-host.sh` nichts geändert, gibt es kein Release. Für eilige Fixes: *Actions → Release → Run workflow*.

Danach legt [`tag.yml`](./.github/workflows/tag.yml) Tag und Release an, und [`webstore.yml`](./.github/workflows/webstore.yml) reicht es im Chrome Web Store ein, wenn sich die Erweiterung geändert hat, siehe [Chrome Web Store](./docs/webstore.de.md).

`release.yml` pusht direkt auf `main`. Dafür gibt es einen Deploy-Key mit Schreibzugriff, der im Ruleset von `main` als Ausnahme steht, sein privater Teil liegt im Secret `RELEASE_DEPLOY_KEY`.

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| [`extension/background.js`](./extension/background.js) | der Service Worker, der die übrigen Hintergrunddateien lädt |
| [`extension/switch.js`](./extension/switch.js), [`workspaces.js`](./extension/workspaces.js) | Workspaces wechseln und verwalten |
| [`extension/backup.js`](./extension/backup.js), [`restore.js`](./extension/restore.js), [`reconcile.js`](./extension/reconcile.js) | Sicherung, Wiederherstellen daraus, Zuordnung der Fenster nach einem Neustart |
| [`extension/popup.js`](./extension/popup.js), [`search.js`](./extension/search.js) | die Workspace-Liste und ihre Suche |
| [`extension/transfer.js`](./extension/transfer.js), [`exchange.js`](./extension/exchange.js) | die Seite für Export und Import, das Dateiformat |
| [`extension/report.js`](./extension/report.js) | „Auf GitHub melden“: das vorausgefüllte Issue, ohne private Daten aus der Fehlermeldung |
| [`extension/stash.js`](./extension/stash.js) | die Seite, die ein Fenster als Ablage markiert |
| [`kwin/`](./kwin) | das KWin-Skript, das die Ablagen versteckt |
| [`install.sh`](./install.sh) | Einrichten, Aktualisieren, Deinstallieren |
| [`native-host.sh`](./native-host.sh) | die Verbindung zwischen Erweiterung und System: Schlüssel, Sicherungen, Updates |

Wie die Teile zusammenspielen, steht unter [So funktioniert's](./docs/how-it-works.de.md).
