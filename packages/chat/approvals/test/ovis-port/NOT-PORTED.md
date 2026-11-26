# Ovis settings-file cases not ported (Y18)

Donor: devswha/ovis @741a7f1d, `server/claude-settings-file.test.ts`. C5 kept `settingsFile` only and dropped the
Windows launch path (see the header of `src/settings-file.ts`), so these cases have no export to run against:

## settingsFileArgs (C5: dropped; factory-floor launches Claude with a settings file's path from the start)

- "swaps an inline JSON --settings for a file's path in both spellings"
- "reads JSON as Claude Code does, trimmed, and writes the text as it was given"
- "leaves a settings file's path, every other flag and a --settings with no value alone"
- "reads nothing after a bare -- as a flag, and takes a -- right after --settings for its value"

## claudeSettingsDir (Windows only: %LOCALAPPDATA% and herdr-core's PowerShell start)

- "is a folder of this Windows user's %LOCALAPPDATA%, not of a %TEMP% other accounts may share"
- "gives a path herdr-core's PowerShell start takes from a profile folder cmd would read part of (#3084)"

## agentStartArgs (C5: dropped with settingsFileArgs)

- "keeps inline JSON and writes nothing outside a redirected ${component} directory" (each component)
- "keeps inline JSON instead of reusing a linked matching settings file" (the link refusal itself is covered by
  `test/settings-file.spec.ts`, "refuses an entry that is a link, and a folder on the way that is one")
- "refuses a matching entry replaced by a symlink during open"
- "hands Claude Code's args on unchanged off Windows, and other agents' on Windows"
- "gives Claude Code on Windows the path of a file holding its inline JSON"
- "hands the JSON on as it is when the file cannot be written"

The Windows-only expectation in "names a file by its text and writes the same text once" (`process.platform !==
"win32"` around the mode check) is kept unconditionally: factory-floor runs on Linux only.
