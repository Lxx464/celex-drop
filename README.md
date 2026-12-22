# Celex Drop

A small, self-hosted file transfer service for computers, phones and NAS devices. Upload files, download them from your other devices, create expiring download links, or receive files through limited upload requests.

**Early pilot — v0.2.1.** There are no third-party runtime npm dependencies. Public links and the anonymous inbox are explicitly disabled by default. The dashboard currently uses German interface text and automatically follows the browser's light/dark appearance preference.

[German setup and security guide](README.de.md)

## Features

- Optional anonymous upload-only inbox with a private, password-protected admin dashboard at `/admin`
- Streaming uploads, progress feedback and downloads
- Expiring, revocable download links and external upload requests
- Per-request file-count/byte quotas, per-file and total storage limits
- Automatic expiry and cleanup of temporary files
- Responsive Celex Brand System 1.0 interface (Ink, Paper, Lime and the original nine-dot mark), with local Inter and Martian Mono WOFF2 fonts
- A single small Docker service with built-in SQLite; no separate database

## Quick start (private pilot)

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

Edit `.env`: set a unique, random admin password of at least 16 characters, and set `PUID`/`PGID` to the IDs of the account owning `data`. Keep `PUBLIC_LINKS_ENABLED=0` for the first run. Then:

```sh
docker compose up -d --build
docker compose ps
```

Open <http://127.0.0.1:8787> on the host. For a remote home server, use an SSH tunnel from your computer:

```sh
ssh -N -L 8787:127.0.0.1:8787 user@nas.example.local
```

The default host port is loopback-only. Do not expose it directly to the internet.

## Deploy updates from GitHub

For an existing, clean checkout of `main`, run `sh scripts/deploy.sh`. It fetches and fast-forwards to `origin/main`, refuses changed tracked files or a target that tracks `.env`/`data`, then rebuilds and waits for the Compose health check. If native Git is unavailable, the script can use an ephemeral `alpine/git` container (it mounts the project directory; only use a trusted image). No webhook, automatic updates, or extra persistent service is needed. Runtime configuration and file storage remain local; the script never pushes or adds files. Review changes and keep a backup before updating.

## Anonymous inbox (optional)

Set `PUBLIC_INBOX_ENABLED=1` in `.env` to make `/` on `PUBLIC_ORIGIN` (or `APP_ORIGIN` if unset) an upload-only page without a password. `/admin` on `APP_ORIGIN` remains password-protected, as do listing, downloading, deleting and link management. The inbox accepts at most 50 stored files, with a separate capacity of 256 MiB or 25% of total storage (whichever is smaller, configurable via `MAX_INBOX_BYTES`), the existing per-file and global limits, a 30-attempt/minute global inbox rate limit, and 24-hour retention. There is no malware scanning or sender verification. Treat incoming files as untrusted. Do not expose this endpoint unless you accept unsolicited uploads; the quotas limit storage use but cannot prevent all abuse or denial of service. Disable with `PUBLIC_INBOX_ENABLED=0` and recreate the container.

For a separate public host, allow `/`, `/api/inbox`, `/api/inbox/upload` and `/static/` on the public proxy only if the inbox is enabled; retain the private admin host, and separately allow token-based routes if needed. On a shared HTTPS host, the application enforces password authentication for admin APIs; consider additional proxy access controls. Verify origin, health, unauthenticated API rejection, file limits and proxy upload routing before use.

## Public links

After verifying proxy routing and TLS, configure `APP_ORIGIN` as your private admin origin and `PUBLIC_ORIGIN` as your public HTTPS origin, then enable `PUBLIC_LINKS_ENABLED=1`. Keep the admin surface private or independently protected; a public reverse proxy on a separate host should forward only `/share`, `/receive`, `/static/` and `/api/public/` for the public share origin, plus the inbox routes above if explicitly enabled. See the [security and deployment guide](README.de.md#3-sp%C3%A4ter-kontrollierter-%C3%B6ffentlicher-betrieb-nicht-bestandteil-der-pilotinstallation) for the required precautions. Do not enable public upload links until you have tested your access controls, upload limits, proxy timeouts and deployment behavior.

Links are bearer capabilities: anyone possessing a valid link can exercise the associated permission until expiry or revocation. Tokens are stored hashed and carried in a URL fragment, not a query string. Revocation does not cancel a download already in flight or remove previously downloaded copies. Received files are untrusted; **there is no integrated malware scanner**. Scan before opening, and do not execute or unpack unknown files automatically. This pilot does not provide end-to-end encryption, at-rest encryption, multiple admin accounts, resumable uploads or a security audit. It is not a backup solution.

## Resource defaults

| Setting | Default |
|---|---:|
| Container memory limit | 128 MiB |
| Parallel uploads | 2 |
| Maximum file size | 200 MiB |
| Storage quota | 2 GiB |
| Maximum stored files | 2,000 |

A development load test with two simultaneous 200 MiB uploads reached approximately 80 MiB of process RSS; results vary by host and are not directly comparable to Docker memory statistics. See [benchmarks and operating notes](README.de.md).

## Development

Node.js 24.15+ (24.x). No `npm install` is needed for runtime or the integration tests.

```sh
npm test
```

The integration suite covers authentication, origin/CSRF checks, file limits, permissions, revocation and concurrent upload reservations. The optional browser smoke test requires Playwright and Chromium. Docker runtime and public network configuration must also be verified on the target host.

## License

The bundled Inter and Martian Mono fonts use their included SIL Open Font Licenses (`public/fonts/OFL-*.txt`). The Celex mark identifies the Celex project.


MIT. See [LICENSE](LICENSE).
