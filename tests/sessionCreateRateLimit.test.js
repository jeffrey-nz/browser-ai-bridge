import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionManager } from "../src/session/index.js";
import { resolveSession } from "../src/routes/ask/sessionHandler.js";
import { cooldownManager } from "../src/session/CooldownManager.js";
import { skipTier } from "../src/routes/ask/tiers.js";

/**
 * ChatGPT's throttle is met while a fresh chat is being opened, so it arrives
 * as a thrown Error from startNewChat (err.rateLimited) — never as a
 * rate-limited turn. resolveSession used to answer "Failed to create session"
 * as a 500 and record nothing, so the next request opened another tab against
 * the same throttled account. Measured on a client that pattern-matched the
 * message to fill the gap: 58 re-probes in one 295-minute run (2026-09-24).
 *
 * sessionManager.createSession is replaced for the test: creating a real
 * session needs a browser, and the behaviour under test starts where it throws.
 */

const original = sessionManager.createSession;
const stub = (err) => {
  sessionManager.createSession = async () => {
    throw err;
  };
};
const restore = () => {
  sessionManager.createSession = original;
};
const reset = () =>
  ["chatgpt", "chatgpt:thinking", "deepseek", "grok"].forEach((l) =>
    cooldownManager.clear(l),
  );

test("a thrown rate limit with no span: 429, retryAfter, and the lane's escalating cooldown", async () => {
  reset();
  const err = new Error("ChatGPT — Too many requests (temporary throttle)");
  err.stalled = true;
  err.rateLimited = true;
  stub(err);
  try {
    const first = await resolveSession(null, "chatgpt", null);
    assert.equal(first.status, 429);
    assert.equal(first.rateLimited, true);
    assert.equal(first.retryAfter, 300);
    assert.match(
      first.error,
      /Failed to create session: ChatGPT — Too many requests/,
    );
    const cd = cooldownManager.state("chatgpt");
    assert.equal(cd.active, true);
    assert.equal(cd.limitStreak, 1);
    assert.equal(
      skipTier("chatgpt").skip,
      true,
      "the tier chain now skips it before opening a tab",
    );

    // The span expired and it was still limited: the second is ten minutes.
    cooldownManager.cooldowns.delete("chatgpt");
    const second = await resolveSession(null, "chatgpt", null);
    assert.equal(second.retryAfter, 600);
    assert.equal(cooldownManager.state("chatgpt").limitStreak, 2);
  } finally {
    restore();
    reset();
  }
});

test("a thrown limit that states its span is honoured exactly", async () => {
  reset();
  const err = new Error("grok: 18 hours 49 minutes before limit is gone");
  err.rateLimited = true;
  err.cooldownSeconds = 18 * 3600 + 49 * 60;
  err.limitNotice = "18 hours 49 minutes before limit is gone";
  stub(err);
  try {
    const r = await resolveSession(null, "grok", null);
    assert.equal(r.status, 429);
    assert.equal(r.retryAfter, 18 * 3600 + 49 * 60);
    const cd = cooldownManager.state("grok");
    assert.equal(cd.source, "stated");
    assert.equal(cd.limitStreak, 0);
    assert.match(cd.reason, /18 hours 49 minutes/);
  } finally {
    restore();
    reset();
  }
});

test("the text alone is enough when a provider forgot the flag", async () => {
  reset();
  stub(new Error("Messages are too frequent. Please try again later."));
  try {
    const r = await resolveSession(null, "deepseek", null);
    assert.equal(r.status, 429);
    assert.equal(cooldownManager.check("deepseek").active, true);
  } finally {
    restore();
    reset();
  }
});

test("the lane is the mode asked for", async () => {
  reset();
  const err = new Error("ChatGPT — Too many requests (temporary throttle)");
  err.rateLimited = true;
  stub(err);
  try {
    await resolveSession(null, "chatgpt", "thinking");
    assert.equal(cooldownManager.check("chatgpt:thinking").active, true);
    assert.equal(cooldownManager.check("chatgpt").active, false);
  } finally {
    restore();
    reset();
  }
});

test("a signed-out or suspended account is not a limit: still a 500, nothing recorded here", async () => {
  reset();
  for (const flag of ["signedOut", "suspended"]) {
    const err = new Error(`${flag}: rate limit wording that must not count`);
    err.rateLimited = true;
    err[flag] = true;
    stub(err);
    try {
      const r = await resolveSession(null, "deepseek", null);
      assert.equal(r.status, 500, flag);
      assert.equal(r.rateLimited, undefined);
      assert.equal(cooldownManager.check("deepseek").active, false, flag);
    } finally {
      restore();
    }
  }
  reset();
});

test("any other creation failure is the 500 it always was", async () => {
  reset();
  stub(new Error("Timeout 15000ms exceeded waiting for the composer"));
  try {
    const r = await resolveSession(null, "chatgpt", null);
    assert.equal(r.status, 500);
    assert.equal(r.retryAfter, undefined);
    assert.equal(cooldownManager.check("chatgpt").active, false);
  } finally {
    restore();
    reset();
  }
});
