import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emitFeed,
  feedBacklog,
  onFeed,
  _resetFeed,
} from "../src/stats/feed.js";
import { eventBus } from "../src/shims/web/eventBus.js";
import { dashboardMode, layout } from "../src/startup/dashboardWindow.js";
import { getChromeArgs } from "../src/browser/launcher/args.js";

test("the feed keeps a backlog of every sync_event, its own and others'", () => {
  _resetFeed();
  emitFeed("turn_start", { provider: "gemini", session: "abcd1234" });
  eventBus.emit("sync_event", {
    type: "provider_cooldown",
    provider: "chatgpt",
    active: true,
  });
  const log = feedBacklog();
  assert.equal(log.length, 2);
  assert.equal(log[0].type, "turn_start");
  assert.ok(log[1].timestamp, "an event with no timestamp gets one");
});

test("the backlog is bounded and a listener can unsubscribe", () => {
  _resetFeed();
  for (let n = 0; n < 250; n++) emitFeed("turn_end", { n });
  assert.equal(feedBacklog().length, 200);
  assert.equal(feedBacklog()[0].n, 50);
  const seen = [];
  const off = onFeed((e) => seen.push(e.type));
  emitFeed("session_opened");
  off();
  emitFeed("session_closed");
  assert.deepEqual(seen, ["session_opened"]);
});

test("dashboard mode: window by default, tab for the old value or headless, off for 0", () => {
  assert.equal(dashboardMode({}), "window");
  assert.equal(dashboardMode({ DASHBOARD_TAB: "1" }), "tab");
  assert.equal(dashboardMode({ DASHBOARD_TAB: "tab" }), "tab");
  assert.equal(dashboardMode({ DASHBOARD_TAB: "0" }), "off");
  assert.equal(dashboardMode({ HEADLESS: "offscreen" }), "tab");
  assert.equal(dashboardMode({ CI: "true" }), "tab");
});

test("the dashboard takes the left third, within limits, and the tabs the rest", () => {
  const l = layout({ x: 0, y: 25, w: 1440, hgt: 875 });
  assert.deepEqual(l.dashboard, { left: 0, top: 25, width: 490, height: 875 });
  assert.deepEqual(l.tabs, { left: 490, top: 25, width: 950, height: 875 });
  assert.equal(layout({ x: 0, y: 0, w: 3840, hgt: 2000 }).dashboard.width, 680);
  assert.equal(layout({ x: 0, y: 0, w: 1024, hgt: 700 }).dashboard.width, 480);
});

test("Chrome is handed the dashboard as an app window only when asked", () => {
  const url = "http://127.0.0.1:3340/dashboard";
  const saved = { ...process.env };
  try {
    process.env.BRIDGE_START_URL = url;
    process.env.BRIDGE_START_AS_APP = "1";
    assert.ok(getChromeArgs(9222, "/tmp/p").includes(`--app=${url}`));
    process.env.BRIDGE_START_AS_APP = "";
    const args = getChromeArgs(9222, "/tmp/p");
    assert.ok(args.includes(url) && !args.some((a) => a.startsWith("--app=")));
  } finally {
    process.env = saved;
  }
});
