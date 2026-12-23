# Celex Drop — v0.7.0 (Lightweight)

Kompakte, lokal betriebene Dateitransfer-App für ein Docker-fähiges NAS oder einen Linux-Server. Keine Cloud-API, keine externe Datenbank und keine npm-Laufzeitabhängigkeiten. Das finale Multistage-Image enthält nur die Node-Runtime (kein npm, Yarn oder Build-Tooling), die App und minimale Alpine-Laufzeitbibliotheken. Der Container hat ein standardmäßiges RAM-Limit von 128 MiB (`DROP_MEMORY_LIMIT`) und startet Node mit 32 MiB begrenztem V8-Old-Space und 1 MiB Semi-Space. Ein leichtgewichtiger BusyBox-Healthcheck ersetzt einen zusätzlichen Node-Prozess. Bei höherer Parallelität oder Speicherproblemen kann das RAM-Limit auf z. B. 192 MiB erhöht werden; nicht als Produktionsbenchmark für das NAS verstehen. Die Anwendung läuft in einem Docker-Container mit Node.js 24 und SQLite; Dateien liegen unter zufälligen IDs im eigenen Datenverzeichnis.

Die englische [README](README.md) ist die primäre Dokumentation.

## Enthalten

- Öffentliche Freigabe: mehrere Dateien, ein Download-Link, Einzeldownload oder ZIP ohne zusätzliches Archiv auf der Festplatte. Links sind 1–24 Stunden gültig.
- QR-Codes für Freigabelinks, Einfügen von Zwischenablage-Inhalten und öffentliche Dateianfragen mit getrenntem Upload- und privatem Empfangslink.
- Privates Dashboard mit Passwort-Anmeldung (eine Admin-Rolle, Sitzungen 12 h).
- Datei-Uploads per Drag-and-drop oder Dateiauswahl, Fortschritt, mehrere Dateien nacheinander, private Downloads und Löschung.
- Dateiaufbewahrung 24 h, 7 oder 30 Tage; abgelaufene Dateien werden im Betrieb automatisch bereinigt (Prüfung jede Minute).
- Befristete Download-Links und externe Upload-Anfragen (1 h bis 7 Tage), unabhängig von der Admin-Anmeldung.
- Bei Upload-Anfragen: maximal zulässige Datei-Anzahl und Gesamtgröße; received files erscheinen im privaten Dashboard und bleiben sieben Tage gespeichert. Link-Verbrauch ist kumulativ, auch wenn man hinterher empfangene Dateien löscht.
- Widerruf von Links; direkte Dateinamen werden nicht als Speicherpfad benutzt.
- Responsive Oberfläche mit automatischem Dark-/Light-Mode.

**Sicherheitsgrenze:** Standardmäßig sind externe Links deaktiviert, der Port ist nur auf NAS-Loopback gebunden. Es wird nichts ins Internet veröffentlicht. Zusätzliche Link-Passwörter, Malware-Scan, resumierbare Uploads, Mehrbenutzerbetrieb, PWA und automatische LAN-Geräteerkennung sind nicht Teil dieses Piloten.

## Admin-Passwort ändern

Im Projektordner `bash scripts/change-password.sh` ausführen. Die Eingabe erfolgt verdeckt, zweimal; der Dienst wird danach neu gestartet. Standardmäßig sind mindestens 16 Zeichen nötig. Mit `bash scripts/change-password.sh --allow-short` lässt sich bewusst eine niedrigere Mindestlänge von acht Zeichen auswählen. Ein starkes, einzigartiges Passwort bleibt empfohlen. Das Passwort liegt nur im privaten Datenordner, nicht in Git.

## 1. Lokaler Pilot auf dem NAS

1. ZIP entpacken und den enthaltenen Ordner `celex-drop` in ein eigenes Anwendungsverzeichnis, z. B. `/opt/celex-drop` übertragen (oder einen passenden eigenen Ordner verwenden). Keine vorhandenen Projekte überschreiben.
2. Per SSH mit dem NAS verbinden und in den Ordner wechseln:

```sh
cd /opt/celex-drop
mkdir -p data
chmod 700 data
cp .env.example .env
chmod 600 .env
id
```

