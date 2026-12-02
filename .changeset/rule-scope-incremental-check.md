---
'@usequeek/theme-check': patch
---

Every rule declares a scope: `file` (its findings for a file depend on that file alone) or `theme` (it reads the whole tree). `checkUploadedFiles(dir, changed, memo)` is the incremental check for an uploaded theme: `file` rules run on the changed files, every `theme` rule runs again, and the rest comes from the memo, with the same findings in the same order as `checkUploadedTheme`.
