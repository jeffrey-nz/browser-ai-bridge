import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTEXT_FULL_RE,
  detectContextFull,
  contextFullError,
} from "../src/ai/shared/contextFull.js";
import { runPromptWorkflow } from "../src/ai/shared/promptWorkflow.js";

test("the notices a full conversation shows are recognised", () => {
  for (const s of [
    "Context window full Start a new chat with an automatic summary of this conversation",
    "This conversation is too long. Please start a new one.",
    "You've reached the maximum length for this conversation.",
  ]) {
    assert.ok(CONTEXT_FULL_RE.test(s), s);
  }
  assert.ok(
    !CONTEXT_FULL_RE.test("Directions and Transport: 100 words collected"),
  );
});

test("detectContextFull answers from the page and tolerates a broken one", async () => {
  const notice = "Context window full Start a new chat";
  assert.equal(
    await detectContextFull({ evaluate: async () => notice }),
    notice,
  );
  assert.equal(await detectContextFull({ evaluate: async () => null }), null);
  assert.equal(
    await detectContextFull({
      evaluate: async () => {
        throw new Error("detached");
      },
    }),
    null,
  );
  assert.equal(await detectContextFull(null), null);
});

test("contextFullError asks for a fresh chat", () => {
  const e = contextFullError("ChatGPT", "Context window full");
  assert.equal(e.needsRotation, true);
  assert.match(e.message, /ChatGPT: conversation full/);
});

test("a full conversation is returned as needsRotation, never sent into", async () => {
  let injected = false;
  const page = {
    //   Guest check and the notice both read the page through evaluate; the
    //   notice is the only string answer, the guest check sees none.
    evaluate: async (fn, arg) =>
      typeof arg === "string" ? "Context window full" : false,
    url: () => "https://chatgpt.com/c/abc",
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
  assert.equal(res.needsRotation, true);
  assert.match(res.reason, /conversation full/);
});