3. `.env` mit einem Editor lokal auf dem NAS bearbeiten. Ein **neues, zufälliges Passwort mit mindestens 16 Zeichen** setzen. `PUID` und `PGID` aus `id` übernehmen. Der Docker-Prozess muss mit dieser UID/GID auf den Ordner `data` zugreifen können. Keine pauschalen Rechte für andere NAS-Benutzer setzen. `APP_ORIGIN=http://127.0.0.1:8787`, `PUBLIC_LINKS_ENABLED=0` lassen. Bei einem anderen freien lokalen Port auch `APP_ORIGIN` und `DROP_PORT` entsprechend ändern.
4. Container bauen und starten:

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=40
```

5. Auf dem Computer in einem neuen Terminal einen SSH-Tunnel öffnen:

```sh
ssh -N -L 8787:127.0.0.1:8787 user@nas.example.local
```

Aktuelle NAS-IP und SSH-Benutzer ggf. überprüfen. SSH-Tunnel offen lassen. Im Browser `http://127.0.0.1:8787` aufrufen und anmelden. Testdatei hochladen, herunterladen, löschen, abmelden. Keine Portweiterleitung im Router und keine DNS- oder Reverse-Proxy-Änderung nötig.

## 2. Externe Links lokal testen (noch nicht öffentlich)

Nur für diesen Pilot-Test `.env` ändern:

```dotenv
PUBLIC_LINKS_ENABLED=1
PUBLIC_ORIGIN=http://127.0.0.1:8787
```

Dann `docker compose up -d --force-recreate` ausführen. Link erstellen, in einem privaten Browserfenster öffnen, Datei senden bzw. herunterladen und anschließend den Link widerrufen. Der private Browser darf das Dashboard nicht ohne Passwort öffnen. Ein Link mit `127.0.0.1` ist **nur über den lokalen Tunnel** erreichbar, nicht auf einem fremden Gerät. Nach dem Test externe Links wieder deaktivieren, falls der echte externe Betrieb noch nicht freigegeben ist.

Die Datei-Endpunkte verwenden ein Einmal-anzeigbares, hochentropisches Bearer-Geheimnis aus dem URL-Fragment; beim Laden der Seite wird es nicht in der angefragten URL an den Server geschickt. Gespeichert wird nur sein Hash. Beim Download wird das Geheimnis im POST-Body gesendet. Teilen ist wie ein privater Schlüssel: jeder Inhaber eines gültigen Links hat die entsprechende Berechtigung bis Ablauf/Widerruf. Weitergeben nur an erwartete Empfänger.

## Öffentliche Dateifreigabe (optional)

Mit `PUBLIC_LINKS_ENABLED=1` und `PUBLIC_INBOX_ENABLED=1` wird die Startseite zum öffentlichen Transferdienst. Besucher wählen bis zu 20 Dateien und erhalten nach dem Abschluss einen gemeinsamen Download-Link (1, 6 oder 24 Stunden). Die Dateien werden lokal entschlüsselt und einzeln oder als lokales ZIP gespeichert. Unfertige Transfers laufen nach einer Stunde ab. Beide Flags sind für anonyme Transfers erforderlich; der frühere unverschlüsselte Eingang wurde abgeschaltet.

**Text Drop** teilt bis zu 64 KiB Klartext (oder weniger bei kleineren konfigurierten Limits) mit Kopier- und Downloadfunktion. **Protected Drop** schützt neue Datei- und Textlinks mit einem optionalen individuellen Passwort (8–128 Zeichen). Das Passwort separat übermitteln; der Schutz ist keine Ende-zu-Ende-Verschlüsselung. **Transfer Receipt** zeigt über einen separaten privaten Statuslink abgeschlossene Downloadantworten und Textabrufe sowie den letzten Zeitpunkt. Daraus lässt sich weder die Identität des Empfängers noch das tatsächliche Speichern der Datei beweisen. Vorhandene Links bleiben gültig, erhalten aber keinen nachträglichen Statuslink.

