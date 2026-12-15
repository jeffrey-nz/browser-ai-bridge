import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CooldownManager,
  MEMORY_MS,
  STRUCTURAL_STRIKES,
  UNSTATED_LIMIT_BASE_S,
  UNSTATED_LIMIT_MAX_S,
  STRUCTURAL_BENCH_BASE_S,
  STRUCTURAL_BENCH_MAX_S,
  defaultStateFile,
} from "../src/session/CooldownManager.js";

/**
 * What a client used to keep for itself (reader-scripts' ProviderCooldown):
 *   1. cooldowns, streaks and benches survive a bridge restart, but a memory
 *      older than two hours is dropped — this afternoon, not yesterday;
 *   2. a limit that states no span escalates 5 → 10 → 20 → 40 → 60 min, one
 *      step per limit met since the lane last answered; a stated span wins;
 *   3. three unusable answers in a row bench a lane, for twice as long each
 *      time it happens again; one usable answer resets everything.
 * Each manager here has its own file and its own clock, so nothing touches
 * the module singleton and nothing sleeps.
 */

const MIN = 60;
let clock = 1_700_000_000_000;
const now = () => clock;
const tick = (ms) => (clock += ms);

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cooldown-memory-"));
  return path.join(dir, "cooldowns.json");
}

test.describe("escalation for a limit that states no span", () => {
  test("5, 10, 20, 40, 60, 60 minutes — one step per limit, capped at an hour", () => {
    const cm = new CooldownManager({ file: null, now });
    const spans = [];
    for (let i = 0; i < 6; i++) {
      const r = cm.noteLimit("chatgpt", { reason: "Too many requests" });
      spans.push(r.seconds / MIN);
      assert.equal(r.stated, false);
      assert.equal(r.streak, i + 1);
      tick(r.seconds * 1000 + 1); // the span expired and it was still limited
    }
    assert.deepEqual(spans, [5, 10, 20, 40, 60, 60]);
    assert.equal(UNSTATED_LIMIT_BASE_S, 5 * MIN);
    assert.equal(UNSTATED_LIMIT_MAX_S, 60 * MIN);
  });

  test("the reason names the step and the span it outlived", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("chatgpt", { reason: "Too many requests" });
    tick(6 * MIN * 1000);
    cm.noteLimit("chatgpt", { reason: "Too many requests" });
    const st = cm.state("chatgpt");
    assert.equal(st.active, true);
    assert.equal(st.limitStreak, 2);
    assert.equal(st.source, "escalation");
    assert.match(st.reason, /limit #2/);
    assert.match(st.reason, /still limited when the last 5 min expired/);
  });

  test("a span the provider states wins and clears the streak", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("grok");
    cm.noteLimit("grok");
    assert.equal(cm.state("grok").limitStreak, 2);
    const r = cm.noteLimit("grok", {
      seconds: 18 * 3600,
      reason: "18 hours before limit is gone",
    });
    assert.equal(r.stated, true);
    assert.equal(r.streak, 0);
    const st = cm.state("grok");
    assert.equal(st.remainingSeconds, 18 * 3600);
    assert.equal(st.limitStreak, 0);
    assert.equal(st.source, "stated");
    // The next unstated limit starts from the base again.
    tick(19 * 3600 * 1000);
    assert.equal(cm.noteLimit("grok").seconds, UNSTATED_LIMIT_BASE_S);
  });

  test("an answer resets the streak and lifts a cooldown that was only our guess", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("chatgpt");
    cm.noteLimit("chatgpt");
    assert.equal(cm.check("chatgpt").active, true);
    cm.noteAnswered("chatgpt");
    assert.equal(
      cm.check("chatgpt").active,
      false,
      "it answered, so it is not limited",
    );
    assert.equal(cm.state("chatgpt").limitStreak, 0);
    assert.equal(cm.noteLimit("chatgpt").seconds, UNSTATED_LIMIT_BASE_S);
  });

  test("an answer does NOT lift a stated span: gemini's 120 s pacing is the provider's word", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("gemini", { seconds: 120 });
    cm.noteAnswered("gemini");
    assert.equal(cm.check("gemini").active, true);
    assert.equal(cm.check("gemini").remainingSeconds, 120);
  });

  test("lanes are separate: chatgpt's streak says nothing about gemini:pro", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("chatgpt");
    cm.noteLimit("chatgpt");
    assert.equal(cm.noteLimit("gemini:pro").seconds, UNSTATED_LIMIT_BASE_S);
    assert.equal(cm.state("gemini").active, false);
  });
});

