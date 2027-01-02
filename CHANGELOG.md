# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `/api/ping` reports `sessionCreation`, with `wedged: true` when no session can be
  opened for any provider. A bridge in that state used to answer `ready`.

### Fixed

- A session whose tab never finished opening held its provider's queue for ever, so
  every later request for that provider timed out until a restart. It now gives up
  after five minutes, and a tab that opens later is closed.
- A bridge attached to a shared Chrome could kill it when a busy machine made it miss
  a probe, along with every program connected to it, the bridge included. A browser
  named by `CDP_URL` is now never killed: if it stops answering, the bridge reports
  its PID and leaves it running. Without `CDP_URL`, only the process listening on the
  port is killed, not its clients.
- Starting on a port an old bridge still held also killed every program connected to
  that bridge. Only the old bridge is stopped now.

## [2.1.1] - 2026-12-29

Fixes only: wrong or lost replies from ChatGPT and Gemini, and two checks that
misread a page or a usage limit.

### Fixed

- The sign-in check no longer reads Duck.ai as unreadable. The page keeps a
  hidden search box ahead of its composer, and only the first box was looked at;
  any box on screen now counts, for every provider.
- Gemini: a ```json reply is read from its source. Gemini now draws JSON as a
  tree, and the visible text ("Tree { Copy path word : …") parsed as nothing,
  so every JSON answer was retried and thrown away. The code element is read
  when there is one, else the block's own "Copy code" button, caught in the
  page without touching the clipboard.
- A request that was waiting its turn when a site said it was out of quota no
  longer opens that site again: it is refused with a 429 and `retryAfter`.
  `POST /api/sessions` now honours a cooldown too.
- ChatGPT: a reply the page has already shown is never returned as the answer to
  the next prompt. In a long thread, where old turns leave the page, one old
  reply could come back for every later question.

## [2.1.0] - 2026-12-28

Update for the security fix: until now a web page open on the same machine could
send commands to the bridge. Also new: a dashboard, three providers, cooldowns
that survive a restart, and current versions of every dependency.

### Security

- The API now refuses requests from web pages. It bound to 127.0.0.1, but any
  page open in a browser on the same machine could still POST a plain HTML form
  to it, with no CORS preflight: `/api/devserver` runs its `command` through a
  shell, and `/api/evaluate` runs a script in the signed-in Chrome. A request
  whose `Origin` is not a loopback origin, or whose `Host` is not a loopback
  name (DNS rebinding), now gets `403` before its body is read. Callers that
  send no `Origin` (curl, the Node client, agents) and the dashboard are
  unaffected. `BRIDGE_ALLOWED_HOSTS` adds hostnames for a proxy or tunnel.
- The packages the bridge runs on are current (thanks to @marcelobregoli, #1):
  Express 5, Helmet 8, Pino 10 and Playwright 1.65. `npm audit` finds nothing;
  on the 2.0.0 lockfile it reports four packages, one of them critical.

### Added

- **A dashboard** at `/dashboard`, in a window of its own: which providers are
  signed in, what is being answered now, a live feed, the machine's memory, and
  settings, with an on/off switch per provider. `DASHBOARD_TAB=0` turns it off.
- `muse`: Meta's Muse (muse.ai) as a generic provider, one continuing
  conversation in one tab. It needs a Meta Account.
- Captchas are detected and hold the provider off. With `SOLVE_CAPTCHAS=owner`
  the bridge brings the tab to you to solve; it never solves one itself.
- `GEMINI_ACCOUNT` picks which signed-in Google account Gemini uses.
- Startup logs who is signed in, and who is not and why, instead of assuming
  every provider is ready.
- `duck` (duck.ai) and `longcat` (longcat.chat) as generic providers. Neither
  needs an account: both answered a fenced-json prompt through `/api/ask`
  signed out on 2026-12-12. Duck.ai offers six free models (its picker
  defaulted to GPT-6 Luna); LongCat is Meituan's. Prompt
  limits: 15,000 characters for Duck.ai, which refuses over 16,000, and a
  provisional 30,000 for LongCat.
- A one-button "what's new" splash over the composer (grok's "Grok is now more
  powerful", 2026-12-12) is acknowledged once. A dialog that names terms,
  consent, cookies, a plan, payment or sign-in still stops the turn, and
  Accept, Agree and Continue are never pressed.
- **Cooldowns remember.** `CooldownManager` writes every lane's cooldown, its
  reason, the limit streak, strikes and benches to a small JSON file after each
  change (`~/.browser-ai-bridge/cooldowns.json`; `COOLDOWN_STATE_FILE` names
  another, `none` disables it) and reads it back at start-up, so a restart no
  longer resets a provider known to be out for the afternoon to a five-minute
  guess. A memory older than two hours is dropped on restore; a corrupt or
  unwritable file is logged once and never stops the bridge. Nothing is written
  under `NODE_ENV=test` unless a test names a file.
- **A rate limit that states no span escalates** instead of recording nothing:
  5 → 10 → 20 → 40 → 60 minutes, one step per limit met since the lane last
  answered, reset by the first answer. A span the provider states still wins and
  clears the streak. Measured cost of the gap, on a client that filled it with a
  flat five minutes: chatgpt re-probed 58 times inside one 295-minute run.
- **`POST /api/providers/:id/outcome`** `{ usable, reason?, mode? }`: a caller's
  verdict on an answer, the one judgement the bridge cannot make itself. Three
  unusable answers in a row bench the lane for 10 minutes, twice as long each
  time it happens again (cap 2 h); one usable answer resets it. Callers on one
  bridge now share one bench, and `/api/ping` shows it.
- `GET /api/providers/cooldowns` (every lane, mode lanes included) and
  `DELETE /api/providers/:id/cooldown[?mode=]` (lift it and forget the history).
  The JS client gained `reportOutcome()`, `cooldowns()` and `clearCooldown()`.
- `/api/ping`'s `providers.<id>` carries `cooldownReason`, `limitStreak`,
  `strikes` and `benches`, with the same tri-state as `cooldown`.

### Changed

- The example addresses in `tests/geminiUrl.test.js`, `.env.example` and one
  comment in `src/ai/generic/specs.js` are placeholders on `example.com` and
  `example.org`. No behaviour changes.
- Development dependencies only: `npm audit fix` moved four packages that
  eslint pulls in (`cross-spawn` 7.0.6 → 7.1.2, `minimatch` 11.0.9 → 11.0.23,
  `brace-expansion` 5.0.13 → 5.1.6, `@isaacs/nonrecursive-glob-match` 1.1.0 →
  1.1.11). `package.json` is unchanged and nothing the bridge runs moved;
  `npm audit` now finds nothing, with or without dev dependencies.
- A capacity notice that states no wait time (kimi's "Too many people are
  chatting with Kimi") now holds the provider off for 15 minutes, which is
  longer than the executor's whole back-off ladder. It used to set no cooldown,
  so the same provider was asked again in a new chat about every 2 minutes.
- A session that cannot be created because the provider is throttled (ChatGPT's
  "Too many requests" is met while the fresh chat opens, so it arrives as a
  thrown error, never as a rate-limited turn) answers **`429`** with
  `rateLimited: true` and `retryAfter`, records the cooldown on the lane, and is
  skipped by the tier chain — instead of a `500` that recorded nothing. Other
  creation failures are the `500` they were.

### Fixed

- `POST /api/devserver` with a `projectDir` that does not exist no longer
  crashes the bridge: the shell's spawn error had no listener. It now answers
  `400`, as does a missing body or an invalid `port`; a port sent as a string
  (`"5173"`) is used as a number instead of being concatenated into `51730`.
- A composer that is present but covered by a dialog (a terms-of-service
  prompt, a signed-out wall) now fails with a reason that names the dialog and
  says when the page is signed out, for every provider. It used to fail as "the
  composer holds 1 of N characters", which read like a typing bug. The check
  (`composerCover.js`) needs both the element at the composer's centre to be
  something else and a visible modal that does not contain the composer, so a
  placeholder layer or a composer inside a dialog is never reported.
- `npm test` runs on Windows. The script was `NODE_ENV=test node --test`, POSIX
  syntax that cmd.exe refuses ("'NODE_ENV' is not recognized"), so the suite
  never ran there. It is now `scripts/run-tests.mjs`, which sets `NODE_ENV=test`
  itself: the session modules must never load without it in a process that can
  reach the real browser, so the variable is no longer left to the caller's
  shell. All 464 tests pass on Windows.
- A failing log transport no longer kills the bridge. `pino-pretty` runs in a
  worker thread through `thread-stream`; when that worker exits the stream emits
  `error`, and with no listener Node treats it as unhandled and ends the process.
  Seen 2026-09-27 mid-generation: the bridge died with "Error: the worker has
  exited" one line after logging a successful response, with nothing wrong in the
  browser, the providers or the network. Every client lane saw ECONNREFUSED at
  once and a 24-chapter generation stalled. The transport is now built explicitly
  so an error listener can be attached, and a logging failure costs pretty
  printing rather than the service.
- The session pool no longer hands out a standby tab that was closed while it
  sat pooled. A pooled session waits unlocked and unwatched, so its tab can be
  closed underneath it by the GC sweep, by TabJanitor's cap or by a browser
  crash; `acquire()` never checked, so the caller adopted a dead page and its
  first action failed with "Target page, context or browser has been closed",
  logged in the same second as "Fast-booting from warm pool". Measured against
  one client: 78 such failures over 23 chapters, in bursts — 44 of 51 ChatGPT
  submissions in a single hour — and gemini warm-ups failing the same way.
  A dead standby is now discarded and the caller cold boots, as it would have
  done with an empty pool.

## [2.0.0] - 2026-09-25

Everything since 1.0.0: five new providers, `/api/ask-all`, provider tiers,
image attachments, a tab janitor, per-lane cooldowns, and a docs and code tidy-up.

### Breaking changes

- `copilot365` is no longer a provider id; requests naming it get
  `400 Unknown provider specified`.
- `/api/ask` responses drop `messageCount` (it was only ever computed for
  Copilot) and add `turnIndex` and `sessionAgeMs` instead.
- Copilot's prompt limit is 9,500 characters (was 32,000); longer prompts get
  `413`.
- Per-IP rate limiting on `/api/` is gone. The server still binds to
  `127.0.0.1` only.
- Gemini defaults to Flash, not Pro, when no `mode` is given.

### Added

- **Five more providers** — `kimi`, `qwen`, `zai`, `mistral`, `perplexity` — as
  one spec-driven implementation (`src/ai/generic/specs.js`).
- **`POST /api/ask-all`**: one prompt to several providers in parallel, every
  answer returned side by side.
- **Provider tiers**: `providers` / `fallback` on `/api/ask`, or
  `PROVIDER_TIERS` in `.env`, fall through to the next provider on a rate limit
  or cooldown. The reply's `provider` says who answered.
- **Images on `/api/ask`** (`images`), with `imageAttached` and
  `imageAttachedCause` reporting whether the provider actually got the file.
- **Endpoints:** `/api/setup`, `/api/tabs` and `/api/tabs/sweep`,
  `/api/devserver`, `/api/visual-ask`, `/api/image-ask`, `/api/audio-ask`,
  `/api/page-inspect`, `/api/evaluate`, `/api/click`, `/api/wait-for`,
  `/api/ping/warmup`, and, per session, `/evaluate`, `/new-chat` and
  `/extract-image`. The screenshot API gains `/session/:id`, `/sessions`,
  `/monitor` and `/baseline/:id`.
- **npm package:** a `browser-ai-bridge` CLI and a Node client
  (`browser-ai-bridge/client`).
- **`/api/ping`** now returns `503` until setup finishes, and adds
  `loadedCommit`, memory figures, per-provider counts and cooldowns,
  `longRunningSessions`, `attachedPages` and `lastUnexpectedPageCloseAt`.
- **Tab janitor:** caps tabs at `MAX_TABS_PER_PROVIDER` and closes abandoned
  turns, orphan tabs and idle standby tabs. The per-provider session cap is
  enforced atomically.
- **Rate limits and blocked accounts:** cooldowns are kept per lane
  (`provider:mode`) and last as long as the provider says. Usage-limit
  detection covers every provider except Copilot. Suspended and signed-out
  accounts are recognised and skipped.
- `clientTimeoutMs` on `/api/ask` frees the tab once the caller has stopped
  waiting.
- `HEADLESS=offscreen`, `BROWSER_AI_PROVIDERS`, `BROWSER_AI_ASSUME_LOGGED_IN`
  and a "Skip setup" choice. The Chrome profile now persists in
  `~/.browser-ai-bridge/`.
- `npm run audit` covers the generic providers.

### Changed

- Housekeeping: prettier applied to the 26 files CI's format check was failing
  on; unused `express-rate-limit` and `fast-glob` dependencies dropped; the
  reachability gate now treats `npm run` targets under `src/` as entry points
  (so `src/audit/` is no longer allowlisted as "unwired"); spent `tNNN-*.mjs`
  ticket probes moved from `scripts/` to `evidence/`; `scripts/doc-check.mjs`
  made green and added to CI as `npm run check:docs`; README/CLAUDE.md layout
  sections brought in line with `src/`.
- Removed the 7 modules and 7 exports nothing imported; the reachability
  allowlist is now empty. `stopTabJanitor()` now runs at the start of shutdown
  so a sweep cannot race `closeAllSessions()`.
- `BROWSER_AI_PROVIDERS` is parsed by one helper, `parseEnabledProviders()`.
- `.env.example` lists every tunable the code reads, commented out at its
  default.
- Stopping the tab janitor now also blocks `POST /api/tabs/sweep` and waits (up
  to 5s) for a sweep already running. Lockfile bumped by `npm audit fix`.
- Docs: API.md rewritten as a reference (1149 → ~680 lines), corrected against
  the code in 24 places, with a table for the 25 endpoints it never listed; README, CONTRIBUTING and CLAUDE.md fixed where
  they had drifted (provider list, response shapes, Chrome profile path, how to
  add a provider, `audit:fix` behaviour).

### Removed

- Self-healing locators (`src/heal/localHealer.js`). `src/heal/` now only
  captures page context for stall diagnostics. (`POST /api/heal` was documented
  but never registered as a route.)

### Fixed

- A **suspended** provider is now put on cooldown for exactly as long as its own
  notice says, instead of being retried every turn. Measured on
  chat.deepseek.com, 2026-09-22: the page carried no composer, no password field
  and no sign-in control — only "Due to violation of user policies, your account
  has been suspended until October 1, 2026 09:21." and a Contact us link. That is
  neither a rate limit (which clears itself) nor a sign-in wall (which a human
  fixes), and the bridge saw only `locator.waitFor: Timeout`, so it took the
  "recoverable" path and reloaded — 5 attempts × (15s + 120s backoff) ≈ eleven
  minutes per turn, rediscovering a nine-day block every turn.
  `diagnoseBlockedPage()` now tells the three causes apart, parses the stated end
  time, and calls `cooldownManager.trigger()` with the real remaining seconds, so
  the tier chain skips that provider until it actually expires. An unparseable or
  absent end time falls back to one hour rather than being honoured blindly, and
  a date beyond a month is treated as a misparse. As the `WRITABLE_PROVIDERS`
  note requires, that set is expanded in the same change — the writer lives in
  the shared send path, so every configured provider now has one; the tri-state
  contract (no writer reads `null`, never `false`) is unchanged and still tested.
- A signed-out provider is now detected and skipped instead of being reloaded
  and retried. Login is verified once, at startup, and never again, so a session
  that drops mid-run was invisible: the composer never renders, the input locator
  times out, and the error lands in `_injectAndSendWithRecovery`'s "recoverable"
  branch — which reloads the page and retries, the one remedy guaranteed not to
  work on a sign-in wall. Measured 2026-09-22 on a long generation run: DeepSeek
  signed itself out and the turn spent 5 attempts × (15s locator timeout + 120s
  backoff), about **eleven minutes**, before the chain moved on — then met the
  same wall on the next turn. `looksSignedOut()` now checks for this before the
  reload and throws a tagged error, so the executor skips that provider at once
  and the log says plainly that a human needs to log in. Detection requires BOTH
  a visible sign-in control AND the absence of any composer, because a false
  positive would discard a working provider — a signed-in page that merely shows
  a "Sign in" link still has a composer and does not match.
- A single busy tab no longer kills the whole browser. `getBrowserContext`'s
  health check raced its timeout against `pages[0].evaluate(() => 1)` as well as
  `browser.version()`. `pages[0]` is whichever page happens to be first — often a
  provider tab streaming a long answer — and a page whose JS thread is busy does
  not answer `evaluate` until it is free, so the race timed out on a perfectly
  healthy browser and took the hard-reset path: Chrome killed, every other
  in-flight session destroyed with it. Measured on 2026-09-22: **six hard resets
  in one bridge session** during a long generation run, each losing the turn in
  flight. `browser.version()` is answered by the CDP endpoint and does not depend
  on any page, so it alone now decides whether to reset; the page probe is kept
  on its own 2s budget and reported as a stuck _page_, never as a dead browser.
- Kimi capacity modal no longer hangs a turn. Two independent gaps, both behind
  the same symptom — a run sitting on Kimi's "too many requests" notice instead
  of moving to the next provider:
  - `GENERIC_SPECS.kimi.rateLimit` held **one** sentence, the wording kimi.ai
    used in 2026-08. Any rewording silently disabled the per-provider gate, so
    the turn ran out the full 300s completion poll and fell into manual
    recovery. The field now accepts a list (a single string still works) and
    covers the other halves of the same notice. Phrases a model could plausibly
    write in a good answer — "rate limit", "try again later" — are deliberately
    excluded, because this gate reads the whole page and a false positive
    discards a turn that already succeeded.
  - Nothing checked capacity on the **send** path. When the notice arrives as a
    modal it covers the composer, so the send never lands:
    `clickOrFallbackToEnter` burned its four retries and threw a generic
    "failed to trigger send", leaving the provider un-flagged — the tier chain
    could not route around it and the next attempt met the same modal. A failed
    send now asks the page whether it is a capacity refusal, tags the error
    `rateLimited` so `promptWorkflow` hands off cleanly, and dismisses the modal
    so the tab is reusable.
- DeepSeek: `setDeepSeekMode` now always disables the web **Search** toggle. When
  Search was left on (it persists across sessions), DeepSeek augmented replies with
  web results and conversational framing, corrupting strict-JSON responses and
  wasting the turn. Search is now turned off proactively on every prompt.

## [1.0.0] - 2026-04-29

### Added

- Initial public release
- REST API server (`/api/ask`, `/api/sessions`, `/api/ping`, `/api/agent`, `/api/navigate`, `/api/screenshot`, `/api/prompt`)
- Session pooling with per-provider browser tabs
- Support for ChatGPT, Google Gemini, Microsoft Copilot (Personal), Microsoft 365 Copilot (Work), DeepSeek, and xAI Grok
- Interactive provider setup wizard (`npm start`)
- Server-sent events endpoint (`/api/sync`) for real-time sync events
- Audit tool (`npm run audit`) with 5-step motion test for each provider
  - Per-step viewport screenshots saved to `reports/`
  - Locator probe diagnostics on failure
  - `--provider <name>` flag for single-provider targeted runs
  - `--ci` flag for non-interactive CI mode
- Auto-fix tool (`npm run audit:fix`) that generates updated locator suggestions from failure HTML
- Self-healing locator heuristics (`src/heal/localHealer.js`)
- Chrome auto-launch with CDP connection, retry loop, and WSL2 port-release polling
- Graceful shutdown with `R` (re-setup) and `Q`/Ctrl+C hotkeys
- Rate limiting (100 req / 15 min per IP on `/api/`)
- Request timeout disabled for long-running AI generation calls
- Port-in-use recovery: kills stale process and polls until port is released before retry

### Provider-specific notes

- **ChatGPT**: Switched to ProseMirror contenteditable; input uses clipboard paste to avoid 30s timeout
- **Copilot (Personal)**: Uses `Enter` key submission to trigger React's `onKeyDown` handler; doneSignal scoped to AI message element to avoid false positives from user-message copy button
- **Gemini / Copilot 365**: Uses clipboard paste for Quill/Lexical contenteditable editors
- **DeepSeek**: Supports Fast / Expert (DeepThink R1) mode toggle audit step
- **Gemini**: Supports Pro / Thinking / Fast model dropdown audit step

[Unreleased]: https://github.com/jeffrey-nz/browser-ai-bridge/compare/v2.1.1...HEAD
[2.1.1]: https://github.com/jeffrey-nz/browser-ai-bridge/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/jeffrey-nz/browser-ai-bridge/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/jeffrey-nz/browser-ai-bridge/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/jeffrey-nz/browser-ai-bridge/releases/tag/v1.0.0
