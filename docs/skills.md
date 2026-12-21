# Review an Agent Skill offline

Open **Connections → Plugin catalog → Check SKILL.md** and select the skill's main file. Try [meeting-notes](../examples/skills/meeting-notes/SKILL.md) in its original folder. Sharing can stay paused.

PC Use reads one file and compares it with a subset of the [Agent Skills specification](https://agentskills.io/specification). The same check works across assistants that use this format.

- **Format matches** means the checked fields fit and the scanner found no warning signs. Verify the source yourself.
- **Review required** lists points to investigate. For instance, a skill might refer to a script, require a tool or depend on another assistant's settings. Check those dependencies separately.
- **Invalid file** errors describe a problem with reading the file, the YAML header or the instructions.

Expand **Preview untrusted instructions** to see the first 4,096 UTF-16 code units as plain text. The scanner checks the entire file for common script references, URLs, credential references, permission overrides, linked resources and hidden characters. These checks can miss risks and produce false alarms. The local display can contain sensitive text.

## Scope and limits

The checker never installs a skill, runs commands, grants requested tools, renders Markdown, follows links or opens companion files. It does not send the skill to an assistant or add it to the plugin catalog. A skill can still describe dangerous actions. Read all instructions and inspect any supporting scripts before using it elsewhere.

Choose a regular UTF-8 file named `SKILL.md` up to 256 KiB. The picker rejects symbolic link files. Use a local folder because network-mounted storage can trigger operating system network access. The YAML header between `---` lines is limited to 16 KiB. Use a lowercase name matching the parent folder, a description and nonempty Markdown instructions. Keep metadata values as strings. Anchors, duplicate keys, custom tags and deeply nested data are unsupported.

## Command line

From the project directory after installing dependencies, run

```sh
npm run --silent skill:check -- examples/skills/meeting-notes/SKILL.md
```

The checker prints a JSON summary containing only the status and fixed warnings. Exit code 0 means a report was produced, including when review is required. An unreadable or invalid skill returns 1. This check cannot certify a skill as safe.
