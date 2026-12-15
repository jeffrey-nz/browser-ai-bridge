import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "#utils/logger.js";
import { eventBus } from "#web/eventBus.js";

// T-097: `cooldown` is published for all ten PROVIDER_CONFIG keys (health.js's
// buildProvidersPayload) and read by five call sites keyed on an arbitrary
// providerId (askOne.js, executor/stallLoop.js, ask/tiers.js's skipTier(),
// ask/validation.js) — but this class has exactly ONE writer:
// src/ai/gemini/interaction/prompt/errorHandler.js, two call sites, both
// `trigger("gemini", 120)`. For the other nine provider ids, `check()` used to
// return `{active:false}` — not a reading, but what the absence of a writer
// looks like, printed and read as if it were a measurement (41 of 41 recorded
// `"cooldown":false` readings in this repo's own evidence/reports; none of
// them, gemini included, ever the other way).
//
// Same shape health.js:80-92 already documents for `awaitingOperator`, one
// field over from where `cooldown` is published: a caller class (there,
// non-TTY callers; here, nine of ten providers) for whom the field can never
// be anything but its default. WRITABLE_PROVIDERS is that set, named here at
// the flag's own definition site rather than left to be inferred from a grep
// each time someone asks. If a future change gives another provider a real
// writer (T-097 clause 3's skipTier() decision, if it goes that way — chatgpt's
// err.rateLimited or deepseek's isRateLimited feeding this store), add it here
// in the SAME commit: a comment naming a writer set is only worth what its
// currency is worth.
//[[ 2026-09-22: a SECOND writer, as the note above asks for in the same commit.
//   `promptWorkflow._injectAndSendWithRecovery` now calls `trigger()` whenever a
//   page turns out to be showing a suspension notice rather than a composer, for
//   WHICHEVER provider that is — so the writer set is no longer a single name.
//   Measured cause: chat.deepseek.com answered "your account has been suspended
//   until October 1, 2026 09:21" with no composer and no sign-in control. Before
//   this, nothing wrote a cooldown for deepseek, so every turn paid 5 × (15s
//   locator timeout + 120s backoff) to rediscover a block with a stated end date.
//
//   The tri-state contract below is unchanged and still matters: a provider with
//   no writer must read `null`, not `false`. These are the ids that can now be
//   written, and the list is the whole point — adding a provider here without a
//   writer would put back exactly the conflation T-097 removed. Every generic
//   provider is included because the suspension check is in the shared send path
//   and applies to all of them. ]]
//[[ 2026-12-07: two more writers, both for EVERY configured provider — the
//   executor's noteLimit() on any rate-limited turn (stated span or not), and
//   POST /api/providers/:id/outcome, a caller's own verdict on an answer. ]]
export const WRITABLE_PROVIDERS = new Set([
  "gemini",
  "deepseek",
  "kimi",
  "qwen",
  "zai",
  "mistral",
  "perplexity",
  "muse",
  "duck",
  "longcat",
  "chatgpt",
  "copilot",
  "grok",
]);

//[[ A QUOTA BELONGS TO A MODEL, NOT ALWAYS TO A SITE.
//
//   Cooldowns were keyed on the provider id, so a throttle on gemini benched
//   gemini — all of it. But gemini.google.com offers Fast, Thinking and Pro and
//   their quotas are separate: running out of Fast says nothing about whether
//   Thinking will answer. Measured 2026-09-24: with gemini on cooldown, asking
//   for mode "pro" and mode "thinking" were both refused in 0s by the SITE's
//   cooldown, though neither model had been throttled.
//
//   So a cooldown is keyed by lane — provider, or provider:mode when a real mode
//   was asked for. "auto" is not a mode in this sense: it means "whatever the
//   site gives me", which is the site's own default lane.
//
//   The tri-state contract below is unchanged, and the WRITABLE_PROVIDERS test
//   deliberately looks at the BASE provider: gemini:pro is writable exactly when
//   gemini is, and a lane on a provider with no writer must still read `null`
//   rather than a confident `false`. ]]
export function cooldownKey(providerId, mode) {
  const id = String(providerId || "");
  const m = String(mode || "").toLowerCase();
  return m && m !== "auto" ? `${id}:${m}` : id;
}

