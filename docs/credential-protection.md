# Credential protection

PC Use checks for common signs of a secret locally. Examples include a password assignment, a bearer header, a private key block, a provider token or credentials embedded in a URL. Detection uses patterns. It can miss secrets and flag harmless examples.

## What changes

- **Activity** masks the full matching field in new entries and in saved history when the app loads. The next settings save writes the cleaned history. Other fields remain readable.
- **Terminal and scheduled task summaries** mask matching commands and labels. Scheduled requests still use the original command. The browser console masks entire matching messages, including multi-part cookie headers.
- **External MCP servers** may return a masked result if the text looks like a credential or includes a configured token or environment value. A masked result can follow a successful operation. Check for side effects before retrying.
- **Registry searches** stop before a matching query goes online.
- **Saved workflows, skills and custom plugins** reject detected credentials. PC Use also checks saved workflows before resuming and skills and plugins before granting access. Workflow fill steps targeting recognizable password, token or one-time-code fields are blocked. Complete sign-in separately.
- **Names** for new or edited connections and manually named folders are checked before saving.

If an import is blocked, remove embedded values from the original and review it again. A skill can describe a required environment variable by name. PC Use does not resolve a secret or grant a tool when it reads a skill.

## What remains visible

Approval screens keep the exact request visible so the owner can review what would run. Authorized terminal output, file contents, browser page text, screenshots and clipboard data can contain secrets. An application can print a secret even when PC Use masks the command in a session summary. Avoid putting secrets in commands or sharing sensitive content.

Settings are local plaintext. Existing workflow, skill and plugin definitions are preserved. Remove any old definitions containing embedded credentials and replace them with clean copies. Redaction cannot erase old backups, information already delivered to an assistant or records maintained by the operating system or another application. Rotate any credential you suspect was disclosed.
