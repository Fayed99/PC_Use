# Review, save and share Agent Skills

Open **Plugins & skills → Plugin catalog → Check SKILL.md** and select the skill's main file. Try [meeting-notes](../examples/skills/meeting-notes/SKILL.md) in its original folder. Sharing can stay paused.

PC Use reads one file and compares it with a subset of the [Agent Skills specification](https://agentskills.io/specification). The same check works across assistants that use this format.

- **Format matches** means the checked fields fit and the scanner found no warning signs. Verify the source yourself.
- **Review required** lists points to investigate. For instance, a skill might refer to a script, require a tool or depend on another assistant's settings. Check those dependencies separately.
- **Invalid file** errors describe a problem with reading the file, the YAML header or the instructions.

Expand **Preview untrusted instructions** to see the plain text that would be saved. Skills over the import limit show a shortened preview. The scanner checks the entire file for common script references, URLs, credential references, permission overrides, linked resources and hidden characters. These checks can miss risks and produce false alarms. The local display can contain sensitive text.

## Save a private copy

Choose **Save to library** within five minutes of reviewing a file. Closing the review discards the pending import. The library holds up to 32 skills with up to 64 KiB of UTF-8 instructions each. PC Use stores the name, description, displayed instructions and warnings in plain text in its local settings file. Keep secrets out of skills. [Credential checks](credential-protection.md) can block a preview, save or sharing request when they detect an embedded value.

Use the filter under **Saved skills** to find a name or description. **View skill** opens the saved instructions. Editing the source file leaves the copy unchanged. To replace it, remove the old copy and review the new file. Removal ends sharing for every connection and leaves the original file untouched.

## Share with one connection

1. Resume sharing and select **Skills** on the intended connection.
2. Check only the skills you want to share and choose **Apply skills**. All sessions using that connection can read the selected descriptions and complete instructions. Use separate connections for assistants with different access needs.
3. Refresh the assistant’s tools if necessary. It can call `skill_list` to see shared summaries and pass a name and digest to `skill_read` to retrieve the matching instructions as `untrustedText`. A digest identifies the reviewed copy. It does not authenticate the author.
4. To stop access, uncheck the skill and apply again. Pausing sharing, restarting PC Use, changing connection permissions, expiration and revocation also clear the corresponding grants. Already delivered text cannot be recalled.

Sharing a skill never adds permissions to use files, commands or other tools. An assistant may act on instructions using permissions it already has. Review the content and the connection’s existing permissions together. Activity records skill names and actions without copying descriptions or instruction text.

## Scope and limits

The checker never installs a skill, runs commands, grants requested tools, renders Markdown, follows links or opens companion files. It does not send the skill to an assistant or add it to the plugin catalog. A skill can still describe dangerous actions. Read all instructions and inspect any supporting scripts before using it elsewhere.

Choose a regular UTF-8 file named `SKILL.md` up to 256 KiB. The picker rejects symbolic link files. Use a local folder because network-mounted storage can trigger operating system network access. The YAML header between `---` lines is limited to 16 KiB. Use a lowercase name matching the parent folder, a description and nonempty Markdown instructions. Keep metadata values as strings. Anchors, duplicate keys, custom tags and deeply nested data are unsupported.

## Command line

From the project directory after installing dependencies, run

```sh
npm run --silent skill:check -- examples/skills/meeting-notes/SKILL.md
```

The checker prints a JSON summary containing only the status and fixed warnings. Exit code 0 means a report was produced, including when review is required. An unreadable or invalid skill returns 1. This check cannot certify a skill as safe.
