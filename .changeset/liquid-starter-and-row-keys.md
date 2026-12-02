---
'@usequeek/theme-check': patch
'@usequeek/create-theme': patch
---

`npm create @usequeek/theme` scaffolds the Liquid starter: the theme is the project's root and its answers go to `theme.config.json` (the version in `theme.config.json` and `config/settings_schema.json` alike; no preview command is printed). The React starter still scaffolds as it did.

`readLiquidTheme` also emits, from the theme's own files, the keys of the registry entry that no section schema holds: `tags` and `rank` (`theme.config.json`), `categories` (what the templates are `for`), `preview_url`, `preview_image` (known from the screenshot's bytes) and `variant_images` (from `demo.json`). A theme without a `theme.config.json` emits none of them. The theme reader is also published alone as `@usequeek/theme-check/manifest`, with no run-time package dependency, for a process that only reads themes.

The demo image readers (`collectRefs`, `collectImageRefs`, `foreignImageRefs`, `variantImagesOf`) now split a field name into words the way Queek's storefront always has, so there is one reading: whitespace splits (`cover image`), while a capital after a capital or a digit does not (`OGImage` and `img2Url` are no image field), and `url`/`src` take their meaning from the field that holds them only when written in lower case. In Queek's submission check (the demo-art rules) `OGImage` and an upper-case `URL` leaf stop being image fields, and `cover image` becomes one.
