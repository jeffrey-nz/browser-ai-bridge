import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  killBrowserProcess,
  parseNetstatListeners,
} from "../src/browser/launcher/killer.js";
import { autoLaunchChrome } from "../src/browser/launcher/index.js";

// 2027-01-02: with no Chrome of its own on record, the bridge ran `lsof -ti:9222 | kill -9`.
// That ended a shared Chrome, a script uploading through it, and the bridge itself.
const LISTENER = `require("net").createServer((s) => s.on("error", () => {})).listen(0, "127.0.0.1", function () { console.log(this.address().port); })`;
const CLIENT = `const s = require("net").connect(Number(process.argv[1]), "127.0.0.1", () => console.log("up")); s.on("error", () => {}); setInterval(() => {}, 1000);`;

const start = async (code, ...args) => {
  const child = spawn(process.execPath, ["-e", code, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [line] = await once(child.stdout, "data");
  return { child, line: String(line).trim() };
};
const running = (child) => child.exitCode === null && child.signalCode === null;

async function withBrowser(env, body) {
  const browser = await start(LISTENER);
  const client = await start(CLIENT, browser.line);
  const before = {
    CDP_PORT: process.env.CDP_PORT,
    CDP_URL: process.env.CDP_URL,
  };
  process.env.CDP_PORT = browser.line;
  delete process.env.CDP_URL;
  if (env.shared) process.env.CDP_URL = `http://127.0.0.1:${browser.line}`;
  try {
    await body(browser.child, client.child);
  } finally {
    for (const [k, v] of Object.entries(before))
      v === undefined ? delete process.env[k] : (process.env[k] = v);
    browser.child.kill("SIGKILL");
    client.child.kill("SIGKILL");
  }
}

test("a browser named by CDP_URL is left running, and so are its clients", () =>
  withBrowser({ shared: true }, async (browser, client) => {
    assert.deepEqual(await killBrowserProcess(), [browser.pid]);
    assert.ok(running(browser), "the shared browser was killed");
    assert.ok(running(client), "a client of the shared browser was killed");
  }));

test("no second Chrome is started while a shared one holds the port", () =>
  withBrowser({ shared: true }, async (browser) => {
    // A throwaway profile: if this ever regresses, it must not open the real one.
    const was = process.env.CHROME_USER_DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-kill-"));
    process.env.CHROME_USER_DATA_DIR = dir;
    try {
      await assert.rejects(autoLaunchChrome(), /left running/);
      assert.ok(running(browser));
    } finally {
      if (was === undefined) delete process.env.CHROME_USER_DATA_DIR;
      else process.env.CHROME_USER_DATA_DIR = was;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

test("without CDP_URL the listener is killed and its clients are not", () =>
  withBrowser({ shared: false }, async (browser, client) => {
    assert.deepEqual(await killBrowserProcess(), []);
    assert.ok(!running(browser), "the process on the port survived");
    assert.ok(running(client), "a client of the port was killed");
  }));

test("netstat: only the listener on that exact port, in any language", () => {
  const out = [
    "  Proto  Local Address      Foreign Address    State       PID",
    "  TCP    127.0.0.1:9222     0.0.0.0:0          ABHÖREN     41",
    "  TCP    [::1]:9222         [::]:0             LISTENING   41",
    "  TCP    127.0.0.1:50111    127.0.0.1:9222     ESTABLISHED 77",
    "  TCP    127.0.0.1:9222     127.0.0.1:50111    ESTABLISHED 41",
    "  TCP    127.0.0.1:19222    0.0.0.0:0          LISTENING   90",
  ].join("\r\n");
  assert.deepEqual(parseNetstatListeners(out, 9222), [41]);
});