/** The site a lane runs on — what WRITABLE_PROVIDERS is keyed by. */
export function baseProvider(key) {
  const at = String(key || "").indexOf(":");
  return at < 0 ? String(key || "") : String(key).slice(0, at);
}

//[[ A LIMIT THAT OUTLIVES ITS OWN COOLDOWN WAS NOT A FIVE-MINUTE LIMIT.
//
//   A span the provider STATES is a measurement and has always been honoured
//   (usageLimit.js and timedHold.js parse those). A limit that states no span
//   used to record nothing here, on the grounds that an invented constant is not
//   a measurement. The cost of recording nothing, measured on a client that
//   filled the gap with a flat five minutes (reader-scripts, tl-en/learn-tagalog,
//   2026-09-24): chatgpt rate-limited 58 times inside a 295-minute run — it was
//   throttled essentially the whole time, and the client re-probed it 58 times
//   to rediscover that, each probe a fresh tab against the very account that was
//   already being told it asked too often.
//
//   The escalation is not an invented constant either. Each doubling is a
//   recorded observation: the previous span expired, the provider was asked
//   again, and it was still limited — so the previous span was demonstrably too
//   short. 5 → 10 → 20 → 40 → 60 minutes, capped at ChatGPT's own unit (its
//   notice is worded in hours), and reset by the first answer the lane gives. A
//   span the provider states always wins and clears the streak. ]]
export const UNSTATED_LIMIT_BASE_S = 5 * 60;
export const UNSTATED_LIMIT_MAX_S = 60 * 60;

//[[ THE SECOND WAY A PROVIDER BECOMES USELESS, AND THE ONE NOTHING HERE CAN SEE.
//
//   A rate limit announces itself. The other failure is silent: the provider
//   answers promptly with something the caller cannot use, every time, because
//   of how that site renders THIS SHAPE of answer. Measured 2026-09-24 on one
//   chapter of a textbook (the longest JSON that pipeline asks for): qwen
//   renders long code blocks in a virtualised viewport that mounts only the
//   visible rows, so the DOM never holds the whole answer; zai streamed JSON
//   with unescaped quotes inside its strings. Neither is transient and neither
//   is a rate limit; the caller retried both for over an hour while chatgpt
//   answered the identical prompt in 61 s.
//
//   The bridge cannot judge a caller's JSON, so the caller reports the verdict
//   (POST /api/providers/:id/outcome) and the bench lives here, where every
//   caller and the health endpoint share it. Three consecutive unusable answers
//   bench the lane for 10 minutes; a lane that comes back and fails the same
//   way again is benched for twice as long (measured: qwen and zai each benched
//   three times over one chapter, 18 turns spent rediscovering a structural
//   fault); ONE usable answer resets both counts, so a provider that is fine
//   for short prompts and hopeless for long ones stays available for the short
//   ones. ]]
export const STRUCTURAL_STRIKES = 3;
export const STRUCTURAL_BENCH_BASE_S = 10 * 60;
export const STRUCTURAL_BENCH_MAX_S = 2 * 60 * 60;

//[[ A RESTART USED TO FORGET THAT A PROVIDER WAS OUT FOR THE AFTERNOON.
//
//   Everything above is learned by being wrong: each step of a streak or a
//   bench cost a wasted turn. It all lived in memory, so restarting the bridge
//   threw it away and the next run paid the same tuition again. Watched on
//   2026-09-24: chatgpt had climbed to limit #3 (20 min) when a restart reset it,
//   and the run re-probed a provider already known to be out at 5 minutes and
//   again at 10.
//
//   So the state is written to a small JSON file after every change and read
//   back at start-up. A streak, bench or strike whose last event is older than
//   MEMORY_MS is dropped on restore: a quota window that lapsed hours ago says
//   nothing about now — the file is a memory of this afternoon, not a verdict
//   carried into tomorrow. Every read and write is wrapped: a missing,
//   unreadable, corrupt or unwritable file must never stop the bridge. ]]
export const MEMORY_MS = 2 * 60 * 60 * 1000;
const STATE_VERSION = 1;

