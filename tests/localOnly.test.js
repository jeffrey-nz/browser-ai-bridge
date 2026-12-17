import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../src/server.js";
import { isAllowedHostname } from "../src/middleware/localOnly.js";

// GET /api/devserver only reads an in-memory registry, so it needs no browser.
const ROUTE = "/api/devserver";

test.describe("localOnly guard", () => {
  test("a local program with no Origin is served", async () => {
    const res = await request(app).get(ROUTE);
    assert.equal(res.status, 200);
  });

  test("the dashboard's own origin is served", async () => {
    for (const origin of [
      "http://127.0.0.1:3333",
      "http://localhost:3333",
      "http://[::1]:3333",
    ]) {
      const res = await request(app).get(ROUTE).set("Origin", origin);
      assert.equal(res.status, 200, origin);
    }
  });

  test("a form POST from another site is refused before it runs", async () => {
    const res = await request(app)
      .post(ROUTE)
      .set("Origin", "https://evil.example")
      .type("form")
      .send({ projectDir: "/tmp", command: "touch /tmp/pwned" });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /cross-origin/);
  });

  test("Origin: null (sandboxed frame, file://) is refused", async () => {
    const res = await request(app).post(ROUTE).set("Origin", "null").send({});
    assert.equal(res.status, 403);
  });

  test("a DNS-rebinding Host is refused", async () => {
    const res = await request(app).get(ROUTE).set("Host", "evil.example:3333");
    assert.equal(res.status, 403);
    assert.match(res.body.error, /host not allowed/);
  });

  test("BRIDGE_ALLOWED_HOSTS adds hostnames", () => {
    const env = { BRIDGE_ALLOWED_HOSTS: " Bridge.Internal , other.lan" };
    assert.equal(isAllowedHostname("bridge.internal", env), true);
    assert.equal(isAllowedHostname("other.lan", env), true);
    assert.equal(isAllowedHostname("evil.example", env), false);
    assert.equal(isAllowedHostname("bridge.internal", {}), false);
  });

  test("loopback names are allowed, look-alikes are not", () => {
    for (const h of [
      "localhost",
      "app.localhost",
      "127.0.0.1",
      "127.1.2.3",
      "[::1]",
    ])
      assert.equal(isAllowedHostname(h, {}), true, h);
    for (const h of [
      "localhost.evil.example",
      "127.0.0.1.evil.example",
      "0.0.0.0",
    ])
      assert.equal(isAllowedHostname(h, {}), false, h);
  });
});
