import "./config/settingsPreload.js";
import process from "node:process";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import {
  connectToBrowser,
  killBrowserProcess,
  shouldKillOwnChromeOnShutdown,
  browserInternalState,
} from "./browser.js";
import { startServer } from "./server.js";
import { runLoginSequence } from "./startup/authSequence.js";
import { applyProviderSwitches } from "./config/applySettings.js";
import { ensureDashboardTab, dashboardUrl } from "./startup/dashboardTab.js";
import {
  dashboardMode,
  ensureDashboardWindow,
  tileWindows,
  watchWindows,
} from "./startup/dashboardWindow.js";
import { survivableRejection } from "./startup/survivableRejection.js";
import {
  killZombieProcess,
  writePidFile,
  removePidFile,
  writeApiConfig,
} from "./startup/pidManager.js";
import { sessionManager } from "./session/index.js";
import { sessionPool } from "./session/Pool.js";
import { startTabJanitor, stopTabJanitor } from "./session/TabJanitor.js";
import { setupState } from "./setup/state.js";
import { logger } from "#utils/logger.js";

const HOTKEY_HINT = "\x1b[2m  [R] Re-run provider setup  [Q] Quit\x1b[0m";

function printHotkeyHint() {
  if (process.stdout.isTTY) process.stdout.write(`\n${HOTKEY_HINT}\n`);
}

//[[ BROWSER_AI_PROVIDERS (a launcher's whitelist) and the dashboard's DISABLED_PROVIDERS
//   both turn providers off; config/applySettings.js is the one place that combines them. ]]
function applyProviderFilter() {
  applyProviderSwitches();
}

function resetProviders() {
  applyProviderSwitches();
}

