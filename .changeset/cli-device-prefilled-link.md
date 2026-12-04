---
"@usequeek/cli": patch
---

Device sign-in prints the approval link with the code already filled in (`verification_uri_complete`, RFC 8628 §3.3.1) and opens it in the browser when one can open here (a terminal, not CI, not `--no-browser`). The code is still printed, and a server that sends no such link gets the old "Open … and enter code" line.
