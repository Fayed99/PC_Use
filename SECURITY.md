# Security and recovery

Use a separate connection for each assistant and start with a dedicated folder. Read access may send file contents to a provider. Whole-computer access can expose personal data, and editing scripts can change what runs on your computer. Folder exclusions cannot detect every secret.

- Treat files and prompts as untrusted. Inspect paths and proposed edits before approval. Large changes may not include a full preview.
- Never share a local key, pairing code, tunnel token, or sign-in callback URL. Pair only on the expected PC Use origin. Cloudflare or another HTTPS proxy can see traffic.
- PC Use stores folder paths, permissions, the custom origin, public OAuth registrations and up to 1,000 activity events in Electron's user data directory. Keep that directory private. Authentication tokens and confidential client registrations are memory-only.
- If access is unexpected, pause sharing, revoke the connection and inspect Activity. Stop any external tunnel separately. An operation already sent to the file helper may finish. Pausing cannot retract files or names already sent.

## Recovering a file

Linux uses the freedesktop home Trash on the same mount. Inspect the matching `.trashinfo` record if restoration fails. On Windows and macOS, a native Trash restore may return the file to a hidden `.folderport-*` staging directory beside the original. After an interrupted operation, pause sharing and inspect hidden recovery files before removing anything. Copy recovered data somewhere separate before restoring.

## Reporting a security issue

Use **Security → Report a vulnerability** on GitHub if available. Otherwise ask the maintainer for a private reporting channel without posting sensitive details. Include the version, OS and steps using synthetic files. Remove tokens, private paths, activity records and personal data from screenshots and logs.
