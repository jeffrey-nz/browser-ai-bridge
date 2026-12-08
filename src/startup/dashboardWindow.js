import process from "node:process";
import { logger } from "#utils/logger.js";
import { ensureDashboardTab } from "./dashboardTab.js";
import { emitFeed } from "../stats/feed.js";

//[[ THE DASHBOARD IN ITS OWN WINDOW, beside the AI tabs, so it is always in view.
//
//   A dashboard that is one tab among the AI tabs is hidden every time the bridge brings a
//   provider to the front, and it has to: the clipboard paste that types a prompt and the copy
//   button that reads an answer both need that tab focused. So the dashboard never competes for
//   the front. It lives in a window of its own with no tab strip (an app window when the bridge
//   launches Chrome: --app=; a popup window when it attaches to a running one), and Chrome never
//   puts a new tab into such a window — every AI tab opens in the normal window. The two are
//   tiled once, dashboard on the left, AI tabs on the right; a window the owner moves afterwards
//   is left where they put it.
//
//   DASHBOARD_TAB picks it: "window" (the default), "tab" (the old first-tab behaviour; "1" is
//   the same), "0" for none. Headless and offscreen Chrome get a tab: there is nothing to see. ]]

export function dashboardMode(env = process.env) {
  const v = String(env.DASHBOARD_TAB ?? "window").toLowerCase();
  if (v === "0" || v === "off") return "off";
  if (env.CI === "true" || ["true", "offscreen"].includes(env.HEADLESS))
    return "tab";
  return v === "tab" || v === "1" ? "tab" : "window";
}

const isDashboardUrl = (url, port) => {
  try {
    const u = new URL(url);
    return (
      ["127.0.0.1", "localhost"].includes(u.hostname) &&
      u.pathname.startsWith("/dashboard") &&
      (port === undefined || u.port === String(port))
    );
  } catch {
    return false;
  }
};

const urlOf = (page) => {
  try {
    return page.url();
  } catch {
    return "";
  }
};

export function findDashboardPage(context, url) {
  const port = new URL(url).port;
  return context.pages().find((pg) => isDashboardUrl(urlOf(pg), port)) ?? null;
}

async function windowOf(context, page) {
  let cdp;
  try {
    cdp = await context.newCDPSession(page);
    const { windowId, bounds } = await cdp.send("Browser.getWindowForTarget");
    return { windowId, bounds, cdp };
  } catch {
    await cdp?.detach().catch(() => {});
    return null;
  }
}

/** A window with no toolbar is an app or popup window: one Chrome never adds tabs to. */
async function isOwnWindow(page) {
  // Asked too early (Chrome still loading the --app page) the answer is an error, not "no".
  for (let n = 0; n < 3; n++) {
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: 5000 });
      return await page.evaluate(() => window.toolbar.visible === false);
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

/** Where the dashboard window goes and where the AI tabs window goes. */
export function layout(screen) {
  const { x, y, w, hgt } = screen;
  const dash = Math.max(480, Math.min(680, Math.round(w * 0.34)));
  return {
    dashboard: { left: x, top: y, width: dash, height: hgt },
    tabs: {
      left: x + dash,
      top: y,
      width: Math.max(600, w - dash),
      height: hgt,
    },
  };
}

async function screenOf(page) {
  try {
    return await page.evaluate(() => ({
      x: screen.availLeft ?? 0,
      y: screen.availTop ?? 0,
      w: screen.availWidth,
      hgt: screen.availHeight,
    }));
  } catch {
    return null;
  }
}

async function place(cdp, windowId, bounds) {
  try {
    await cdp.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "normal" },
    });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds });
    return true;
  } catch (err) {
    logger.debug?.(
      `[Dashboard] could not place window ${windowId}: ${err.message}`,
    );
    return false;
  }
}

/**
 * Make sure the dashboard is in a window of its own. Returns "present", "opened",
 * "moved" (it was a tab: now a popup window, the tab closed), "tab" (fell back) or "failed".
 */
export async function ensureDashboardWindow(context, url) {
  const existing = findDashboardPage(context, url);
  if (existing && (await isOwnWindow(existing))) return "present";

  // Open a popup window from a dashboard tab (our own page, the only one the bridge may script
  // freely); window.open from a script the bridge runs counts as a user gesture, so no blocker.
  let tab = existing;
  if (!tab) {
    const made = await ensureDashboardTab(context, url);
    if (made === "failed") return "failed";
    tab = findDashboardPage(context, url);
    if (!tab) return "failed";
  }
  const screen = await screenOf(tab);
  const at = screen
    ? layout(screen).dashboard
    : { left: 0, top: 0, width: 560, height: 900 };
  const popupPromise = context
    .waitForEvent("page", { timeout: 8000 })
    .catch(() => null);
  const opened = await tab
    .evaluate(
      ([u, b]) =>
        !!window.open(
          u,
          "bridge-dashboard",
          `popup,left=${b.left},top=${b.top},width=${b.width},height=${b.height}`,
        ),
      [url, at],
    )
    .catch(() => false);
  const popup = opened ? await popupPromise : null;
  if (!popup) {
    logger.warn(
      "[Dashboard] could not open a dashboard window; keeping the tab",
    );
    return "tab";
  }
  await popup.waitForLoadState("domcontentloaded").catch(() => {});
  await tab.close().catch(() => {});
  return existing ? "moved" : "opened";
}

const tiled = new Set(); // window ids already placed once

/** Tile the dashboard window and every window holding the bridge's tabs; each window once. */
export async function tileWindows(context, url) {
  const dash = findDashboardPage(context, url);
  if (!dash) return { placed: 0 };
  const screen = await screenOf(dash);
  if (!screen?.w) return { placed: 0 };
  const where = layout(screen);
  let placed = 0;
  const d = await windowOf(context, dash);
  if (!d) return { placed: 0 };
  try {
    if (!tiled.has(d.windowId)) {
      if (await place(d.cdp, d.windowId, where.dashboard)) placed++;
      tiled.add(d.windowId);
    }
    for (const pg of context.pages()) {
      if (pg === dash || isDashboardUrl(urlOf(pg))) continue;
      const w = await windowOf(context, pg);
      if (!w) continue;
      try {
        if (w.windowId === d.windowId || tiled.has(w.windowId)) continue;
        if (await place(w.cdp, w.windowId, where.tabs)) placed++;
        tiled.add(w.windowId);
      } finally {
        await w.cdp.detach().catch(() => {});
      }
    }
  } finally {
    await d.cdp.detach().catch(() => {});
  }
  if (placed) emitFeed("windows_tiled", { placed });
  return { placed };
}

/**
 * Keep it that way: a new window (the first AI tab of a Chrome that had only the dashboard,
 * or the owner's own new window) is tiled once when it appears, and a dashboard the owner
 * closed comes back at the next new tab.
 */
export function watchWindows(context, url) {
  let timer = null;
  context.on("page", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        if (!findDashboardPage(context, url))
          await ensureDashboardWindow(context, url);
        await tileWindows(context, url);
      } catch (err) {
        logger.debug?.(`[Dashboard] window check failed: ${err.message}`);
      }
    }, 1500);
  });
}

export function _resetTiled() {
  tiled.clear();
}
