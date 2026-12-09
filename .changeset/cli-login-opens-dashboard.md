---
"@usequeek/cli": patch
---

`queek auth login` opens only the dashboard: the CLI sends the sign-in request to the API itself (POST `/oauth/authorize`) and opens the `dashboard.usequeek.com/connect` page it answers, printing that address too, instead of opening a long API address. PKCE, state and the loopback redirect are unchanged; if the request cannot be made the login falls back to the device code as before.
