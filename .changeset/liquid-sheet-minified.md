---
"@usequeek/cli": patch
---

The packaged Liquid stylesheet (`assets/theme.css`) is minified. It blocks rendering, and the unminified concatenation was 20 to 80 KB larger raw (4 to 26 KB gzipped) than the sheet Queek's storefront served for its built-in themes. The minifier is esbuild's CSS minify, run after each `url()` is rewritten to its file's sha256 name, so every `url()` still names a shipped file.
