# Celex Drop

[![Tests](https://github.com/Lxx464/celex-drop/actions/workflows/test.yml/badge.svg)](https://github.com/Lxx464/celex-drop/actions/workflows/test.yml)

![Three screens of Celex Drop: choose files, share the link, download the files](docs/images/hero.png)

Celex Drop is a small file sharing service. You pick files, get one link and send it. The link stops working after 1, 6 or 24 hours, and the files are deleted.

**[Open Celex Drop](https://drop.celexstrategy.com)** and use it right away, or [host it yourself](#host-it-yourself).

On your own server or NAS it runs as a single Docker container with Node.js and SQLite. There are no npm runtime dependencies, no external database and no cloud service. The interface is in English.

> [!NOTE]
> Early release. The code has not been independently security-audited, and there is no malware scanner. See the [changelog](CHANGELOG.md) for the current version.

## What it does

<table>
<tr>
<th width="33%">Share text</th>
<th width="33%">Request files</th>
<th width="33%">Stay in control</th>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/text-dark.png"><img alt="Text field with expiry, password and one-time options" src="docs/images/text-light.png"></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/request-dark.png"><img alt="Upload link for senders and a separate private collection link" src="docs/images/request-light.png"></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/receipt-dark.png"><img alt="Transfer receipt with a download counter and controls to revoke or delete" src="docs/images/receipt-light.png"></picture></td>
</tr>
<tr>
<td valign="top">Send a note or a snippet up to 64 KiB. The recipient copies it or saves it as a file.</td>
<td valign="top">Send someone an upload link. Only your private link can open what they upload.</td>
<td valign="top">A private receipt counts downloads and lets you revoke the link or delete the transfer.</td>
</tr>
</table>

You can also protect a link with a password, let it work only once, show it as a QR code, or paste files and images from the clipboard. Recipients save files one by one or as a ZIP.

## Encryption

![The sender's browser encrypts, the server stores only encrypted data, and the key travels inside the link](docs/images/encryption.svg)

Every new transfer is encrypted in the browser with AES-256-GCM, including file names. This cannot be turned off. The key is part of the link, so anyone with the full link can open the transfer, and a lost link cannot be recovered.

Encryption happens in browser memory, so a transfer is limited to 32 MiB and 20 files. [How it works](docs/how-it-works.md) covers the details, and [SECURITY.md](SECURITY.md) explains what this does and does not protect against.

## Host it yourself

You need Docker with Compose.

```sh
git clone https://github.com/Lxx464/celex-drop.git
cd celex-drop
mkdir -p data && chmod 700 data
cp .env.example .env && chmod 600 .env
id
```

Open `.env`, set `ADMIN_PASSWORD` to a random password of at least 16 characters, and set `PUID` and `PGID` to the numbers printed by `id`. Then start the service:

```sh
docker compose up -d --build
```

Celex Drop now runs at <http://127.0.0.1:8787>, reachable only from the server itself. You see the admin sign-in first. Public sharing is off until you [set up HTTPS and enable it](docs/operations.md#enable-public-sharing).

## Documentation

- [Operations](docs/operations.md): public access, reverse proxy, settings, updates, backups
- [Imprint and privacy pages](docs/legal-pages.md): optional legal pages for public use
- [How it works](docs/how-it-works.md): transfers, receipts, one-time links, requests, encryption
- [Security](SECURITY.md): threat model and reporting
- [Contributing](CONTRIBUTING.md): development and tests

## License

[MIT](LICENSE). Bundled parts keep their own licenses: Inter and Martian Mono ([SIL OFL](public/fonts/)) and [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator/tree/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8) ([MIT](public/vendor/qrcode-LICENSE.txt)). The Celex mark identifies the Celex project.
