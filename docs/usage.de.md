# Benutzung im Detail

[English](./usage.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Die Tastenkürzel und die wichtigsten Aktionen stehen in der [README](../README.de.md#benutzung).

## Die Workspace-Liste

- Die Liste lässt sich komplett per Tastatur bedienen: <kbd>Tab</kbd> zum Springen, <kbd>↑</kbd> / <kbd>↓</kbd> wählt einen Workspace, <kbd>Enter</kbd> wechselt dorthin, <kbd>Esc</kbd> schließt den Editor. Umsortieren geht im Editor mit den Pfeilknöpfen.
- Lostippen, <kbd>/</kbd> oder <kbd>Strg</kbd>+<kbd>F</kbd> sucht in den Namen der Workspaces und in Titeln und Adressen der Tabs aller Workspaces, auch in solchen, die nach einem Start nur in der Sicherung stehen. <kbd>Enter</kbd> öffnet den ersten Treffer, <kbd>↓</kbd> / <kbd>↑</kbd> wählt andere, <kbd>Esc</kbd> leert die Suche. Ein Tab aus einem anderen Workspace erscheint in diesem Fenster, das dafür dorthin wechselt. Zeigt ihn schon ein anderes Fenster, kommt es nach vorn. Passt nichts, lässt sich gleich ein Workspace mit dem gesuchten Namen anlegen.
- Eigene Tasten: Mit **Tasten für Workspaces** in den Einstellungen bekommt der Stift ein Feld **Taste** für einen Buchstaben oder eine Ziffer. Nur wer dort eine bekommt, zeigt sie rechts in der Liste, und sie wechselt bei offener Liste sofort dorthin. Sie beginnt dann keine Suche mehr, dafür gibt es <kbd>/</kbd>. Unter dem Zeiger oder mit dem Fokus zeigt die Zeile die Tabzahl und die Knöpfe zum Verschieben und Bearbeiten.
- Der Stift neben einem Workspace ändert Name, Emoji und Farbe. Der bunte Kreis hinter den vorgegebenen Farben öffnet einen Farbwähler und ein Feld für einen Hex-Code wie `#ff8800`.
- **Mit diesem Tab** legt einen Workspace an und verschiebt den aktuellen Tab samt den mit ihm markierten gleich dorthin.
- Einstellungen und eine Übersicht der Tasten öffnet das Reglersymbol oben rechts. **Anpassen** führt zur Seite des Browsers, auf der sich alle Tastenkürzel ändern lassen, auch eigene für Workspace 1–20.
- **Farbe** in den Einstellungen färbt Popup und Exportseite: **Standard**, **Systemfarbe** (die Akzentfarbe von KDE, nur wenn `install.sh` eingerichtet ist) oder **Eigene** mit Farbwähler und Hex-Code. Hell oder dunkel folgt immer dem System.
- **Problem melden** in den Einstellungen und **Auf GitHub melden** neben einer unerwarteten Fehlermeldung öffnen ein vorausgefülltes Issue auf GitHub, mit Fehlermeldung, Version, Browser und Zustand des KWin-Skripts. Abgeschickt wird es erst dort, dafür ist ein GitHub-Konto nötig.
- Angeheftete Tabs gehören zu allen Workspaces und bleiben immer im Fenster.
- Tab-Gruppen bleiben beim Wechseln erhalten.
- Wählst du einen Tab aus einer Ablage, etwa über die Tab-Suche, zeigt das zuletzt benutzte Hauptfenster dessen Workspace mit dem gewählten Tab.
- Mehrere Fenster dürfen denselben Workspace zeigen, etwa nach <kbd>Strg</kbd>+<kbd>N</kbd>. Ein Klick in der Liste auf einen Workspace, den ein anderes Fenster zeigt, holt dieses Fenster nach vorn. Wechselt eines dieser Fenster weg, bleiben seine Tabs des Workspace in der Ablage: Ein Klick auf den Workspace, auch auf den eigenen, holt sie in das Fenster, das ihn zeigt.
- Einen gelöschten Workspace holt **Rückgängig** oben in der Liste bis zum nächsten Browserstart samt Tabs zurück. Seine Tabs öffnen sich dann beim Wechseln dorthin neu aus der Sicherung. Dasselbe gilt für die Workspaces, die **Ersetzen** beim Import entfernt.

## Tabs per Tastatur verschieben

Fürs Verschieben schlägt die Erweiterung keine Kürzel vor, weil Chromium höchstens vier pro Erweiterung vorschlägt. Unter `chrome://extensions/shortcuts` lassen sich eigene für **Tab in den nächsten Workspace verschieben**, **Tab in den vorherigen Workspace verschieben** und **Tab verschieben in Workspace 1–9** festlegen. Sie verschieben den aktiven Tab samt den mit ihm markierten, wie der Pfeil in der Liste; nächster und vorheriger zählen vom Workspace, den das Fenster zeigt, und fangen am Ende der Liste wieder vorne an.

## Ablagen entladen

**Ablagen entladen nach** (Standard: nie) entlädt die Tabs in einer Ablage, sobald sie so lange dort liegen. Die Zeit läuft ab dem Wegwechseln vom Workspace, für einen Tab, der erst danach per **Tab in Workspace verschieben** oder **Link in Workspace öffnen** dazukommt, ab seinem Ankommen. Entladene Tabs geben ihren Arbeitsspeicher frei und behalten Adresse, Titel, Gruppe und Zurück-Verlauf. Beim Zurückwechseln laden sie neu; laufende Videos, Scrollposition und ungespeicherte Eingaben sind dann weg. Tabs, deren Ton zu hören ist oder in dieser Zeit zu hören war, bleiben geladen, etwa ein Videocall, in dem gerade niemand spricht; stummgeschaltete werden mit entladen. Ebenso bleiben Tabs geladen, die der Browser nicht automatisch entladen darf (`autoDiscardable: false`), etwa weil eine andere Erweiterung sie davon ausnimmt.

## Das letzte Fenster schließen

Wird das letzte Fenster per X geschlossen oder darin der letzte Tab, schließt die Erweiterung auch die Ablagen, und der Browser beendet sich. Beim nächsten Start baut sie die Workspaces aus ihrer Sicherung wieder auf. Die Seiten laden dann neu und haben keinen Zurück-Verlauf (siehe [Was erhalten bleibt](#was-erhalten-bleibt)). Mit „Dort weitermachen, wo ich aufgehört habe“ holt Helium das zuletzt geschlossene Fenster samt Verlauf zurück. Die Erweiterung schließt deshalb die Ablage des vor dem aktuellen gezeigten Workspace zuletzt, sonst die mit den meisten Tabs. Wird Helium über das Menü beendet, kommen die Fenster samt Verlauf zurück.

Zeigen mehrere Fenster verschiedene Workspaces und wird eines davon per X geschlossen, gehen dessen Tabs bewusst mit, sein Workspace ist danach leer. Anders als beim letzten Fenster kommen sie beim nächsten Start nicht wieder. <kbd>Strg</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> öffnet das Fenster samt Verlauf in seinem Workspace wieder. Bis zum nächsten Browserstart holt auch **Rückgängig** im Popup die Tabs zurück: Sie kommen dann wie nach dem Löschen eines Workspace aus der Sicherung und öffnen sich beim Wechseln dorthin. Zeigt ein anderes Fenster denselben Workspace, bleiben die Tabs dort erhalten.

## Exportieren und importieren

Der Export ist eine JSON-Datei mit allen Workspaces samt Reihenfolge, Farben, Emoji, Tabs, Tab-Gruppen und angehefteten Tabs sowie den Einstellungen **Ablagen stummschalten**, **Ablagen entladen nach** und **Automatisch sichern**, etwa für ein anderes Gerät oder ein neues Profil. Die Seite meldet den Export erst, wenn die Datei gespeichert ist, ein abgebrochener Speicherdialog oder ein blockierter Download zeigt stattdessen einen Fehler. Dafür braucht die Erweiterung die Berechtigung `downloads`. Beim Import wird die Datei erst geprüft und zusammengefasst, die Zusammenfassung nennt die Einstellungen, die sich ändern. Beide Arten des Imports übernehmen sie. **Zusammenführen** ergänzt nur, was fehlt: Ein Workspace mit derselben ID oder demselben Namen bekommt die Tabs dazu, die er noch nicht hat. **Ersetzen** löscht die bisherigen Workspaces samt Tabs und fragt deshalb nach. Ein Fenster, dessen Tabs alle zu einem Workspace der Datei gehören und mehr als die Hälfte von dessen Tabs ausmachen, bleibt dabei offen und zeigt diesen Workspace, minimiert wird es zu dessen Ablage. Ebenso bleibt eine Ablage als Ablage dieses Workspace offen, so behält ein unveränderter Workspace seine Tabs auch beim Einspielen eines früheren Stands. Seine Tabs behalten so ihren Verlauf und bekommen Reihenfolge und Tab-Gruppen aus der Datei. Fehlende Tabs kommen dazu, gruppierte in ihre Gruppe, die übrigen ans Ende.

## Automatisch sichern

Unter **Exportieren / Importieren → Automatisch sichern** legt die Erweiterung täglich oder wöchentlich einen Export in einem eigenen Ordner außerhalb von Downloads und Browserprofil ab, `~/.local/share/helium-workspaces/backups/<Schlüssel>/` (mit gesetztem `XDG_DATA_HOME` darunter). Jedes Profil und jeder Browser hat dort einen eigenen Unterordner, benannt nach seinem Schlüssel, so überschreiben sich mehrere Profile nicht. Darin behält sie die letzten 10: Sie schreibt reihum `helium-workspaces-auto-1.json` bis `helium-workspaces-auto-10.json` und überschreibt dabei die älteste. Das Datum steht in der Datei und im Änderungsdatum. Die Seite nennt den Ordner, nach der ersten Sicherung auch die zuletzt geschriebene Datei. Standard ist **täglich**, sobald `native-host.sh` eingerichtet ist, vorher **nie**. Diese Dateien überstehen das Entfernen der Erweiterung, `install.sh --uninstall` und ein kaputtes Profil, zurück kommen die Workspaces dann per Import mit **Ersetzen**.

Erweiterungen können selbst nur in den Download-Ordner schreiben. Deshalb schreibt [`native-host.sh`](../native-host.sh), das `install.sh` als Native-Messaging-Host anmeldet (siehe [Der Schlüssel](./how-it-works.de.md#der-schlüssel)). Ohne `install.sh` gibt es keine automatische Sicherung. Dann zeigt das Popup den Befehl, der alles einrichtet, eingeklappt bleibt der Hinweis klein. Die Ordner und Dateien sind nur für den eigenen Benutzer lesbar. Ältere Versionen haben nach `Downloads/helium-workspaces/` gesichert. Diese Dateien bleiben liegen und lassen sich von Hand löschen. Scheitert eine Sicherung, zeigt das Popup einen Hinweis mit **Jetzt sichern**.

Export und automatische Sicherung enthalten die vollständigen Adressen und Titel aller Tabs im Klartext, also auch Zugangstoken sowie Freigabe- oder Passwort-Reset-Links darin. Wer den Ordner der Sicherungen synchronisiert oder eine Datei weitergibt, gibt sie mit.

## Was erhalten bleibt

Die Erweiterung speichert dauerhaft im Profil:

- die Workspaces mit Name, Farbe, Emoji und Reihenfolge sowie den zuletzt benutzten Workspace,
- eine Sicherung aller Tabs mit Adresse, Titel und Tab-Gruppe sowie der angehefteten Tabs und welcher Tab in jedem Workspace zuletzt aktiv war,
- die drei letzten Stände davon (Workspaces und Sicherung) von vor einem Browserstart. Ordnet ein Start Tabs falsch zu und überschreibt so die Sicherung, holt **Exportieren / Importieren → Importieren** einen davon wie eine Datei zurück, vorgewählt mit **Ersetzen**.

Nur innerhalb der laufenden Browsersitzung gibt es:

- welches Fenster welchen Workspace zeigt,
- den Zustand der geladenen Seiten: laufende Videos, Scrollposition, Formulareingaben und der Zurück-Verlauf jedes Tabs, solange er nicht neu angelegt wird.

Nach einem Neustart mit „Dort weitermachen, wo ich aufgehört habe“ stellt Helium alle Fenster samt Ablagen selbst wieder her, mit Verlauf. Die Erweiterung ordnet die Fenster in den ersten 20 Sekunden anhand ihrer Adressen wieder den Workspaces zu. Die Seiten laden dabei wie nach jedem Browser-Neustart neu.

Aus der Sicherung neu aufgebaut wird ein Workspace, wenn sein Fenster fehlt: nach einem Start mit einer anderen Starteinstellung, nach dem Schließen des letzten Fensters per X oder seines letzten Tabs oder beim Import. Dann kommen nur Adresse, Titel, Gruppe, angeheftete Tabs und (außer beim Import) der zuletzt aktive Tab zurück. Die Seiten laden neu, haben keinen Zurück-Verlauf, und ungespeicherte Eingaben sind weg. Damit nicht alle Seiten auf einmal laden, legt die Erweiterung die Tabs in Schüben an: Höchstens sechs laden gleichzeitig, der nächste kommt, sobald einer fertig ist, spätestens nach 15 Sekunden. Damit nicht alle Seiten geladen bleiben, entlädt sie jeden so angelegten Tab, sobald er fertig geladen hat, außer dem aktiven. Er lädt neu, wenn du ihn anklickst. Logins bleiben, weil Cookies zum Profil gehören.

Helium (bzw. Chromium) verliert beim Neustart gelegentlich einen Tab, wenn er genau beim Neuschreiben der Sitzungsdatei zwischen zwei Fenstern verschoben wurde. Die Erweiterung erkennt das beim Start und legt fehlende Tabs an derselben Stelle neu an. Solche Tabs laden dann neu und haben keinen Zurück-Verlauf mehr.
