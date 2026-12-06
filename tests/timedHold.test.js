import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseTryAgainSeconds,
  detectTimedHold,
  timedHoldError,
} from "../src/ai/shared/timedHold.js";
import { runPromptWorkflow } from "../src/ai/shared/promptWorkflow.js";

const QUICK_CHECK =
  "We're doing a quick check to keep ChatGPT reliable. Try again in 23 minutes.";

test("the stated wait is read in seconds", () => {
  assert.equal(parseTryAgainSeconds(QUICK_CHECK), 23 * 60);
  assert.equal(parseTryAgainSeconds("Try again in 1 hour"), 3600);
  assert.equal(parseTryAgainSeconds("try again in about 30 seconds"), 30);
  assert.equal(parseTryAgainSeconds("Try again later"), null);
  assert.equal(parseTryAgainSeconds("Try again in 400 hours"), null); // implausible
});

test("detectTimedHold answers from the page and tolerates a broken one", async () => {
  assert.deepEqual(
    await detectTimedHold({ evaluate: async () => QUICK_CHECK }),
    {
      seconds: 1380,
      notice: QUICK_CHECK,
    },
  );
  assert.equal(await detectTimedHold({ evaluate: async () => null }), null);
  assert.equal(
    await detectTimedHold({
      evaluate: async () => {
        throw new Error("x");
      },
    }),
    null,
  );
});

test("timedHoldError carries the span the executor records", () => {
  const e = timedHoldError("ChatGPT", { seconds: 1380, notice: QUICK_CHECK });
  assert.equal(e.rateLimited, true);
  assert.equal(e.cooldownSeconds, 1380);
  assert.equal(e.limitNotice, QUICK_CHECK);
});

test("a page asking to wait is returned as rateLimited with its span, never sent into", async () => {
  let injected = false;
  const page = {
    //   detectContextFull passes a regex source string and must find nothing;
    //   detectTimedHold passes no argument and finds the notice.
    evaluate: async (fn, arg) =>
      arg === undefined ? QUICK_CHECK : typeof arg === "string" ? null : false,
    url: () => "https://chatgpt.com/",
    waitForTimeout: async () => {},
    locator: () => ({
      first: () => ({ isVisible: async () => false, count: async () => 0 }),
    }),
    $: async () => null,
    $$: async () => [],
  };
  const res = await runPromptWorkflow(page, "hello", "Test", {
    providerName: "ChatGPT",
    injectText: async () => {
      injected = true;
    },
    clickSend: async () => {},
    waitForCompletion: async () => true,
    extractResponse: async () => "answer",
  });
  assert.equal(injected, false);
  assert.equal(res.ok, false);
  assert.equal(res.rateLimited, true);
  assert.equal(res.cooldownSeconds, 1380);
});
