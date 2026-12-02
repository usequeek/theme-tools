---
"@usequeek/cli": minor
---

Your stores and Queek tools from the terminal, with the same sign-in developers already use. `queek auth login` is now open to store owners too, and uses a device code by default when there is no terminal or browser (sandboxes, SSH, CI). New: `queek stores`, `queek store use <p_id>` (one store is used automatically), `queek tools [--json]`, and `queek call <tool> '<json>' [--store <p_id>] [--wait]`. A change that needs approval prints a link and exits 3; `--wait` waits for the answer.
