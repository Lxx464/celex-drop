# Security

Celex Drop is an early release and has not been independently audited. Only the latest version is supported.

## Report a vulnerability

Use GitHub's private vulnerability reporting if it is enabled for this repository. Otherwise open an issue that asks for a private contact, without details. Never post credentials, link tokens, personal files or exploit details in public. There is no guaranteed response time.

## What the encryption protects

It protects transfers against someone who gets only the stored data, for example from the server's disk or a backup.

It does not protect against:

- someone who has the complete link
- a compromised or malicious server that delivers changed JavaScript
- a compromised device or browser
- traffic analysis: the server sees sizes, times, expiry and request names

Files in the private administrator storage, and transfers created before encryption became mandatory, are not end-to-end encrypted.

## How access is protected

- Share, upload, collection and receipt links are separate. The server stores only hashes of their tokens.
- Transfer passwords are salted and hashed with scrypt. Unlock attempts are rate limited.
- Policy-controlled links use separate lookup domains, so older versions cannot open them.
- One-time links are claimed before the download starts, so two downloads cannot both succeed.
- Files are stored under random names outside the web root and are served as attachments.

## Your part as operator

- Treat every received file as untrusted and scan it before opening. There is no malware scanner and no sender verification.
- Use HTTPS, and set rate and connection limits at the proxy.
- Do not log link tokens or authorization headers.
- Give the service its own data directory. Never mount other NAS folders.
- Treat backups of `data/` as containing credentials.
- Anonymous sharing is off by default. If you enable it, you are responsible for abuse monitoring and takedowns.

The [operations guide](docs/operations.md) covers the setup. The [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) has further advice.