async function init() {
  // Losses another CDP client on the shared Chrome causes (src/startup/survivableRejection.js):
  // only those exact ones are survivable; anything else still crashes.
  process.on("unhandledRejection", (err) => {
    const why = survivableRejection(err);
    if (why) {
      logger.warn(`[Browser] ${why}`);
      return;
    }
    throw err;
  });

  // Register early so SIGTERM during Chrome startup is logged, not silent.
  // The comment below explains the legitimate source of this signal.
  process.on("SIGTERM", () => {
    logger.info("[Shutdown] SIGTERM received, exiting without killing Chrome");
    process.exit(0);
  });

  console.log("\n╔════════════════════════════════════════╗");
  console.log("║     AI Browser Automation API          ║");
  console.log("╚════════════════════════════════════════╝");

  applyProviderFilter();

  // T-060: resolved before the kill-stale calls below, not after — the pid
  // file killZombieProcess() checks is scoped BY this port (see
  // pidManager.js), so it has to be known before that call, not just
  // before startServer().
  let port = Number(process.env.PORT);
  if (isNaN(port)) port = 3333;
  else if (port <= 0) throw new Error("PORT must be a positive integer");

  // Kill a stale bridge process first so the HTTP port is free before we
  // start the server.
  //
  // T-064: this used to ALSO call killBrowserProcess() here, unconditionally,
  // before connectToBrowser() ever got a chance to try CDP_URL. That call
  // kills whatever owns CDP_PORT (default 9222) with no tracked PID to
  // check against on a fresh process — so a second bridge, pointed via
  // CDP_URL at a DIFFERENT, perfectly healthy bridge's Chrome, killed it
  // before even attempting to connect, every time the CDP_PORT it resolved
  // to happened to match. Measured live: two "No tracked PID; killing
  // process on CDP port <N>..." log lines per startup — one from here, one
  // from inside autoLaunchChrome() a moment later — the FIRST of which
  // fired before "Server listening" even printed, i.e. before this
  // process had tried CDP_URL at all. connectToBrowser() (below) already
  // tries connectOverCDP() FIRST and only falls through to
  // autoLaunchChrome() — which does its own, later, narrower kill — when
  // that genuinely fails. This call added a second, earlier, unconditional
  // kill with no corresponding attempt to connect first; removed rather
  // than guarded, since nothing here needs it that connectToBrowser()
  // doesn't already do more carefully.
  await killZombieProcess(port);

  // Start the HTTP server early — before browser connect and login sequence —
  // so that /api/setup is reachable while setup is in progress. The VS Code
  // extension polls this endpoint to drive provider confirmations from the UI.
  const server = await startServer(port);
  const boundPort = server.address().port;
  // Written under `port` (not `boundPort`) so a future restart's
  // killZombieProcess(port) — resolved the same way, from the same env var,
  // before it knows what actually got bound — looks in the same place this
  // wrote to.
  writePidFile(port);
  writeApiConfig(boundPort);

  //[[ The dashboard opens with Chrome when the bridge launches it: its URL is handed to Chrome
  //   (launcher/args.js) as an app window ("window", the default: startup/dashboardWindow.js
  //   says why) or as the first tab ("tab"). The server is already listening, so the page
  //   loads at once. ]]
  const dashMode = dashboardMode();
  if (dashMode !== "off") {
    process.env.BRIDGE_START_URL = dashboardUrl(boundPort);
    process.env.BRIDGE_START_AS_APP = dashMode === "window" ? "1" : "";
  }

  const { context } = await connectToBrowser();
  if (dashMode === "tab")
    await ensureDashboardTab(context, dashboardUrl(boundPort));
  if (dashMode === "window") {
    const how = await ensureDashboardWindow(context, dashboardUrl(boundPort));
    if (how !== "present") logger.info(`[Dashboard] window: ${how}`);
    watchWindows(context, dashboardUrl(boundPort));
  }

  await runLoginSequence(context);
  if (dashMode === "window")
    await tileWindows(context, dashboardUrl(boundPort)).catch(() => {});

  // Signal to the extension that all providers are confirmed and the bridge
  // is ready to accept task sessions.
  setupState.setReady();

  await sessionPool.initializePool();
  startTabJanitor({
    manager: sessionManager,
    pool: sessionPool,
    getContext: async () => ({ context }),
  });

  printHotkeyHint();

  const shutdown = async () => {
    process.stdout.write("\n");
    stopKeys();
    // A sweep mid-shutdown would race closeAllSessions() for the same tabs:
    // block new ones and let a running one finish first.
    await stopTabJanitor();
    logger.info("[Shutdown] Closing server and active AI sessions...");
    removePidFile(port);
    try {
      await sessionManager.closeAllSessions();
    } catch (e) {
      logger.error(e, "[Shutdown] Error during session cleanup");
    }
    server.close(async () => {
      // T-075: killBrowserProcess() falls back to killing whatever owns
      // CDP_PORT when internalState.chromePid is null — correct when THIS
      // process spawned its own Chrome and lost track of the pid, wrong
      // when chromePid is null because this process instead reused an
      // existing Chrome via CDP_URL (connectOverCDP succeeded on the first
      // try, so autoLaunchChrome — the only place chromePid is ever set —
      // never ran). Unconditionally calling it here killed a Chrome this
      // process merely borrowed, on its own clean shutdown. T-064 fixed the
      // same mechanism on the startup path; this is the exit-path half.
      if (shouldKillOwnChromeOnShutdown(browserInternalState.chromePid)) {
        await killBrowserProcess();
      } else {
        logger.info(
          "[Shutdown] No Chrome process owned by this bridge — leaving a shared/borrowed Chrome running.",
        );
      }
      process.exit(0);
    });
  };

  let restarting = false;

  const handleKey = async (str, key) => {
    if (restarting) return;

    if ((key && key.ctrl && key.name === "c") || str === "q" || str === "Q") {
      await shutdown();
      return;
    }

    if (str === "r" || str === "R") {
      restarting = true;
      process.stdout.write("\n");
      logger.info("[Restart] Closing active sessions before re-setup...");
      try {
        await sessionManager.closeAllSessions();
      } catch (e) {
        logger.error(e, "[Restart] Session cleanup error");
      }

      stopKeys();
      resetProviders();
      setupState.phase = "starting";
      await runLoginSequence(context);
      setupState.setReady();
      sessionPool.initializePool();
      printHotkeyHint();

      startKeys();
      restarting = false;
    }
  };

  let stopKeys;

  function startKeys() {
    if (!process.stdin.isTTY) return;
    readline.emitKeypressEvents(process.stdin);
    try {
      process.stdin.setRawMode(true);
    } catch {
      return;
    }
    process.stdin.resume();
    process.stdin.on("keypress", handleKey);

    stopKeys = () => {
      process.stdin.off("keypress", handleKey);
      try {
        process.stdin.setRawMode(false);
      } catch {}
    };
  }

  stopKeys = () => {};
  startKeys();

  process.on("SIGINT", shutdown);
}

export { init };

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  init();
}
