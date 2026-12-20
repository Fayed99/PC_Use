# PC Use project instructions

PC Use is a public tool. Apply the [cross-platform checklist](CONTRIBUTING.md#cross-platform-checklist) to every feature, fix, refactor and release, including changes to existing features. This applies across the repository, from file operations and terminal execution to networking, permissions, UI, installers and updates.

- Treat the development machine as one test environment. Keep shared behavior independent of any particular distribution, desktop, shell, package manager, path or installed utility.
- Check the actual capabilities available on the target system. Keep platform-specific code behind a shared interface. When a capability is missing, explain the limitation and keep unrelated features usable.
- Preserve permission boundaries on every platform. If a requested restriction cannot be enforced, block the affected action and explain why.
- Test the changed behavior and its unavailable or denied cases. Report which platforms were exercised and which remain unverified. Keep support documentation accurate.
