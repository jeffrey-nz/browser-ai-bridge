import { test } from "node:test";
import assert from "node:assert/strict";
import { unescapeCopiedMarkdown } from "../src/ai/chatgpt/interaction/prompt/extract.js";

test("a plain-text JSON array copied with hard breaks and &#x20; parses again", () => {
  //   The shape seen 2026-12-05 from the Copy button on a Bulgarian word list.
  const copied = [
    "[\\",
    '&#x20; "резервация",\\',
    '&#x20; "настаняване",\\',
    '&#x20; "къща за гости"\\',
    "]",
  ].join("\n");
  assert.throws(() => JSON.parse(copied));
  const out = unescapeCopiedMarkdown(copied);
  assert.deepEqual(JSON.parse(out), [
    "резервация",
    "настаняване",
    "къща за гости",
  ]);
});

test("a trailing space after the backslash is still a hard break", () => {
  const copied = '[\\ \n&#x20; "a",\\ \n&#x20; "b"\\\n]';
  assert.deepEqual(JSON.parse(unescapeCopiedMarkdown(copied)), ["a", "b"]);
});

test("text without the serializer's marks is left exactly as it was", () => {
  for (const s of [
    '```json\n["a\\\\",\n"&#x20;"]\n```',
    "The path is C:\\\nand that is all.",
    '{"word": "hello"}',
    "",
  ]) {
    assert.equal(unescapeCopiedMarkdown(s), s);
  }
});