test.describe("benching a lane that keeps answering unusably", () => {
  test("two strikes are nothing; the third benches for 10 minutes with a tally of all three", () => {
    const cm = new CooldownManager({ file: null, now });
    assert.equal(STRUCTURAL_STRIKES, 3);
    let r = cm.noteOutcome("qwen", { usable: false, reason: "invalid JSON" });
    assert.deepEqual(r, {
      usable: false,
      strikes: 1,
      benches: 0,
      benched: false,
    });
    assert.equal(cm.check("qwen").active, false);
    r = cm.noteOutcome("qwen", { usable: false, reason: "invalid JSON" });
    assert.equal(r.strikes, 2);
    r = cm.noteOutcome("qwen", {
      usable: false,
      reason: "cut off mid-document",
    });
    assert.equal(r.benched, true);
    assert.equal(r.benches, 1);
    assert.equal(r.seconds, STRUCTURAL_BENCH_BASE_S);
    const st = cm.state("qwen");
    assert.equal(st.active, true);
    assert.equal(st.remainingSeconds, 10 * MIN);
    assert.equal(st.source, "bench");
    assert.equal(st.strikes, 0, "the strikes were spent on the bench");
    assert.equal(st.benches, 1);
    assert.match(st.reason, /3 unusable answers in a row/);
    assert.match(st.reason, /2 invalid JSON; 1 cut off mid-document/);
    assert.match(st.reason, /not a rate limit/);
  });

  test("benched again after coming back: 20, 40, 80, 120, 120 minutes", () => {
    const cm = new CooldownManager({ file: null, now });
    const spans = [];
    for (let b = 0; b < 6; b++) {
      for (let i = 0; i < STRUCTURAL_STRIKES; i++) {
        cm.noteOutcome("zai", { usable: false, reason: "unescaped quotes" });
      }
      spans.push(cm.check("zai").remainingSeconds / MIN);
      tick(cm.check("zai").remainingSeconds * 1000 + 1);
    }
    assert.deepEqual(spans, [10, 20, 40, 80, 120, 120]);
    assert.equal(STRUCTURAL_BENCH_MAX_S, 120 * MIN);
  });

  test("one usable answer resets strikes, benches and the limit streak", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteOutcome("zai", { usable: false });
    cm.noteOutcome("zai", { usable: false });
    cm.noteLimit("zai");
    tick(6 * MIN * 1000);
    const r = cm.noteOutcome("zai", { usable: true });
    assert.deepEqual(r, {
      usable: true,
      strikes: 0,
      benches: 0,
      benched: false,
    });
    const st = cm.state("zai");
    assert.equal(st.strikes, 0);
    assert.equal(st.benches, 0);
    assert.equal(st.limitStreak, 0);
  });

  test("the bridge delivering an answer does not clear strikes — only the caller's verdict does", () => {
    //[[ Otherwise the strikes could never reach three: every delivered answer
    //   would reset the count before the caller had judged it. ]]
    const cm = new CooldownManager({ file: null, now });
    cm.noteOutcome("qwen", { usable: false });
    cm.noteOutcome("qwen", { usable: false });
    cm.noteAnswered("qwen");
    assert.equal(cm.state("qwen").strikes, 2);
    cm.noteOutcome("qwen", { usable: false });
    assert.equal(cm.check("qwen").active, true, "benched on the third strike");
  });

  test("a usable answer from a benched lane lifts the bench", () => {
    const cm = new CooldownManager({ file: null, now });
    for (let i = 0; i < 3; i++) cm.noteOutcome("qwen", { usable: false });
    assert.equal(cm.check("qwen").active, true);
    cm.noteOutcome("qwen", { usable: true });
    assert.equal(cm.check("qwen").active, false);
  });

  test("a reason longer than 200 characters is cut, never refused", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteOutcome("kimi", { usable: false, reason: "x".repeat(1000) });
    assert.equal(cm.state("kimi").strikeReasons[0].length, 200);
  });
});

