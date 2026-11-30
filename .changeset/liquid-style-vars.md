---
"@usequeek/theme-check": patch
---

`{% style %}` is a tag of the renderer: a theme's layout sets CSS variables from the store's settings with it and Queek puts the block in the head. The new `liquid/style-vars` rule allows it in `layout/theme.liquid` only, holding only `.theme-<slug> { --name: value; }` rules whose values come from a short alphabet (no `url()`, quote, `;`, brace, `<`, `&`, backslash or comment). `liquid/layout-single-root` accepts the block beside the root, and `style` leaves the unsupported tags.
