# @usequeek/cli

The Queek developer CLI: build, preview, check and package themes for
[Queek](https://usequeek.com) storefronts — and build installable apps
(`queek auth login`, `queek app …`).

```bash
npm install --save-dev @usequeek/cli
```

New theme? Start with `npm create @usequeek/theme my-theme`; it installs this for you.
New app? Start with `npm create @usequeek/app my-app` (== `queek app init`).

Guides: [docs.usequeek.com/docs/themes](https://docs.usequeek.com/docs/themes).

Requires Node.js 22.12 or later, and in your project: `@usequeek/theme-kit`, `next` 16,
`react` and `react-dom` 19.

## Commands

### `queek theme dev`

Previews the theme as a whole store: every page of every design (demo store) — `theme/demo.json`,
the main template's first design, at `/default`, each `theme/demos/<id>.json` at `/<id>` —
rendered by real Next.js with the composition a live storefront uses. The index page lists them by
template, the way `theme.config.ts` groups them (its `template` key on every design), each with
its `design_label`. Edits reload the page.

```bash
queek theme dev --port 4000
```

| Flag | Default | |
|---|---|---|
| `--path <dir>` | `.` | The theme project, or its theme folder. |
| `--port <n>` | `7833, or the next free port` | A given port is strict: when it is busy the command exits 2. Without `--port` (and without `QUEEK_THEME_PORT`) the first free port in 7833–7852 is used, probed before the preview builds. |
| `--host <host>` | `127.0.0.1` | `0.0.0.0` to reach it from another device. |

The preview app is generated in `.queek/preview` on every run and ignores itself for git.

### `queek theme screenshot [designs…]`

Captures every design's first screen at 1280×800 into the files the checker reads:
`theme/theme.jpg` for the primary design (`theme.png` when only a png exists there),
`theme/demos/<id>.jpg` for the rest. Pass design ids to capture only those; an unknown
id exits 2 and lists the valid ones. Prints one line per file, then
`Next: npx queek theme check`. With `--json` it prints
`{ files: [{ design, file, bytes }] }` (files relative to the project root) instead.

```bash
queek theme screenshot food
```

It starts the same preview `dev` serves (on `--port`, or the first free port in
7833–7852) and drives it with a Chromium-based browser — the first that launches:

1. `QUEEK_THEME_BROWSER` (a Chromium-based executable path),
2. Google Chrome,
3. Microsoft Edge,
4. Playwright's own chromium (run `npx playwright install chromium` once to get it).

With none of those it exits 2. `playwright-core` (not `playwright`) is the dependency,
so installing the CLI downloads no browser.

| Flag | Default | |
|---|---|---|
| `--path <dir>` | `.` | The theme project, or its theme folder. |
| `--port <n>` | `7833, or the next free port` | Same strict rule as `dev`. |

### `queek theme check`

Checks the theme against the [theme contract](https://github.com/usequeek/theme-starter/blob/main/docs/THEME.md)
— the rules Queek runs when you submit, except the few that need Queek's side, which the report
lists. Every finding has a rule id, the file, what to do, and a link to the contract.

```bash
queek theme check --format json > report.json
```

| Flag | Default | |
|---|---|---|
| `--path <dir>` | `.` | |
| `--format <stylish\|json\|github-actions>` | `stylish` | `json` is one stable object on stdout; `github-actions` annotates a pull request. |
| `--json` | | Print the same report object as `--format json` (the command returns it). Exit codes unchanged. |
| `--fail-level <error\|warning>` | `error` | Lowest level that exits 1. |
| `--quiet` | | Errors only. |
| `--verbose` | | Debug lines on stderr (also `QUEEK_THEME_VERBOSE=true`). |
| `--init` | | Write a starter `.queek-theme.yml` in the project and exit; refuses if one exists. |

Exit codes: **0** no findings at the fail level · **1** findings at or above it · **2** the
check could not run.

In GitHub Actions:

```yaml
- run: npx queek theme check --format github-actions
```

### `queek theme package`

Writes `<slug>.zip` with the theme folder (never `node_modules`, `.queek` or `.git`) for
submission, and warns if errors would block it. `--output <file>` to choose where.
`--json` returns `{ theme, file, bytes, sha256, errors, warnings }` instead of the
human line; `--verbose` debugs on stderr like `check`.

```bash
queek theme package --output dist/my-theme.zip
```

### `queek theme info`

Prints what a bug report needs — tool versions, the project (slug, templates,
designs, package manager), the installed framework versions, the vocabulary
source, the preview port and the screenshot browser — in one paste. Works
outside a theme project too. `--json` prints the same data as one object;
`--online` allows the network when resolving the vocabulary.

```bash
queek theme info
```

### `queek theme init [dir]`

The same as `npm create @usequeek/theme [dir]`, with the same flags; see
[create-theme's README](https://github.com/usequeek/theme-tools/tree/main/packages/create-theme#usage). In a terminal, anything you leave out is
asked; with `--yes` or without a terminal, nothing is, and `--templates` and `--tags` are
required. With no `dir`, the folder is named after the theme in a terminal, `my-theme`
otherwise.

```bash
queek theme init my-theme --templates laundry,foods --primary laundry --tags minimal --yes
```

| Flag | |
|---|---|
| `--name <text>` | Theme name (default: the folder name). |
| `--templates <keys>` | Businesses to make templates for, comma-separated (required with `--yes`). |
| `--primary <key>` | The main template (default: the first). |
| `--categories <keys>` | Business categories (default: the templates'). |
| `--tags <tags>` | 1–6 tags for the look (required with `--yes`). |
| `--pages <list\|none>` | Extra pages: `contact`, `faq` (default: both). |
| `--ai <list>`, `--no-ai` | AI assistants: `claude`, `gemini` (default: both; AGENTS.md unless `--no-ai`). |
| `--pm <npm\|pnpm\|yarn\|bun>` | The package manager to install with. |
| `--no-install`, `--no-git` | Skip installing, or `git init`. |
| `--yes`, `-y` | Never prompt; take the default for everything else. |
| `--dry-run` | Print what would be written; write nothing. |
| `--force` | Allow a folder that is not empty. |
| `--template <source>` | Another starter: a giget source or a local folder. |

## Your stores from the terminal (`queek auth login`, `queek stores`, `queek call …`)

One sign-in works for everyone, developer or store owner. You approve it once in the
browser (or with a code when this shell has no browser: a sandbox, SSH, CI) and pick
there which stores it covers and whether live stores may be changed.

```bash
queek auth login                  # one approval; --device forces the code flow
queek stores                      # p_id, name, live/dev and how you hold each store (owner, team, managed…)
queek stores --owned              # only the stores you own
queek stores --managed            # only the others: team, managed, picked as Queek staff
queek store use 1095              # the default store (one store is used automatically)
queek store                       # show the default
queek instructions                # the rules Queek gives an AI for using the tools (--json too)
queek tools                       # the tools, one line each; instructions go to stderr (--json: both, full schemas)
queek tools list_products         # one tool: its description and input schema (--json too)
queek call get_store_overview     # run a tool, print its JSON
queek call list_products '{"limit":5}' --store 1095
queek call create_product --args-file product.json        # arguments from a file
echo '{"limit":5}' | queek call list_products -           # or from stdin (the `-` argument)
queek call update_product '{"...":"..."}' --wait   # wait for your approval of a sensitive change
```

Pass the arguments exactly one way: inline JSON, `--args-file <path>`, or stdin (`-`; stdin is read only then). An AI agent
driving the CLI should run `queek instructions` first: they are the same rules an AI
connector receives (name items as listed, never invent URLs, destructive changes need the
merchant's approval, which store to act on).

`queek stores` ends each row with how you hold the store: `owner`, `team`, `managed: <role>` (a
Queek staff or partner grant), or `picked as Queek staff` (a Queek admin's own picks). `--owned`
and `--managed` filter on that and cannot be combined; `--json` carries the raw `access` (and
`role` when the server sends one). A server that does not say how you hold each store yet shows
the list without that word, and the two flags explain they need a newer server.

A change that needs the merchant's approval prints the approval link and code on stderr and
exits 3; the JSON result carries `confirm_url`, the code and a `next` line saying what to do.
Open the link, then check with `queek call confirmation_status '{"code":"..."}'`; never
repeat the original call. With `--wait` the CLI waits up to 10 minutes for the answer and
prints it. Exit codes: 0 done, 1 failed, 3 waiting on approval, 4 refused or expired. `QUEEK_STORE` sets the store
without a flag; `QUEEK_MCP_URL` overrides the Queek tools endpoint.

## Apps (`queek auth login`, `queek app …`)

```bash
queek app init my-app       # from usequeek/queek-app-starter (== npm create @usequeek/app)
queek app codegen           # live Merchant spec → types/merchant.ts + spec hash (.queek/codegen.json)
queek app dev               # one command: registers a new app, tunnel + dev-store install, re-registers on save
queek app dev clean         # remove the dev install from the dev store (--reset forgets the saved store)
queek app info              # config file, app, app ID, scopes, dev store, user
queek app deploy            # queek.app.toml → version N+1, released (secret shown once)
queek app deploy --version 1.2.0 --message "Greeting"   # name the version + note
queek app deploy --no-release                           # create without serving
queek app config link hello # server manifest → queek.app.toml (no config push: deploy carries config)
queek app versions list hello   # each version's review status, the reviewer's note under it
queek app release hello 1.2.0   # semver resolves to its sequence; digits address it directly
queek app icon ./icon.png       # the listing icon (512x512, ≤15 KB; required to submit)
queek app install --store 1259  # install the deployed app (latest development build) on a dev store
queek app env pull              # secret + keypair + encryption key → .queek/.env.local (never printed)
queek app submit hello --check-only --refresh   # the checklist only, re-checked now; exit 1 when not ready
queek app submit hello                # checklist + form + attestation → review (default: latest version)
queek app submit hello --sequence 3   # submit one sequence explicitly
queek app withdraw hello              # in_review back to development (--yes in CI)
queek app review reply hello --message "Fixed in 1.2.1"   # answer the reviewer
queek dev-store list            # your dev stores (p_id, test data status, storefront)
queek dev-store create "Hello demo"   # a new dev store with test data
queek dev-store test-data 1259  # generate or top up test data
queek auth status           # which developer account the app commands act as
queek auth login            # rarely needed: app commands sign in automatically
queek auth logout
```

An app has one version in review at a time. When one already is, `submit`
submits nothing: it names the version in review and how to withdraw it, exits 1
(0 when the version you asked for is the one in review), and `--json` prints
`"submitted": false` with the `reason` (`other_version_in_review` or
`already_in_review`) and the `blocking` versions. This is checked before the
submit, so it does not spend the 5-a-day submit limit.

If your Developer Terms are stale, `submit` answers HTTP 409
`terms_update_required`: accept the current terms in the dashboard
(Developers → the banner at the top), then run `queek app submit` again.

When Queek requires an explicit submit, `deploy` and `release` can answer
HTTP 409 `review_required` instead of releasing: the CLI prints
`v{version} is ready for review. Run: queek app submit …` and exits 0 — a
successful deploy is not a failure. `submit` runs the readiness checklist
(errors block before anything is asked), collects the form (flags in CI,
prompts on a TTY), requires explicit warning acknowledgement and agreement to
every server-provided attestation clause, and POSTs with an Idempotency-Key.
Test instructions take test-store credentials only, never production
credentials. Success prints `Submitted v{version} — review usually within 3
business days.`

`queek app dev` is the whole loop in one command. A slug that is not registered
yet is registered first, the way `queek app deploy --no-release` does (a
development version, nothing served; the signing secret goes to
`.queek/.env.local` and is never printed). It then waits for the tunnel (up to
90s by default, `--tunnel-timeout <seconds>`: the hostname must resolve and
`/health` must answer, with a `Waiting for the tunnel (n/90s)…` line every 5s;
it stops before installing, saying why, if not), installs on a dev store and starts your app.
Dev runs and saves update the latest development version in place; a new version is created only when you release or bump (or when the latest version is released or in review, which are never edited).
`dev` only installs on a dev store; merchant and test stores are refused with
the wrong-kind copy.

| Flag | What it does |
|---|---|
| `--store <p_id\|slug\|name>` | The dev store to use. Without it: the store picked last time (kept in `.queek/dev.json`), else your only dev store; with several, a choice on a terminal (it includes "Create a new dev store"), and in CI an error that lists them and names this flag. |
| `--create-dev-store` | Create a NEW dev store with test data and run on it, even when you already own others. Refused with the server's reason (plan or limit) when it cannot be created. Cannot be combined with `--store`. |
| `--dev-store-name <name>` | Name of the created store (default `"<app name> dev"`). |
| `--dev-store-address <slug>` | Address (slug) of the created store; if it is taken, Queek suggests another. |
| `--port <n>` | Your local server port (default: `[dev].port`, else 3000). |
| `--url <https-url>` | Your own tunnel; skips starting cloudflared. |
| `--tunnel-timeout <seconds>` | How long to wait for the tunnel hostname to resolve and answer before giving up (default 90; env `QUEEK_APP_TUNNEL_TIMEOUT`). Queek's servers call install, uninstall and webhooks through the tunnel, so an unreachable one is never installed against. |
| `--use-localhost` | The dashboard embeds your app from `http://localhost:<port>` plus the path of `[extensions] merchant_page_url` (e.g. `/admin`; the dev install sends it as `local_page_url`; the query is never copied), so hot reload works there. Needs `merchant_page_url`; without it the flag says so and the tunnel address is used. The tunnel still starts for what Queek's servers call. A page on `https://` loading from `http://localhost` is allowed by Chrome and Edge; Safari and Firefox may block it, in which case run without the flag. |

With no dev store at all, `dev` offers once to create one (`--create-dev-store`
in CI). The dev store's storefront password is printed exactly once, labelled,
when the CLI creates the store; no later run, `--verbose` output or `app info`
prints it. Every API failure prints the server's request id on its own line (`Request id: …`) so you can quote it to support; tokens and passwords are never printed. The ready block prints the tunnel URL, the Preview URL (the link to
open) and the address the embedded app loads from; every install and app line
logs with time + source. Dev credentials are written to `.queek/.env.local` and
never printed.

`queek app dev clean` removes the dev install from the dev store (the store
chosen like `dev`, never created), prints what was removed, and does nothing if
there is no install. `--reset` also forgets the saved store. Data your app keeps
in its own database is not touched.

Device sign-in backs off on `slow_down`/429 (server interval when sent, else
+5s, capped) and keeps polling until the code expires, waiting out transient
5xx. Every `dev` error path stops the tunnel — cloudflared is never left
running. `info` prints the CURRENT APP CONFIGURATION box (config file, app, app
ID, scopes, dev store, user). `deploy` prints `New version released — <slug>-N ·
<message> · <version page link>`; server validation errors surface verbatim.

`queek.app.toml` is the local source of truth (same names as the server manifest,
grouped: `[listing]`, `[access]`, `[webhooks]`, `[app]`, `[[settings]]`,
`[extensions]`, `[dashboard]`); `-c/--config <name>` reads `queek.app.<name>.toml`.
An app declares the tools and actions Queek AI may use in `[ai]`: a `summary`, `[[ai.tools]]` (each with
`key`, `description`, `[[ai.tools.inputs]]` and an `[ai.tools.output]` of `[[ai.tools.output.fields]]`) and
`[[ai.actions]]`. The CLI checks only the shape of the section and sends it as written; the API validates
it and its message is printed as it comes.
Storefront embeds are declared as `[[extensions.embeds]]` array tables with
`key`, `title`, `target = "body"`, an HTTPS `url`, and exactly one capability
(`chat-bubble`, `banner`, `popup`, `scroll-top`, or `link-button`). A manifest can declare up
to three embeds. A `link-button` frames no page: Queek draws the button, so it has no `url`
and no `settings`; it takes a `label` (max 40), an `icon` (`whatsapp`, `telegram`,
`messenger` or `chat`), `link` (the key of an installation metafield in your app's
`app_{slug}` namespace that your app writes with the link) and an optional default
`position`. The link must be `https` on exactly `wa.me`, `api.whatsapp.com`, `t.me` or
`m.me`; the server checks it when your app writes it and again at the storefront. The
merchant switches the button on in the storefront editor, under App embeds. Optional `settings = ["key"]` entries must name non-secret
keys declared in `[[settings]]`; embed URLs cannot contain fragments or use a
Queek origin; first-party `{app}.apps.queek.app` hosts are allowed.
`queek app deploy` maps these tables to `manifest.extensions.embeds`
and checks the contract before upload.
The toml carries no `version` — the API assigns the next patch (a leftover
`version` warns once and is ignored). `handle` is CLI-only sugar for `slug`.
`[access]` takes `scopes` (required, possibly empty) plus `optional_scopes`
(requested post-install, never granted at install; disjoint from `scopes`).
Secrets never live in the toml — deploy writes the registration secret to
`.queek/.env.local` (gitignored). Apps are addressed by `p_id|slug`, never UUID.

Auth: commands sign in automatically when there is no valid session (browser
OAuth; device code with `--no-browser` or when headless — it prints the approval
link with the code filled in, and opens it when a browser can open here). The 60-minute access
token refreshes transparently. In CI, `QUEEK_APP_AUTOMATION_TOKEN` (a per-app
App Automation Token from the Developer page) authenticates `deploy`, `release`,
`submit`, `versions list` and `config link` with no login — a 401/403 means the
token is outside its app's grant (never a dead session, never a login prompt).
`QUEEK_API_BASE` overrides the API host (vendor API at `/api/v1/biz/…`,
OAuth at `/oauth/…`).

## Project config (`.queek-theme.yml`)

`check` and `package` read `.queek-theme.yml` at the project root (beside `package.json`);
`queek theme check --init` writes a starter. The config changes warnings only. Errors are
the contract Queek checks when you submit, so nothing turns them off. If an error is wrong
for your theme, open an issue: https://github.com/usequeek/theme-tools/issues

```yaml
rules:
  theme/template-business: off     # off | warning | error
ignore:
  - theme/vendor/**                # warnings in these files are not reported
```

`off` drops a rule's warnings; `error` turns them into errors (a stricter CI); `warning` is
the default. `ignore` globs (relative to the project root) drop warnings in those files.
A rule's errors are never changed. An invalid file exits 2, naming the file and the key.
When a config is in effect, `check` says so on stderr
(`Using .queek-theme.yml (2 rules changed, 1 ignore pattern).`).

## Rule: `theme/markdown-html`

- `theme/markdown-html` (error): `renderMarkdown` returns React elements, not an HTML
  string — passing it to `dangerouslySetInnerHTML` renders "[object Object]". Render the
  elements as children, or use `<Markdown>` from `@usequeek/theme-kit/components/markdown`.

## Environment

- Every flag of `dev` and `check` has a `QUEEK_THEME_*` variable (`QUEEK_THEME_PORT`, …),
  including `QUEEK_THEME_VERBOSE` for `--verbose`. The flags stay `QUEEK_THEME_*` under
  both bins: they are theme-scoped, like the topic.
- `QUEEK_THEME_BROWSER` points `screenshot` at a Chromium-based browser executable.
- `NO_COLOR` turns colour off; output is plain when not a terminal.
- Once a day the CLI mentions a newer version; `QUEEK_THEME_SKIP_NEW_VERSION_CHECK=true`
  (or `QUEEK_SKIP_NEW_VERSION_CHECK=true` for the `queek` bin) turns that off. It never
  checks in CI (`CI` set to anything but `''`/`'false'`/`'0'`), nor when
  `QUEEK_THEME_NO_UPDATE_CHECK` (or `QUEEK_NO_UPDATE_CHECK`) is set likewise.
- It collects no usage data.

## License

MIT
