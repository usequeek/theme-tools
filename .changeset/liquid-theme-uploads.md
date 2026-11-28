---
"@usequeek/theme-check": patch
---

`checkUploadedTheme(dir)` checks an uploaded theme from its files and `theme.config.json` (the JSON twin of `theme.config.ts`) with none of its code executed: no theme, package or kit module is imported, so code in an upload cannot patch a built-in a rule relies on. An upload is always an outside theme. It runs `UPLOAD_RULES`: the new `upload/files` rule (only theme files in flat folders, no TypeScript, packages, hidden files or links, at most 1,000 files, 5 MB each and 50 MB in total), every `liquid/*` rule and the locale rules that read only JSON. A tree that is unsafe to read stops the check after `upload/files`. `loadUploadContext` and `scanUpload` are exported for callers that need the pieces.
