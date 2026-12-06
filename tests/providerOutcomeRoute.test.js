import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../src/server.js";
import { cooldownManager } from "../src/session/CooldownManager.js";
import { buildProvidersPayload } from "../src/routes/health.js";
import { skipTier } from "../src/routes/ask/tiers.js";

/**
 * POST /api/providers/:id/outcome is how a caller tells the bridge an answer
 * was unusable — the one judgement the bridge cannot make itself. Driven
 * against the real app and the real singleton, with no browser: the route
 * touches only CooldownManager, and every reader of `cooldown` (ping,
 * skipTier) must see the bench it produces.
 */

const LANES = ["qwen", "qwen:thinking", "zai", "gemini"];
const reset = () => LANES.forEach((l) => cooldownManager.clear(l));

test.describe("POST /api/providers/:id/outcome", () => {
  test("400 for an unknown provider, in /api/ask's own words", async () => {
    const res = await request(app)
      .post("/api/providers/skynet/outcome")
      .send({ usable: false });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Unknown provider specified: skynet/);
  });

  test("400 when usable is missing or not a boolean", async () => {
    for (const body of [
      {},
      { usable: "no" },
      { usable: 0 },
      { usable: null },
    ]) {
      const res = await request(app)
        .post("/api/providers/qwen/outcome")
        .send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, /usable must be true or false/);
    }
  });

  test("two strikes leave the lane open; the third benches it, and ping and skipTier both see it", async () => {
    reset();
    try {
      let res = await request(app)
        .post("/api/providers/qwen/outcome")
        .send({ usable: false, reason: "invalid JSON" });
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.provider, "qwen");
      assert.equal(res.body.lane, "qwen");
      assert.equal(res.body.strikes, 1);
      assert.equal(res.body.benched, false);
      assert.equal(res.body.cooldown.active, false);

      res = await request(app)
        .post("/api/providers/qwen/outcome")
        .send({ usable: false, reason: "invalid JSON" });
      assert.equal(res.body.strikes, 2);
      assert.equal(buildProvidersPayload([]).qwen.strikes, 2);
      assert.equal(buildProvidersPayload([]).qwen.cooldown, false);

      res = await request(app)
        .post("/api/providers/qwen/outcome")
        .send({ usable: false, reason: "cut off mid-document" });
      assert.equal(res.body.benched, true);
      assert.equal(res.body.benches, 1);
      assert.equal(res.body.seconds, 600);
      assert.equal(res.body.cooldown.active, true);
      assert.match(
        res.body.cooldown.reason,
        /2 invalid JSON; 1 cut off mid-document/,
      );

      const ping = buildProvidersPayload([]).qwen;
      assert.equal(ping.cooldown, true);
      assert.ok(ping.cooldownSeconds > 0);
      assert.equal(ping.benches, 1);
      assert.equal(ping.strikes, 0);
      assert.match(ping.cooldownReason, /bench #1/);
      assert.equal(skipTier("qwen").skip, true);
      // The other lanes are untouched.
      assert.equal(buildProvidersPayload([]).zai.cooldown, false);
      assert.equal(buildProvidersPayload([]).zai.strikes, 0);
    } finally {
      reset();
    }
  });

  test("a usable answer resets the count", async () => {
    reset();
    try {
      await request(app)
        .post("/api/providers/zai/outcome")
        .send({ usable: false });
      await request(app)
        .post("/api/providers/zai/outcome")
        .send({ usable: false });
      const res = await request(app)
        .post("/api/providers/zai/outcome")
        .send({ usable: true });
      assert.equal(res.status, 200);
      assert.equal(res.body.strikes, 0);
      await request(app)
        .post("/api/providers/zai/outcome")
        .send({ usable: false });
      assert.equal(
        cooldownManager.check("zai").active,
        false,
        "one strike, not three",
      );
    } finally {
      reset();
    }
  });

  test("mode makes it a lane of its own: qwen:thinking benched, qwen open", async () => {
    reset();
    try {
      for (let i = 0; i < 3; i++) {
        await request(app)
          .post("/api/providers/qwen/outcome")
          .send({ usable: false, mode: "thinking" });
      }
      assert.equal(cooldownManager.check("qwen:thinking").active, true);
      assert.equal(cooldownManager.check("qwen").active, false);
    } finally {
      reset();
    }
  });
});

test.describe("GET /api/providers/cooldowns", () => {
  test("lists every configured provider's default lane and any mode lane seen", async () => {
    reset();
    try {
      cooldownManager.noteLimit("qwen:thinking", { reason: "a test" });
      const res = await request(app).get("/api/providers/cooldowns");
      assert.equal(res.status, 200);
      const lanes = res.body.lanes;
      assert.ok(
        lanes.gemini,
        "a default lane with nothing recorded is still listed",
      );
      assert.equal(lanes.gemini.active, false);
      assert.equal(lanes.gemini.limitStreak, 0);
      assert.equal(lanes["qwen:thinking"].active, true);
      assert.equal(lanes["qwen:thinking"].limitStreak, 1);
      assert.equal(lanes["qwen:thinking"].source, "escalation");
      assert.match(lanes["qwen:thinking"].reason, /limit #1/);
    } finally {
      reset();
    }
  });
});

test.describe("DELETE /api/providers/:id/cooldown", () => {
  test("lifts the cooldown and forgets the history", async () => {
    reset();
    try {
      cooldownManager.noteLimit("gemini");
      cooldownManager.noteLimit("gemini");
      const res = await request(app).delete("/api/providers/gemini/cooldown");
      assert.equal(res.status, 200);
      assert.equal(res.body.lifted, true);
      assert.equal(res.body.cooldown.active, false);
      assert.equal(cooldownManager.state("gemini").limitStreak, 0);
      const again = await request(app).delete("/api/providers/gemini/cooldown");
      assert.equal(again.body.lifted, false);
    } finally {
      reset();
    }
  });

  test("?mode= names the lane", async () => {
    reset();
    try {
      cooldownManager.noteLimit("gemini");
      cooldownManager.noteLimit("qwen:thinking");
      await request(app).delete("/api/providers/qwen/cooldown?mode=thinking");
      assert.equal(cooldownManager.check("qwen:thinking").active, false);
      assert.equal(cooldownManager.check("gemini").active, true);
    } finally {
      reset();
    }
  });

  test("400 for an unknown provider", async () => {
    const res = await request(app).delete("/api/providers/skynet/cooldown");
    assert.equal(res.status, 400);
  });
});
