# Changelog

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