**One-Time Drop:** Der gesamte Transfer ist nach einer abgeschlossenen Inhaltsantwort nicht mehr abrufbar. Mehrere unverschlüsselte Dateien werden als ein ZIP heruntergeladen. Das Öffnen des Links oder die Passworteingabe verbraucht ihn nicht. Bei einem normalen Verbindungsabbruch wird die Reservierung freigegeben; nach einem Prozessabsturz wird eine unklare Reservierung sicherheitshalber als verbraucht markiert. Empfangene Kopien bleiben beim Empfänger.

**Transfer Control:** Neue private Statuslinks können den Freigabelink widerrufen oder den öffentlichen Transfer löschen. Bereits erhaltene Kopien sowie Backups bleiben unberührt. Neue Admin-Dateifreigaben erstellen verschlüsselte Kopien, die per Statuslink gelöscht werden können; die Originaldatei bleibt erhalten. Alte Admin-Links können nur widerrufen werden. Statuslinks aus 0.5.x bleiben schreibgeschützt.

**Encrypted Drop (verpflichtend):** Alle neuen öffentlichen Datei- und Texttransfers sind verschlüsselt, ohne Abschaltmöglichkeit. Dateien, Dateinamen und Texte werden im Browser mit einem zufälligen AES-256-GCM-Schlüssel verschlüsselt. Der Server erhält nur den verschlüsselten Container, Größen-/Zugriffsmetadaten und den Fingerabdruck des zufälligen Schlüssels. Der Schlüssel liegt ausschließlich im vollständigen Freigabelink und im Browser; ohne ihn ist keine Wiederherstellung möglich. Empfänger entschlüsseln lokal und können die Dateien einzeln oder als ZIP speichern. Limit: 32 MiB einschließlich Verschlüsselungscontainer oder ein kleineres Upload-Limit; HTTPS und Web Crypto erforderlich. Passwortschutz und Einmal-Transfer sind kombinierbar. Der Schutz setzt vertrauenswürdigen ausgelieferten JavaScript-Code und sichere Endgeräte voraus, verbirgt keine Größen- oder Zeitinformationen und ist nicht unabhängig auditiert.

**Request Drop:** Der Browser erzeugt pro Anfrage ein RSA-OAEP-Schlüsselpaar (2048 Bit, SHA-256). Der Upload-Link enthält nur den öffentlichen Schlüssel, mit dem individuelle AES-Schlüssel der Dateien verschlüsselt werden. Nur der private Sammellink enthält den privaten Schlüssel. Dateinamen und Inhalte werden lokal verschlüsselt und entschlüsselt. Der optionale Anfragename bleibt Metadatum. Alte unverschlüsselte Upload-Links nehmen keine neuen Dateien mehr an; vorhandene Downloads bleiben lesbar.

Das Admin-Dashboard unter `/admin` bleibt geschützt und ist nur durch direkten Aufruf erreichbar; die öffentliche Oberfläche enthält keinen Verwaltungslink. Der öffentliche Upload-Speicher ist insgesamt auf 50 Dateien und standardmäßig auf den kleineren Wert aus 256 MiB und 25 % des globalen Speicherlimits begrenzt (`MAX_INBOX_BYTES` konfigurierbar). Jeder neue Transfer und jede neue verschlüsselte Anfrage ist auf 32 MiB einschließlich Verschlüsselungsdaten begrenzt (oder niedrigere konfigurierte Limits). Es gelten 30 Upload-Versuche pro Minute und maximal zehn offene Transfers. Die bestehenden Größen-, Speicher- und Parallelitätslimits greifen auch hier. Ohne Malware-Scanner oder Absenderprüfung bleibt öffentlicher Betrieb ein Missbrauchsrisiko.

Bei getrennten Hosts zusätzlich zu den Link-Routen ausschließlich `/`, `/api/inbox` einschließlich Unterrouten und `/static/` am öffentlichen Host erlauben. Die übrigen Sicherheitsanforderungen stehen im folgenden Abschnitt. Zum Abschalten der anonymen Transfererstellung `PUBLIC_INBOX_ENABLED=0` setzen und Container neu erstellen. Admin-Links bleiben möglich; mit `PUBLIC_LINKS_ENABLED=0` werden externe Links insgesamt deaktiviert.

