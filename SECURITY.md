# Security policy

Celex Drop is an early pilot, not an independently audited file-transfer service. The current supported development line is 0.5.x. Use the most recent version; public links and anonymous transfers are opt-in. Read the deployment precautions before exposing the service.

Please do not include credentials, link tokens, personal files or exploit details in public issues. If GitHub private vulnerability reporting is enabled, use that channel. Otherwise open an issue requesting a private contact method without sharing sensitive details. There is no guaranteed response SLA.

This application does not include malware scanning or end-to-end encryption. Treat files received from external upload requests or anonymous transfers as untrusted. Never expose a NAS directory directly to the service; use its dedicated data directory.

Anonymous transfers are intentionally opt-in. Operators are responsible for HTTPS, network isolation, proxy rate/connection limits, abuse monitoring, storage limits and takedown procedures. Do not log link tokens or authorization headers. See the [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) for additional deployment considerations.

Protected Drop uses salted scrypt password hashes, bounded concurrent derivation, rate-limited unlock attempts and short-lived transfer-scoped unlock tokens. Protected grant lookup hashes are domain-separated from legacy grants; older versions cannot resolve the new protected links. Do not downgrade with active transfers. The receipt link is a separate private capability, reporting response counts rather than recipient identity or proof of saving.

Public Request Drop creates independent upload-only and private collection capabilities. Keep collection links private. A shorter administrator password is an explicit opt-in and weakens protection. The local password file is sensitive and must not be shared or committed.
