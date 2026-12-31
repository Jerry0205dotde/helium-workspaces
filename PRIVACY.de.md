# Datenschutzerklärung

[English](./PRIVACY.md) · **Deutsch** · [Zurück zur README](./README.de.md)

Diese Erklärung gilt für die Browser-Erweiterung Helium Workspaces (im Chrome Web Store: „Workspaces für KDE Plasma“), ihr KWin-Skript, `install.sh` und `native-host.sh`.

## Kurz gesagt

Alles bleibt auf deinem Rechner. Die Erweiterung hat keinen Server, stellt keine Netzwerkanfragen, enthält keine Statistik und keine Werbung und gibt von sich aus keine Daten weiter, auch nicht an den Entwickler. Nur wenn du selbst ein Problem meldest, öffnet sie GitHub (siehe [Probleme melden](#probleme-melden)).

## Was die Erweiterung speichert

Damit deine Workspaces erhalten bleiben, speichert die Erweiterung im Erweiterungsspeicher (`chrome.storage.local`) deines Browserprofils:

- deine Workspaces mit Name, Farbe und Emoji sowie ihre Tabs (Adresse und Titel), Tab-Gruppen (Name, Farbe, eingeklappt) und angeheftete Tabs
- die IDs von Fenstern, Tabs und Tab-Gruppen, damit sie sie nach einem Neustart wiederfindet
- deine Einstellungen, etwa **Ablagen stummschalten**, **Ablagen entladen nach** und **Automatisch sichern**
- einen zufälligen Schlüssel für das KWin-Skript (24 Hex-Ziffern), den die Erweiterung beim ersten Start erzeugt

Webseiten können diesen Speicher nicht lesen. Er wird gelöscht, wenn du die Erweiterung entfernst. Inkognito-Tabs werden nicht über die Inkognito-Sitzung hinaus gespeichert.

## Dateien auf deinem Rechner

- **Exportieren** speichert eine Datei mit deinen Workspaces, ihren Tabs und Einstellungen dort, wo du es wählst, über die Download-Funktion des Browsers.
- **Automatisch sichern** gibt denselben Export per Native Messaging an `native-host.sh` auf deinem Rechner. Das schreibt ihn nach `~/.local/share/helium-workspaces/backups/`, höchstens zehn Dateien je Browserprofil. Das geht nur, wenn `install.sh` eingerichtet ist. Dann ist sie von selbst täglich eingeschaltet, abschalten geht unter **Exportieren / Importieren**.
- Die Erweiterung schickt ihren Schlüssel an `native-host.sh`, das ihn in `~/.config/kwinrc` einträgt. Das KWin-Skript erkennt daran die Ablage-Fenster dieses Profils und versteckt sie. Beim Start und beim Öffnen des Popups fragt die Erweiterung `native-host.sh` außerdem, ob das KWin-Skript läuft, den Schlüssel kennt, welche Version es hat und welche Akzentfarbe KDE benutzt. Stimmt etwas nicht, richtet `native-host.sh` KWin-Skript und sich selbst neu ein (siehe unten), sonst weist das Popup darauf hin. Die Antwort bleibt auf deinem Rechner.
- `install.sh` stellt in Browserprofilen mit der Erweiterung einmalig „Dort weitermachen, wo ich aufgehört habe“ ein und heftet ihren Button an. Dafür ändert es die Datei `Preferences` des Profils, nur bei beendetem Browser. In Helium legt es außerdem die Datei `External Extensions/lgbjnmadobikjaclledhpooneefdojao.json` an, mit der Helium die Erweiterung aus dem Chrome Web Store installiert.

Nichts davon verlässt deinen Rechner.

## Downloads von GitHub

`install.sh` lädt beim Einrichten und Aktualisieren das Release-Paket von `github.com/Jerry0205dotde/helium-workspaces` herunter. Dasselbe tut `native-host.sh`, wenn die Erweiterung eine neuere Version hat als das KWin-Skript. Dabei geht nur die Anfrage nach dem Paket an GitHub, keine Daten der Erweiterung. GitHub sieht wie bei jedem Download deine IP-Adresse. Die heruntergeladenen Programmdateien enthalten keine Daten von dir. Die automatischen Sicherungen sind dagegen nur für dein eigenes Benutzerkonto lesbar.

## Probleme melden

**Problem melden** und **Auf GitHub melden** öffnen in einem neuen Tab ein vorausgefülltes Issue auf `github.com`. Das geschieht nur, wenn du darauf klickst. Beim Öffnen gehen die Angaben darin an GitHub: die Fehlermeldung, die Version der Erweiterung, Browser und Betriebssystem und der Zustand des KWin-Skripts. Adressen, Dateipfade, der Schlüssel und Namen, etwa von Workspaces, werden vorher aus der Fehlermeldung entfernt. Öffentlich wird das Issue erst, wenn du es auf GitHub abschickst; vorher kannst du alles ändern.

## Wofür die Daten genutzt werden

Die Daten dienen nur dem einen Zweck der Erweiterung: mehrere Tab-Sätze im selben Fenster zu halten und zwischen ihnen zu wechseln, samt Sichern und Wiederherstellen. Sie werden nicht verkauft, nicht für Werbung oder zur Bewertung der Kreditwürdigkeit genutzt und von keinem Menschen gelesen.

Die Nutzung dieser Daten entspricht der [User Data Policy des Chrome Web Store](https://developer.chrome.com/docs/webstore/program-policies/policies), einschließlich der Anforderungen zur eingeschränkten Nutzung ([Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use)).

## Änderungen

Ändert sich diese Erklärung, steht die neue Fassung hier, und der Verlauf dieser Datei zeigt, was sich geändert hat. Sollte die Erweiterung je Daten von deinem Rechner schicken, steht das vorher hier und in der Erweiterung, und sie fragt dich um Zustimmung.

## Kontakt

Fragen bitte in die [Issues auf GitHub](https://github.com/Jerry0205dotde/helium-workspaces/issues).
