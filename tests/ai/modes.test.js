import test from "node:test";
import assert from "node:assert/strict";
import { resolveModeKey, AI_MODES } from "#ai/modes.js";

test.describe("AI Modes: resolveModeKey", () => {
  test("resolves thinking variants to THINKING mode", () => {
    assert.equal(resolveModeKey("o1"), AI_MODES.THINKING);
    assert.equal(resolveModeKey("thinkdeeper"), AI_MODES.THINKING);
    assert.equal(resolveModeKey("deepthink"), AI_MODES.THINKING);
    assert.equal(resolveModeKey("r1"), AI_MODES.THINKING);
  });

  test("resolves fast variants to FAST mode", () => {
    assert.equal(resolveModeKey("fast"), AI_MODES.FAST);
    assert.equal(resolveModeKey("4o-mini"), AI_MODES.FAST);
    assert.equal(resolveModeKey("flash"), AI_MODES.FAST);
  });

  test("resolves pro variant to PRO mode", () => {
    assert.equal(resolveModeKey("pro"), AI_MODES.PRO);
  });

  test("defaults to AUTO for unknown or null keys", () => {
    assert.equal(resolveModeKey(null), AI_MODES.AUTO);
    assert.equal(resolveModeKey(""), AI_MODES.AUTO);
    assert.equal(resolveModeKey("random-string"), AI_MODES.AUTO);
  });
});

test.describe("AI Modes: Gemini's mode menu (2026-11-29 labels)", async () => {
  const { PROVIDER_MODES } = await import("#ai/modes.js");
  const g = PROVIDER_MODES.gemini;
  // The option texts as the menu rendered them on 2026-11-29, and the older ones.
  const AUTO = "Auto Adapts to your needs";
  const EVERYDAY = "Everyday help 4 Hydrogen";
  const DEEPER = "Deeper analysis 4 Neon New";
  const CODE = "Code & complex work 4 Carbon";

  test("AUTO is satisfied by the menu's own Auto, and by a Flash model", () => {
    assert.ok(g[AI_MODES.AUTO].match.test("Auto"));
    assert.ok(g[AI_MODES.AUTO].match.test("3.5 Flash"));
    assert.ok(!g[AI_MODES.AUTO].match.test(DEEPER));
  });

  test("each mode finds exactly one option in the new menu", () => {
    const opts = [AUTO, EVERYDAY, DEEPER, CODE];
    for (const [k, want] of [
      [AI_MODES.FAST, EVERYDAY],
      [AI_MODES.THINKING, DEEPER],
      [AI_MODES.PRO, CODE],
    ]) {
      assert.deepEqual(
        opts.filter((o) => g[k].match.test(o)),
        [want],
        k,
      );
    }
  });

  test("the older labels still match", () => {
    assert.ok(g[AI_MODES.FAST].match.test("3.5 Flash"));
    assert.ok(g[AI_MODES.THINKING].match.test("3.5 Thinking"));
    assert.ok(g[AI_MODES.PRO].match.test("3.1 Pro"));
  });
});

test.describe("Gemini: the menu button names the chosen model (2026-11-30)", async () => {
  const { labelConfirms } = await import("#ai/gemini/interaction/mode.js");
  const fast = /flash|everyday/i;
  test("a button now reading the clicked option's model name confirms the switch", () => {
    assert.ok(
      labelConfirms(fast, "Auto", "Hydrogen", "Everyday help 4 Hydrogen"),
    );
  });
  test("a button that already named the option's model (the mode was on) confirms it", () => {
    assert.ok(
      labelConfirms(fast, "Hydrogen", "Hydrogen", "Everyday help 4 Hydrogen"),
    );
  });
  test("a button matching the mode confirms it", () => {
    assert.ok(
      labelConfirms(fast, "Auto", "Everyday help", "Everyday help 4 Hydrogen"),
    );
  });
  test("an unchanged, empty or unrelated button does not", () => {
    assert.equal(
      labelConfirms(fast, "Auto", "Auto", "Everyday help 4 Hydrogen"),
      false,
    );
    assert.equal(
      labelConfirms(fast, "Neon", "Neon", "Everyday help 4 Hydrogen"),
      false,
    );
    assert.equal(
      labelConfirms(fast, "Auto", "", "Everyday help 4 Hydrogen"),
      false,
    );
    assert.equal(
      labelConfirms(fast, "Auto", "Neon", "Everyday help 4 Hydrogen"),
      false,
    );
  });
});
