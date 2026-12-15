import { test } from "node:test";
import assert from "node:assert/strict";
import { summariseAuth } from "../src/browser/authState.js";

test("summariseAuth names who is signed in and why the rest are not", () => {
  const { ok, notOk, line } = summariseAuth({
    chatgpt: { state: "signedIn", url: "https://chatgpt.com/" },
    qwen: {
      state: "signedOut",
      url: "https://chat.qwen.ai/",
      detail: "guest page",
    },
    mistral: {
      state: "unknown",
      url: "x",
      detail: 'a dialog covers the page: "Terms"',
    },
  });
  assert.deepEqual(ok, ["chatgpt"]);
  assert.equal(notOk.length, 2);
  assert.match(
    line,
    /^signed in 1\/3: chatgpt — NOT: qwen \(signedOut: guest page\); mistral \(unknown: a dialog/,
  );
});

test("summariseAuth with everyone signed in has no NOT clause", () => {
  const { line } = summariseAuth({ grok: { state: "signedIn" } });
  assert.equal(line, "signed in 1/1: grok");
});
