# How it works

## Transfers

A transfer holds up to 20 files or one text. After you create it, you get two links that are shown only once:

- The **share link** opens the transfer. Send this one.
- The **receipt link** shows its status and controls it. Keep this one.

A finished transfer cannot be changed by recipients. Unfinished transfers expire after one hour. Text is always shown as plain text, never rendered as HTML.

## Passwords

A transfer password has 8 to 128 characters. Send it separately from the link. Recipients see no details about the transfer until they unlock it. Unlock attempts are rate limited, and an unlock lasts up to one hour or until the page is reloaded. The password controls access to the link; the encryption works independently of it.

## One-Time Drop

The link stops working after one completed download. Opening the page or entering the password does not use it up.

If the connection breaks before the download completes, the link stays valid. If the server crashes during a download, the link counts as used, because the outcome is unknown. A failed save on the recipient's side after a completed download cannot restore it.

The server keeps the encrypted data until expiry or deletion. Recipients can still copy what they received.

## Receipts

A receipt shows how many downloads completed and when the last one happened. These are server responses, not people, and no proof that a file was saved.

It can also revoke the link or delete the stored transfer. Neither removes copies already received, and a download in progress may still finish. A receipt gives no access to the files or the password.

## Requests

A request creates two links that expire together:

- The **upload link** goes to the sender. It can add files but not read them.
- The **collection link** is for you. It contains the private key, opens the received files and can close the request.

Save the collection link right away. It cannot be recovered from the upload link. The optional request name is not encrypted.

## Encryption

**Files and text.** The browser creates a random 256-bit AES-GCM key and a 96-bit nonce, then packs file names and contents into one encrypted envelope. The server receives the envelope under a generic name and a SHA-256 fingerprint of the key. The key itself sits in the part of the link after `#`, which browsers do not send to servers.

**Requests.** The browser creates an RSA-OAEP key pair (2048 bit, SHA-256) per request. The upload link carries the public key, the collection link the private key. Each uploaded file gets its own AES-256-GCM key, wrapped with the public key.

HTTPS and a browser with Web Crypto are required. The server checks the envelope format but cannot prove that a third-party client really encrypted its content.

## Administration

The password-protected area at `/admin` stores files privately for 24 hours, 7 days or 30 days. These files are **not** end-to-end encrypted. Sharing one creates a separate encrypted copy, so its receipt can delete the copy but never the original.

Administrator links can last up to 7 days.

## Transfers from older versions

- Before 0.7.0, encryption was optional. Older plaintext downloads stay readable until they expire, but old upload links accept no new files.
- Receipts from 0.5.x can only show the status. Older administrator receipts can revoke but not delete.
