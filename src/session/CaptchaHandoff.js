import process from "node:process";
import { execFile } from "node:child_process";
import { logger } from "#utils/logger.js";
import { eventBus } from "#web/eventBus.js";
import { detectCaptcha } from "#ai/shared/captcha.js";
import { cooldownManager } from "./CooldownManager.js";
import { releaseToOwner, reclaimFromOwner } from "../browser/inherited.js";

//[[ SOLVE_CAPTCHAS=owner: A CAPTCHA IS THE OWNER'S, SO HAND IT TO THEM QUICKLY.
//   2026-12-05, owner: "add support for the env SOLVE_CAPTCHAS". A model is not asked to
//   pass a human check; the bridge calls the human instead, and keeps working meanwhile:
//
//     1. the provider goes on cooldown for CAPTCHA_WAIT_MINUTES (20), so the caller's tier
//        chain moves to the next provider at once instead of timing out on this one;
//     2. the tab is RELEASED to the owner: unmarked and treated as inherited, so the janitor
//        does not close it, no session adopts it, and closing the session leaves it open;
//     3. the tab is brought to the front, and the owner is told: a macOS notification, and
//        optionally CAPTCHA_NOTIFY_URL (an ntfy-style POST, for a phone) and
//        CAPTCHA_NOTIFY_CMD (any shell command; the details arrive as env vars, never
//        spliced into the command);
//     4. the tab is watched. When the check has been gone for two looks running, the
//        provider's cooldown is lifted and the tab is the bridge's again. If nobody
//        solves it in time, the provider is held off for CAPTCHA_GIVEUP_MINUTES (60), so
//        an unattended run is not called back every few minutes.
//
//   One hand-off per provider at a time: a second session meeting the same wall joins the
//   first rather than notifying again.
//
//   With SOLVE_CAPTCHAS unset the check still runs, because waiting out a locator timeout
//   on a page no reload can fix helps nobody: the provider is held off for
//   CAPTCHA_OFF_COOLDOWN_MINUTES (15) and the log says how to be called to it. ]]

const POLL_MS = 5000;
const CLEAR_LOOKS = 2;
const pending = new Map();

export function captchaMode(env = process.env) {
  const v = String(env.SOLVE_CAPTCHAS || "")
    .trim()
    .toLowerCase();
  return ["owner", "1", "true", "yes", "on"].includes(v) ? "owner" : "off";
}

const minutes = (name, dflt) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : dflt;
};

/** What is waiting on the owner right now (for GET /api/captchas). */
export function pendingCaptchas(now = Date.now()) {
  return [...pending.values()].map((h) => ({
    provider: h.providerId,
    kind: h.kind,
    detail: h.detail,
    url: h.url,
    waitingSeconds: Math.round((now - h.since) / 1000),
    remainingSeconds: Math.max(0, Math.round((h.deadline - now) / 1000)),
  }));
}

/**
 * Ask the page whether a human check is showing; if so, deal with it per SOLVE_CAPTCHAS.
 * → null (no captcha) | { seconds, notice, captcha } — the shape a usage-limit hit has,
 *   so every caller's existing rateLimited hand-off applies unchanged.
 */
export async function captchaGate(page, providerId, providerName = providerId) {
  const found = await detectCaptcha(page).catch(() => null);
  if (!found) return null;
  const id = String(providerId || "").toLowerCase();

  if (captchaMode() !== "owner") {
    const seconds = Math.round(
      minutes("CAPTCHA_OFF_COOLDOWN_MINUTES", 15) * 60,
    );
    logger.warn(
      `[Captcha] ${providerName} is showing a ${found.kind} (${found.detail}). Holding it off for ` +
        `${Math.round(seconds / 60)} min. Set SOLVE_CAPTCHAS=owner to be called to it instead.`,
    );
    cooldownManager.trigger(id, seconds, `a ${found.kind} is showing`);
    return {
      seconds,
      notice: `a ${found.kind} is showing`,
      captcha: found.kind,
    };
  }

  const h = handOver(page, id, providerName, found);
  return {
    seconds: Math.max(1, Math.ceil((h.deadline - Date.now()) / 1000)),
    notice: `a ${h.kind} is showing; waiting for the owner to solve it`,
    captcha: h.kind,
  };
}

function urlOf(page) {
  try {
    return page.url();
  } catch {
    return "";
  }
}

function handOver(page, id, providerName, found) {
  const existing = pending.get(id);
  if (existing && !existing.page.isClosed?.()) return existing;

  const waitS = Math.round(minutes("CAPTCHA_WAIT_MINUTES", 20) * 60);
  const now = Date.now();
  const h = {
    providerId: id,
    providerName,
    kind: found.kind,
    detail: found.detail,
    url: urlOf(page),
    since: now,
    deadline: now + waitS * 1000,
    page,
    clearLooks: 0,
    busy: false,
  };
  pending.set(id, h);
  cooldownManager.trigger(
    id,
    waitS,
    `captcha: waiting for the owner (${found.kind})`,
  );
  releaseToOwner(page).catch(() => {});
  page.bringToFront?.().catch(() => {});
  notify(
    h,
    "needed",
    `${providerName} needs you: a ${found.kind} is showing. Its tab is in front.`,
  );
  h.timer = setInterval(() => watch(h).catch(() => {}), POLL_MS);
  h.timer.unref?.();
  return h;
}

