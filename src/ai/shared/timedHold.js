//[[ A PAGE THAT SAYS HOW LONG TO WAIT IS A COOLDOWN, NOT A STUCK BUTTON.
//
//   Seen 2026-12-05 on chatgpt.com during a flashcard enrichment run: the send
//   button stayed visible but DISABLED, and a status region read "We're doing a
//   quick check to keep ChatGPT reliable. Try again in 23 minutes." The bridge
//   saw only a send that would not fire, reloaded, rotated, and met the same
//   wall turn after turn while grok and the rest sat idle.
//
//   The notice states its own length, which is exactly the "measured source"
//   cooldownManager asks for (promptWorkflow.js, the rateLimited branch): the
//   provider is held off for that span and the caller's chain moves on.
//
//   Read from status/alert regions only, never from inside a message, so an
//   answer that says "try again in 5 minutes" does not bench its own provider. ]]

const UNIT_SECONDS = {
  second: 1,
  sec: 1,
  minute: 60,
  min: 60,
  hour: 3600,
  hr: 3600,
};
const MAX_HOLD_SECONDS = 24 * 3600;

/** Seconds stated by "try again in N minutes" (or hours/seconds), else null. */
export function parseTryAgainSeconds(text) {
  const m =
    /try again in\s+(?:about\s+)?(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i.exec(
      String(text || ""),
    );
  if (!m) return null;
  const unit = m[2].toLowerCase().replace(/s$/, "");
  const seconds = Number(m[1]) * (UNIT_SECONDS[unit] || 0);
  if (!seconds || seconds > MAX_HOLD_SECONDS) return null;
  return seconds;
}

/** { seconds, notice } when a status region on the page states a wait, else null. */
export async function detectTimedHold(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  const notice = await page
    .evaluate(() => {
      const regions = document.querySelectorAll(
        '[role="status"], [role="alert"], [role="dialog"], aside',
      );
      for (const el of regions) {
        if (el.closest("[data-message-author-role], article")) continue;
        const text = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (
          text &&
          text.length < 600 &&
          /try again in\s+(?:about\s+)?\d+/i.test(text)
        )
          return text.slice(0, 200);
      }
      return null;
    })
    .catch(() => null);
  if (!notice) return null;
  const seconds = parseTryAgainSeconds(notice);
  return seconds ? { seconds, notice } : null;
}

/** An error runPromptWorkflow returns as a rateLimited result carrying the span. */
export function timedHoldError(providerName, hold) {
  const err = new Error(
    `${providerName} asks to wait ${Math.ceil(hold.seconds / 60)} min — "${hold.notice}"`,
  );
  err.rateLimited = true;
  err.cooldownSeconds = hold.seconds;
  err.limitNotice = hold.notice;
  return err;
}