/**
 * Where the state lives. `COOLDOWN_STATE_FILE` names it; `none` (or `off`)
 * disables persistence. Unset: `~/.browser-ai-bridge/cooldowns.json`, beside
 * the Chrome profile whose accounts the cooldowns describe — except under
 * NODE_ENV=test, where nothing is written unless a test names a file, so the
 * suite can never leave a bench on the real bridge.
 */
export function defaultStateFile(env = process.env) {
  const set = env.COOLDOWN_STATE_FILE;
  if (set !== undefined && set.trim() !== "") {
    const v = set.trim();
    return /^(none|off|0|false)$/i.test(v) ? null : path.resolve(v);
  }
  if (env.NODE_ENV === "test") return null;
  return path.join(os.homedir(), ".browser-ai-bridge", "cooldowns.json");
}

/** Text that a thrown error carries when a provider refused for pacing. */
export const RATE_LIMIT_TEXT_RE =
  /too many requests|rate.?limit|temporary throttle|messages? (?:are|is) too frequent|(?:usage|message|daily|hourly) limit/i;

function describeSpan(seconds) {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

function freshLane() {
  return {
    limitStreak: 0,
    lastLimitAt: null,
    lastLimitSeconds: null,
    benches: 0,
    lastBenchAt: null,
    strikes: [],
    lastStrikeAt: null,
    // What set the current cooldown: "stated" (the provider said how long),
    // "escalation" (our guess for an unstated limit), "bench" (a caller's
    // verdict), or null (a plain trigger()).
    source: null,
  };
}

export class CooldownManager {
  /**
   * @param {{ file?: string|null, now?: () => number }} [opts]
   *   file — the state file, or null for memory only. Defaults per defaultStateFile().
   *   now  — the clock, injectable so a test can age a memory without sleeping.
   */
  constructor({ file = defaultStateFile(), now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.cooldowns = new Map(); // lane → epoch ms when it lifts
    this.reasons = new Map(); // lane → why, when known
    this.lanes = new Map(); // lane → what has been learned about it
    this._persistWarned = false;
    this.restored = this._restore();
  }

  _lane(key) {
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = freshLane();
      this.lanes.set(key, lane);
    }
    return lane;
  }

  //[[ WHY A COOLDOWN EXISTS IS NOT ALWAYS "TO PREVENT UI BANS".
  //   That was true when gemini's 120s pacing was the only writer, and the 429
  //   in routes/ask/validation.js still says it to everyone. It is now wrong for
  //   the common case: grok's is a DAILY QUOTA the provider itself declared
  //   ("18 hours 49 minutes before limit is gone"), and telling a caller to
  //   "try again later" without saying it means tomorrow is close to useless.
  //   The reason is optional so every existing trigger() call is unchanged. ]]
  trigger(providerId, seconds, reason = null, { source = null } = {}) {
    const unlockTime = this.now() + seconds * 1000;
    this.cooldowns.set(providerId, unlockTime);
    if (reason) this.reasons.set(providerId, reason);
    else this.reasons.delete(providerId);
    this._lane(providerId).source = source;
    logger.warn(
      `[Cooldown] ${providerId} placed on cooldown for ${seconds}s (until ${new Date(unlockTime).toLocaleTimeString()})` +
        (reason ? ` — ${reason}` : ""),
    );
    eventBus.emit("sync_event", {
      type: "provider_cooldown",
      provider: providerId,
      active: true,
      remainingSeconds: seconds,
      until: unlockTime,
      ...(reason ? { reason } : {}),
    });
    this._persist();
  }

  /**
   * Lift a cooldown early (a captcha the owner solved, an operator's DELETE)
   * and forget what was learned about the lane: it is the "start fresh" button.
   */
  clear(providerId) {
    const had = this.cooldowns.has(providerId) || this.lanes.has(providerId);
    if (!had) return;
    this.cooldowns.delete(providerId);
    this.reasons.delete(providerId);
    this.lanes.delete(providerId);
    logger.info(`[Cooldown] ${providerId} cooldown lifted`);
    eventBus.emit("sync_event", {
      type: "provider_cooldown",
      provider: providerId,
      active: false,
      remainingSeconds: 0,
    });
    this._persist();
  }

  check(providerId) {
    // T-097: tri-state, same rule health.js's own LOADED_TREE_DIRTY already
    // follows — `null` for unmeasurable (no writer exists for this provider
    // at all), `false` for measured-and-clear, `true` for on cooldown. A
    // provider outside WRITABLE_PROVIDERS can never have an entry in
    // `this.cooldowns` (nothing calls trigger() for it), so returning `false`
    // here would be indistinguishable from a real, measured "not on cooldown
    // right now" — exactly the conflation this ticket exists to end.
    if (!WRITABLE_PROVIDERS.has(baseProvider(providerId))) {
      return { active: null, remainingSeconds: null };
    }

    const unlockTime = this.cooldowns.get(providerId);
    if (!unlockTime) return { active: false, remainingSeconds: 0 };

    const remainingMs = unlockTime - this.now();
    if (remainingMs > 0) {
      return {
        active: true,
        remainingSeconds: Math.ceil(remainingMs / 1000),
        until: unlockTime,
        ...(this.reasons.has(providerId)
          ? { reason: this.reasons.get(providerId) }
          : {}),
      };
    } else {
      this.cooldowns.delete(providerId);
      this.reasons.delete(providerId); // a lapsed reason must not outlive it
      eventBus.emit("sync_event", {
        type: "provider_cooldown",
        provider: providerId,
        active: false,
        remainingSeconds: 0,
      });
      return { active: false, remainingSeconds: 0 };
    }
  }

  isCoolingDown(providerId) {
    return this.check(providerId).active;
  }

  remainingSeconds(providerId) {
    // T-097: no `?? 0` fallback — `check()` already returns a real 0 for a
    // writable-but-clear provider, so the only thing `?? 0` could still be
    // catching here is the unmeasurable `null`, and coercing that to 0 would
    // reintroduce the exact conflation `check()` was just changed to end.
    return this.check(providerId).remainingSeconds;
  }

  /**
   * Everything known about a lane: check()'s reading plus what has been
   * learned. Same tri-state rule — every field is null for a lane whose
   * provider has no writer.
   */
  state(providerId) {
    const cd = this.check(providerId);
    if (cd.active === null) {
      return {
        ...cd,
        reason: null,
        source: null,
        limitStreak: null,
        lastLimitSeconds: null,
        benches: null,
        strikes: null,
        strikeReasons: null,
      };
    }
    const lane = this.lanes.get(providerId) || freshLane();
    return {
      ...cd,
      reason: cd.reason ?? null,
      source: cd.active ? lane.source : null,
      limitStreak: lane.limitStreak,
      lastLimitSeconds: lane.lastLimitSeconds,
      benches: lane.benches,
      strikes: lane.strikes.length,
      strikeReasons: [...lane.strikes],
    };
  }

  /**
   * A rate limit was met on this lane. With `seconds` (the provider stated its
   * own span) the cooldown is exactly that long and the streak is cleared.
   * Without, the span escalates: 5, 10, 20, 40, 60 minutes, one step per limit
   * met since the lane last answered.
   */
  noteLimit(providerId, { seconds = null, reason = null } = {}) {
    const lane = this._lane(providerId);
    if (Number.isFinite(seconds) && seconds > 0) {
      lane.limitStreak = 0;
      lane.lastLimitSeconds = null;
      lane.lastLimitAt = this.now();
      this.trigger(providerId, seconds, reason, { source: "stated" });
      return { seconds, stated: true, streak: 0, previousSeconds: null };
    }
    const streak = lane.limitStreak + 1;
    const previousSeconds = lane.lastLimitSeconds;
    const span = Math.min(
      UNSTATED_LIMIT_BASE_S * 2 ** (streak - 1),
      UNSTATED_LIMIT_MAX_S,
    );
    lane.limitStreak = streak;
    lane.lastLimitSeconds = span;
    lane.lastLimitAt = this.now();
    const why =
      (reason ? `${reason} — ` : "") +
      `no span stated; limit #${streak}` +
      (previousSeconds
        ? `, still limited when the last ${describeSpan(previousSeconds)} expired`
        : "");
    this.trigger(providerId, span, why, { source: "escalation" });
    return { seconds: span, stated: false, streak, previousSeconds };
  }

  /**
   * The lane delivered an answer, so whatever limit it was under has lifted:
   * the streak restarts at the base, and a cooldown that was only our guess for
   * an unstated limit is lifted now rather than left refusing callers for a
   * provider that is demonstrably answering. A stated span, a bench and a
   * captcha hold are left alone — an answer inside gemini's 120 s pacing window
   * does not make the pacing window wrong. Strikes and benches are the caller's
   * verdicts (noteOutcome) and are not touched here.
   */
  noteAnswered(providerId) {
    const lane = this.lanes.get(providerId);
    if (!lane) return;
    lane.limitStreak = 0;
    lane.lastLimitSeconds = null;
    if (lane.source === "escalation" && this.cooldowns.has(providerId)) {
      this.cooldowns.delete(providerId);
      this.reasons.delete(providerId);
      lane.source = null;
      logger.info(
        `[Cooldown] ${providerId} answered — lifting the cooldown guessed for its unstated limit`,
      );
      eventBus.emit("sync_event", {
        type: "provider_cooldown",
        provider: providerId,
        active: false,
        remainingSeconds: 0,
      });
    }
    this._persist();
  }

  /**
   * A caller's verdict on an answer this lane gave. `usable: true` resets the
   * strikes, the bench history and the limit streak (it answered, usably).
   * `usable: false` is a strike; STRUCTURAL_STRIKES in a row bench the lane,
   * for twice as long each time it happens again.
   */
  noteOutcome(providerId, { usable, reason = null } = {}) {
    const lane = this._lane(providerId);
    if (usable) {
      lane.strikes = [];
      lane.lastStrikeAt = null;
      lane.benches = 0;
      lane.lastBenchAt = null;
      if (lane.source === "bench" && this.cooldowns.has(providerId)) {
        // The caller got a usable answer out of it (a pinned session, or a
        // bench that expired a moment ago): the verdict the bench rested on
        // no longer holds.
        this.cooldowns.delete(providerId);
        this.reasons.delete(providerId);
        lane.source = null;
      }
      this.noteAnswered(providerId); // persists
      return { usable: true, strikes: 0, benches: 0, benched: false };
    }
    const why = String(reason || "unusable answer").slice(0, 200);
    lane.strikes.push(why);
    lane.lastStrikeAt = this.now();
    if (lane.strikes.length < STRUCTURAL_STRIKES) {
      this._persist();
      return {
        usable: false,
        strikes: lane.strikes.length,
        benches: lane.benches,
        benched: false,
      };
    }
    //[[ THREE STRIKES ARE OFTEN THREE DIFFERENT THINGS. Naming only the third
    //   ("refused the request") when the other two were provider errors sends
    //   the reader to the wrong fix, so the reason is a tally of all three. ]]
    const tally = new Map();
    for (const r of lane.strikes) tally.set(r, (tally.get(r) || 0) + 1);
    const breakdown = [...tally.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([r, n]) => (tally.size > 1 ? `${n} ${r}` : r))
      .join("; ");
    lane.strikes = [];
    lane.benches += 1;
    lane.lastBenchAt = this.now();
    const seconds = Math.min(
      STRUCTURAL_BENCH_BASE_S * 2 ** (lane.benches - 1),
      STRUCTURAL_BENCH_MAX_S,
    );
    this.trigger(
      providerId,
      seconds,
      `${STRUCTURAL_STRIKES} unusable answers in a row (${breakdown}) — bench #${lane.benches}` +
        (lane.benches > 1 ? ", it failed again after the last one" : "") +
        "; not a rate limit",
      { source: "bench" },
    );
    return {
      usable: false,
      strikes: 0,
      benches: lane.benches,
      benched: true,
      seconds,
    };
  }

  // Returns snapshot of all providers (active or not) for the health endpoint.
  snapshot(providerIds) {
    return providerIds.reduce((acc, id) => {
      acc[id] = this.check(id);
      return acc;
    }, {});
  }

  /** Every lane with a reading: the given default lanes plus any mode lane seen. */
  lanesSnapshot(providerIds = []) {
    const keys = new Set([
      ...providerIds,
      ...this.cooldowns.keys(),
      ...this.lanes.keys(),
    ]);
    const out = {};
    for (const key of [...keys].sort()) out[key] = this.state(key);
    return out;
  }

  // ---- persistence -------------------------------------------------------

  _restore() {
    const result = { file: this.file, cooldowns: 0, lanes: 0 };
    if (!this.file) return result;
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return result; // no file, unreadable, or corrupt — start clean, say nothing
    }
    const now = this.now();
    const lanes =
      saved && typeof saved === "object" && saved.lanes
        ? Object.entries(saved.lanes)
        : [];
    const fresh = (at) => Number.isFinite(at) && now - at < MEMORY_MS;
    for (const [key, s] of lanes) {
      if (!s || typeof s !== "object") continue;
      const lane = freshLane();
      let kept = false;
      if (Number.isFinite(s.until) && s.until > now) {
        this.cooldowns.set(key, s.until);
        if (typeof s.reason === "string" && s.reason) {
          this.reasons.set(key, s.reason);
        }
        lane.source = typeof s.source === "string" ? s.source : null;
        result.cooldowns += 1;
        kept = true;
      }
      if (
        fresh(s.lastLimitAt) &&
        Number.isFinite(s.limitStreak) &&
        s.limitStreak > 0
      ) {
        lane.limitStreak = s.limitStreak;
        lane.lastLimitAt = s.lastLimitAt;
        lane.lastLimitSeconds = Number.isFinite(s.lastLimitSeconds)
          ? s.lastLimitSeconds
          : null;
        kept = true;
      }
      if (fresh(s.lastBenchAt) && Number.isFinite(s.benches) && s.benches > 0) {
        lane.benches = s.benches;
        lane.lastBenchAt = s.lastBenchAt;
        kept = true;
      }
      if (
        fresh(s.lastStrikeAt) &&
        Array.isArray(s.strikes) &&
        s.strikes.length
      ) {
        lane.strikes = s.strikes
          .filter((r) => typeof r === "string")
          .slice(0, STRUCTURAL_STRIKES);
        lane.lastStrikeAt = s.lastStrikeAt;
        kept = lane.strikes.length > 0 || kept;
      }
      if (kept) {
        this.lanes.set(key, lane);
        result.lanes += 1;
      }
    }
    if (result.lanes) {
      logger.info(
        `[Cooldown] restored ${result.lanes} lane(s) from ${this.file}` +
          (result.cooldowns ? `, ${result.cooldowns} still cooling down` : ""),
      );
    }
    return result;
  }

  _serialise() {
    const now = this.now();
    const keys = new Set([...this.cooldowns.keys(), ...this.lanes.keys()]);
    const out = {};
    for (const key of keys) {
      const lane = this.lanes.get(key) || freshLane();
      const until = this.cooldowns.get(key);
      const entry = {};
      if (Number.isFinite(until) && until > now) {
        entry.until = until;
        if (this.reasons.has(key)) entry.reason = this.reasons.get(key);
        if (lane.source) entry.source = lane.source;
      }
      if (lane.limitStreak > 0) {
        entry.limitStreak = lane.limitStreak;
        entry.lastLimitAt = lane.lastLimitAt;
        entry.lastLimitSeconds = lane.lastLimitSeconds;
      }
      if (lane.benches > 0) {
        entry.benches = lane.benches;
        entry.lastBenchAt = lane.lastBenchAt;
      }
      if (lane.strikes.length) {
        entry.strikes = lane.strikes;
        entry.lastStrikeAt = lane.lastStrikeAt;
      }
      if (Object.keys(entry).length) out[key] = entry;
    }
    return { version: STATE_VERSION, savedAt: now, lanes: out };
  }

  _persist() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // Written whole and renamed into place, so a reader (another bridge on
      // the same profile, or this one restarting) never sees half a file.
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this._serialise(), null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      if (!this._persistWarned) {
        this._persistWarned = true;
        logger.warn(
          `[Cooldown] cannot write ${this.file} (${err.message}) — cooldowns will not survive a restart`,
        );
      }
    }
  }
}

export const cooldownManager = new CooldownManager();
