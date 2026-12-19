---
'@usequeek/theme-check': patch
---

`liquid/layout-single-root` accepts a full layout: a `layout/theme.liquid` whose first output is `<!doctype html>` writes the whole document, with `{{ content_for_header }}` once as a direct child of `<head>` (only metadata elements around it) and `{{ content_for_layout }}` once as markup in `<body class="theme-<slug>">`. Missing, misplaced or inert, either is an error; so is a doctype that is not first, text or a non-metadata element in `<head>`, and a `<meta>`/`<link>` whose deciding attribute is built with Liquid. So are the attributes Queek writes (`lang`, `dir`, `data-mode` on `<html>`; `data-brand-root`, `style` on `<body>`) and the head tags `content_for_header` prints (`<title>`, `<meta>` charset, viewport, description, robots and crawler directives, `og:*`, `twitter:*`, `<link rel="canonical">`, `<link rel="alternate" hreflang>`, anywhere in the document). A one-root layout is checked as before.
