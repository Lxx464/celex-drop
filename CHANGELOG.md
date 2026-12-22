# Changelog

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
