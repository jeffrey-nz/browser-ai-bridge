import { test } from "node:test";
import assert from "node:assert/strict";
import {
  geminiAppUrl,
  isFreshGeminiUrl,
  onGeminiAccount,
} from "../src/ai/gemini/url.js";

test("GEMINI_ACCOUNT picks the account by address", () => {
  assert.equal(geminiAppUrl({}), "https://gemini.google.com/app");
  assert.equal(
    geminiAppUrl({ GEMINI_ACCOUNT: "pro.account@example.com" }),
    "https://gemini.google.com/app?authuser=pro.account%40example.com",
  );
});

test("a fresh chat is /app or /u/N/app", () => {
  for (const u of [
    "https://gemini.google.com/app",
    "https://gemini.google.com/app?x=1",
    "https://gemini.google.com/u/1/app",
  ])
    assert.ok(isFreshGeminiUrl(u), u);
  for (const u of [
    "https://gemini.google.com/app/abc123",
    "https://gemini.google.com/u/1/app/abc",
    "",
  ])
    assert.ok(!isFreshGeminiUrl(u), u);
});

test("a tab on another account is not this account", async () => {
  const page = (label) => ({ evaluate: async () => label });
  const env = { GEMINI_ACCOUNT: "pro.account@example.com" };
  assert.ok(
    await onGeminiAccount(
      page("Google Account: J (pro.account@example.com)"),
      env,
    ),
  );
  assert.ok(
    !(await onGeminiAccount(
      page("Google Account: J (other.account@example.org)"),
      env,
    )),
  );
  assert.ok(await onGeminiAccount(page(""), {}));
});
