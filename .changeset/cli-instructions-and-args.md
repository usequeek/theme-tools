---
"@usequeek/cli": minor
---

AI agents that use the Queek CLI instead of a connector now get the same rules a connector gets. `queek tools` prints the Queek OS instructions (on stderr, so the tool list on stdout stays easy to parse; `queek tools --json` adds an `instructions` field), and the new `queek instructions` prints just those. `queek tools <name>` shows one tool's description and input schema, and suggests close matches for a mistyped name. `queek call` can take its arguments from a file (`--args-file <path>`) or from stdin (`-`) as well as inline JSON. When a change needs the merchant's approval, the result now carries the approval link, the code and a plain `next` line saying what to do; exit codes are unchanged.
