import {
  looksLimited,
  parseLimitCountdown,
  limitNotice,
  UNKNOWN_LIMIT_SECONDS,
} from "#ai/shared/usageLimit.js";

//[[ COPILOT HAD NO USAGE-LIMIT CHECK AT ALL. 2026-12-05, owner: "make sure you account for
//   when copilot gets used up". Copilot runs its own send/poll pipeline, not
//   runPromptWorkflow, so neither the generic providers' detectLimitOnPage nor the shared
//   workflow's limit routes ever looked at a Copilot page. Its only error check was the
//   literal "Something went wrong". A used-up account would therefore either return its
//   refusal AS THE ANSWER (into a course chapter) or hold the session until the poll timed
//   out, and nothing put Copilot on cooldown, so the next request opened another tab and
//   asked again.
//
//   WHERE IT LOOKS, AND WHERE IT DOES NOT. The shared LIMIT_NOTICE_RE shapes ("you've
//   reached your … limit", "daily limit", "too many requests", "out of messages" …) are
//   read from two places only:
//     - alert/status banners and toasts, where a site puts a refusal it does not say as a
//       chat message;
//     - the LAST assistant message, and only when it is short. A refusal is a sentence or
//       two; a real answer that happens to translate "daily limit" is a chapter.
//   The whole page body is never read: the conversation above holds our own prompts,
//   and course material can say "limit" in any sentence. ]]

//   Not [aria-live="polite"]: a chat UI may stream the answer itself into a polite live
//   region, and the answer is judged only through the short-answer rule above.
const BANNERS = '[role="alert"], [role="alertdialog"], [aria-live="assertive"], [class*="toast" i], [class*="banner" i]';
const SHORT_ANSWER = 600;

/** Text of the visible alert/status banners on the page (bounded). */
async function bannerText(page) {
  return page
    .evaluate((sel) => {
      const out = [];
      for (const el of document.querySelectorAll(sel)) {
        if (!el.offsetParent && el.getClientRects().length === 0) continue;
        const t = (el.innerText || "").trim();
        if (t && t.length < 500) out.push(t);
        if (out.length >= 12) break;
      }
      return out.join("\n");
    }, BANNERS)
    .catch(() => "");
}

/**
 * Is Copilot telling us it is used up?
 * → { seconds, notice } or null.
 * @param {import('playwright').Page} page
 * @param {string} [answerText]  the last assistant message, if one was extracted
 */
export async function detectCopilotLimit(page, answerText = "") {
  const answer = String(answerText || "").trim();
  const candidates = [];
  if (answer && answer.length <= SHORT_ANSWER) candidates.push(answer);
  const banners = await bannerText(page);
  if (banners) candidates.push(banners);
  for (const text of candidates) {
    if (looksLimited(text)) {
      return {
        seconds: parseLimitCountdown(text) ?? UNKNOWN_LIMIT_SECONDS,
        notice: limitNotice(text) || text.split("\n")[0].slice(0, 200),
      };
    }
  }
  return null;
}
