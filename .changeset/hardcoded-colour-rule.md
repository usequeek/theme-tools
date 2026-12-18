---
"@usequeek/theme-check": patch
---

New warning rule `liquid/hardcoded-colour`: a colour a theme writes out in its CSS or markup (hex, `rgb()`, `hsl()`, `oklch()`, `lab()`, named; in a colour declaration, a custom property, `<style>`, `style=""` or an SVG `fill`/`stroke`/`stop-color`) that no merchant colour reaches is reported, with the `--brand-*` token to read it from. Token fallbacks, `color-mix()` partners of a token, white/black/transparent/`currentColor`, dark scrims and shadows, data URIs and `{% schema %}` defaults are exempt, and `/* hardcoded-colour: intentional - <reason> */` on the line or the line above keeps a colour on purpose. A warning only: it never blocks `check` or an upload, and projects can name it in `queek.config`. `hardcodedColourSites()` lists every site, the marked ones with their reasons.