async function watch(h) {
  if (h.busy) return;
  h.busy = true;
  try {
    if (h.page.isClosed?.()) return finish(h, "closed");
    // A look that fails (mid-navigation after a pass) counts as "still there".
    const still = await detectCaptcha(h.page).catch(() => ({ kind: h.kind }));
    if (!still) {
      h.clearLooks += 1;
      if (h.clearLooks >= CLEAR_LOOKS) return finish(h, "solved");
    } else {
      h.clearLooks = 0;
    }
    if (Date.now() >= h.deadline) return finish(h, "timeout");
  } finally {
    h.busy = false;
  }
}

function finish(h, outcome) {
  clearInterval(h.timer);
  if (pending.get(h.providerId) === h) pending.delete(h.providerId);
  if (!h.page.isClosed?.()) reclaimFromOwner(h.page).catch(() => {});
  const name = h.providerName;
  if (outcome === "solved") {
    cooldownManager.clear(h.providerId);
    notify(h, "solved", `${name}: captcha cleared, back in the rotation.`);
  } else if (outcome === "timeout") {
    const s = Math.round(minutes("CAPTCHA_GIVEUP_MINUTES", 60) * 60);
    cooldownManager.trigger(
      h.providerId,
      s,
      `captcha not solved in time (${h.kind})`,
    );
    notify(
      h,
      "timeout",
      `${name}: captcha not solved in time; held off for ${Math.round(s / 60)} min.`,
    );
  } else {
    // The owner closed the tab. Whether it was solved elsewhere cannot be told from here,
    // so the provider is tried again shortly, and a captcha still there is met afresh.
    cooldownManager.trigger(
      h.providerId,
      300,
      "captcha tab closed by the owner",
    );
    notify(
      h,
      "closed",
      `${name}: captcha tab was closed; trying it again in 5 min.`,
    );
  }
}

function notify(h, event, message) {
  (event === "needed" || event === "timeout" ? logger.warn : logger.info).call(
    logger,
    `[Captcha] ${message}`,
  );
  eventBus.emit("sync_event", {
    type: "captcha",
    event,
    provider: h.providerId,
    kind: h.kind,
    url: h.url,
  });

  // Only "needed" asks for the owner's attention on the desktop; the others are news.
  if (
    process.platform === "darwin" &&
    process.env.CAPTCHA_NOTIFY_DESKTOP !== "0"
  ) {
    const script = [
      "on run argv",
      event === "needed"
        ? 'display notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"'
        : "display notification (item 1 of argv) with title (item 2 of argv)",
      "end run",
    ];
    execFile(
      "osascript",
      [...script.flatMap((l) => ["-e", l]), message, "AI bridge: captcha"],
      () => {},
    );
    if (event === "needed") {
      const app = process.env.CAPTCHA_BROWSER_APP || "Google Chrome";
      execFile(
        "osascript",
        [
          "-e",
          "on run argv",
          "-e",
          "tell application (item 1 of argv) to activate",
          "-e",
          "end run",
          app,
        ],
        () => {},
      );
    }
  }

  const url = process.env.CAPTCHA_NOTIFY_URL;
  if (url) {
    fetch(url, {
      method: "POST",
      body: message,
      headers: {
        Title: "AI bridge: captcha",
        Priority: event === "needed" ? "high" : "default",
        Tags: event === "needed" ? "warning" : "white_check_mark",
      },
      signal: AbortSignal.timeout(5000),
    }).catch((e) =>
      logger.warn(`[Captcha] CAPTCHA_NOTIFY_URL failed: ${e.message}`),
    );
  }

  const cmd = process.env.CAPTCHA_NOTIFY_CMD;
  if (cmd) {
    execFile(
      "/bin/sh",
      ["-c", cmd],
      {
        timeout: 30000,
        env: {
          ...process.env,
          CAPTCHA_EVENT: event,
          CAPTCHA_PROVIDER: h.providerId,
          CAPTCHA_KIND: h.kind,
          CAPTCHA_URL: h.url,
          CAPTCHA_MESSAGE: message,
        },
      },
      (err) =>
        err &&
        logger.warn(`[Captcha] CAPTCHA_NOTIFY_CMD failed: ${err.message}`),
    );
  }
}

/** For tests: take one look at every pending hand-off now. */
export async function _lookNow() {
  for (const h of [...pending.values()]) await watch(h);
}

/** For tests: drop every pending hand-off and its timer. */
export function _resetCaptchaHandoffs() {
  for (const h of pending.values()) clearInterval(h.timer);
  pending.clear();
}