test.describe("state() keeps the tri-state contract", () => {
  test("every field is null for a provider with no writer", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("provider-with-no-writer");
    cm.noteOutcome("provider-with-no-writer", { usable: false });
    const st = cm.state("provider-with-no-writer");
    assert.equal(st.active, null);
    assert.equal(st.limitStreak, null);
    assert.equal(st.strikes, null);
    assert.equal(st.benches, null);
    assert.equal(st.reason, null);
  });

  test("a clear writable lane reads false and zeros, not nulls", () => {
    const cm = new CooldownManager({ file: null, now });
    const st = cm.state("mistral");
    assert.equal(st.active, false);
    assert.equal(st.remainingSeconds, 0);
    assert.equal(st.limitStreak, 0);
    assert.equal(st.strikes, 0);
    assert.equal(st.benches, 0);
    assert.equal(st.source, null);
  });

  test("lanesSnapshot lists the default lanes asked for plus every mode lane seen", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("gemini:pro");
    const lanes = cm.lanesSnapshot(["gemini", "chatgpt"]);
    assert.deepEqual(Object.keys(lanes), ["chatgpt", "gemini", "gemini:pro"]);
    assert.equal(lanes["gemini:pro"].active, true);
    assert.equal(lanes.gemini.active, false);
  });

  test("clear() lifts the cooldown and forgets the lane's history", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("deepseek");
    cm.noteLimit("deepseek");
    cm.noteOutcome("deepseek", { usable: false });
    cm.clear("deepseek");
    const st = cm.state("deepseek");
    assert.equal(st.active, false);
    assert.equal(st.limitStreak, 0);
    assert.equal(st.strikes, 0);
  });
});

test.describe("persistence across a restart", () => {
  test("a cooldown, its reason, the streak, the benches and the strikes come back", () => {
    const file = tempFile();
    const a = new CooldownManager({ file, now });
    a.noteLimit("chatgpt", { reason: "Too many requests" });
    tick(6 * MIN * 1000);
    a.noteLimit("chatgpt", { reason: "Too many requests" }); // streak 2, 10 min
    for (let i = 0; i < 3; i++)
      a.noteOutcome("qwen", { usable: false, reason: "invalid JSON" });
    a.noteOutcome("zai", { usable: false, reason: "cut off" });
    a.noteLimit("grok", {
      seconds: 18 * 3600,
      reason: "18 hours before limit is gone",
    });

    tick(60 * 1000); // the restart takes a minute
    const b = new CooldownManager({ file, now });
    assert.equal(b.restored.lanes, 4);
    assert.equal(b.restored.cooldowns, 3);

    const chatgpt = b.state("chatgpt");
    assert.equal(chatgpt.active, true);
    assert.equal(chatgpt.remainingSeconds, 9 * MIN);
    assert.equal(chatgpt.limitStreak, 2, "limit #3 will be 20 min, not 5");
    assert.equal(chatgpt.source, "escalation");
    assert.match(chatgpt.reason, /limit #2/);
    assert.equal(b.noteLimit("chatgpt").seconds, 20 * MIN);

    const qwen = b.state("qwen");
    assert.equal(qwen.active, true);
    assert.equal(qwen.benches, 1, "the next bench will be 20 min");
    assert.equal(qwen.source, "bench");

    assert.equal(b.state("zai").strikes, 1);
    assert.deepEqual(b.state("zai").strikeReasons, ["cut off"]);

    const grok = b.state("grok");
    assert.equal(grok.active, true);
    assert.equal(grok.source, "stated");
    assert.match(grok.reason, /18 hours/);
  });

  test("an expired cooldown is not restored, but the fresh streak behind it is", () => {
    const file = tempFile();
    const a = new CooldownManager({ file, now });
    a.noteLimit("chatgpt"); // 5 min
    tick(6 * MIN * 1000);
    const b = new CooldownManager({ file, now });
    assert.equal(b.check("chatgpt").active, false);
    assert.equal(b.state("chatgpt").limitStreak, 1);
    assert.equal(b.noteLimit("chatgpt").seconds, 10 * MIN);
  });

  test("a memory older than two hours is dropped: this afternoon, not a verdict carried into tomorrow", () => {
    const file = tempFile();
    const a = new CooldownManager({ file, now });
    for (let i = 0; i < 3; i++) a.noteLimit("chatgpt"); // streak 3
    for (let i = 0; i < 3; i++) a.noteOutcome("qwen", { usable: false });
    a.noteOutcome("zai", { usable: false });
    tick(MEMORY_MS + 1000);
    const b = new CooldownManager({ file, now });
    assert.equal(b.restored.lanes, 0);
    assert.equal(b.state("chatgpt").limitStreak, 0);
    assert.equal(b.state("qwen").benches, 0);
    assert.equal(b.state("zai").strikes, 0);
    assert.equal(b.noteLimit("chatgpt").seconds, UNSTATED_LIMIT_BASE_S);
  });

  test("a stated cooldown longer than the memory window IS restored — the provider said so", () => {
    const file = tempFile();
    const a = new CooldownManager({ file, now });
    a.noteLimit("grok", { seconds: 18 * 3600, reason: "tomorrow" });
    tick(3 * 3600 * 1000);
    const b = new CooldownManager({ file, now });
    assert.equal(b.check("grok").active, true);
    assert.equal(b.check("grok").remainingSeconds, 15 * 3600);
  });

  test("a corrupt file starts clean and never throws", () => {
    const file = tempFile();
    fs.writeFileSync(file, "{ not json");
    const cm = new CooldownManager({ file, now });
    assert.equal(cm.restored.lanes, 0);
    assert.equal(cm.check("chatgpt").active, false);
    cm.noteLimit("chatgpt"); // and it can write over the corrupt file
    assert.equal(
      JSON.parse(fs.readFileSync(file, "utf8")).lanes.chatgpt.limitStreak,
      1,
    );
  });

  test("a file with the wrong shape starts clean and never throws", () => {
    const file = tempFile();
    for (const junk of [
      '"a string"',
      "null",
      "[1,2]",
      '{"lanes":{"chatgpt":"x","gemini":null}}',
    ]) {
      fs.writeFileSync(file, junk);
      const cm = new CooldownManager({ file, now });
      assert.equal(cm.restored.lanes, 0, junk);
    }
  });

  test("an unwritable path never throws: the bridge runs without a memory", () => {
    const file = path.join(
      os.tmpdir(),
      "cooldown-memory-not-a-dir-" + process.pid,
      "x",
      "cooldowns.json",
    );
    fs.mkdirSync(path.dirname(path.dirname(file)), { recursive: true });
    fs.writeFileSync(
      path.dirname(file),
      "a file where the directory should be",
    );
    const cm = new CooldownManager({ file, now });
    assert.doesNotThrow(() => cm.noteLimit("chatgpt"));
    assert.equal(cm.check("chatgpt").active, true, "memory still works");
    assert.equal(cm._persistWarned, true);
  });

  test("the file is written whole: no temp file is left behind", () => {
    const file = tempFile();
    const cm = new CooldownManager({ file, now });
    cm.noteLimit("chatgpt");
    const left = fs.readdirSync(path.dirname(file));
    assert.deepEqual(left, ["cooldowns.json"]);
  });

  test("a lane with nothing left to say is not written", () => {
    const file = tempFile();
    const cm = new CooldownManager({ file, now });
    cm.noteLimit("chatgpt");
    cm.noteAnswered("chatgpt");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).lanes, {});
  });

  test("file: null keeps everything in memory and writes nothing", () => {
    const cm = new CooldownManager({ file: null, now });
    cm.noteLimit("chatgpt");
    assert.equal(cm.file, null);
    assert.equal(cm.restored.lanes, 0);
  });
});

