# Celex Drop

[![Tests](https://github.com/Lxx464/celex-drop/actions/workflows/test.yml/badge.svg)](https://github.com/Lxx464/celex-drop/actions/workflows/test.yml)

**Lightweight, self-hosted file sharing.** Select files, create a time-limited link, and share it. Recipients can download individual files or the whole transfer as a ZIP without an account.

Built for a small Linux server or NAS with Node.js, SQLite and plain HTML/CSS/JavaScript. No third-party runtime npm dependencies, external database, cloud API or build step for the frontend.

**Current version: 0.7.0 (early release).** Public sharing is opt-in. The application is not independently security-audited.

## Features

- Multi-file transfers with one shareable download link
- QR codes for opening transfer links on another device (generated locally)
- Instant paste: add text, images and files from the clipboard before sharing
- Transfer Receipt: a private status link with completed downloads, last activity and text views
- Text Drop: share up to 64 KiB of plain text, with direct copy/download
- Protected Drop: optional password protection for file and text links
- One-Time Drop: one completed payload retrieval, with atomic admission
- Transfer Control: revoke a link or delete a public transfer using its private receipt
- Mandatory authenticated client-side encryption for file contents, filenames, text and Request Drop uploads
- Request Drop: generate a sender-only upload link and a separate private collection link
- Files available for 1, 6 or 24 hours; automatic expiry and cleanup
- Individual downloads or a streamed ZIP archive (no second disk copy)
- Password-protected administration at `/admin`: manage stored files, revoke links and create private upload requests
- Bounded uploads, concurrent upload reservations, per-transfer and global storage quotas
- Responsive English interface using the Celex design system, automatic light/dark mode and locally hosted fonts
- Single Docker service; built-in SQLite; no persistent worker or external service

## Quick start

Requirements: Docker with Compose, a writable project directory and permission to build/run containers.

```sh
git clone https://github.com/Lxx464/celex-drop.git
cd celex-drop
umask 077
mkdir -p data
chmod 700 data
cp .env.example .env
chmod 600 .env
id
```

Edit `.env`: set a unique, random admin password of at least 16 characters, and set `PUID`/`PGID` to the IDs of the account owning `data`. Keep public sharing disabled for the first run.

```sh
docker compose up -d --build
docker compose ps
```

Open <http://127.0.0.1:8787> on the host. For a remote home server, use an SSH tunnel:

```sh
ssh -N -L 8787:127.0.0.1:8787 user@nas.example.local
```

The service is published on loopback only. Do not expose the container port directly to the internet.

## Enable public file sharing

After setting up a trusted HTTPS reverse proxy and DNS, edit the existing `.env` file:

```dotenv
APP_ORIGIN=https://drop.example.com
PUBLIC_ORIGIN=https://drop.example.com
PUBLIC_LINKS_ENABLED=1
PUBLIC_INBOX_ENABLED=1
```

Then run `docker compose up -d --force-recreate`. The home page becomes the public transfer composer with no management link. Administrators can navigate directly to `/admin`, which retains password authentication. Prefer a separate private admin hostname or additional proxy access controls. If only `PUBLIC_LINKS_ENABLED` is enabled, administrators can create links but visitors cannot create their own transfers. Both flags are required for anonymous sharing. The old plaintext private-delivery inbox is retired; use encrypted Request Drop links instead.

Public users can select up to 20 files, choose an expiry time, and receive a single download link. Files and links from unfinished transfers expire after one hour. Completed transfers cannot be changed by link recipients. The share link and a separate private receipt link are displayed after finalization. Save both before leaving.

### Text Drop, Protected Drop and Transfer Receipt

Choose **Text** to share a note, code or other plain text directly. Text is limited to 64 KiB (or a smaller configured file/storage quota) and is shown as literal text, never rendered as HTML. Recipients can copy it or download it as a text file.

Enable **Password protection** for a file or text transfer, using a unique password of 8–128 characters. Send the password separately from the share link. Recipients must unlock the link before seeing file metadata or content. Passwords are salted and hashed using scrypt; unlock attempts are rate limited. Unlock tokens are scoped to one transfer and are valid for at most one hour, or until transfer expiry or service restart. Reloading the recipient page requires unlocking again.

Save the **Transfer receipt** link privately. It shows the count and last time of completed encrypted envelope responses; legacy plaintext Text Drops may also show text views. It cannot access the files, password or recipient identity. Counts reflect server responses, not unique people or proof that a file was saved. Existing shares created before version 0.5.0 remain usable but have no receipt. New administrator-created file links also support password protection and receipts. Request Drop remains separate.

### One-Time Drop and Transfer Control

Enable **One-Time Drop** for files or text. Opening the link or unlocking a password does not consume it. The recipient explicitly retrieves and decrypts the entire encrypted envelope. Legacy multi-file plaintext links still require a single ZIP for one-time downloads. One completed payload response consumes the link. Concurrent retrievals cannot both claim it. If the connection closes before the response completes, the claim is released; if the server crashes with an outstanding claim, recovery conservatively consumes it because completion is uncertain. This is a server-side single-use link, not DRM or proof that the recipient saved the contents. A recipient can retain or copy any received content.

New receipts are private **Transfer Control** capabilities: revoke a link to block future retrievals, or delete the stored files of that public transfer. Revocation does not remove existing copies or interrupt already-started downloads. Deletion unlinks the transfer's stored files, not unrelated uploads or backups. New administrator-created share links refer to separate encrypted copies: their receipts can delete the copy, never the original administrator file. Legacy admin receipts can only revoke. Receipts from 0.5.x remain read-only, because they were originally issued only as status capabilities. One-time retrieval disables the link but retains server data until expiry or explicit deletion.

### Encrypted Drop

**Encryption is mandatory for every new file and text transfer.** There is no plaintext fallback or opt-out. The sender's browser creates a fresh random 256-bit AES-GCM key and random 96-bit nonce using Web Crypto. It encrypts the filenames, manifest and content into one authenticated envelope, then uploads only that ciphertext with a generic filename. Multiple files can be decrypted together and saved individually or as a locally generated ZIP. The server sees the ciphertext size, access token, expiry, access activity, and a SHA-256 fingerprint of the random key; it doesn't receive the actual decryption key or original filenames or content. The key is included in the URL fragment alongside the independent share capability and is never sent with API requests. A missing or incorrect key is rejected in the recipient browser before retrieving the envelope.

The full encrypted share link is sensitive: anyone with it (and any optional transfer password) can decrypt the transfer. Losing it means losing the encryption key; there is no recovery. Keep the receipt separate. Previously uploaded files are not retroactively encrypted; existing download links remain usable. Private administrator storage is separate and is not end-to-end encrypted. Creating a share from an administrator file creates a separate encrypted copy, not a plaintext public link. Older plaintext upload/request links cannot receive new files. Recreate them as encrypted requests. The server requires the encrypted envelope format but cannot prove an arbitrary third-party client actually encrypted its payload. Encryption can be combined with password protection and One-Time Drop. For single-use encrypted transfers the ciphertext response consumes the link; save the decrypted files or text before closing the page. A failed local decryption or save after the server completes the response cannot restore a single-use link. Its receipt counts ciphertext downloads, not local file saves or text copies.

Encrypted transfers are limited to **32 MiB including the envelope**, or a lower configured upload/storage limit. Text still has a 64 KiB limit. This keeps browser-side whole-envelope authenticated encryption bounded. All new public transfers and request collections have this limit; private administrator storage retains its configured file limit. HTTPS and a supported Web Crypto browser are required (loopback is supported for local development). There is no third-party key service, client analytics, or runtime dependency.

**Threat model:** This protects encrypted content stored on the NAS or its backups against access to the stored data alone. It does not protect against a compromised browser, malicious/modified JavaScript served by the host, someone with the complete link, or an endpoint that has already decrypted the data. Encryption does not hide traffic size/timing or remove the need for HTTPS, safe file handling and abuse protection. No independent security audit has been performed.

### Request Drop and QR codes

Choose **Request files** to generate two independent links without an account. Send the upload link (or its QR code) to the sender and keep the collection link private. The browser generates an RSA-OAEP 2048-bit/SHA-256 key pair per request. The upload link contains the public key in its fragment; the sender encrypts each file (including its name) using a fresh AES-256-GCM key wrapped using the public key. The private key stays in the collection link fragment. The server receives only encrypted envelopes and a public-key fingerprint. Neither the upload capability nor its public key can decrypt the collection. The recipient explicitly decrypts files locally, then downloads them individually or as a local ZIP. A request collection is limited to 32 MiB including encryption overhead, and the optional request title is visible metadata. The collection link also allows closing the upload request. Both links expire together after 1, 6 or 24 hours. Save the collection link immediately: it cannot be recovered from the upload link, and anyone possessing it can access and decrypt the received files. Lost private keys cannot be recovered.

Use **Paste** or Ctrl/Cmd+V to add clipboard content to a transfer. Plain text becomes a text file. Clipboard access depends on browser permissions and HTTPS; the keyboard paste shortcut is an alternative. Nothing is uploaded until the user creates the transfer. QR codes are generated in the browser, without contacting any third-party service.

### Reverse proxy checklist

- Forward to the configured loopback port (default `127.0.0.1:8787`). Preserve the original Host header. Use a private shared network if the proxy runs in a separate container.
- Use valid HTTPS certificates. Origins must exactly match the browser origins, with no trailing slash.
- On a separate public host, allow only `/`, `/share`, `/receive`, `/receipt`, `/static/`, `/api/public/` and `/api/inbox` (including its subroutes) as applicable. Keep the administration host restricted.
- Configure request size limits according to `MAX_FILE_BYTES`, request/read timeouts, rate/connection limits and bandwidth controls. Stream upload requests instead of buffering untrusted files on the proxy. The smallest proxy or app size limit applies.
- Never log request bodies, authorization headers or share tokens. Test unauthenticated admin API rejection, file limits, uploads, downloads and revocation before exposing the service.

### Limits

| Setting | Default |
|---|---:|
| Container memory limit | 128 MiB |
| Parallel uploads | 2 (configurable to 1–4) |
| Maximum private administrator file size | 200 MiB |
| Total stored data | 2 GiB |
| Maximum stored files | 2,000 |
| Dedicated public upload storage | min(256 MiB, 25% of total) |
| Public files across all transfers and inbox | 50 |
| Public transfer file count | 20 |
| Public transfer size | min(public storage quota, 2 GiB) |
| Public transfer expiry | 1–24 hours |
| New encrypted transfer / request collection size | min(32 MiB, configured file and transfer limits), including envelopes |

Byte limits and the public quota are configurable in `.env`. Public upload attempts are limited to 30/minute globally; new transfers to 15/minute, with at most 10 unfinished transfers, 10 active public requests and 100 active links. These bounds are not a substitute for reverse proxy abuse protection. Empty files are not supported. Admin-created upload requests have separate per-link limits.

## Security and privacy

Unprotected links are bearer capabilities, subject to expiry, revocation and any single-use policy. Protected links additionally require a password. Encrypted links also need their client-side key to decrypt the payload. Share, upload and receipt capabilities are separated; protected and policy-controlled link hashes are domain-separated so older releases cannot resolve them. Avoid downgrading with active transfers and back up the data directory before updating. Tokens are hashed at rest and carried in a URL fragment; only the relevant transfer's files are accessible. Revoking a link cannot recall downloaded copies or interrupt a download already in flight.

Uploaded files are stored outside the static web root under random identifiers and served as attachments. The server checks authorization, origin, quotas and file size. Use a dedicated data directory; do not mount other NAS folders into the service.

**There is no integrated malware scanner or sender verification.** Treat unknown files as untrusted and scan them before opening. All new public transfers, including Protected Drop and request uploads, use mandatory client-side encryption, subject to the threat model above. Legacy plaintext transfers and private administrator uploads are not retroactively encrypted. Do not expose an anonymous upload service unless you accept the associated abuse risk; the limits reduce storage use but cannot prevent all abuse or denial of service. Disable anonymous transfer and request creation with `PUBLIC_INBOX_ENABLED=0` and recreate the container. Administrator-created encrypted requests and existing download links can still work while external links are enabled; disable `PUBLIC_LINKS_ENABLED` to turn those off. See [SECURITY.md](SECURITY.md) for reporting.

## Deploy updates and maintain data

For an existing, clean checkout of `main`:

```sh
sh scripts/deploy.sh
```

The script fast-forwards to `origin/main`, rejects tracked changes or a target that tracks `.env`/`data`, rebuilds the Compose service and waits for its health check. If native Git is unavailable, it can use an ephemeral `alpine/git` container. Review updates before deploying; no scheduler or webhook is installed.

To change the administrator password without an editor, run:

```sh
bash scripts/change-password.sh
```

The helper prompts twice without echoing the password, stores it in the private `data/.admin-password` file (mode 600), sets the local environment to read it, and recreates the container. Run it as the account owning the data directory (matching PUID). The default minimum is 16 characters. If deliberately opting into a weaker minimum of eight characters, run `bash scripts/change-password.sh --allow-short`. Protected administration should always use a strong unique password; arbitrary single-line characters are accepted. Do not copy the password into Git, logs or support screenshots. Treat backups of the data directory as containing credentials.

- Keep local `.env` and `data/` unchanged during normal updates. The SQLite schema is updated additively on startup.
- Run one application instance; sessions and pending upload reservations are process-local. Restarting signs administrators out but retains stored data and links.
- Stop the container and back up the entire `data/` directory together if a temporary-data backup is needed. This is not a permanent file storage or backup service.
- `docker compose down` stops the service without deleting bind-mounted data.

## Development

Node.js 24.15+ (24.x). No npm install is needed for runtime or the integration suite.

```sh
npm test
```

For browser smoke tests:

```sh
npm install --no-save --package-lock=false playwright@1.58.2
npx playwright install chromium
node test/browser-smoke.mjs
```

CI runs both suites on pull requests targeting main and pushes to main; superseded runs are cancelled. Tests cover authentication, origin checks, access isolation, transfer completion and expiry, ZIP structure, protected metadata/download access, receipt isolation, text limits, file and storage quotas, revocation and concurrent upload reservations. The browser test exercises desktop/mobile uploads and download flows. Always verify Docker and proxy behavior on the deployment host.

A v0.1.1 development benchmark with two simultaneous 200 MiB uploads reached approximately 80 MiB of process RSS; this is historical, not a v0.3.0 production measurement. Reproduce using `test/memory-benchmark.py`.

[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [German setup guide](README.de.md)

## License

MIT. See [LICENSE](LICENSE). Inter and Martian Mono are bundled under their included SIL Open Font Licenses in `public/fonts/`. The local QR module is [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator/tree/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8) (MIT; license in `public/vendor/qrcode-LICENSE.txt`). The Celex mark identifies the Celex project.
