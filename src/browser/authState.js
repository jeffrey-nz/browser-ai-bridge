import { diagnoseBlockedPage } from "#ai/shared/blockedPage.js";
import { detectCaptcha } from "#ai/shared/captcha.js";

//[[ IS EACH PROVIDER SIGNED IN? Asked of a fresh tab of its own, for each one, because a
//   tab a session holds may be mid-answer and must not be navigated. The fresh tab shares
//   the profile's cookies, so it sees exactly what a new session would, carries no
//   bridge mark, and closes when it has answered. No prompt is sent, so this is cheap
//   enough to run every hour, where a real turn (bridge:health) costs minutes. ]]

const SETTLE_MS = 5000;
const DISMISS_MS = 700;

export async function stateOf(context, provider) {
  const page = await context.newPage();
  try {
    await page.goto(provider.url, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForTimeout(SETTLE_MS);
    const url = page.url();
    //[[ A MODAL HIDES THE SIGN-IN CONTROL FROM THE CHECK BELOW. 2026-12-05, laptop bridge: Mistral
    //   greeted a guest with a "Vibe Terms of Service" Radix dialog. A modal marks everything outside
    //   it aria-hidden, so getByRole could not see the page's "Sign in" link, the composer behind the
    //   dialog was still "visible", and a guest page reported signedIn — while every real turn failed
    //   with "the composer holds 1 of 514 characters" because the dialog's focus trap ate the typing.
    //   An open modal therefore says so, and decides nothing. ]]
    const captcha = await detectCaptcha(page);
    if (captcha)
      return {
        state: "captcha",
        url,
        detail: `${captcha.kind}: ${captcha.detail}`,
      };
    const modal = await page
      .locator(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"], [role="dialog"][data-state="open"]',
      )
      .first();
    let covered = await modal.isVisible({ timeout: 800 }).catch(() => false);
    //[[ AN ADVERT CLOSES ON ESCAPE; terms that must be accepted do not. 2026-12-27: Perplexity's "Computer is
    //   available for you to try" made a signed-in account read as unknown all day. Once it is gone the page
    //   behind is readable, so the checks below decide as usual. Nothing in the dialog is ever clicked. ]]
    if (covered) {
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(DISMISS_MS);
      covered = await modal.isVisible({ timeout: 800 }).catch(() => true);
    }
    if (covered) {
      const title = (
        (await modal.getAttribute("aria-label").catch(() => null)) ||
        (await modal
          .locator("h1, h2, h3, [id*='title' i]")
          .first()
          .innerText({ timeout: 800 })
          .catch(() => "")) ||
        "untitled"
      )
        .trim()
        .slice(0, 80);
      return {
        state: "unknown",
        url,
        detail: `a dialog covers the page: "${title}"`,
      };
    }
    const diagnosis = await diagnoseBlockedPage(page);
    if (diagnosis?.kind === "suspended")
      return { state: "suspended", url, detail: diagnosis.notice };
    if (diagnosis?.kind === "signedOut")
      return {
        state: "signedOut",
        url,
        detail: diagnosis.guest ? "guest page" : "sign-in wall",
      };
    const composer = await page
      .locator(
        'textarea, [contenteditable="true"], input[type="text"][placeholder]',
      )
      .first()
      .isVisible({ timeout: 1500 })
      .catch(() => false);
    return composer
      ? { state: "signedIn", url }
      : { state: "unknown", url, detail: "no composer and no sign-in control" };
  } catch (err) {
    return {
      state: "unknown",
      url: provider.url,
      detail: String(err.message).split("\n")[0],
    };
  } finally {
    await page.close().catch(() => {});
  }
}

//[[ EVERY PROVIDER, ONE AT A TIME. Ten tabs opened together are ten blank tabs for a moment, and
//   the janitor keeps one, so most checks were closed mid-load and came back "could not tell". ]]
export async function surveyAuth(context, providers) {
  const states = {};
  for (const p of providers) {
    states[p.id] = await stateOf(context, p);
    lastAuth[p.id] = { ...states[p.id], checkedAt: new Date().toISOString() };
  }
  return states;
}

//[[ THE LAST ANSWER PER PROVIDER, kept so the dashboard can show it on every refresh without
//   opening a tab per provider each time. Any survey — startup, GET /api/auth, the
//   dashboard's re-check button — updates it. ]]
const lastAuth = {};

export function lastAuthStates() {
  return { ...lastAuth };
}

//[[ ONE LINE FOR A LOG: who is signed in, and who is not and why. ]]
export function summariseAuth(states) {
  const ids = Object.keys(states);
  const ok = ids.filter((id) => states[id].state === "signedIn");
  const rest = ids
    .filter((id) => states[id].state !== "signedIn")
    .map(
      (id) =>
        `${id} (${states[id].state}${states[id].detail ? `: ${states[id].detail}` : ""})`,
    );
  return {
    ok,
    notOk: rest,
    line:
      `signed in ${ok.length}/${ids.length}: ${ok.join(", ") || "none"}` +
      (rest.length ? ` — NOT: ${rest.join("; ")}` : ""),
  };
}
