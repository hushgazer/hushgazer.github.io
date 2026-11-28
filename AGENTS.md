# AGENTS.md — Hush Media Creations client-picks site

Instructions for any AI coding agent (Claude Code, Codex, Cursor, Grok…) maintaining this repo.
This file is **secret-free on purpose** and lives in the public repo. Tokens, passwords and client
links are NOT here: they are in the private folder `PRIVATE-KEYS/` next to this repo on Hush's PC
(`D:\Hush Media Creations Website Handoff\PRIVATE-KEYS\`, see its `KEYS.md`). Never copy anything
from there into this repo, a commit message, an issue, or a chat.

## 0. What this is (60 seconds)

* Hush Media Creations (Hush = the owner) makes 3D character "collage" images. Clients pick their
  favourites on a private web page; the picks come back to Hush as an email + a stored record.
* Live site: **https://hushgazer.github.io/** — GitHub Pages, repo **`hushgazer/hushgazer.github.io`**, branch **`main`**.
  Every push to `main` deploys (`.github/workflows/pages.yml`, ~1–2 min).
* **Static vanilla HTML/CSS/JS. No framework, no build step, no npm for the site.** Python tools in `tools/`
  create projects, links, sheets. Two tiny Cloudflare Workers add a backend (picks intake, admin publish).
* People: **Hush** (owner/admin) · **Julius** (client, the **decider**) · **Adam** (client, the **advisor**).
  Do not contact Julius/Adam; Hush talks to them.
* Current projects: `super-sonic` (live, Julius + Adam) and `demo` (hidden sample). `kraken`, `lion`, `spiderman`
  were delisted from `projects/projects.json` on 2026-11-28 (their folders and git history are kept, not deployed).

## 1. Repo map

```
index.html            home page (project list; assets/home.js)
project.html          legacy single-project template (kept; new projects use assets/project-template.html)
<slug>/index.html     one clean-URL page per project, generated from assets/project-template.html
404.html  .nojekyll
admin/index.html      Hush's admin sign-in page (assets/admin-login.js)
assets/style.css      all styling
assets/project.js     the whole picking UI + submit/delivery code (~2000 lines)
assets/who.js         "Who are you?" gate + admin/client password hashes + stale-page auto-reload
assets/admin.js       admin bar: hide/show/finish/delete, test mode, signed requests to the admin Worker
assets/admin-login.js admin sign-in (hash check + derives the signing key in sessionStorage)
assets/home.js        home page list
assets/build.json     {"v": N} current cache-bust version (live check: https://hushgazer.github.io/assets/build.json)
assets/project-template.html   template for <slug>/index.html (has __ROOT__ / __SLUG__)
projects/projects.json         home-page list: slug,title,description,hidden?,finished?
projects/<slug>/project.json   project config (schema §5)
projects/<slug>/collage-*.png  FULL-QUALITY masters + collage-*.webp display copies
projects/<slug>/submissions.json   Hush-only view of client picks (published by tools/publish_opinion.py)
tools/*.py            see §6–§9; tools/README.md has older detailed notes
tools/private/        git-ignored secrets (NEVER commit). Real copy is in the handoff PRIVATE-KEYS folder.
```

Python deps for tools: `Pillow`, `numpy`; tests also need `playwright` (`python -m playwright install chromium`).
Use `python3` on macOS/Linux, `python` on Windows.

## 2. Hush's standing rules (follow them; ask Hush before bending any)

1. **Stay on GitHub Pages + HTTPS.** No new hosting, no paid services, no trackers, analytics, ads, external scripts or
   fonts, no obfuscated/"shady" scripts. CSP is strict (see §3). Everything stays static.
2. **Full-quality masters + WebP.** PNG collages in `projects/<slug>/` are untouched masters (crops, sheets, column
   detection use them). Clients load a quality-88 `.webp` sibling. Never downscale or re-compress masters.
3. **Only add a project when Hush says the collages are FINAL / approved.** Never publish drafts.
4. **A collage that a client has picked can't be deleted** (Hide it instead). The admin Worker/UI guard enforces this
   using `submissions.json` + `opinions`. Don't bypass it by hand.
5. **Tab labels are "Peds" and "Statue" — no numbers** ("1 Peds / 2 Statue" confused people).
6. **Earlier batches that were already emailed are collapsed** (`"collapsed": true`) so clients focus on the newest batch.
   Don't delete old-batch collages (they hold real picks).
7. **Julius is the decider, Adam the advisor.** Julius sees Adam's picks/opinion; Adam sees only his own.
8. Picks flow must never silently lose a submission (§4). Don't remove the Worker, FormSubmit fallback or the outbox retry.
9. Never commit secrets, `tools/private/`, `processed-picks.json`, `tools/out/`, raw client link tokens or passwords.
10. Don't send messages/emails/links to anyone on Hush's behalf unless Hush explicitly asked for exactly that.
11. Before changing something visible to clients, tell Hush what and why; publishing (push) is allowed for requested work.

## 3. Architecture

### Hosting, deploy, cache-bust, CSP
* `git push origin main` → GitHub Action "Deploy GitHub Pages" stages ONLY: `admin assets projects index.html project.html
  404.html .nojekyll` plus the `<slug>/` folder of every slug listed in `projects/projects.json`. `tools/`, `*.py`, previews
  are not deployed. A new project therefore needs BOTH its entry in `projects.json` and `<slug>/index.html`.
* **Cache-bust:** after changing any of `assets/style.css|who.js|admin.js|home.js|project.js|admin-login.js` or the template, run
  `python3 tools/inject_gate.py <N>` with N = current `assets/build.json` v **+ 1**. It rewrites `?v=N` on every HTML file's asset
  links, stamps `data-build`, re-injects the "Who are you?" gate markup and writes `assets/build.json`. `who.js` compares the
  page's `data-build` to `build.json` and auto-reloads stale pages once. Commit all touched HTML + build.json together.
  Editing only `projects/**` data does not need a bump.
* **CSP** is a `<meta http-equiv="Content-Security-Policy">` in every HTML `<head>`:
  `default-src 'self'; connect-src 'self' https://formsubmit.co https://hush-admin-publish.hushgazer.workers.dev https://hush-picks.hushgazer.workers.dev; object-src 'none'; base-uri 'self'; form-action 'self'`.
  If you add a new network endpoint you must add it to `connect-src` in `index.html`, `project.html`, `404.html`, `admin/index.html`,
  `assets/project-template.html` and every `<slug>/index.html` (edit the template, then regenerate each page with `python3 tools/new_project.py <slug> "<same Title>" --desc "<same description>"`,
  which rewrites `<slug>/index.html` from the template and overwrites that project's `projects.json` entry with the title/description you pass; or sed all the files), then bump the build.
* Scripts are loaded synchronously from `/assets/`; no inline scripts.

### Cloudflare Workers (account `hushgazer@gmail.com`; account id in `PRIVATE-KEYS/cloudflare-account.txt`)
Source lives in the handoff folder (`..\workers\hush-picks\`, `..\workers\hush-admin-publish\`, each `wrangler.toml` + `src/index.js`),
NOT in this repo. If you can't find it, a copy of the deployed code can be pulled from Cloudflare's dashboard/API.

| Worker | URL | Purpose | KV | Secrets |
|---|---|---|---|---|
| `hush-picks` | `https://hush-picks.hushgazer.workers.dev` | durable intake of client picks | `SUBS` = namespace "hush-picks-SUBMISSIONS" (id `92bb52401a4140fb84ef46042550d235`) | `READ_TOKEN` |
| `hush-admin-publish` | `https://hush-admin-publish.hushgazer.workers.dev` | verifies signed admin actions, commits to GitHub | `NONCES` = "hush-admin-publish-NONCES" (id `3be4adb065874788969afcd06bf55293`) | `ADMIN_SIGN_KEY`, `GITHUB_TOKEN` |

* `hush-picks` vars: `ALLOWED_ORIGIN=https://hushgazer.github.io`, `FORM_ENDPOINT`, `FORM_CC`, `RELAY_FORMSUBMIT="0"`.
  Routes: `POST /picks` (Origin must equal ALLOWED_ORIGIN; ≤96 KB; 20/hour/IP; validates payload markers; stores `s:<ISO>:<id>` in KV *before*
  anything else; unknown form fields are kept as `extra`, never rejected), `GET /picks?since=&limit=&test=0|1&meta=1` and `GET /picks/<id>`
  (need `Authorization: Bearer <READ_TOKEN>`), `GET /health`.
* `hush-admin-publish` vars: `GITHUB_REPO=hushgazer/hushgazer.github.io`, `GITHUB_BRANCH=main`, `ALLOWED_ORIGIN`. One `POST /` route; commits via the GitHub Contents API with commit messages like `admin: delete-collage super-sonic collage-23.png`.
* Deploy (needs Node.js; wrangler 3.x was used, 4.x untested): from the Worker's folder
  ```
  # bash
  export CLOUDFLARE_API_TOKEN="$(cat ../../PRIVATE-KEYS/cloudflare-api-token.txt)"
  npx wrangler@3 deploy
  # PowerShell
  $env:CLOUDFLARE_API_TOKEN = (Get-Content ..\..\PRIVATE-KEYS\cloudflare-api-token.txt -Raw).Trim()
  npx wrangler@3 deploy
  ```
  `wrangler.toml` already contains `account_id`, KV bindings and vars. List secrets: `npx wrangler@3 secret list`. Set one: `npx wrangler@3 secret put READ_TOKEN` (paste value at the prompt; never put secrets in `wrangler.toml`).
  Tail live traffic: `npx wrangler@3 tail`. KV: `npx wrangler@3 kv namespace list`.
* Cloudflare blocks default Python/urllib User-Agents on some Worker calls (error 1010) — send a custom `User-Agent` header.

### The submit flow (assets/project.js, `deliver()`)
1. Browser builds a form body (`_subject,_template,_captcha,_honey,project,client_name,client_tag,client_role,opinion,final_note,notes,test,summary,payload`),
   `payload` = `HUSHPICKS_JSON_BEGIN {json} HUSHPICKS_JSON_END` (schema `hush-picks/v2`, §8).
2. `POST` to the `hush-picks` Worker (retry once on network error; if it answers 4xx the page retries with only the core fields).
3. Then `POST` to **FormSubmit** `https://formsubmit.co/ajax/<alias>` (retry once). The alias (`FORM_TARGET` in project.js and `FORM_ENDPOINT` in the
   Worker's wrangler.toml) is a FormSubmit hash that forwards to Hush's picks email (hushgazer@gmail.com; first-time activation was done once).
   Non-test submissions add `_cc` = `FORM_CC` (a Grok Bot inbox `hushmediacreations+picks@mail.grokbot.com`; remove it if Hush stops using Grok Bot: project.js `FORM_CC` + wrangler `FORM_CC`).
   The Worker's own FormSubmit relay is OFF because FormSubmit answers 429 to Cloudflare IPs.
4. **Success = Worker stored it OR FormSubmit sent it.** If both fail: picks stay in `localStorage`, the exact submission waits in an outbox
   (`<storeKey>:outbox`) and re-sends on next page load / `online` event; the page shows "saved on this device" with Try again + a mailto fallback (hushgazer@gmail.com).
5. Test mode (`?test=1` or admin "Test mode"): subject prefixed `[TEST] `, `test:true`, no `_cc`; nothing is sent from the admin preview.
   **Lesson (v32 outage):** if you add a form field, the Worker must tolerate it (it now does) — always test a full submit.

### Admin page and signed actions
* `/admin/` (never linked from client pages) + the "Hush" button on the gate. Password is checked in-browser against `ADMIN_LOGIN_HASH = SHA256("<name>|<password>")`
  (in `assets/admin-login.js` and `assets/who.js`). On success the browser derives the signing key `signKey = SHA256("hush-admin-sign|<name>|<password>")` (hex) into `sessionStorage['hush-admin-key']`.
* Actions: project `hide|unhide|finish|unfinish|delete` (edits `projects/projects.json`; **delete only delists, files remain**), collage `hide-collage|show-collage|delete-collage`
  (edits `projects/<slug>/project.json`; delete also removes the PNG and WebP; blocked when a client picked it).
* Request body POSTed to the admin Worker: `{"schema":"hush-admin/v1","action","slug","file"?,"title","by","at":"<ISO>Z","nonce","sig"}`.
  **HMAC-SHA256 hex** with `signKey` (hex-decoded to bytes) over `"hush-admin/v1|action|slug|at|nonce"` for project actions and
  `"hush-admin/v1|action|slug|file|at|nonce"` for collage actions. Worker rejects bad sig (401), requests older than 7 days, reused nonces (KV, 8-day TTL), bad slug/file.
* The same scheme is verified offline by `tools/admin_action.py` (old email-era path; still works: `python3 tools/admin_action.py hide|unhide|finish|unfinish|delete <slug> [--remove-files]`,
  `hide-collage|show-collage|delete-collage <slug> <file>` add `--push` to commit+push; uses `tools/private/admin.json` signKey).
* ⚠ Honest security note: both password gates are browser-side and their hashes are public. A weak password (it is currently the short default) lets anyone brute-force
  the hash, derive `signKey` and forge admin actions. **Use a long random admin password** and rotate per `KEYS.md`.

### Client links, passwords, tokens
* Per project, `project.json` has `clients: [{"name","keyHash","role"}]`. A client's personal link is `https://hushgazer.github.io/<slug>/?c=<token>`,
  token = lowercase name + `-` + 12 random letters/digits. Only `keyHash = SHA256(token)` is published; `tag = keyHash[:8]` appears in email subjects/payload (`clientTag`).
  Raw tokens live only in `tools/private/client-links.json`.
* On top of that, the "Who are you?" gate asks each client for a password (`CLIENT_LOGIN_HASH` in `assets/who.js`, `SHA256("<Name>|<password>")`; plaintext only in `tools/private/client-passwords.json`). Both are convenience gates, not real security.
* Without `clients` in a project, the page falls back to a required "Your name" field.

## 4. Local setup and checks
```
git clone https://github.com/hushgazer/hushgazer.github.io.git && cd hushgazer.github.io
git config core.autocrlf false          # keep LF line endings on Windows
python -m http.server 8765              # serve the site root; http://127.0.0.1:8765/ (admin: /admin/)
```
Always `git pull --rebase` before pushing: the admin Worker commits straight to `main` (messages `admin: …`).
Push needs GitHub credentials (see KEYS.md); check after pushing: `https://hushgazer.github.io/assets/build.json` shows the new version.

## 5. project.json schema (`projects/<slug>/project.json`)
```jsonc
{
  "title": "Super Sonic — Poor to Rich",       // page title
  "description": "…",                          // shown under the title
  "note": "optional blue info callout",
  "packSize": 7,                               // number of ped slots (alias "slots"); default 8
  "parts": {"peds": {"slots": 7}, "statue": {"slots": 1}},   // optional; makes the ped limit HARD and adds Peds/Statue tabs + Submit guard.
                                                //   statue omitted or slots 0 = no statue. No "parts" = old behaviour.
  "finalNote": false,                          // optional; false turns OFF the "final note" box (on by default for deciders)
  "cropTop": 0,                                // optional px header strip trimmed from crops (per-collage "cropTop" wins)
  "batches": [                                 // optional; collages carry "batch": <id>. Listed order = display order
    {"id": 2, "title": "Batch 2", "note": "…"},
    {"id": 1, "title": "Batch 1 (earlier designs)", "collapsed": true, "note": "…"}   // collapsed = folded; full master loads lazily
  ],
  "clients": [{"name": "Julius", "keyHash": "<sha256 of token>", "role": "decider"},   // roles: decider|advisor|client
              {"name": "Adam",   "keyHash": "…",                  "role": "advisor"}],
  "opinions": [],                              // advisor submissions published for the decider (tools/publish_opinion.py)
  "imageBot": "<agent id>",                    // optional: Grok image bot that made the project (only printed by make_picks_sheet.py; ignore otherwise)
  "legacyOrder": ["collage-1.png"],            // optional: file order older saved drafts used
  "collages": [{
    "file": "collage-24.png",                  // master; display copy = same name .webp
    "options": 7,                              // number of characters side by side
    "label": "Street to Billionaire (yellow)",
    "columns": [0,214,529,…,2172],             // options+1 pixel cut positions (tools/detect_columns.py); equal split if missing
    "part": "peds",                            // "peds" | "statue" (only with "parts")
    "batch": 2,                                // matches batches[].id
    "hidden": true,                            // optional: hidden from clients (admin Hide); omitted = visible
    "cropTop": 116,                            // optional per-collage header trim
    "section": "Heading", "sectionNote": "…"   // optional: starts a titled section; later collages inherit it
  }]
}
```
`projects/projects.json` entries: `{"slug","title","description","hidden"?,"finished"?}` (`hidden` = off the home page and "not available" to clients; `finished` = Finished section).
Keep JSON hand-edits UTF-8 and re-validate: `python3 -c "import json;json.load(open('projects/<slug>/project.json'))"`.

## 6. Add a new project (step by step; only for Hush-approved FINAL collages)
1. Pick a lowercase slug (letters/digits/dashes), e.g. `neon-fox`. `mkdir projects/neon-fox`.
2. Copy the full-quality PNGs in **unchanged**, named **`collage-<n>.png`** (the name MUST start with `collage` — `optimize_display.py` only makes WebPs for files starting with "collage"; statue collages too).
3. Write `projects/neon-fox/project.json` with at least `title`, `description`, `packSize` (or `parts`), and `collages` (`file`, `options`, `label`; add `part`/`batch` as needed).
4. Run (from the repo root):
   `python3 tools/new_project.py neon-fox "Neon Fox" --desc "Short description" --detect [--image-bot <id>] [--force]`
   → creates `neon-fox/index.html` from the template, adds/updates the entry in `projects/projects.json`, re-runs `inject_gate.py` at the current build,
   runs `detect_columns` on every collage (writes `columns`, and `cropTop` when a header strip is found; overlays go to `tools/out/<slug>-<collage>-columns.png`), and builds the WebPs.
   **Look at the overlays**; fix any "LOW CONFIDENCE" collage by editing `columns` by hand (or rerun `python3 tools/detect_columns.py projects/neon-fox/collage-3.png 7 --write --force`).
5. Give each client a link: `python3 tools/add_client.py neon-fox Julius --role decider` and `python3 tools/add_client.py neon-fox Adam --role advisor`
   (prints/saves the link; `--rotate` replaces it). Links are saved in `tools/private/client-links.json` — hand them to Hush only.
6. Check locally (`python -m http.server 8765`, open `/neon-fox/?c=<token>` and test mode `?test=1`), commit, push, verify live.
7. WebP rebuild any time: `python3 tools/optimize_display.py [slug …] [--force] [-q 88]`.
New batch on an existing project: copy new `collage-<next n>.png` files, append them to `collages` with `"batch": <new id>`, add the new batch first in `batches` and collapse older ones, run `python3 tools/detect_columns.py … --write` for each, `python3 tools/optimize_display.py <slug>`, push.

## 7. Roles + reading client picks
* Real submissions are stored by the Worker and emailed. Read them with the Worker API (no Gmail needed):
  `python3 tools/fetch_picks.py` (new real submissions since last run; state in `tools/private/picks-worker-state.json`),
  `--include-test`, `--since <ISO>`, `--meta` (list only), `--no-state`. Payloads are written to `tools/out/worker-picks/<id>.json`, one JSON line per submission is printed.
  Raw HTTP: `curl -H "Authorization: Bearer $(cat PRIVATE-KEYS/picks-read-token.txt)" "https://hush-picks.hushgazer.workers.dev/picks?since=2026-11-01&test=0&limit=50"`.
* Publish a real submission for Hush's admin previews (the "Client picks" block at the top of each project page when signed in as Hush):
  `python3 tools/publish_opinion.py --role decider <payload.json>` (Julius) / `--role advisor` (Adam; also writes `opinions` for Julius to see).
  It refuses `test:true`, newest `submittedAt` wins per client. Then commit `projects/<slug>/submissions.json` (+ `project.json` for advisors) and push.
  Remove a client's record: `python3 tools/publish_opinion.py --project <slug> --remove Adam [--submission]`.
* Picks sheet (full-resolution crops + marked originals): `python3 tools/make_picks_sheet.py payload.json [-o out.png] [--no-marked]`.
* `tools/processed-picks.json` (git-ignored) is a local ledger of what was already processed/sent; keep it updated if you use it.
* If a client can't submit and sends a screenshot of their pick bar, picks can be reconstructed by image-matching the thumbnails to the collage crops (done once for Julius; see the git commit "Super Sonic: Julius's picks (reconstructed from his screenshot…)") — a later real submission supersedes it automatically (newest `submittedAt` wins).

## 8. Payload `hush-picks/v2` (inside `HUSHPICKS_JSON_BEGIN … END`)
`schema, project, projectTitle, clientName, clientTag, clientRole, finalNote?, opinion?, test, submittedAt, picks[{collage,file,option|[opts],selected[],options,imageSize,crop,crops[],part?,note?}], packSize, lineup[{collage,file,option,previewIndex,part}|null], summary, parts?, statueSlots?, statueLineup[]`.
`collage` = position on the page when the client submitted; `file` is the stable key (positions shift when collages are deleted). `null` in `lineup` = empty slot = "remake requested".

## 9. Tests and screenshots (Playwright; no real internet, FormSubmit and Worker are mocked)
Serve the site root on :8765 first (`python -m http.server 8765`), then from the repo root:
```
python3 tools/test_parts.py          # PASSES — super-sonic parts/tabs/batches/final-note/submit failure + outbox (set OUT=<dir> for screenshots; default /workspace/shots is a Linux path)
python3 tools/test_detect_columns.py # PASSES — column detection
python3 tools/test_testmode.py       # needs lion listed in projects.json (see Known issues)
python3 tools/test_who.py            # reads tools/private/client-passwords.json; writes to /workspace/shots (edit `out` on Windows)
python3 tools/test_admin.py          # needs kraken/lion/spiderman listed (see Known issues)
python3 tools/shoot.py               # smoke test + preview-*.png screenshots in the repo root (git-ignored)
```
After a UI change: run `test_parts.py` at minimum, plus a manual look at a project in `?test=1` mode on desktop and a ~390 px wide viewport.

## 10. Known issues (as of 2026-11-29)
1. **`tools/test_admin.py`** asserts the old project count/list (3 projects, `kraken/` present). **`test_testmode.py`, `test_who.py`, `test_admin.py` also depend on `lion`/`kraken`/`spiderman`
   being listed** — Hush delisted them on 2026-11-28, so they now fail (folders still exist; temporarily re-list them locally to run those tests, don't push that). Update the tests to use `super-sonic` when convenient.
2. **`tools/shoot.py` line 79** (`assert pg.is_disabled('#submit')`) fails — pre-existing, stale expectation after the submit UI changed. Not a site bug.
3. **UTF-8 garbling by the admin Worker.** `hush-admin-publish` reads files with `atob()` (Latin-1) without decoding UTF-8, then writes them back, so every admin action
   double-encodes non-ASCII text (e.g. "—" in titles becomes `Ã¢ÂÂ`). It garbled `projects/super-sonic/project.json` on 2026-10-31 and `projects/projects.json` on 2026-11-28 (titles/descriptions).
   Python tools write ASCII-escaped JSON (`\u2014`) so they are fine.
   *Fix in the Worker's `getFile()`*: replace `const content = atob(data.content.replace(/\n/g, ''));` with
   `const bin = atob(data.content.replace(/\n/g, '')); const content = new TextDecoder('utf-8').decode(Uint8Array.from(bin, c => c.charCodeAt(0)));`
   then redeploy. *Repair data*: reload each JSON and repeatedly `s.encode('latin-1').decode('utf-8')` on garbled strings, then `json.dump(..., indent=2)` (ASCII-escaped) and push.
4. Admin "delete project" only delists (files stay); delete-collage removes PNG + WebP.
5. FormSubmit can answer 429 to Cloudflare IPs (why the Worker relay is off) and may delay email; the Worker KV copy is the source of truth.
6. Admin/client passwords are weak/short by default (see §3 security note).

## 11. Quick-start for common tasks
| Task | Do |
|---|---|
| See the site | `python -m http.server 8765` → http://127.0.0.1:8765/ |
| Change text/layout/style | edit `assets/style.css` / `assets/project.js` / templates → `python3 tools/inject_gate.py <build+1>` → test → commit → `git pull --rebase` → push → check live `build.json` |
| Change one project's content | edit `projects/<slug>/project.json` (§5) → validate JSON → push (no build bump) |
| New project / batch | §6 |
| New client link or rotate | `python3 tools/add_client.py <slug> <Name> [--role …] [--rotate]` |
| Client password | `python3 tools/set_client_password.py <Name> <pw>` then `inject_gate.py <build+1>` |
| Admin password | `python3 tools/add_admin.py --password <pw>` then update Worker secret `ADMIN_SIGN_KEY`, bump build (see KEYS.md) |
| Hide/finish/delete project or collage | admin page; or `tools/admin_action.py` |
| Read new picks | §7 |
| Deploy a Worker | §3 |
| Mark a project finished | admin page "Mark finished" or `python3 tools/admin_action.py finish <slug> --push` |
| Verify live deploy | `curl https://hushgazer.github.io/assets/build.json` ; Actions tab of the repo |
