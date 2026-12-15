//[[ A COMPOSER THAT IS THERE BUT CANNOT BE REACHED.
//
//   Measured 2026-12-07 on Mistral Le Chat: the session had been signed out and
//   a "Terms of Service — Accept and continue" dialog sat over the page. The
//   composer was present, visible and matched by the selector, so every check
//   that asks "is there a composer?" said yes. But clicks and key presses landed
//   on the dialog's overlay, nothing reached the editor, and the turn failed as
//   "the composer holds 1 of 57 characters", which reads like a typing bug.
//
//   So before typing, ask what is actually on top of the composer: the element
//   at its centre (elementFromPoint). It is COVERED only when both of these hold:
//     - that element is neither the composer, inside it, nor a container of it;
//     - a visible modal (role=dialog/alertdialog, aria-modal, or an open
//       <dialog>) is on the page and does not contain the composer.
//   Requiring both keeps this conservative. A placeholder or a decorative layer
//   over a composer is not a modal, and a composer that lives INSIDE a dialog is
//   not covered by it. A false positive would stop a working provider, which is
//   worse than the confusing message this replaces.
//
//   The reason names the dialog by its accessible name or first heading, and says
//   "signed out" when the page also shows a control whose whole name is Log in or
//   Sign in, the same test blockedPage.isGuestPage uses. ]]

const SIGN_IN_NAME = /^\s*(log ?in|sign ?in|sign ?up|sign up for free)\s*$/i;

/** Runs IN THE PAGE with the composer element. Self-contained: no imports. */
export function readCoverSignals(el, signInSource) {
  const signIn = new RegExp(signInSource, "i");
  const shown = (n) => {
    const r = n.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(n);
    return (
      st.visibility !== "hidden" &&
      st.display !== "none" &&
      Number(st.opacity) > 0.05
    );
  };
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + Math.min(r.height / 2, 20);
  const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
  const hit = inView ? document.elementFromPoint(x, y) : null;
  const hitIsComposer =
    !hit || hit === el || el.contains(hit) || hit.contains(el);

  const modals = [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]',
    ),
  ].filter((d) => shown(d) && !d.contains(el));
  const modal =
    modals.find((d) => hit && (d.contains(hit) || hit.contains(d))) ||
    modals[0] ||
    null;

  let title = "";
  let role = "";
  if (modal) {
    role =
      modal.getAttribute("role") ||
      (modal.tagName === "DIALOG" ? "dialog" : "modal");
    const by = modal.getAttribute("aria-labelledby");
    const labelled = by
      ? by
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.innerText || "")
          .join(" ")
      : "";
    const heading = modal.querySelector("h1, h2, h3, h4, [role='heading']");
    title = (
      modal.getAttribute("aria-label") ||
      labelled ||
      heading?.innerText ||
      ""
    ).trim();
  }

  const signInControl = [
    ...document.querySelectorAll("button, a, [role='button'], [role='link']"),
  ].find(
    (n) =>
      shown(n) &&
      signIn.test((n.innerText || n.getAttribute("aria-label") || "").trim()),
  );

  return {
    inView,
    hitIsComposer,
    modal: Boolean(modal),
    title: title.replace(/\s+/g, " ").slice(0, 80),
    role,
    signIn: signInControl
      ? (
          signInControl.innerText ||
          signInControl.getAttribute("aria-label") ||
          ""
        ).trim()
      : "",
  };
}

/** Signals → a sentence saying what covers the composer, or null when nothing does. Pure. */
export function describeCover(s) {
  if (!s || !s.inView || s.hitIsComposer || !s.modal) return null;
  const role = s.role || "dialog";
  const kind = `${/^[aeiou]/i.test(role) ? "an" : "a"} ${role}`;
  const what = s.title ? `${kind} "${s.title}"` : kind;
  const out = `the composer is covered by ${what}`;
  if (s.signIn)
    return `${out}, and the page is signed out (it shows "${s.signIn}")`;
  return out;
}

/** What covers this composer, or null. Never throws: an unreadable page is "not covered". */
export async function composerCover(locator) {
  const s = await locator
    .evaluate(readCoverSignals, SIGN_IN_NAME.source, { timeout: 2000 })
    .catch(() => null);
  return describeCover(s);
}

//[[ A "WHAT'S NEW" SPLASH IS DISMISSED; ANYTHING THAT ASKS FOR CONSENT IS NOT.
//
//   Measured 2026-12-12 on grok.com: a dialog "Grok is now more powerful" (four
//   feature blurbs, one button "Let's go") covered the composer, and every grok
//   turn of a comprehension run failed with "Someone has to deal with it in the
//   browser" until a person clicked it. An announcement asks nothing of anyone:
//   acknowledging it changes no setting and accepts no term.
//
//   So ONE acknowledgement click is allowed, and only when all of these hold:
//     - the page is not signed out (a sign-in wall is a human's job);
//     - the dialog's text names no term, policy, consent, payment or plan;
//     - the button pressed has an acknowledgement's whole name ("Got it",
//       "Let's go", "Close", "Not now"…) — never "Accept", "Agree" or "Continue",
//       which on these sites is how terms are taken.
//   Anything else still stops the turn with the sentence describeCover writes. ]]

const ACK_NAME =
  /^\s*(let'?s go|got it|ok(ay)?|close|dismiss|not now|maybe later|skip|no,? thanks|start chatting|×|x)\s*[!.]?\s*$/i;
const CONSENT_TEXT =
  /\b(terms|privacy|policy|consent|cookies?|agree|accept|subscri\w*|upgrade|payment|billing|pricing|plan|age|birth|verify|log ?in|sign ?in)\b/i;

/** { text, buttons: [names] } of the covering dialog → the button name to press, or null. Pure. */
export function pickAcknowledge(d) {
  if (!d || !Array.isArray(d.buttons) || !d.buttons.length) return null;
  if (CONSENT_TEXT.test(String(d.text || ""))) return null;
  const names = d.buttons.map((b) => String(b || "").trim()).filter(Boolean);
  if (names.some((n) => CONSENT_TEXT.test(n))) return null;
  return names.find((n) => ACK_NAME.test(n)) ?? null;
}

/** Press an announcement's acknowledgement once; true when the composer is then reachable. */
export async function dismissAnnouncement(page, locator) {
  const s = await locator
    .evaluate(readCoverSignals, SIGN_IN_NAME.source, { timeout: 2000 })
    .catch(() => null);
  if (!describeCover(s) || s.signIn) return false;
  const d = await page
    .evaluate(() => {
      const m = [
        ...document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]',
        ),
      ].find((n) => n.getBoundingClientRect().width > 2);
      if (!m) return null;
      return {
        text: (m.innerText || "").replace(/\s+/g, " ").slice(0, 2000),
        buttons: [...m.querySelectorAll("button, [role='button']")].map((b) =>
          (b.innerText || b.getAttribute("aria-label") || "").trim(),
        ),
      };
    })
    .catch(() => null);
  const name = pickAcknowledge(d);
  if (!name) return false;
  const modal = page
    .locator(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]',
    )
    .first();
  await modal
    .getByRole("button", { name, exact: true })
    .first()
    .click({ timeout: 5000, noWaitAfter: true })
    .catch(() => {});
  await page.waitForTimeout(800);
  return !(await composerCover(locator));
}
