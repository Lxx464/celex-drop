# Operations

## Reach a remote server

The container is published on loopback only. To open it from another computer without public access, use an SSH tunnel and then visit <http://127.0.0.1:8787>:

```sh
ssh -N -L 8787:127.0.0.1:8787 user@nas.example.local
```

## Enable public sharing

Set up DNS and an HTTPS reverse proxy first. Never expose the container port directly to the internet. Then edit `.env`:

```dotenv
APP_ORIGIN=https://drop.example.com
PUBLIC_ORIGIN=https://drop.example.com
PUBLIC_LINKS_ENABLED=1
PUBLIC_INBOX_ENABLED=1
```

Apply it with `docker compose up -d --force-recreate`.

| `PUBLIC_LINKS_ENABLED` | `PUBLIC_INBOX_ENABLED` | Result |
|---|---|---|
| `0` | `0` | Private storage only (default) |
| `1` | `0` | The administrator creates links, visitors cannot |
| `1` | `1` | Anyone who can open the page can share files and create requests |

With both enabled, the home page is the public transfer page and has no link to the administration at `/admin`. Prefer a separate private host for `/admin`, or add access control at the proxy: set `APP_ORIGIN` to the private address and `PUBLIC_ORIGIN` to the public one.

Anonymous uploads carry an abuse risk that the built-in limits reduce but cannot remove. Set `PUBLIC_INBOX_ENABLED=0` to stop them. Existing links and administrator-created requests keep working until you also set `PUBLIC_LINKS_ENABLED=0`.

If you run the service publicly, you can add an [imprint and privacy page](legal-pages.md).

### Handle an abuse report

Open `/admin`, paste the reported link under **Reported link** and choose **Find transfer**. It accepts share, upload, collection and receipt links. You see the size, the creation time and whether the link still works, **Block** stops access and keeps the files until they expire, for example while the police need them. **Block and delete** also deletes the files at once. An original in private storage stays.

The browser sends only the lookup part of the link. If you need to see the content, open the full link yourself. A transfer can be found until seven days after it expires. For the legal side, such as confirming the report and explaining your decision, check the rules that apply to you.

### Reverse proxy checklist

- Forward to `127.0.0.1:8787` and preserve the original `Host` header. If the proxy runs in its own container, use a shared private network, because `127.0.0.1` there is not the host.
- Use valid certificates. The origins must match the browser address exactly, without a trailing slash.
- On a separate public host, allow only `/`, `/share`, `/receive`, `/receipt`, `/imprint`, `/privacy`, `/static/`, `/api/public/` and `/api/inbox` with its subroutes.
- Set request size limits to match `MAX_FILE_BYTES`, plus timeouts, rate limits and connection limits. Stream uploads instead of buffering them.
- Never log request bodies, authorization headers or link tokens.
- Before going public, test that the admin API rejects unauthenticated requests, and test file limits, uploads, downloads and revocation.

## Settings

All settings live in `.env`, and [.env.example](../.env.example) explains each one.

| Setting | Default |
|---|---|
| `DROP_MEMORY_LIMIT` | 128 MiB container memory |
| `MAX_CONCURRENT_UPLOADS` | 2 (1 to 4) |
| `MAX_FILE_BYTES` | 200 MiB per file in private administrator storage |
| `MAX_STORAGE_BYTES` | 2 GiB in total |
| `MAX_INBOX_BYTES` | Public storage: 256 MiB or 25% of the total, whichever is smaller |

Fixed limits:

| Limit | Value |
|---|---|
| Transfer or request collection | 32 MiB including encryption overhead, or a lower configured limit |
| Files per transfer | 20 |
| Text | 64 KiB |
| Public link expiry | 1, 6 or 24 hours |
| Files in public storage | 50 |
| Files stored in total | 2,000 |
| Upload attempts | 30 per minute, all visitors together |
| New transfers and requests | 15 per minute |
| Open at the same time | 10 unfinished transfers, 10 requests, 100 links |

Empty files are rejected.

## Update

On a clean checkout of `main`:

```sh
sh scripts/deploy.sh
```

The script fast-forwards to `origin/main`, rebuilds the container and waits for its health check. It stops if tracked files were changed locally. Without native Git it uses a temporary `alpine/git` container. Review changes before you deploy, and avoid downgrading while transfers are active.

## Change the administrator password

```sh
bash scripts/change-password.sh
```

Run it as the owner of `data`. It asks twice without showing the password, saves it to `data/.admin-password` and restarts the container. The minimum is 16 characters; `--allow-short` lowers it to 8, which weakens the protection.

## Data and backups

- `.env` and `data/` stay untouched during updates. The database schema is extended automatically on startup.
- Run a single instance. Sessions and upload reservations live in the process, so a restart signs administrators out but keeps files and links.
- To back up, stop the container and copy the whole `data/` directory. It contains credentials, so store the copy safely.
- `docker compose down` stops the service without deleting data.

Celex Drop is temporary storage, not a backup.
