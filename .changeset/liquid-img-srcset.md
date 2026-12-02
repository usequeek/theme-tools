---
"@usequeek/theme-check": minor
---

New error `liquid/img-srcset`: a literal `<img>` showing a store photograph (one of an Image's sources, an image's `.url`, `| image_url`, or a sized copy such as `-card.webp`) must carry `srcset` and `sizes`; draw it with `| image_tag` and pass `sizes:` when the box is not the intent's. New warning `liquid/full-bleed-image-intent`: an `image_tag` whose `sizes` is 1200 px or wider on a 1440 px desktop uses `intent: 'section'`, the one srcset that ends at the original.
