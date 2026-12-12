import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { sessionManager } from "../session/index.js";
import { getBrowserContext, getBrowserState } from "../browser.js";
import { isInheritedPage } from "../browser/inherited.js";
import { providerForUrl } from "../session/TabJanitor.js";
import { pendingCaptchas, captchaMode } from "../session/CaptchaHandoff.js";
import { PROVIDER_CONFIG } from "../config/providers.js";
import { PROVIDERS_TO_LOGIN, ALL_PROVIDERS } from "../startup/providers.js";
import { setupState } from "../setup/state.js";
import { buildProvidersPayload } from "./health.js";
import { lastAuthStates } from "../browser/authState.js";
import { turnSummary } from "../stats/turnLog.js";
import { emitFeed, feedBacklog, onFeed } from "../stats/feed.js";
import { systemStats } from "../stats/system.js";
import {
  describeSettings,
  saveSettings,
  SETTINGS_FILE,
} from "../config/settings.js";
import { applySetting } from "../config/applySettings.js";
import { disabledProviders } from "../config/disabled.js";
import { defaultTiers } from "./ask/tiers.js";

//[[ THE DASHBOARD: one page that says how every AI site is doing and how much the bridge is
//   costing the machine, and the settings that change it. The page is static HTML + JS served
//   from public/dashboard/ (helmet's CSP forbids inline script, so the script is its own file);
//   everything it shows comes from GET /api/dashboard, which only reads state the bridge
//   already keeps — it never opens a tab. Re-checking sign-ins is the one action that does,
//   and it is the existing GET /api/auth. ]]

const here = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(here, "..", "..", "public", "dashboard");

export const pageRouter = express.Router();
//[[ helmet's default policy adds upgrade-insecure-requests, which has no business on a page
//   served over plain http from localhost; this one is the same minus that. ]]
pageRouter.use((_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
  );
  next();
});
pageRouter.get("/", (_req, res) =>
  res.sendFile(path.join(STATIC, "index.html")),
);
pageRouter.get("/app.js", (_req, res) =>
  res.type("application/javascript").sendFile(path.join(STATIC, "app.js")),
);
pageRouter.get("/style.css", (_req, res) =>
  res.type("text/css").sendFile(path.join(STATIC, "style.css")),
);

export const apiRouter = express.Router();

async function tabCounts() {
  try {
    const { context } = await getBrowserContext();
    const pages = context.pages();
    const perProvider = {};
    let other = 0;
    let inherited = 0;
    for (const pg of pages) {
      if (isInheritedPage(pg)) inherited++;
      let url = "";
      try {
        url = pg.url();
      } catch {
        /* detached */
      }
      const id = providerForUrl(url);
      if (id) perProvider[id] = (perProvider[id] ?? 0) + 1;
      else other++;
    }
    return { total: pages.length, perProvider, other, inherited };
  } catch {
    return null;
  }
}

apiRouter.get("/", async (_req, res) => {
  const sessions = sessionManager.listSessions();
  const pool = buildProvidersPayload(sessions);
  const auth = lastAuthStates();
  const turns = turnSummary();
  const off = disabledProviders();
  const checkedAtStartup = new Set(PROVIDERS_TO_LOGIN.map((p) => p.id));
  const urls = Object.fromEntries(ALL_PROVIDERS.map((p) => [p.id, p.url]));
  const tiers = defaultTiers();
  const [system, tabs] = await Promise.all([systemStats(), tabCounts()]);
  const providers = Object.keys(PROVIDER_CONFIG).map((id) => ({
    id,
    name: PROVIDER_CONFIG[id].name,
    url: urls[id] ?? null,
    turnedOff: off.has(id),
    warmed: !PROVIDER_CONFIG[id].disabled,
    checkedAtStartup: checkedAtStartup.has(id),
    tierIndex: tiers.indexOf(id),
    sessions: pool[id] ?? null,
    tabs: tabs?.perProvider?.[id] ?? 0,
    auth: auth[id] ?? null,
    turns: turns[id] ?? null,
  }));
  res.json({
    bridge: {
      phase: setupState.phase,
      browser: getBrowserState(),
      port: Number(_req.socket.localPort),
      sessions: sessions.length,
      activeSessions: sessions.filter((s) => s.state === "active").length,
      captchaMode: captchaMode(),
      captchas: pendingCaptchas(),
    },
    providers,
    tabs,
    system,
    settingsFile: SETTINGS_FILE,
    at: new Date().toISOString(),
  });
});

//[[ The live feed: the recent backlog, then every event as it happens (Server-Sent Events).
//   A comment line every 15 s keeps proxies and the tunnel from closing an idle stream. ]]
apiRouter.get("/feed", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.write(`retry: 3000\n\n`);
  for (const e of feedBacklog()) send({ ...e, backlog: true });
  const off = onFeed(send);
  const beat = setInterval(() => res.write(`: alive\n\n`), 15000);
  req.on("close", () => {
    clearInterval(beat);
    off();
  });
});

apiRouter.get("/settings", (_req, res) => {
  res.json({ file: SETTINGS_FILE, settings: describeSettings() });
});

apiRouter.put("/settings", (req, res) => {
  try {
    const result = saveSettings(req.body?.changes ?? {}, {
      knownProviders: Object.keys(PROVIDER_CONFIG),
      apply: applySetting,
    });
    emitFeed("settings_saved", {
      keys: Object.keys(result.saved),
      restartNeeded: result.restartNeeded,
    });
    res.json({ success: true, ...result, settings: describeSettings() });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

export function dashboardFilesPresent() {
  return ["index.html", "app.js", "style.css"].every((f) =>
    fs.existsSync(path.join(STATIC, f)),
  );
}
