# PR #4 — cooldowns remember, escalate, and take a caller's verdict: live check

2026-12-07, Mac mini. Branch `cooldown-memory` at `db21079c`, run on port 3340 against the
production Chrome (CDP 9222) while the production bridge kept serving on :3334. Tab sweeping
on the test instance was off (`TAB_SWEEP_INTERVAL_MS=3600000`) so it could not touch the
production bridge's tabs; its state file was `/tmp/cooldown-live/cooldowns.json`.

## Start-up

```
status ready commit db21079c dirty False
{'kimi': (False, 0, 0, 0), 'qwen': (False, 0, 0, 0), ... 'gemini': (False, 0, 0, 0), ...}
```

(`cooldown`, `limitStreak`, `strikes`, `benches` per provider: every lane clear, nothing to restore.)

## Real prompts through the branch (reader-scripts `bridge:health`, "reply PONG")

```
ok    gemini      48.5s  "PONG"
FAIL  deepseek  500: DeepSeek page was closed during submission — caller must recreate session  [174s]
ok    grok        76.5s  "PONG"  SLOW — over a minute to answer
```

deepseek's failure is not the branch's. Two causes, both in the logs:

- the PRODUCTION bridge's janitor closed the test instance's deepseek tab as an orphan —
  a provider tab it did not open, with no session or pool entry of its own, past the 150 s grace:
  `bridge-images.log 07:26:14  [Tabs] Tidied 1 (pages 5 → 10): orphan deepseek tab (no session
  or pool entry for 180s)`. gemini and grok answered inside the grace; deepseek did not.
  Two bridges on one Chrome cannot both run a janitor; PR #1's check turned both off.
- deepseek was showing a guest page: `07:24:54 [Blocked] DeepSeek appears to be SIGNED OUT`.
  The same probe against the production bridge (main, `9607d6c8`) also failed:
  `FAIL deepseek no reply in 300s — the bridge is still waiting on the tab [342s]`.

The signed-out answer exercised the new exclusion: `promptWorkflow` returned
`rateLimited: true, signedOut: true`, and the executor recorded NO cooldown for it —
no `[Cooldown] deepseek` line in the log, and afterwards:

```
deepseek lane: {'active': False, 'limitStreak': 0, 'strikes': 0}
gemini lane:   {'active': False, 'limitStreak': 0}   grok: False
```

## A caller's verdict benches a lane, and every reader sees it

```
POST /api/providers/qwen/outcome {"usable":false,"reason":"invalid JSON"}
→ {"strikes":1,"benches":0,"benched":false,"cooldown":{"active":false,"remainingSeconds":0}}
POST … {"usable":false,"reason":"invalid JSON"}
→ {"strikes":2,"benches":0,"benched":false,…}
POST … {"usable":false,"reason":"cut off mid-document"}
→ {"strikes":0,"benches":1,"benched":true,"seconds":600,
   "cooldown":{"active":true,"remainingSeconds":600,"until":1796589398532,
   "reason":"3 unusable answers in a row (2 invalid JSON; 1 cut off mid-document) — bench #1; not a rate limit"}}

GET /api/ping  providers.qwen
→ {'cooldown': True, 'cooldownSeconds': 600, 'cooldownReason': '3 unusable answers in a row (…) — bench #1; not a rate limit',
   'limitStreak': 0, 'strikes': 0, 'benches': 1}

GET /api/providers/cooldowns  (lanes with anything recorded)
→ {'qwen': {'active': True, 'remainingSeconds': 600, 'source': 'bench', 'benches': 1, 'strikes': 0, …}}

POST /api/providers/skynet/outcome   → 400 {"error":"Unknown provider specified: skynet"}
POST /api/providers/qwen/outcome {"usable":"no"} → 400 {"error":"usable must be true or false"}
```

The state file after the bench:

```json
{ "version": 1, "savedAt": 1796588798570,
  "lanes": { "qwen": { "until": 1796589398532,
    "reason": "3 unusable answers in a row (2 invalid JSON; 1 cut off mid-document) — bench #1; not a rate limit",
    "source": "bench", "benches": 1, "lastBenchAt": 1796588798532 } } }
```

## The bench survives a restart

```
before restart: qwen cooldownSeconds=222
SIGTERM, start again (same COOLDOWN_STATE_FILE)
bridge-b.log: [Cooldown] restored 1 lane(s) from /tmp/cooldown-live/cooldowns.json, 1 still cooling down
after restart: commit db21079c qwen cooldown True seconds 189 benches 1 reason "3 unusable answers in a row (2 invalid J…"
```

## Lifting it

```
DELETE /api/providers/qwen/cooldown
→ {"success":true,"provider":"qwen","lane":"qwen","lifted":true,"cooldown":{"active":false,"remainingSeconds":0}}
after delete: cooldown False benches 0
state file: { "version": 1, "savedAt": 1796589210057, "lanes": {} }
```

The test instance was then stopped; the production bridge on :3334 answered `ready` throughout.