## 3. Später: kontrollierter öffentlicher Betrieb (nicht Bestandteil der Pilotinstallation)

- Private Admin-Adresse und öffentliche Freigabe-Adresse getrennt halten, zum Beispiel Admin über SSH/VPN oder einen privaten, TLS-geschützten Host, öffentliche Links über `https://drop.example.com`.
- `APP_ORIGIN` ist exakt die private Browseradresse; `PUBLIC_ORIGIN=https://drop.example.com` nur nach Prüfung. Unterschiedliche Hostnamen werden serverseitig getrennt. Bei HTTPS heißen Session-Cookies `__Host-celex_session` und erhalten das Secure-Attribut.
- Für getrennte Hosts darf der öffentliche Proxy bei aktivierten Links **nur** `/share`, `/receive`, `/receipt`, `/static/` und `/api/public/` weiterleiten; für den optionalen öffentlichen Eingang gelten zusätzlich die oben dokumentierten Routen. Andere Routen mit 404 sperren. Der private Reverse Proxy darf alle Admin-Routen weiterleiten, muss aber selbst auf private Benutzer beschränkt bleiben. `Host` exakt an die App weiterreichen (nicht durch ein Backend-Host-Label ersetzen). Direkte Container-Ports nicht öffentlich freigeben. Ein in Docker betriebener Reverse Proxy benötigt hierfür ein überprüftes gemeinsames privates Netzwerk; `127.0.0.1` innerhalb eines Proxy-Containers ist nicht der NAS-Host.
- Passende Upload-Größenlimits, Request-/Verbindungslimits und Timeouts am Proxy setzen. Upload-Request-Buffering sorgfältig begrenzen/deaktivieren, damit vorgeschaltete Dienste keinen unbegrenzten Platz für untrusted Uploads verbrauchen. TLS, DNS, Schutz vor automatisiertem Missbrauch, Isolation und Proxy-Logs vor Freigabe testen. Keine Header mit Bearer-Tokens, POST-Bodies oder Link-Geheimnisse protokollieren.
- Externer Upload ist ein Vertrauens- und Missbrauchsrisiko. Es existiert **kein Malware-Scanner**; alle empfangenen Dateien als potenziell gefährlich behandeln, nicht automatisch ausführen/entpacken und vor dem Öffnen scannen. Öffentliche Freigabe erst nach Review des Proxy-Setups und der Betriebsgrenzen. Kein Zugriff für externe Nutzer auf Dateien außerhalb ihrer spezifischen Berechtigung.
- Abgelaufene Links sind sofort nicht mehr nutzbar. Eine bereits gestartete Übertragung kann trotz nachträglichem Ablauf/Widerruf weiterlaufen; bereits heruntergeladene Kopien lassen sich nicht zurückrufen. In-flight Uploads werden vor Commit erneut auf Gültigkeit geprüft.

## Grenzen & Betrieb

- Standard: 200 MiB pro Datei, 2 GiB insgesamt, maximal 2.000 gespeicherte Dateien und zwei parallele Uploads (konfigurierbar über `MAX_CONCURRENT_UPLOADS`, 1–4). Leere Dateien werden abgelehnt. Links max. 7 Tage; Admin-Dateien max. 30 Tage. Der Dateigrößen- und Speichergrenzen sind in `.env` in Bytes konfigurierbar.
- Externe Empfänger erhalten nur die Dateiliste ihres jeweiligen Transfers. Externe Uploader können einen neuen öffentlichen Transfer erstellen oder in eine freigegebene Anfrage hochladen. Grant-Tokens sind nicht erneut abrufbar: neue Links erzeugen oder bestehende widerrufen.
- Alle neuen öffentlichen Transfers einschließlich Protected Drop sind clientseitig verschlüsselt. Private Admin-Dateien und alte unverschlüsselte Transfers werden nicht nachträglich verschlüsselt. Der Server prüft das verschlüsselte Dateiformat, kann aber nicht beweisen, dass beliebige Drittclients tatsächlich verschlüsseln.
- Der Dateispeicher ist temporär; kein Ersatz für ein Backup. Für Backup von SQLite und Blobs den Container zuerst stoppen und den gesamten `data`-Ordner zusammen sichern. Bei Neustart werden nicht abgeschlossene temporäre UUID-Uploads und verwaiste UUID-Dateien im isolierten Speicher aufgeräumt.
- Genau eine Container-Instanz verwenden; die Upload-Reservierungen und Sitzungen sind pro Prozess gehalten. Neustarts melden den Admin ab. Link- und Dateidaten bleiben bestehen.
- Container stoppen: `docker compose down` (Bind-Mount-Daten bleiben erhalten). Kein `rm -rf data` verwenden, solange Dateien erhalten bleiben sollen.

