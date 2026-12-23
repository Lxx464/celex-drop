# Imprint and privacy pages

If you run Celex Drop publicly, you may need to publish who operates it and how personal data is handled. In Germany that usually means an imprint (Impressum) and a privacy notice. Celex Drop ships without any legal text, because the content depends on you, your server and your country.

## Add your pages

Create one or both files in the data directory:

| File | Address | Footer link |
|---|---|---|
| `data/legal/imprint.html` | `/imprint` | Impressum |
| `data/legal/privacy.html` | `/privacy` | Privacy |

Then restart the container, because the files are read once at startup:

```sh
docker compose restart
```

Every page now shows a footer with the links. A missing file adds no link and its address returns 404. `data/` is ignored by Git, so updates neither publish nor overwrite your details. The container user (`PUID`) must be able to read the files. If it cannot, the container log says so and the page stays off.

If your reverse proxy only allows certain paths, add `/imprint` and `/privacy`.

## Format

Each file is an HTML fragment without `<html>` or `<body>`. Use one `<section>` per language:

```html
<section lang="de">
  <h1>Impressum</h1>
  <p>Example GmbH<br>Example Street 1<br>12345 Example City</p>
</section>
<section lang="en">
  <h1>Imprint</h1>
  <p>…</p>
</section>
```

Headings, paragraphs, lists and links are styled. Scripts, inline styles and external images are blocked by the content security policy. The files are inserted unchanged, so only the operator should be able to write to them.

## Facts for your privacy notice

This is what the application itself does. Your reverse proxy, CDN and hosting provider may process more, IP addresses in access logs for example.

- **IP addresses:** the application neither stores nor logs them. Its rate limits count all visitors together.
- **Cookies:** visitors get none. Signing in as administrator sets one session cookie for up to 12 hours.
- **Files and texts:** encrypted in the browser. The server stores the encrypted data, its size, and the creation and expiry times. File names are encrypted too.
- **Not encrypted end to end:** the optional name of a file request, and files in the administrator's private storage.
- **Transfer passwords:** sent to the server for checking and stored only as a salted scrypt hash.
- **Receipts:** the number and last time of downloads, without any information about the recipient.
- **Deletion:** expired files are deleted within about a minute, also after a one-time download. The related link entry is deleted seven days after it expires.
- **Third parties:** the pages load nothing from other servers.
