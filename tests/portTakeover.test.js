import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { startServer } from "../src/server.js";

// A bridge that starts on a port an old one still holds ends the old one. `lsof -ti:PORT`
// also lists the programs connected to it, and those were killed too.
const LISTENER = `require("net").createServer((s) => s.on("error", () => {})).listen(0, "127.0.0.1", function () { console.log(this.address().port); })`;
const CLIENT = `const s = require("net").connect(Number(process.argv[1]), "127.0.0.1", () => console.log("up")); s.on("error", () => {}); setInterval(() => {}, 1000);`;

const start = async (code, ...args) => {
  const child = spawn(process.execPath, ["-e", code, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [line] = await once(child.stdout, "data");
  return { child, line: String(line).trim() };
};

test("taking over a port ends the old server and spares its clients", async () => {
  const old = await start(LISTENER);
  const client = await start(CLIENT, old.line);
  const gone = once(old.child, "exit");
  let server;
  try {
    server = await startServer(Number(old.line));
    await gone;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(client.child.signalCode, null, "the client was killed");
    assert.equal(client.child.exitCode, null);
  } finally {
    server?.closeAllConnections();
    server?.close();
    old.child.kill("SIGKILL");
    client.child.kill("SIGKILL");
  }
});
