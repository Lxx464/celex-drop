# Celex Drop — v0.2.0 (Lightweight-Pilot)

Kompakte, lokal betriebene Dateitransfer-App für ein Docker-fähiges NAS oder einen Linux-Server. Keine Cloud-API, keine externe Datenbank und keine npm-Laufzeitabhängigkeiten. Das finale Multistage-Image enthält nur die Node-Runtime (kein npm, Yarn oder Build-Tooling), die App und minimale Alpine-Laufzeitbibliotheken. Der Container hat ein standardmäßiges RAM-Limit von 128 MiB (`DROP_MEMORY_LIMIT`) und startet Node mit 32 MiB begrenztem V8-Old-Space und 1 MiB Semi-Space. Ein leichtgewichtiger BusyBox-Healthcheck ersetzt einen zusätzlichen Node-Prozess. Bei höherer Parallelität oder Speicherproblemen kann das RAM-Limit auf z. B. 192 MiB erhöht werden; nicht als Produktionsbenchmark für das NAS verstehen. Die Anwendung läuft in einem Docker-Container mit Node.js 24 und SQLite; Dateien liegen unter zufälligen IDs im eigenen Datenverzeichnis.

## Enthalten

- Privates Dashboard mit Passwort-Anmeldung (eine Admin-Rolle, Sitzungen 12 h).
- Datei-Uploads per Drag-and-drop oder Dateiauswahl, Fortschritt, mehrere Dateien nacheinander, private Downloads und Löschung.
- Dateiaufbewahrung 24 h, 7 oder 30 Tage; abgelaufene Dateien werden im Betrieb automatisch bereinigt (Prüfung jede Minute).
- Befristete Download-Links und externe Upload-Anfragen (1 h bis 7 Tage), unabhängig von der Admin-Anmeldung.
- Bei Upload-Anfragen: maximal zulässige Datei-Anzahl und Gesamtgröße; received files erscheinen im privaten Dashboard und bleiben sieben Tage gespeichert. Link-Verbrauch ist kumulativ, auch wenn man hinterher empfangene Dateien löscht.
- Widerruf von Links; direkte Dateinamen werden nicht als Speicherpfad benutzt.
- Responsive Oberfläche mit automatischem Dark-/Light-Mode.

**Sicherheitsgrenze:** Standardmäßig sind externe Links deaktiviert, der Port ist nur auf NAS-Loopback gebunden. Es wird nichts ins Internet veröffentlicht. QR-Code, zusätzliche Link-Passwörter, Malware-Scan, resumierbare Uploads, Mehrbenutzerbetrieb, PWA und automatische LAN-Geräteerkennung sind nicht Teil dieses Piloten.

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

## Optionaler öffentlicher Eingang (ab v0.2.0)

`PUBLIC_INBOX_ENABLED=1` macht `/` am `PUBLIC_ORIGIN` (oder `APP_ORIGIN` bei leerem `PUBLIC_ORIGIN`) zur anonymen Upload-Seite. `/admin` am `APP_ORIGIN` sowie Dateiabruf, Dateiverwaltung und Freigabe-APIs bleiben passwortgeschützt. Unbekannte Absender können nur Dateien senden, nicht lesen oder löschen. Standardmäßig ist der Eingang deaktiviert. Er speichert maximal 50 Dateien, maximal 256 MiB bzw. 25 % des globalen Speicherlimits (der kleinere Wert; `MAX_INBOX_BYTES` optional), höchstens 24 Stunden, und lässt maximal 30 Upload-Versuche pro Minute insgesamt zu. Die vorhandenen Dateigrößen-, Speicher- und Parallelitätslimits gelten zusätzlich. Es gibt keine Absenderprüfung und keinen Malware-Scanner. Das verhindert nicht jede Form von Missbrauch; empfangene Dateien vor dem Öffnen scannen. Zum Abschalten die Option auf `0` setzen und den Container neu erstellen.

Bei getrennten Hosts zusätzlich zu den benötigten Link-Routen ausschließlich `/`, `/api/inbox`, `/api/inbox/upload` und `/static/` für den Eingang am öffentlichen Host erlauben. Bei einem gemeinsamen HTTPS-Host schützt das App-Passwort die Admin-APIs; zusätzlichen Zugriffsschutz am Proxy erwägen. Vor Freigabe HTTPS, erlaubte Upload-Routen, Größenlimits und anonyme Ablehnung der Verwaltungs-APIs prüfen.

