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
