import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { app } from "../src/server.js";

test.describe("POST /api/devserver validation", () => {
  test("a missing body is a 400, not a 500", async () => {
    const res = await request(app).post("/api/devserver");
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Missing projectDir/);
  });

  test("a projectDir that does not exist is a 400 and the process survives", async () => {
    const missing = path.join(
      os.tmpdir(),
      `no-such-dir-${process.pid}-${Date.now()}`,
    );
    const res = await request(app)
      .post("/api/devserver")
      .send({ projectDir: missing, command: "true" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not a directory/);
  });

  test("a non-numeric or out-of-range port is a 400", async () => {
    for (const port of ["abc", 0, 70000, 1.5]) {
      const res = await request(app)
        .post("/api/devserver")
        .send({ projectDir: os.tmpdir(), command: "true", port });
      assert.equal(res.status, 400, String(port));
      assert.match(res.body.error, /Invalid port/);
    }
  });
});
