import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionManager } from "../src/session/index.js";
import { resolveSession } from "../src/routes/ask/sessionHandler.js";
import { cooldownManager } from "../src/session/CooldownManager.js";

const LANES = ["copilot", "gemini", "gemini:fast"];
const reset = () => LANES.forEach((l) => cooldownManager.clear(l));

/** Stands in for opening the site; needs no browser. */
async function withOpener(open, run) {
  reset();
  const original = sessionManager._createSessionLocked;
  sessionManager._createSessionLocked = open;
  try {
    await run();
  } finally {
    sessionManager._createSessionLocked = original;
    reset();
  }
}

test("requests queued behind the one that meets the limit do not open the site again", async () => {
  let opened = 0;
  await withOpener(
    async () => {
      opened++;
      await new Promise((r) => setTimeout(r, 10));
      cooldownManager.trigger("copilot", 3600, "check back at 11:00am");
      throw Object.assign(new Error("limit"), { rateLimited: true });
    },
    async () => {
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => sessionManager.createSession("copilot")),
      );
      assert.equal(opened, 1);
      const held = results.slice(1).map((r) => r.reason);
      assert.ok(held.every((e) => e.alreadyHeld && e.rateLimited));
      assert.match(held[0].message, /check back at 11:00am/);
    },
  );
});

test("the known limit is answered as a 429 and not counted as a new one", async () => {
  await withOpener(
    async () => assert.fail("the site was opened while held off"),
    async () => {
      cooldownManager.trigger("copilot", 3600, "check back at 11:00am");
      const before = cooldownManager.state("copilot").limitStreak;
      const r = await resolveSession(null, "copilot", null);
      assert.equal(r.status, 429);
      assert.ok(r.retryAfter > 3500 && r.retryAfter <= 3600);
      assert.equal(cooldownManager.state("copilot").limitStreak, before);
    },
  );
});

test("a hold on one mode does not stop another", async () => {
  await withOpener(
    async () => "opened",
    async () => {
      cooldownManager.trigger("gemini:fast", 3600);
      assert.equal(await sessionManager.createSession("gemini"), "opened");
      await assert.rejects(
        sessionManager.createSession("gemini", "fast"),
        /held off/,
      );
    },
  );
});
