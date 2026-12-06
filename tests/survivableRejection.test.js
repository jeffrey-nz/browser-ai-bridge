import { test } from "node:test";
import assert from "node:assert/strict";
import { survivableRejection } from "../src/startup/survivableRejection.js";

const worker = (extra = "") =>
  new Error(
    "targetInfo: " +
      JSON.stringify(
        {
          targetId: "2FB68987E1A6E6FCDD86A23CF498D384",
          type: "service_worker",
          title:
            "Service Worker chrome-extension://nkeimhogjdpnpccoofpliimaahmaaome/thunk.js",
          url: "chrome-extension://nkeimhogjdpnpccoofpliimaahmaaome/thunk.js",
          attached: true,
          canAccessOpener: false,
          ...(extra ? { browserContextId: extra } : {}),
        },
        null,
        2,
      ),
  );

test("another client's dialog dismissal is survived", () => {
  assert.ok(
    survivableRejection(
      new Error(
        "Protocol error (Page.handleJavaScriptDialog): No dialog is showing",
      ),
    ),
  );
});

test("a context-less service worker another client attached to is survived (2026-11-30)", () => {
  assert.ok(survivableRejection(worker()));
});

test("a service worker WITH a context, a page target, or any other error still crashes", () => {
  assert.equal(survivableRejection(worker("ABC")), null);
  assert.equal(
    survivableRejection(new Error('targetInfo: {\n  "type": "page"\n}')),
    null,
  );
  assert.equal(survivableRejection(new Error("boom")), null);
  assert.equal(survivableRejection(undefined), null);
});
