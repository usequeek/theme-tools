---
'@usequeek/theme-check': patch
---

`liquid/layout-single-root` accepts a full layout: a `layout/theme.liquid` that starts with `<!doctype html>` writes the whole document, with `{{ content_for_header }}` once in `<head>` and `{{ content_for_layout }}` once in `<body class="theme-<slug>">`. Missing or misplaced, either is an error. So are the attributes Queek writes (`lang`, `dir`, `data-mode` on `<html>`; `data-brand-root`, `style` on `<body>`) and the head tags `content_for_header` prints (`<title>`, `<meta>` charset, viewport, description, robots, `og:*`, `twitter:*`, `<link rel="canonical">`, `<link rel="alternate" hreflang>`). A one-root layout is checked as before.
