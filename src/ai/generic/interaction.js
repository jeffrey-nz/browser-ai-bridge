import { log } from "#app/ui/log.js";
import { captchaGate } from "../../session/CaptchaHandoff.js";
import { colors } from "#app/ui/colors.js";
import { logger } from "#utils/logger.js";
import { pollUntil } from "#utils/poller.js";
import { eventBus } from "#web/eventBus.js";
import {
  clearAndType,
  clickOrFallbackToEnter,
  extractText,
} from "#ai/shared/domInteraction.js";
import { uploadFileToPage } from "#ai/shared/uploadFile.js";
import { classifyUploadError } from "#ai/shared/uploadOutcome.js";
import { cleanAiResponse } from "#ai/shared/markdownCleaner.js";
import { runPromptWorkflow } from "#ai/shared/promptWorkflow.js";
import { DEFAULT_STABLE_POLLS } from "./specs.js";

/** How long a capacity notice with no stated span holds a provider off (see limitError). */
export const CAPACITY_HOLD_S = 900;
import { detectLimitOnPage, describeLimit } from "#ai/shared/usageLimit.js";

/**
 * One interaction implementation, driven by a spec. See specs.js for why.
 *
 * COMPLETION IS DETECTED BY THE ANSWER GOING QUIET, not by a done-signal
 * selector, and that is deliberate. Every site here streams its reply, and a
 * "Copy" button appearing is a per-site detail that changes without notice —
 * whereas "the text stopped growing" is true of all of them and cannot be
 * restyled away. It costs one extra poll interval per turn and buys a provider
 * that keeps working through a redesign.
 */

