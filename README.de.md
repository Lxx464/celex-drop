# Celex Drop

[English](README.md)

![Drei Ansichten von Celex Drop: Dateien wählen, Link teilen, Dateien herunterladen](docs/images/hero.png)

Celex Drop ist ein kleiner Dienst zum Teilen von Dateien. Du wählst Dateien aus, bekommst einen Link und verschickst ihn. Nach 1, 6 oder 24 Stunden funktioniert der Link nicht mehr, und die Dateien werden gelöscht.

**[Celex Drop öffnen](https://drop.celexstrategy.com)** und direkt nutzen, oder [selbst hosten](#selbst-hosten).

Auf dem eigenen Server oder NAS läuft alles in einem einzigen Docker-Container mit Node.js und SQLite. Es gibt keine npm-Laufzeitabhängigkeiten, keine externe Datenbank und keinen Cloud-Dienst. Die Oberfläche ist auf Englisch.

> [!NOTE]
> Frühe Version. Der Code wurde nicht unabhängig auf Sicherheit geprüft, und es gibt keinen Malware-Scanner. Die aktuelle Version steht im [Changelog](CHANGELOG.md).

## Was es kann

<table>
<tr>
<th width="33%">Text teilen</th>
<th width="33%">Dateien anfordern</th>
<th width="33%">Kontrolle behalten</th>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/text-dark.png"><img alt="Textfeld mit Ablaufzeit, Passwort und Einmal-Link" src="docs/images/text-light.png"></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/request-dark.png"><img alt="Upload-Link für Absender und getrennter privater Sammellink" src="docs/images/request-light.png"></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/receipt-dark.png"><img alt="Statusseite mit Downloadzähler, Widerrufen und Löschen" src="docs/images/receipt-light.png"></picture></td>
</tr>
<tr>
<td valign="top">Notizen oder Code bis 64 KiB verschicken. Der Empfänger kopiert den Text oder speichert ihn als Datei.</td>
<td valign="top">Du verschickst einen Upload-Link. Nur dein privater Link öffnet, was hochgeladen wurde.</td>
<td valign="top">Ein privater Statuslink zählt Downloads. Damit widerrufst du den Link oder löschst die Übertragung.</td>
</tr>
</table>

Außerdem kannst du einen Link mit einem Passwort schützen, nur einmal funktionieren lassen, als QR-Code zeigen oder Dateien und Bilder aus der Zwischenablage einfügen. Empfänger speichern Dateien einzeln oder als ZIP.

## Verschlüsselung

![Der Browser des Absenders verschlüsselt, der Server speichert nur verschlüsselte Daten, der Schlüssel steckt im Link](docs/images/encryption.svg)

Jede neue Übertragung wird im Browser mit AES-256-GCM verschlüsselt, auch die Dateinamen. Das lässt sich nicht abschalten. Der Schlüssel ist Teil des Links: Wer den ganzen Link hat, kann die Übertragung öffnen, und ein verlorener Link lässt sich nicht wiederherstellen.

Verschlüsselt wird im Arbeitsspeicher des Browsers. Deshalb sind höchstens 32 MiB und 20 Dateien pro Übertragung möglich.

## Selbst hosten

Du brauchst Docker mit Compose.

```sh
git clone https://github.com/Lxx464/celex-drop.git
cd celex-drop
mkdir -p data && chmod 700 data
cp .env.example .env && chmod 600 .env
id
```

Trage in `.env` bei `ADMIN_PASSWORD` ein zufälliges Passwort mit mindestens 16 Zeichen ein und bei `PUID` und `PGID` die Zahlen aus der Ausgabe von `id`. Dann starten:

```sh
docker compose up -d --build
```

Celex Drop läuft jetzt unter <http://127.0.0.1:8787> und ist nur vom Server selbst erreichbar. Zuerst erscheint die Anmeldung für die Verwaltung. Öffentliches Teilen bleibt aus, bis du [HTTPS einrichtest und es einschaltest](docs/operations.md#enable-public-sharing).

## Weitere Dokumentation (Englisch)

- [Betrieb](docs/operations.md): öffentlicher Zugriff, Reverse Proxy, Einstellungen, Updates, Backups
- [Impressum und Datenschutz](docs/legal-pages.md): optionale Seiten für den öffentlichen Betrieb
- [Funktionsweise](docs/how-it-works.md): Übertragungen, Statuslinks, Einmal-Links, Anfragen, Verschlüsselung
- [Sicherheit](SECURITY.md): Bedrohungsmodell und Meldewege
- [Mitmachen](CONTRIBUTING.md): Entwicklung und Tests

Lizenz: [MIT](LICENSE)
