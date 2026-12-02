---
"@usequeek/theme-check": minor
---

New error `liquid/img-srcset`: a literal `<img>` showing a store photograph (an image object, `image.sources.<intent>.src`, `| image_url`, or a sized copy such as `-card.webp`) must carry `srcset` and `sizes`; draw it with `| image_tag` and pass `sizes:` when the box is not the intent's.
