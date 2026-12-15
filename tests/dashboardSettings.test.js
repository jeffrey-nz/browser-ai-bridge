import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalise,
  loadSettingsIntoEnv,
  saveSettings,
  readSettingsFile,
  ENV_OVERRIDES,
} from "../src/config/settings.js";
import { recordTurn, turnSummary, resetTurnLog } from "../src/stats/turnLog.js";
import { chromeTree } from "../src/stats/system.js";
import { disabledProviders } from "../src/config/disabled.js";

const tmpFile = () =>
  path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "bridge-settings-")),
    "settings.json",
  );

test("normalise checks numbers, choices and provider lists", () => {
  assert.equal(normalise("MAX_TABS_PER_PROVIDER", "2.4"), "2");
  assert.throws(() => normalise("MAX_TABS_PER_PROVIDER", 0), /≥ 1/);
  assert.throws(() => normalise("SOLVE_CAPTCHAS", "always"), /one of/);
  assert.equal(
    normalise("PROVIDER_TIERS", "ChatGPT, mistral,chatgpt", [
      "chatgpt",
      "mistral",
    ]),
    "chatgpt,mistral",
  );
  assert.throws(
    () => normalise("PROVIDER_TIERS", "nope", ["chatgpt"]),
    /unknown provider/,
  );
  assert.throws(() => normalise("NOT_A_SETTING", 1), /unknown setting/);
});

test("the file fills the environment, but a real environment variable wins", () => {
  const file = tmpFile();
  fs.writeFileSync(
    file,
    JSON.stringify({ POOL_SIZE: "0", MAX_TABS_PER_PROVIDER: "2", JUNK: "x" }),
  );
  const env = { MAX_TABS_PER_PROVIDER: "5" };
  loadSettingsIntoEnv(env, file);
  assert.equal(env.POOL_SIZE, "0");
  assert.equal(env.MAX_TABS_PER_PROVIDER, "5");
  assert.equal(env.JUNK, undefined);
  assert.ok(ENV_OVERRIDES.has("MAX_TABS_PER_PROVIDER"));
  ENV_OVERRIDES.delete("MAX_TABS_PER_PROVIDER");
});

test("saveSettings writes the file, applies live keys and lists restart-only ones", () => {
  const file = tmpFile();
  const env = {};
  const applied = [];
  const r = saveSettings(
    { DISABLED_PROVIDERS: "grok", POOL_SIZE: 0 },
    {
      knownProviders: ["grok", "chatgpt"],
      apply: (k, v) => applied.push([k, v]),
      env,
      file,
    },
  );
  assert.deepEqual(applied, [["DISABLED_PROVIDERS", "grok"]]);
  assert.deepEqual(r.restartNeeded, ["POOL_SIZE"]);
  assert.equal(env.POOL_SIZE, "0");
  assert.deepEqual(readSettingsFile(file), {
    DISABLED_PROVIDERS: "grok",
    POOL_SIZE: "0",
  });
  assert.deepEqual([...disabledProviders(env)], ["grok"]);
});

test("turnSummary counts answers and failures and keeps the last failure", () => {
  resetTurnLog();
  recordTurn("chatgpt", { ok: true, ms: 1000 });
  recordTurn("chatgpt", { ok: true, ms: 3000 });
  recordTurn("chatgpt", { ok: false, ms: 500, error: "quota" });
  const s = turnSummary().chatgpt;
  assert.equal(s.turns, 3);
  assert.equal(s.ok, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.medianMs, 3000);
  assert.equal(s.lastFailure.error, "quota");
  assert.equal(s.last.ok, false);
});

test("chromeTree finds the Chrome on the debugging port and all its children only", () => {
  const table = new Map([
    [
      10,
      {
        ppid: 1,
        rssMB: 100,
        args: "/Applications/Google Chrome --remote-debugging-port=9222 --user-data-dir=/a",
      },
    ],
    [
      11,
      {
        ppid: 10,
        rssMB: 50,
        args: "Google Chrome Helper (Renderer) --type=renderer",
      },
    ],
    [12, { ppid: 11, rssMB: 5, args: "child of a helper" }],
    [
      20,
      {
        ppid: 1,
        rssMB: 300,
        args: "/Applications/Google Chrome --remote-debugging-port=9333",
      },
    ],
    [
      21,
      {
        ppid: 20,
        rssMB: 40,
        args: "Helper --type=renderer --remote-debugging-port=9222",
      },
    ],
  ]);
  assert.deepEqual(chromeTree(table, 9222).sort(), [10, 11, 12]);
  assert.deepEqual(chromeTree(table, 9444), []);
});
