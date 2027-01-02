import { execSync } from "node:child_process";
import process from "node:process";
import { logger } from "#utils/logger.js";
import { internalState } from "../state.js";

// T-075: pure decision — should a shutdown kill a Chrome process at all?
// Mirrors decidePidFileAction's shape (T-060, pidManager.js): a chromePid
// of null does not mean "nothing recorded, so fall back to whoever owns
// the port" on shutdown — chromePid is only ever set inside
// autoLaunchChrome (launcher/index.js), so null here means "this process
// never spawned its own Chrome," which for a process that instead reused
// an existing one via CDP_URL means that Chrome belongs to someone else.
// Killing it on THIS process's own clean exit is T-064's startup bug
// (killZombieProcess/killBrowserProcess called before a connect was ever
// attempted) one layer later: the same untracked-PID port-fallback firing
// on the way OUT instead of on the way IN.
export function shouldKillOwnChromeOnShutdown(chromePid) {
  return chromePid !== null;
}

// The processes LISTENING on a port, never the ones connected to it. `lsof -ti:PORT`
// lists both, so killing its output took down every client of the browser as well:
// other tools attached over CDP, and this bridge.
export function portListeners(port) {
  try {
    if (process.platform === "win32") {
      const out = execSync("netstat -ano -p TCP", { stdio: "pipe" }).toString();
      return parseNetstatListeners(out, port);
    }
    const out = execSync(`lsof -nP -t -iTCP:${port} -sTCP:LISTEN`, {
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
    return [...new Set(out.split(/\s+/).filter(Boolean).map(Number))];
  } catch {
    return []; // lsof exits 1 when nothing listens
  }
}

// Pure: the state column is translated on a non-English Windows, so a listener is
// recognised by its foreign address, which always ends in port 0.
export function parseNetstatListeners(out, port) {
  const pids = out
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (c) => c.length >= 5 && c[1].endsWith(`:${port}`) && /:0$/.test(c[2]),
    )
    .map((c) => Number(c[c.length - 1]))
    .filter((pid) => pid > 0);
  return [...new Set(pids)];
}

/**
 * Kill the Chrome this process started. With none on record, kill what listens on the
 * CDP port, unless CDP_URL is set: that names a browser somebody else runs and may be
 * sharing, and a busy machine can make a healthy one miss a probe.
 * Returns the PIDs left running on the port for that reason.
 */
export async function killBrowserProcess() {
  const pid = internalState.chromePid;
  let left = [];

  if (pid) {
    logger.info(`[Browser] Killing managed Chrome process (PID ${pid})...`);
    killPid(pid);
    internalState.chromePid = null;
  } else {
    const port = Number(process.env.CDP_PORT ?? 9222);
    const listeners = portListeners(port);
    if (listeners.length && process.env.CDP_URL) {
      left = listeners;
      logger.warn(
        `[Browser] PID ${left.join(", ")} holds CDP port ${port}. CDP_URL is set, so that browser is not ours: left running.`,
      );
    } else if (listeners.length) {
      logger.info(
        `[Browser] No tracked PID; killing PID ${listeners.join(", ")}, which listens on CDP port ${port}...`,
      );
      listeners.forEach(killPid);
    }
  }

  await new Promise((r) => setTimeout(r, 1000));
  return left;
}

function killPid(pid) {
  try {
    execSync(
      process.platform === "win32"
        ? `taskkill /F /PID ${pid} /T`
        : `kill -9 ${pid}`,
      { stdio: "ignore" },
    );
  } catch {
    // already gone
  }
}
