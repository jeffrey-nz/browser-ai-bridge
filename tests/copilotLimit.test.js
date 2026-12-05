import { test } from "node:test";
import assert from "node:assert/strict";
import { detectCopilotLimit } from "../src/ai/copilot/client/interaction/prompt/limitCheck.js";

// A page whose only readable text is its banners (evaluate returns the joined banner text).
const page = (banners = "") => ({ evaluate: async () => banners });

test("a short Copilot refusal is a limit, with its stated span", async () => {
  const hit = await detectCopilotLimit(page(), "You've reached your daily limit. Come back in 3 hours to keep chatting.");
  assert.ok(hit);
  assert.equal(hit.seconds, 3 * 3600);
});

test("a limit banner with no answer at all is a limit (default hold)", async () => {
  const hit = await detectCopilotLimit(page("Too many requests. Please try again later."), "");
  assert.ok(hit && hit.seconds > 0);
});

test("a long real answer that mentions a daily limit is NOT a limit", async () => {
  const answer = ("The daily limit on the card is 500 euros. " + "Lorem ipsum dolor sit amet. ".repeat(40)).trim();
  assert.ok(answer.length > 600);
  assert.equal(await detectCopilotLimit(page(), answer), null);
});

test("an ordinary short answer is not a limit", async () => {
  assert.equal(await detectCopilotLimit(page(), "PONG"), null);
});
