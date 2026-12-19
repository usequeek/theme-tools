---
'@usequeek/create-theme': patch
---

A starter that ships no demo files (they are optional since 0.23) no longer fails `npm create @usequeek/theme` with "ENOENT … demo.json": the theme's local demo stores are seeded from the bundled skeleton store and renamed with the rest of the tree.
