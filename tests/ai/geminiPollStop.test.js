import test from "node:test";
import assert from "node:assert/strict";
import { pollUntil } from "#utils/poller.js";
import { pollStop } from "#ai/gemini/interaction/prompt/poll/waiter.js";

test("Gemini's poll verdicts (a refusal, a stall) end the poll at once, not at its deadline (2026-11-30)", async () => {
  for (const verdict of ["ERROR_13", "TIMEOUT"]) {
    const t0 = Date.now();
    await assert.rejects(
      pollUntil(
        async () => {
          throw pollStop(verdict);
        },
        { timeoutMs: 5000, pollIntervalMs: 50 },
      ),
      (e) => e.message === verdict,
    );
    assert.ok(Date.now() - t0 < 1000, `${verdict} took ${Date.now() - t0} ms`);
  }
});
