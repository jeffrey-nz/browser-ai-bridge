# browser-ai-bridge — Claude Code guide

A local HTTP server that drives logged-in Chrome tabs at ChatGPT, Gemini,
DeepSeek, Grok, Copilot, and five more chat sites (Kimi, Qwen, Z.ai, Mistral,
Perplexity) via Playwright/CDP. It's the **bottom layer**
of a three-repo agent system — see
[dev-agent/ARCHITECTURE.md](https://github.com/jeffrey-nz/dev-agent/blob/master/ARCHITECTURE.md)
for the bigger picture.

Public API and user-facing docs live in [README.md](./README.md) and
[API.md](./API.md). This file is for editing the code.

## Top-level shape

```
src/
├── index.js            # Entry — boots server.js, handles SIGTERM
├── server.js           # Express app, middleware, route registration
├── routes/             # HTTP route handlers
├── ai/                 # One folder per provider (chatgpt, gemini, deepseek, ...)
│   ├── generic/        # Spec-driven providers: one GENERIC_SPECS entry each
│   └── shared/         # Cross-provider helpers (uploadFile, domInteraction)
├── session/            # SessionManager — pool of browser tabs
├── audit/              # Selector-health audit tool (npm run audit)
├── config/             # Provider configs, constraints
├── browser/            # Chrome launch + CDP connection
├── agent/              # /api/agent orchestrator
├── client/             # JS client for the HTTP API (package export ./client)
├── heal/               # capturePageContext for stall diagnostics
├── middleware/         # Express error handling
├── setup/, startup/    # Provider login wizard and its /api/setup state
├── stalls.js           # Stall detection (per-session activity tracker)
└── shims/              # Logger, event bus (SSE), terminal UI — reached via #utils/, #web/, #app/
```

## Hot paths

**`POST /api/ask`** — the route 99% of traffic hits.
[src/routes/ask.js](./src/routes/ask.js) → executes
[`executeAskTurn`](./src/routes/ask/executor/index.js) which:

1. Saves any base64 `images` to temp files (`imageAttachments.js`)
2. Builds the initial prompt with provider-specific constraints
3. Calls [`executeCoreTurn`](./src/routes/ask/executor/coreTurn.js) which
   dispatches to `engine.sendPromptWithFile` (if attachments) or
   `engine.sendPromptAndWait`
4. Handles rate-limit retries, rotation, stalls
5. Cleans up temp files

The engine objects live in `src/ai/<provider>/session.js` and extend
`BaseProvider`.

## How a provider is structured

Each provider directory follows the same pattern (best example: `src/ai/deepseek/`):

```
session.js           # Provider class — sendPromptAndWait, startNewChat, setMode
locators.js          # CSS selectors for input, send, stop, response, etc.
interaction/
├── chat.js          # startNewChat (click "New chat" button)
├── mode.js          # setMode (model/mode switching)
└── prompt/
    ├── index.js     # sendPromptAndWait / sendPromptWithFile: inject, send, wait, extract
    ├── input.js     # Type into editor + upload file
    ├── poll/        # Wait for generation to finish
    └── extract.js   # Pull response text from DOM
```

When adding a new provider, first check whether a `GENERIC_SPECS` entry in
`src/ai/generic/specs.js` is enough; otherwise copy the structure of
`deepseek/` — it's the most complete. CONTRIBUTING.md lists every place a
bespoke provider must be registered.

## Locators — what they are and why they break

The provider sites change their DOM frequently. `locators.js` files hold
the CSS selectors. The **audit tool** verifies them:

```bash
npm run audit                          # all providers
npm run audit -- --provider Gemini     # one
npm run audit -- --ci                  # non-interactive, all providers
```

The audit goes through standard motions (context reset → input injection
→ submission → polling → extraction) plus per-provider extra steps
(model dropdown, mode toggles). Configured in
[src/audit/providers.js](./src/audit/providers.js).

When a provider breaks, run the audit. The failing step name tells you
which locator to update.

## Session lifecycle

`SessionManager` ([src/session/](./src/session/)) maintains a pool of
warm browser tabs per provider (capped by the tab janitor below). Sessions are:

- **created lazily** on first request to that provider
- **reused** across requests (avoids login delay)
- **rotated** when an AI session hits its context limit (triggers
  `injectRotationHandoff` on the new tab so context isn't lost)
- **recycled** when stalled (no activity within threshold)

Stalls are detected via `markActive` / `markInactive` in `stalls.js`.

### Cooldowns — `src/session/CooldownManager.js`

One store, keyed by **lane** (`provider` or `provider:mode`; `cooldownKey()`), read
by every gate (`validation.js`, `askOne.js`, `tiers.js`'s `skipTier`, the executor's
back-off, `/api/ping`). Three rules, each with the measurement that produced it in
the file's own comments:

- a span the provider **states** is honoured exactly (`usageLimit.js`, `timedHold.js`,
  the suspension notice); one it does **not** state escalates 5 → 10 → 20 → 40 → 60 min
  per limit met since the lane last answered (`noteLimit`), and the first delivered
  answer resets it (`noteAnswered`, called at the executor's success return);
- a caller's verdict that an answer was **unusable** (`POST /api/providers/:id/outcome`
  → `noteOutcome`) is a strike; three in a row bench the lane 10 min, doubling each
  repeat. The bridge delivering an answer never clears strikes — only a caller's
  `usable: true` does, or the strikes could never reach three;
- the whole state is **persisted** after every change (`COOLDOWN_STATE_FILE`, default
  `~/.browser-ai-bridge/cooldowns.json`, atomic write) and restored at start-up,
  dropping anything older than two hours. Under `NODE_ENV=test` nothing is written
  unless a test names a file; tests build their own `new CooldownManager({ file, now })`.

`check()` stays tri-state (`null` for a provider outside `WRITABLE_PROVIDERS`), and
`state()` extends it with streak, strikes and benches under the same rule.

### Tab management — `src/session/TabJanitor.js`

One provider tab is the design; the janitor ENFORCES a small, predictable set,
because nothing else did — on 2026-09-13 one Chrome reached 28 pages, 17 of them
chatgpt.com, all registered sessions left by dead clients and abandoned turns (and
many tabs from one account is exactly what earns "Too many requests"). Every
60s it:

- closes the least-recently-used **idle** sessions beyond `MAX_TABS_PER_PROVIDER`
  (default 3; never one used in the last `TAB_IDLE_GRACE_MS`, never a locked one);
- closes **abandoned turns** — locked, caller disconnected (`session.clientGone`,
  set in ask.js on req "close"), lock older than `ABANDONED_TURN_MS`;
- closes **orphan provider tabs** (no session or pool entry) only after
  `TAB_ORPHAN_GRACE_MS` (150s) — a session being created opens its page before it
  is registered;
- closes **standby pool tabs** unused for `TAB_POOL_IDLE_MS` (10m) while their
  provider has no sessions; and surplus blank tabs.

It **never touches a page that isn't an AI provider's** (App Store Connect, itch,
anything a person opened). `GET /api/tabs` shows the census and what it would close;
`POST /api/tabs/sweep` tidies now. Decisions are in the pure `planCleanup()`,
tested in `tests/tabJanitor.test.js`.

**Inherited tabs are never touched either** (`src/browser/inherited.js`, 2026-10-25).
Every page already open when the bridge connects is *inherited* — the janitor cannot
see it, `BaseProvider.initialize` will not adopt or "de-duplicate" it, and connect no
longer closes blank tabs — unless it carries the bridge's provenance mark, a
`sessionStorage` key stamped on every tab the bridge opens or adopts. The Chrome is
shared with other sessions' signed-in tabs, and a provider-domain tab is not proof the
bridge opened it. `GET /api/tabs` reports `inheritedTabs`.

The rate-limit back-off in `executor/index.js` also stops within seconds when the
caller has gone, instead of re-submitting the prompt for up to ~9.5 minutes.

**The janitor starts ONLY from `src/index.js` (`startTabJanitor`), never on import
or construction.** The first wiring started it in `SessionManager`'s constructor, so a
one-off `node -e "import('./src/session/Manager.js')"` smoke test became a second
janitor with an EMPTY registry against the live Chrome and closed 20 of the running
bridge's tabs. Never import the session modules outside `NODE_ENV=test` in a process
that can reach the real browser; a test pins this.

## Common pitfalls

- **Browser changes break locators.** When something fails: run the audit
  first, before debugging logic. The reports under `reports/` and the failure
  snapshots are your starting point. Snapshots are **on the data drive**, at
  `/Volumes/External Drive/<repo>/snapshots` where `<repo>` is the calling process's
  directory (`BRIDGE_SNAPSHOT_DIR` overrides). They fall back to `./snapshots` only
  when the drive is unplugged. By 2026-09-28 they had put 4.2 GB on the system disk.
  Anything new here that writes a file per run follows the same pattern
  (`snapshotDir()` in `src/ai/shared/captureSnapshot.js`).
- **Body parser is 50 MB.** Configured in `server.js` to allow image
  uploads. Don't lower it without auditing the image flow.
- **Don't bundle the pool startup with provider creation.** They've been
  decoupled to prevent tab bloat — see commits `7785ecd`, `1c28d98`.
- **ChatGPT reads are strategy lists** (`CHATGPT_DOM` in `src/ai/chatgpt/locators.js`):
  newest DOM first, then the page's own conversation API
  (`/backend-api/conversation/<id>`) as a DOM-free witness and reader. When a list
  stops matching, a turn fails as `provider DOM changed: <which>` instead of running
  to the poll timeout. Never read with a waiting Playwright locator in a poll loop —
  `innerText()` on a vanished selector waits 30 s per call.
- **Gemini can hold a request for minutes before its first token** (measured ~4.5 min,
  every lane, 2026-10-25; the stream sends `{"37":[n]}` once a minute). The poller
  treats pending-with-no-text as QUEUED with its own budget (`GEMINI_QUEUE_WAIT_MS`,
  default 6 min) and fails as `Gemini queued: …` past it. Watch the tab's network
  (CDP `Network.enable`, read-only) before concluding a provider is dead.
- **`stopBtn` is the truth signal** for generation polling. The "is the
  AI still typing?" check looks for the stop button being visible.
  If a provider re-skins, this locator is the first to verify.
- **Subpath imports** — uses `#ai/...`, `#utils/...`, etc. (declared in
  `package.json#imports`). New top-level folders under `src/` need an
  alias entry.

## Headless / invisible operation

Three modes, controlled by the `HEADLESS` env var:

| `HEADLESS=`       | Chrome flag                       | Notes                                                                                                                                                |
| ----------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| _unset_ (default) | none                              | Regular headful Chrome window. Use during dev.                                                                                                       |
| `true`            | `--headless=new`                  | True headless. **Triggers a Google account-chooser modal on Gemini** that blocks input — avoid for Gemini. Fine for ChatGPT and others if logged in. |
| `offscreen`       | `--window-position=-32000,-32000` | Visible Chrome, positioned off-screen. Sidesteps anti-bot detection entirely. **Use this for autonomous testing against Gemini.**                    |

Tested headless paths (May 2026):

- `HEADLESS=offscreen` + Gemini → 6/6 audit, agent runs ran fibonacci (402s) and balanced-parens (312s) tasks to completion with reviewer approval.
- `HEADLESS=true` + Gemini → blocked by Google account modal even though login state transfers correctly.

## Tests

```bash
npm test       # node --test with NODE_ENV=test, on any OS (scripts/run-tests.mjs)
npm run lint   # eslint: correctness only, prettier owns style
```

Run `npm run lint` before pushing. Its first run found two variables used outside the
block that declared them: a tab claim `authSequence.js` never released, and a
ReferenceError in copilot's `verifyAck`. Neither had a test.

API route validation tests live in `tests/api.test.js`. Integration tests
against real browsers are not feasible in CI — the audit tool plays that
role locally.

## Evidence for live-verified tickets

`reports/*` is gitignored except `reports/vision-probe/*.json` and `*.png`
— it exists for that one probe's own tracked corpus, not as a general
place to commit what a ticket produced while verifying a live change
(a transcript, a before/after `/api/ping` capture, a one-off repro
script). Put that under `evidence/`, named so a reader can tell which
ticket it belongs to (e.g. `evidence/t051-two-turn-transcript.txt`) — it
is not covered by any ignore rule, so a plain `git add` tracks it. A
ticket's artifact quoted only into the crew log is a transcription a
reviewer has to trust; the same file committed under `evidence/` is one
they can open.

Don't name a `.mjs` evidence script so it matches `node --test`'s own
default discovery glob (`*.test.mjs`, `*-test.mjs`, `test-*.mjs`, …) —
`npm test` will pick it up and actually RUN it, main() and all. T-043
committed one as `t043-constraint-test.mjs`; the suite silently started
making six live provider calls on every `npm test`, adding ~155s and
depending on live login state, until the name was caught and changed.

## When something breaks

1. Hit `/api/ping` — confirms server is alive and reports memory.
2. Run `npm run audit -- --provider <name>` — fastest way to see what's
   broken. Chrome is visible unless `HEADLESS` is set, so you can watch it.
3. Check `logs/` and the SSE event stream for stall/cooldown signals.
