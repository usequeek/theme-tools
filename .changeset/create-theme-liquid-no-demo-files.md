---
'@usequeek/create-theme': patch
---

The Liquid starter path too: creating a theme from a Liquid starter that ships no demo files no longer fails with "ENOENT … demo.json" (0.23.2 fixed only the legacy React path). Both paths seed the local demo store from the bundled skeleton store before the rename.