test.describe("where the state file lives", () => {
  test("under NODE_ENV=test nothing is written unless a file is named — so the suite never benches the real bridge", () => {
    assert.equal(defaultStateFile({ NODE_ENV: "test" }), null);
    assert.equal(
      defaultStateFile({
        NODE_ENV: "test",
        COOLDOWN_STATE_FILE: "/tmp/x.json",
      }),
      path.resolve("/tmp/x.json"),
    );
  });

  test("otherwise ~/.browser-ai-bridge/cooldowns.json, beside the Chrome profile whose accounts it describes", () => {
    assert.equal(
      defaultStateFile({}),
      path.join(os.homedir(), ".browser-ai-bridge", "cooldowns.json"),
    );
  });

  test("COOLDOWN_STATE_FILE names it; none/off disables it; blank means unset", () => {
    assert.equal(
      defaultStateFile({ COOLDOWN_STATE_FILE: "state/cd.json" }),
      path.resolve("state/cd.json"),
    );
    assert.equal(defaultStateFile({ COOLDOWN_STATE_FILE: "none" }), null);
    assert.equal(defaultStateFile({ COOLDOWN_STATE_FILE: "off" }), null);
    assert.equal(
      defaultStateFile({ COOLDOWN_STATE_FILE: "  " }),
      path.join(os.homedir(), ".browser-ai-bridge", "cooldowns.json"),
    );
  });
});
