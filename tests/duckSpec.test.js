import { test } from "node:test";
import assert from "node:assert/strict";
import { GENERIC_SPECS } from "../src/ai/generic/specs.js";

// Measured on duck.ai 2026-12-12: "Please try a shorter message. 20000/16000"
// and Send disabled past 16,000 characters. A limit at or over that sends a
// prompt the page will refuse, and the turn dies as "generation did not start".
test("duck's prompt limit stays under the 16,000 characters duck.ai accepts", () => {
  assert.ok(GENERIC_SPECS.duck.maxPromptChars < 16000);
});

// The send button reads "Ask" on an empty composer and "Send" once it holds text.
test("duck's send selector matches the button's label once text is typed", () => {
  assert.match(GENERIC_SPECS.duck.locators.sendBtn, /aria-label='Send'/);
});
