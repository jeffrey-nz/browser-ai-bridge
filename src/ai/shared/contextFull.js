//[[ A CONVERSATION THAT IS FULL TAKES NO MORE TURNS, AND IT SAYS SO IN A BANNER.
//
//   Seen 2026-12-05 on chatgpt.com, the 30th turn of a flashcard job held in one
//   conversation: the composer is REMOVED and in its place an
//   <aside role="status"> reads "Context window full — Start a new chat with an
//   automatic summary of this conversation, or upgrade to continue here". The
//   next send found no composer and the job sat on one request.
//
//   The cure is the one a refusal already gets: a fresh chat and the same
//   prompt again (routes/ask/executor/rotator.js). This only recognises the
//   notice; runPromptWorkflow turns it into { needsRotation: true }.
//
//   Read from status/alert regions only, and never from inside a message, so a
//   model that WRITES the words "context window full" in an answer does not
//   trip it. ]]

export const CONTEXT_FULL_RE =
  /context window (?:is )?full|conversation is too long|maximum (?:context )?length for this conversation|reached the (?:maximum )?length of this conversation/i;

/** The notice's text when the page says the conversation is full, else null. */
export async function detectContextFull(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  return page
    .evaluate((src) => {
      const re = new RegExp(src, "i");
      const regions = document.querySelectorAll(
        '[role="status"], [role="alert"], aside',
      );
      for (const el of regions) {
        if (el.closest("[data-message-author-role], article")) continue;
        const text = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (text && text.length < 600 && re.test(text))
          return text.slice(0, 200);
      }
      return null;
    }, CONTEXT_FULL_RE.source)
    .catch(() => null);
}

/** An error runPromptWorkflow returns as { ok: false, needsRotation: true }. */
export function contextFullError(providerName, notice) {
  const err = new Error(`${providerName}: conversation full — ${notice}`);
  err.needsRotation = true;
  err.contextFull = true;
  return err;
}