## Entwicklung & Tests

```sh
# Node.js 24.15+; keine npm install erforderlich.
npm test
# optionaler Browsertest (Playwright und Chromium müssen installiert sein):
CHROMIUM_PATH=/pfad/zu/chromium node test/browser-smoke.mjs
```

Integrationstests starten eigene temporäre Verzeichnisse und lokale Server. Sie verwenden ausschließlich Testpasswörter und Testdateien. Die GitHub-CI führt Integrations- und Browser-Smoke-Tests aus. Docker und Reverse Proxy müssen zusätzlich auf dem Zielserver überprüft werden. Keine Sicherheitszertifizierung und kein produktiver Penetrationstest.

Sicherheitsgrundlagen: [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html), [OWASP CSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [Node.js SQLite API](https://nodejs.org/docs/latest-v24.x/api/sqlite.html).

## Upgrade von v0.1.0

Falls bereits installiert: den bestehenden Container zuerst stoppen (`docker compose down`). Nur die Projektdateien durch Version 0.1.1 ersetzen; `.env` und `data/` unverändert erhalten. Optional `MAX_CONCURRENT_UPLOADS=2` und `DROP_MEMORY_LIMIT=128m` in `.env` ergänzen (entsprechen den neuen Defaults). `docker compose up -d --build` starten und die in Abschnitt 1–2 genannten Checks wiederholen. Die SQLite-Datenstruktur ist unverändert. Kein bestehender Speicherordner wird gelöscht.

## Gemessener Speicherverbrauch (Entwicklungsumgebung)

Linux x86_64, Node 24.24.0, direkte loopback-Uploads ohne Docker bzw. Reverse Proxy. Werte sind Prozess-RSS (keine Messung des finalen Containers und keine NAS-Garantie). Jeweils Testdateien, HTTP-Uploads mit gleicher 32 MiB/s-Ratenbegrenzung pro Datei, abgesehen vom 200-MiB-Test (50 MiB/s).

| Version | Last | Idle RSS vor Uploads | Peak RSS |
|---|---|---:|---:|
| v0.1.0 ohne Heap-Flags | 4 × 64 MiB | 41,4 MiB | 120,0 MiB |
| v0.1.1 mit Heap-Flags | 4 × 64 MiB | 38,7 MiB | 78,7 MiB |
| v0.1.1 (Standardparallelität) | 2 × 64 MiB | 38,6 MiB | 76,3 MiB |
| v0.1.1 (maximale Standarddateigröße) | 2 × 200 MiB | 38,3 MiB | 80,2 MiB |

Alle Uploads lieferten HTTP 201. Bei gleicher Vierfach-Last ist der gemessene Prozess-RAM-Spitzenwert um ca. 34 % reduziert. Nach der Last kann der Prozess weiterhin Teile des Speichers behalten; Idle vor Uploads ist nicht der dauerhaft garantierte Verbrauch. Der endgültige Docker-Image-Footprint konnte ohne Docker nicht gemessen werden. Das Multistage-Runtime-Image orientiert sich an den [offiziellen Node-Docker-Best-Practices](https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md).

Reproduzierbar mit Python 3, Node 24.15+ und curl unter Linux:

```sh
BENCH_WORKERS=4 python3 test/memory-benchmark.py --max-old-space-size=32 --max-semi-space-size=1
BENCH_WORKERS=2 BENCH_MIB=200 BENCH_RATE=50m python3 test/memory-benchmark.py --max-old-space-size=32 --max-semi-space-size=1
```