## 3. Später: kontrollierter öffentlicher Betrieb (nicht Bestandteil der Pilotinstallation)

- Private Admin-Adresse und öffentliche Freigabe-Adresse getrennt halten, zum Beispiel Admin über SSH/VPN oder einen privaten, TLS-geschützten Host, öffentliche Links über `https://drop.example.com`.
- `APP_ORIGIN` ist exakt die private Browseradresse; `PUBLIC_ORIGIN=https://drop.example.com` nur nach Prüfung. Unterschiedliche Hostnamen werden serverseitig getrennt. Bei HTTPS heißen Session-Cookies `__Host-celex_session` und erhalten das Secure-Attribut.
- Für getrennte Hosts darf der öffentliche Proxy bei aktivierten Links **nur** `/share`, `/receive`, `/static/` und `/api/public/` weiterleiten; für den optionalen öffentlichen Eingang gelten zusätzlich die oben dokumentierten Routen. Andere Routen mit 404 sperren. Der private Reverse Proxy darf alle Admin-Routen weiterleiten, muss aber selbst auf private Benutzer beschränkt bleiben. `Host` exakt an die App weiterreichen (nicht durch ein Backend-Host-Label ersetzen). Direkte Container-Ports nicht öffentlich freigeben. Ein in Docker betriebener Reverse Proxy benötigt hierfür ein überprüftes gemeinsames privates Netzwerk; `127.0.0.1` innerhalb eines Proxy-Containers ist nicht der NAS-Host.
- Passende Upload-Größenlimits, Request-/Verbindungslimits und Timeouts am Proxy setzen. Upload-Request-Buffering sorgfältig begrenzen/deaktivieren, damit vorgeschaltete Dienste keinen unbegrenzten Platz für untrusted Uploads verbrauchen. TLS, DNS, Schutz vor automatisiertem Missbrauch, Isolation und Proxy-Logs vor Freigabe testen. Keine Header mit Bearer-Tokens, POST-Bodies oder Link-Geheimnisse protokollieren.
- Externer Upload ist ein Vertrauens- und Missbrauchsrisiko. Es existiert **kein Malware-Scanner**; alle empfangenen Dateien als potenziell gefährlich behandeln, nicht automatisch ausführen/entpacken und vor dem Öffnen scannen. Öffentliche Freigabe erst nach Review des Proxy-Setups und der Betriebsgrenzen. Kein Zugriff für externe Nutzer auf Dateien außerhalb ihrer spezifischen Berechtigung.
- Abgelaufene Links sind sofort nicht mehr nutzbar. Eine bereits gestartete Übertragung kann trotz nachträglichem Ablauf/Widerruf weiterlaufen; bereits heruntergeladene Kopien lassen sich nicht zurückrufen. In-flight Uploads werden vor Commit erneut auf Gültigkeit geprüft.

## Grenzen & Betrieb

- Standard: 200 MiB pro Datei, 2 GiB insgesamt, maximal 2.000 gespeicherte Dateien und zwei parallele Uploads (konfigurierbar über `MAX_CONCURRENT_UPLOADS`, 1–4). Leere Dateien werden abgelehnt. Links max. 7 Tage; Admin-Dateien max. 30 Tage. Der Dateigrößen- und Speichergrenzen sind in `.env` in Bytes konfigurierbar.
- Externe Empfänger erhalten keine Verzeichnisliste, externe Uploader können nur in eine freigegebene Anfrage hochladen. Grant-Tokens sind nicht erneut abrufbar: neue Links erzeugen oder bestehende widerrufen.
- Keine Ende-zu-Ende-Verschlüsselung und keine anwendungseigene Verschlüsselung gespeicherter Dateien. HTTPS schützt den Transport beim späteren externen Betrieb; NAS-Betreiber und der Dienst können gespeicherte Dateien lesen. Für sensible Dateien zusätzliche Verschlüsselung vor Upload nutzen.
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

Integrationstests starten eigene temporäre Verzeichnisse und lokale Server. Sie verwenden ausschließlich Testpasswörter und Testdateien. In der Entwicklungsumgebung fehlte der Chromium-Binary; der Browser-Smoke-Test ist vorbereitet, aber wurde dort nicht erfolgreich ausgeführt. Docker war ebenfalls nicht installiert: das Container-Image und der Compose-Start müssen auf dem NAS verifiziert werden. Keine Sicherheitszertifizierung und kein produktiver Penetrationstest.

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
