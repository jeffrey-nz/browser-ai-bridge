import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  noteCreationTimeout,
  noteSessionCreated,
  creationHealth,
} from "../src/session/creationHealth.js";
import { SessionManager } from "../src/session/Manager.js";
import { sessionPool } from "../src/session/Pool.js";

beforeEach(() => noteSessionCreated());

test("one slow provider is not a wedged bridge, however often it times out", () => {
  for (let i = 0; i < 10; i++) noteCreationTimeout("gemini");
  assert.equal(creationHealth().wedged, false);
  assert.equal(creationHealth().timeoutsInARow, 10);
});

test("four timeouts in a row across two providers is wedged, and one opened session clears it", () => {
  noteCreationTimeout("gemini", 1000);
  noteCreationTimeout("grok", 2000);
  noteCreationTimeout("gemini", 3000);
  assert.equal(creationHealth().wedged, false);
  noteCreationTimeout("zai", 4000);
  assert.equal(creationHealth().wedged, true);
  assert.equal(creationHealth().since, new Date(1000).toISOString());
  noteSessionCreated();
  assert.deepEqual(creationHealth(), {
    timeoutsInARow: 0,
    providers: [],
    since: null,
    wedged: false,
  });
});

const stub = (id) => ({
  id,
  providerId: "fake-provider",
  page: { isClosed: () => false },
  createdAt: new Date(),
});

test("a creation that never ends gives up its place in the queue, and the next one opens", async () => {
  const original = sessionPool.acquire;
  const mgr = new SessionManager();
  mgr.creationDeadlineMs = 50;
  let first = true;
  sessionPool.acquire = () => {
    if (!first) return stub("second");
    first = false;
    return {
      ...stub("stuck"),
      engine: { startNewChat: () => new Promise(() => {}) },
    };
  };
  try {
    const stuck = mgr.createSession("fake-provider");
    const next = mgr.createSession("fake-provider");
    await assert.rejects(stuck, /gave up opening/);
    assert.equal(await next, "second");
  } finally {
    sessionPool.acquire = original;
  }
});

test("a session that opens after its deadline is closed, not left behind", async () => {
  const original = sessionPool.acquire;
  const mgr = new SessionManager();
  mgr.creationDeadlineMs = 20;
  const closed = [];
  mgr.closeSession = async (id) => closed.push(id);
  let open;
  sessionPool.acquire = () => ({
    ...stub("late"),
    engine: { startNewChat: () => new Promise((r) => (open = r)) },
  });
  try {
    await assert.rejects(mgr.createSession("fake-provider"), /gave up opening/);
    open();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(closed, ["late"]);
  } finally {
    sessionPool.acquire = original;
  }
});
