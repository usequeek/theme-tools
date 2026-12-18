---
"@usequeek/theme-check": minor
"@usequeek/cli": patch
---

New warning rule `liquid/hardcoded-colour`: a colour a theme writes out in its CSS or markup (hex, `rgb()`, `hsl()`, `oklch()`, `lab()`, named; in a colour declaration, a custom property, `<style>`, `style=""` or an SVG `fill`/`stroke`/`stop-color`) that no merchant colour reaches is reported, with the `--brand-*` token to read it from. Token fallbacks, `color-mix()` partners of a token, white/black/transparent/`currentColor`, dark scrims and shadows, data URIs and `{% schema %}` defaults are exempt, and `/*! hardcoded-colour: intentional - <reason> */` before a rule keeps that rule's colours on purpose; `queek theme package` keeps such legal comments in the minified `assets/theme.css`, so the marker reaches the upload check. A warning only: it never blocks `check` or an upload, and projects can name it in `.queek-theme.yml`. `hardcodedColourSites()` lists every site, the marked ones with their reasons.