export function makeInteraction(spec) {
  const L = spec.locators;

  const input = (page) => page.locator(L.inputBox).first();

  async function dismissModals(page) {
    for (const label of spec.dismiss ?? []) {
      const b = page.getByRole("button", { name: label, exact: false }).first();
      if (await b.isVisible({ timeout: 600 }).catch(() => false)) {
        await b.click({ force: true }).catch(() => {});
        logger.info(`[${spec.name}] dismissed "${label}"`);
      }
    }
  }

  async function startNewChat(page) {
    log(`\n🔄 Starting a new ${spec.name} chat context...`);
    await dismissModals(page);

    const btn = page.locator(L.newChatBtn).first();
    const clicked = await btn
      .click({ timeout: 4000 })
      .then(() => true)
      .catch(() => false);

    if (!clicked) {
      await page
        .goto(spec.url, { waitUntil: "domcontentloaded", timeout: 30000 })
        .catch((e) => logger.warn(`[${spec.name}] navigate: ${e.message}`));
    }

    const appeared = await input(page)
      .waitFor({ state: "visible", timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    if (!appeared) {
      //[[ NO COMPOSER IS OFTEN A QUOTA PAGE, NOT A SIGN-OUT. 2026-12-05, laptop bridge:
      //   kimi.ai sent a signed-in account straight to
      //   /membership/pricing?from=reason_quota_exceeded_chat. This only warned "is it
      //   signed in?" and carried on, so the turn failed five minutes later as "Polling
      //   timed out" and the next one walked into the same page. Ask the limit check
      //   first; a hit becomes the same rateLimited hand-off a blocked send gets. ]]
      const blocked = await checkRateLimitHit(page);
      if (blocked) throw limitError(blocked, "no composer");
      logger.warn(`[${spec.name}] composer did not appear — is it signed in?`);
    }
    await page.waitForTimeout(600);
    log(`  ${colors.green("✔")} Clean context established.`);
  }

  async function injectText(page, text) {
    await dismissModals(page);
    await clearAndType(page, input(page), text, {
      chunkSize: 4000,
      triggerEvents: true,
    });
  }

  //[[ A CAPACITY MODAL LOOKS EXACTLY LIKE A BROKEN SEND BUTTON.
  //   The only capacity gate used to be inside waitForCompletion, which is
  //   reached only once a prompt is away. When the notice arrives as a modal it
  //   covers the composer instead, so the send never lands: clickOrFallbackToEnter
  //   burned its four retries, threw a generic "failed to trigger send", and the
  //   turn died with nothing saying why — the provider was never marked
  //   rate-limited, so the tier chain could not route around it and the same tab
  //   met the same modal on the next attempt.
  //   Now a send failure asks the page whether it is a capacity refusal before
  //   giving up. If it is, the error is tagged `rateLimited` (promptWorkflow's
  //   outer catch turns that into a clean hand-off) and the modal is dismissed
  //   so the tab is usable again rather than left poisoned for the next turn. ]]
  async function clickSend(page) {
    try {
      await clickOrFallbackToEnter(
        page,
        page.locator(L.sendBtn).last(),
        input(page),
        page.locator(L.stopBtn).last(),
        { retries: 4, spaceHack: true, ctrlEnterFallback: true },
      );
    } catch (err) {
      const blocked = await checkRateLimitHit(page);
      if (blocked) {
        await dismissModals(page).catch(() => {});
        throw limitError(blocked, "send blocked");
      }
      throw err;
    }
  }

  function captchaError(hit) {
    const e = new Error(
      `${spec.name}: ${hit.notice}. Held off for ${Math.ceil(hit.seconds / 60)} min; a reload cannot clear it.`,
    );
    e.rateLimited = true;
    e.captcha = hit.captcha;
    e.cooldownSeconds = hit.seconds;
    e.limitNotice = hit.notice;
    return e;
  }

  function limitError(blocked, what) {
    if (blocked && blocked.captcha) return captchaError(blocked);
    if (blocked && blocked.seconds) {
      const e = new Error(
        describeLimit(spec.name, blocked.seconds, blocked.notice),
      );
      e.rateLimited = true;
      e.cooldownSeconds = blocked.seconds;
      e.limitNotice = blocked.notice;
      return e;
    }
    //[[ A CAPACITY NOTICE THAT STATES NO SPAN STILL HOLDS THE PROVIDER OFF.
    //
    //   Before 2026-12-12 a spanless notice ("Too many people are chatting with
    //   Kimi") carried no cooldownSeconds, so nothing was recorded and the
    //   executor's back-off ladder (90s, 90s, 120s, 300s) re-asked the SAME
    //   provider in a fresh chat every ~2 minutes. Measured on the laptop lane
    //   that day: kimi met the notice at 12:30, 12:32, 12:34, 12:36, 12:40,
    //   12:41 and 12:43 — an unbroken 13-minute wall — while the caller (a
    //   comprehension run asking one provider at a time, 10-minute timeout)
    //   timed out, asked kimi again "fixing", and lost twenty minutes per story.
    //   An overload outlasts a two-minute retry, so the ladder could never win.
    //
    //   CAPACITY_HOLD_S is that measured wall rounded up. It is longer than the
    //   ladder's whole budget (≤750s with jitter), so beyondBackoffReach skips
    //   the ladder at once, and validateRequest 429s the next single-provider
    //   ask until it clears — the caller moves to its next provider in seconds.
    //   A notice that DOES state its span still uses the stated one above. ]]
    const notice =
      (blocked && blocked.notice) || `${spec.name} is over capacity`;
    const e = new Error(
      `${spec.name} is over capacity (${what}); held off ${Math.round(CAPACITY_HOLD_S / 60)} min`,
    );
    e.rateLimited = true;
    e.cooldownSeconds = CAPACITY_HOLD_S;
    e.limitNotice = notice;
    return e;
  }

  //[[ THE LAST *OUTERMOST* MATCH, NOT THE LAST MATCH IN DOCUMENT ORDER.
  //
  //   `.last()` reads whichever matching element comes last in the DOM, and on a
  //   nested match that is the DEEPEST one, not the answer. Measured live on
  //   chat.qwen.ai (2026-09-24): a single assistant turn matched 13 elements,
  //   because qwen's answer container, its markdown wrapper, its code block, that
  //   block's header, body and viewport ALL carry a class containing "markdown"
  //   or "message"+"content". The last of the 13 was
  //   `qwen-markdown-code-horizontal-scroll-proxy-content` — an empty scroll
  //   shim. So readAnswer returned "".
  //
  //   That empty string is not a cosmetic bug. waitForCompletion stabilises on
  //   `len > 0 && len === lastLen`, so a permanent 0 never satisfies it: the poll
  //   ran the full 300000ms and the turn died as a timeout, on a page where the
  //   model had answered correctly a minute earlier. It looked like a slow
  //   provider and it was an unreadable selector — the same confusion T-005 hit
  //   from the other side, where the selector matched the wrong element rather
  //   than nothing.
  //
  //   Taking the LONGEST match, which this function's old one-line description
  //   claimed it did, is the wrong repair: an earlier turn in the same session
  //   can legitimately be longer than the current one, and answering with it
  //   would be silent corruption rather than a visible timeout. Outermost keeps
  //   BOTH properties — it is the current turn (last), and it is the whole
  //   answer container rather than a fragment of it (outermost). For a spec whose
  //   matches never nest, every match is outermost and this is exactly `.last()`.
  //
  //   Note what this does NOT fix: qwen renders long code blocks in a VIRTUALISED
  //   Monaco viewport that mounts only the visible rows, so the container's
  //   innerText is genuinely partial for a long answer and no selector can reach
  //   the rest. `detectTruncation` below is what refuses those. ]]
  //[[ A CONTINUING THREAD HAS NO FRESH PAGE (spec.continuingThread, 2026-12-05).
  //   Every other provider starts each turn in a new chat, so the last answer
  //   on the page is this turn's. Meta Muse has no new chat: the previous turn's
  //   answer is still the last bubble when this turn starts, it is non-empty and
  //   it does not change, so the stability check below accepted it within five
  //   seconds and bridge:health got the previous reply back as this one's.
  //   For such a spec every answer block on the page is MARKED just before the
  //   send (data-bridge-before-send), and only unmarked blocks are this turn's.
  //   They are joined, because an agent can answer one turn in several bubbles.
  //   Marked, not counted: Muse keeps only its last four bubbles mounted, so
  //   after a new answer the count was still four, nothing lay "past" the
  //   baseline, and the first real turn waited out the full poll timeout with
  //   the answer on screen (2026-12-05, 16:31). ]]
  //   Kept per page: one interaction serves every tab of its provider.
  const turnBaselines = new WeakMap();
  const baselineOf = (page) =>
    turnBaselines.has(page) ? turnBaselines.get(page) : null;

  const BEFORE_SEND = "data-bridge-before-send";

  async function outermostAnswers(page, { newOnly = false } = {}) {
    return page
      .locator(L.responseBlock)
      .evaluateAll(
        (nodes, opts) =>
          nodes
            .filter(
              (n) => !nodes.some((other) => other !== n && other.contains(n)),
            )
            .filter(
              (n) => !(opts && opts.newOnly) || !n.hasAttribute(opts.attr),
            )
            .map((n) => n.innerText || ""),
        { attr: BEFORE_SEND, newOnly },
      )
      .catch(() => null);
  }

  async function markAnswersBeforeSend(page) {
    await page
      .locator(L.responseBlock)
      .evaluateAll(
        (nodes, attr) => nodes.forEach((n) => n.setAttribute(attr, "1")),
        BEFORE_SEND,
      )
      .catch(() => {});
  }

  async function readAnswer(page) {
    if (baselineOf(page) !== null) {
      return ((await outermostAnswers(page, { newOnly: true })) || []).join(
        "\n\n",
      );
    }
    const texts = (await outermostAnswers(page)) || [];
    if (texts.length) return texts[texts.length - 1];
    // evaluateAll is unavailable on some fakes and on a page that navigated
    // mid-poll; the original single-element read is a safe fallback.
    return await page
      .locator(L.responseBlock)
      .last()
      .innerText()
      .catch(() => "");
  }

  //[[ Chrome-only text must count as NO answer during the stability check
  //   (T-005). Mistral's message group renders its turn timestamp and
  //   "Was this helpful?" row before or independently of the model's own
  //   text, so raw innerText can be non-empty and constant — "ready 2:24am"
  //   — for several polls before any real content exists. Judging stability
  //   on the RAW text let that satisfy "stable, non-empty" and declare the
  //   turn done; extractResponse's stripSuffix then emptied it, and its own
  //   never-empty guard (below) restored the raw chrome, which is how a bare
  //   timestamp like "3:59pm" reached a caller as the "answer". Stripping
  //   the SAME declared chrome before measuring length — with no fallback
  //   here, unlike extractResponse — makes chrome-only content read as
  //   length 0, so the poll correctly keeps waiting for the model's actual
  //   text instead of stabilizing on what rendered first. ]]
  function stripChrome(text) {
    let out = String(text || "");
    if (spec.stripPrefix) out = out.replace(spec.stripPrefix, "");
    if (spec.stripSuffix) out = out.replace(spec.stripSuffix, "");
    return out;
  }

  //[[ T-114: extracted from the poll loop below, unchanged, so it can be
  //   tested without driving the whole sendPromptAndWait pipeline — same
  //   convention src/routes/ask/tiers.js's skipTier() and anyRateLimited()
  //   already use ("extracted from the route's loop so it can be tested").
  //   Every generic provider gets the shared detectLimitOnPage() check below;
  //   `spec.rateLimit` adds site-specific phrases on top (only kimi has any). ]]
  //[[ `rateLimit` may be one phrase or several. It began as a single string and
  //   stays valid as one; an array is checked phrase by phrase and hits on the
  //   first match. See the kimi entry in specs.js for why a list exists. ]]
  async function checkRateLimitHit(page) {
    //[[ A human check is not a quota, but it is met in the same three places (no composer,
    //   a send that will not land, a poll that never settles) and wants the same answer:
    //   stop asking this provider for now. captchaGate also calls the owner to it when
    //   SOLVE_CAPTCHAS=owner (src/session/CaptchaHandoff.js). ]]
    const captcha = await captchaGate(page, spec.id, spec.name).catch(
      () => null,
    );
    if (captcha) return captcha;
    //[[ A quota page can say so in its ADDRESS and nowhere in its text: kimi.ai's
    //   /membership/pricing?from=reason_quota_exceeded_chat is a pricing table. The
    //   page states no reset time, so the hold is spec.rateLimitUrlSeconds (1 h default). ]]
    const at = typeof page.url === "function" ? String(page.url() || "") : "";
    if (spec.rateLimitUrl && spec.rateLimitUrl.test(at)) {
      const notice = `redirected to ${at.slice(0, 120)}`;
      logger.warn(`[${spec.name}] quota page: ${notice}`);
      return { seconds: spec.rateLimitUrlSeconds || 3600, notice };
    }
    const phrases = spec.rateLimit
      ? Array.isArray(spec.rateLimit)
        ? spec.rateLimit
        : [spec.rateLimit]
      : [];
    for (const phrase of phrases) {
      const seen = await page
        .getByText(phrase, { exact: false })
        .first()
        .isVisible({ timeout: 200 })
        .catch(() => false);
      if (seen) {
        logger.warn(`[${spec.name}] capacity notice on page: "${phrase}"`);
        return true;
      }
    }

    //[[ FOUR OF THE FIVE GENERIC PROVIDERS HAD NO LIMIT DETECTION AT ALL.
    //
    //   A spec phrase is exact and brittle: only kimi ever had one, so qwen, zai,
    //   mistral and perplexity could sit on a "you are out of quota" page and
    //   this returned false every time, and the poll waited out its full budget
    //   against a page that was never going to answer.
    //
    //   Measured live on www.perplexity.ai, 2026-09-24, while it was limited:
    //     "You've reached your free search limit"
    //     "Your access will reset in a few hours. Upgrade to Perplexity Pro…"
    //   Nothing in the bridge read either line.
    //
    //   So the shared detector runs for every generic provider, and a spec phrase
    //   is now an addition to it rather than the only way in. The notice test is
    //   deliberately much narrower than the one used to locate a COUNTDOWN — a
    //   page mentioning "limits" in a footer must not bench a working provider.
    //   The span it finds rides along on the error, so the cooldown is the one
    //   the site stated rather than a default. ]]
    const limited = await detectLimitOnPage(page).catch(() => null);
    if (limited) {
      logger.warn(
        `[${spec.name}] usage limit on page${limited.notice ? `: "${limited.notice}"` : ""}`,
      );
      return limited;
    }
    return false;
  }

  async function waitForCompletion(page) {
    let aborted = false;
    const onAbort = () => {
      aborted = true;
    };
    eventBus.once("abort_requested", onAbort);

    try {
      await page.waitForTimeout(1200);
      let lastLen = -1;
      let stable = 0;

      return await pollUntil(
        async () => {
          if (aborted) throw new Error("Aborted (Web UI)");

          //[[ A capacity refusal is not a slow answer, and waiting it out is the
          //   wrong move: the tier chain can ask somebody else immediately. Kimi
          //   withdraws an already-rendered reply and restores the prompt when it
          //   is over capacity, so without this the poll would sit watching an
          //   empty composer until it timed out. ]]
          const hit = await checkRateLimitHit(page);
          if (hit && hit.captcha) throw captchaError(hit);
          if (hit) throw limitError(hit, "answer withdrawn");

          //   A continuing thread's turn is not over while the site still shows
          //   its stop control: an agent can pause between bubbles for longer
          //   than the stability window.
          if (baselineOf(page) !== null && L.stopBtn) {
            const running = await page
              .locator(L.stopBtn)
              .first()
              .isVisible()
              .catch(() => false);
            if (running) {
              stable = 0;
              return false;
            }
          }

          const txt = await readAnswer(page);
          const len = stripChrome(txt).trim().length;

          if (len > 0 && len === lastLen) {
            stable += 1;
            if (stable >= DEFAULT_STABLE_POLLS) return true;
          } else {
            stable = 0;
          }
          lastLen = len;
          return false;
        },
        { timeoutMs: 300000, intervalMs: 1500 },
      );
    } finally {
      eventBus.off?.("abort_requested", onAbort);
    }
  }

  async function extractResponse(page) {
    let text = "";
    if (baselineOf(page) !== null) {
      text = await readAnswer(page);
    } else {
      const block = page.locator(L.responseBlock).last();
      text = await extractText(page, block).catch(() => "");
      if (!text || !text.trim()) text = await readAnswer(page);
    }
    //[[ A site-specific header that is not part of the answer. GLM renders its
    //   collapsed reasoning block as the literal words "Thought Process", so
    //   without this every reply arrives as "Thought Process <answer>" and a
    //   caller parsing a one-word reply gets two. Declared per spec rather than
    //   pattern-matched globally: stripping a phrase that a DIFFERENT model
    //   legitimately wrote would be silent corruption of an answer. ]]
    //[[ A CLEANER MUST NEVER EMPTY AN ANSWER. Both strips below are applied only
    //   if something survives them: the mistral suffix rule deleted an entire
    //   reply the first time it ran, and the bridge reported EMPTY_RESPONSE for a
    //   turn the model had answered correctly. Losing the chrome is worth a
    //   little; losing the answer is not, and a rule that can do the second is
    //   not worth the first. ]]
    const trim = (t, re) => {
      if (!re) return t;
      const out = String(t || "").replace(re, "");
      return out.trim() ? out : t;
    };

    text = trim(text, spec.stripPrefix);
    //[[ And the chrome AFTER the answer. Mistral's message group includes the
    //   turn's timestamp and its "Was this helpful?" feedback row, so a one-word
    //   reply arrived as "ready 2:24am Was this helpful? Skip". Narrowing the
    //   response selector further would tie this to Tailwind classes that change
    //   with every redesign; trimming a declared, site-specific tail does not. ]]
    text = trim(text, spec.stripSuffix);
    return cleanAiResponse(text || "");
  }

  async function sendPromptAndWait(page, text, label = "Prompt") {
    if (!spec.continuingThread) {
      return runPromptWorkflow(page, text, label, {
        providerName: spec.name,
        injectText,
        clickSend,
        waitForCompletion,
        extractResponse,
      });
    }
    //   Marked at the send, not before injectText: a retry inside the workflow
    //   re-sends, and must not take the previous attempt's reply as its own.
    const markThenSend = async (p) => {
      await markAnswersBeforeSend(p);
      turnBaselines.set(p, true);
      return clickSend(p);
    };
    try {
      return await runPromptWorkflow(page, text, label, {
        providerName: spec.name,
        injectText,
        clickSend: markThenSend,
        waitForCompletion,
        extractResponse,
      });
    } finally {
      turnBaselines.delete(page);
    }
  }

  //[[ 2026-11-17, MEASURED: Kimi keeps unsent attachments through New Chat AND a reload, so every image turn
  //   that failed to send left its picture in the composer. They piled up to Kimi's 50-file cap; the 51st
  //   upload then failed Kimi's own validation (`.image-thumbnail.error`), the send control never appeared,
  //   and every image turn ran out its retries ("input did not clear and generation did not start"). A spec's
  //   `attachClear` {thumb, remove} removes whatever is already there before this turn's upload: the remove
  //   control is clicked where it is mounted, and a thumbnail is hovered first where it mounts only on hover
  //   (T-031 found it hover-only in 2026-08; it was mounted without hover on 2026-11-17). ]]
  async function clearStaleAttachments(page) {
    const clear = spec.attachClear;
    if (!clear) return 0;
    let removed = 0;
    for (let i = 0; i < 80; i++) {
      const thumbs = page.locator(clear.thumb);
      if ((await thumbs.count()) === 0) break;
      const first = thumbs.first();
      let btn = first.locator(clear.remove);
      if ((await btn.count()) === 0) {
        await first.hover({ timeout: 2000 }).catch(() => {});
        btn = first.locator(clear.remove);
      }
      if ((await btn.count()) === 0) {
        logger.warn(
          `[${spec.name}] a stale attachment has no remove control; ${await thumbs.count()} left`,
        );
        break;
      }
      await btn
        .first()
        .click({ force: true, timeout: 2000 })
        .catch(() => {});
      removed++;
      await page.waitForTimeout(150);
    }
    if (removed)
      logger.info(
        `[${spec.name}] removed ${removed} stale attachment(s) from the composer`,
      );
    return removed;
  }

  async function sendPromptWithFile(page, filePath, text, label = "Visual QA") {
    logger.info(`[${spec.name}] Uploading ${filePath}`);
    await clearStaleAttachments(page).catch((err) =>
      logger.warn(
        `[${spec.name}] clearing stale attachments failed: ${err.message}`,
      ),
    );
    let imageAttached = false;
    let imageAttachedCause;
    // T-053: see uploadFile.js's evidenceOut comment — a `true` gets a
    // cause the same way T-038 gave `false` one.
    const evidenceOut = {};
    try {
      imageAttached = await uploadFileToPage(page, filePath, {
        attachmentBtnSelector: spec.attachBtn,
        verifySelector: spec.attachEvidence,
        secondClickSelector: spec.attachMenuItem,
        requireGrowth: spec.requireGrowth,
        // T-035: left undefined for every provider but kimi, so
        // uploadFileToPage's own 6000ms default applies unchanged there.
        ...(spec.verifyTimeoutMs != null
          ? { verifyTimeoutMs: spec.verifyTimeoutMs }
          : {}),
        evidenceOut,
      });
    } catch (err) {
      imageAttachedCause = classifyUploadError(err);
      logger.warn(
        `[${spec.name}] File upload failed (${imageAttachedCause}): ${err.message} — sending text-only`,
      );
    }
    if (!imageAttached) {
      logger.warn(
        `[${spec.name}] Upload could not be confirmed — sending text-only, caller should not trust a visual answer.`,
      );
    }
    const result = await sendPromptAndWait(page, text, label);
    return {
      ...result,
      imageAttached,
      // T-053 review: evidenceOut carries `evidenceSelectorUsed`
      // unconditionally (set before uploadFileToPage can throw) — a false
      // row needs to prove what selector was actually running just as much
      // as a true row needs to explain what matched, so it is no longer
      // gated behind `imageAttached`.
      ...(imageAttached ? {} : { imageAttachedCause }),
      imageAttachedEvidence: evidenceOut,
    };
  }

  return {
    startNewChat,
    injectText,
    clickSend,
    sendPromptAndWait,
    sendPromptWithFile,
    checkRateLimitHit,
    // Exported for tests the same way checkRateLimitHit is (T-114): which
    // element readAnswer picks decides whether a turn completes at all, and
    // that was unpinned while `.last()` silently read an empty scroll shim.
    readAnswer,
  };
}
