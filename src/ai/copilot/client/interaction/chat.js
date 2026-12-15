import { log } from "#app/ui/log.js";
import { colors } from "#app/ui/colors.js";
import { dismissSidePane } from "./sidepane.js";
import { isCopilot365Url } from "../navigation.js";
import { renderDebugDump } from "./debugDump.js";
import { waitForComposerReady } from "./chat/composer.js";
import { triggerNewChatUI, reloadChatContext } from "./chat/navigation.js";
import { clearComposerAttachments } from "./chat/clearComposerAttachments.js";
import { detectCopilotLimit } from "./prompt/limitCheck.js";
import { describeLimit } from "#ai/shared/usageLimit.js";
import { cooldownManager } from "../../../../session/CooldownManager.js";
import { captchaGate } from "../../../../session/CaptchaHandoff.js";

//[[ A USED-UP COPILOT HAS NO COMPOSER, SO IT FAILED HERE, BEFORE ANY ANSWER EXISTED.
//   2026-12-05: copilot.com replaced the composer with "You've reached your daily limit …
//   check back at 11:00am", and this reported "Text area stayed disabled" after a reload
//   and a debug dump — a setup failure, with no cooldown, so the next request opened a
//   tab and found the same page. Asked first, it is a limit: recorded, and thrown as one. ]]
async function throwIfLimited(page) {
  const captcha = await captchaGate(page, "copilot", "Copilot").catch(
    () => null,
  );
  if (captcha) {
    const err = new Error(
      `Copilot: ${captcha.notice}. Held off for ${Math.ceil(captcha.seconds / 60)} min.`,
    );
    err.rateLimited = true;
    err.captcha = captcha.captcha;
    err.cooldownSeconds = captcha.seconds;
    err.limitNotice = captcha.notice;
    throw err;
  }
  const limit = await detectCopilotLimit(page);
  if (!limit) return;
  cooldownManager.trigger("copilot", limit.seconds, limit.notice);
  const err = new Error(describeLimit("Copilot", limit.seconds, limit.notice));
  err.rateLimited = true;
  err.cooldownSeconds = limit.seconds;
  err.limitNotice = limit.notice;
  throw err;
}

export async function startNewChat(page) {
  log(`\n✨ Starting a new chat context...`);

  const url = (() => {
    try {
      return page.url();
    } catch {
      return "";
    }
  })();

  const is365 = isCopilot365Url(url);

  try {
    await dismissSidePane(page);
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(400);
  } catch {}

  const uiResetSuccess = await triggerNewChatUI(page);
  if (!uiResetSuccess) {
    await reloadChatContext(page);
  }

  // First attempt: wait for composer to be ready
  try {
    await waitForComposerReady(page);
    // Composer state can outlive the conversation reset — clear any leftover
    // attachments now that the composer is interactive.
    await clearComposerAttachments(page);
    log(
      `  ${colors.green("✅")} Clean context established.${is365 ? " (Copilot365)" : ""}`,
    );
    return;
  } catch (_firstErr) {
    await throwIfLimited(page);
    // Composer not ready yet — try a full page reload as a second chance
    log(
      colors.yellow(
        `  [Chat] Composer not ready after new-chat click. Reloading page and retrying...`,
      ),
    );
  }

  await reloadChatContext(page);

  try {
    await waitForComposerReady(page);
    await clearComposerAttachments(page);
    log(
      `  ${colors.green("✅")} Clean context established after reload.${is365 ? " (Copilot365)" : ""}`,
    );
  } catch (err) {
    await throwIfLimited(page);
    await renderDebugDump(
      page,
      err.message,
      is365 ? "Copilot365 New Chat Failure" : "Copilot New Chat Failure",
    );
    throw new Error(
      `Failed to verify new chat started after reload. (${err.message})`,
      { cause: err },
    );
  }
}
