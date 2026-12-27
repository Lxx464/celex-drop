# Changelog

## Unreleased

- Follow the reader's device settings, per Apple's Human Interface Guidelines and Celex Design 1.3.0: text grows with the size set in the browser, increased contrast strengthens text and lines, and fields no longer make iPhones zoom in.
- Follow Celex Design 1.4.0: large surfaces get the smoother corner Apple uses in browsers that can draw it (Chrome and Edge for now), and every button reacts while it is pressed.
- Match the corners of the Files, Text and Request switch to its buttons, so the selected one no longer sticks out of the frame.
- Show one prominent button at a time: "Choose files" steps back once files are selected, and the selected mode is no longer lime.
- Add "Reported link" to the administration: paste a link from an abuse report to find its transfer, block it and, if needed, delete its files.
- Add optional imprint and privacy pages, linked in the footer of every page. The operator keeps their content in `data/legal/`, see [docs/legal-pages.md](docs/legal-pages.md). Without these files nothing changes.

## 0.7.0

- Require browser-side encryption for every new public file and text transfer, including password-protected and one-time transfers. Remove the opt-out.
- Encrypt Request Drop uploads with per-request RSA-OAEP/SHA-256 keys and per-file AES-256-GCM envelopes. Only the private collection link can decrypt received files.
- Administrator-created links now create encrypted copies or encrypted requests. Private storage remains separate.
- Retire raw public inbox uploads and legacy plaintext link creation. Existing download links remain readable; old request links cannot accept new uploads.
- Apply the 32 MiB browser encryption limit to all new transfers and request collections, including envelope overhead. No new runtime dependencies.

## 0.6.0

- Add One-Time Drop with durable exclusive retrieval claims, explicit text retrieval and whole-transfer ZIP download.
- Extend new private receipts with revocation and scoped public transfer deletion while retaining read-only legacy receipts.
- Add Encrypted Drop with browser-only AES-256-GCM keys, encrypted names and manifest, direct local file/text retrieval, and local ZIP export.
- Limit encrypted envelopes to 32 MiB or lower configured quotas; keep ordinary upload limits unchanged.
- Add encryption, policy, control and responsive browser regression tests.

## 0.5.0

- Inset the native-select replacement chevrons and reserve consistent space for labels.
- Add private Transfer Receipts showing completed download responses and text views.
- Add Text Drop for plain-text sharing and copying without downloading.
- Add optional password protection for file and text links; isolate sender, recipient and receipt capabilities.
- Preserve pre-upgrade links and storage; add integration and responsive browser regression coverage.

## 0.4.1

- Refine spacing, layout hierarchy, form controls and responsive file lists across public transfers and administration.
- Improve readable link fields, QR disclosure and small-screen controls without adding dependencies or changing access rules.

## 0.4.0

- Generate QR codes locally for download and upload-request links.
- Add clipboard paste for files, images and plain text.
- Add public Request Drop with separate upload-only and private collection links, expiry, refresh, downloads and closure.
- Add an editor-free password helper and an explicit opt-in to a shorter admin password minimum.
- Run CI on main and pull requests targeting main, cancelling superseded runs.
- Add regression tests for new capabilities, access isolation and password configuration.

## 0.3.1

- Remove the administration link from the public transfer page. The password-protected dashboard remains available directly at `/admin`.

## 0.3.0

- Public file sharing: add multiple files, select an expiry and create a single download link without signing in.
- Download files individually or as a streamed, uncompressed ZIP archive.
- Preserve public storage quotas, token isolation and admin-only management; seal transfers after creation.
- Default to English across the interface, errors and developer documentation.
- Add regression tests for transfer access isolation, expiry, ZIP structure and quota reservations.
- Keep existing data, admin-created links and private-delivery inbox compatibility.

## 0.2.1

- Adopt the original Celex brand palette, signet and local Inter/Martian Mono fonts.
- Add desktop/mobile design regression checks.

## 0.2.0

- Add an optional anonymous upload-only inbox with protected administration.

## 0.1.1

- Optimize the Docker runtime image and limit memory/concurrent uploads.
- Add open-source licensing, documentation and tests.
