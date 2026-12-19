---
'@usequeek/cli': patch
'@usequeek/theme-check': patch
'@usequeek/create-theme': patch
---

Demo files (`demo.json`, `demos/`, `theme.jpg`, `screenshots.json`) are an optional, dev-only convention: `queek theme package` no longer uploads them, the demo checks validate them only when present, and a missing design screenshot is a warning. Queek builds a design's demo store from the platform.
