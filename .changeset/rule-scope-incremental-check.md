---
'@usequeek/theme-check': patch
---

Every rule declares a scope: `file` (its findings for a file depend on that file alone) or `theme` (it reads the whole tree). `checkUploadedFiles(dir, changed, memo)` is the incremental check for an uploaded theme: `file` rules run on the files whose bytes changed (it hashes every file it reads, so `changed` is only a hint), every `theme` rule runs again, and the rest comes from the memo, with the same findings in the same order as `checkUploadedTheme`. A memo is discarded when this package's version or rule set differs.

`liquid/css-scoped` now reads a linked stylesheet only when its name ends in `.css`; a `<link rel="stylesheet">` to any other file in `assets/` is reported as a stylesheet the checker cannot read. `liquid/js-boundary` now reports each script's findings together (its first-party notice, then the rest) instead of every notice before any other finding, so the order of its findings changes on a theme with several scripts.
