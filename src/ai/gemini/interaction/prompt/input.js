import { GEMINI_SNACKBAR } from "#ai/gemini/locators.js";
import {
  clearAndType,
  clickOrFallbackToEnter,
} from "#ai/shared/domInteraction.js";
import {
  uploadFileToPage,
  waitForAttachmentEvidence,
} from "#ai/shared/uploadFile.js";
import { UPLOAD_CAUSES, UploadOutcomeError } from "#ai/shared/uploadOutcome.js";
import { resolveVisibleInOrder } from "#ai/shared/locatorEngine.js";
import { logger } from "#utils/logger.js";
import fs from "node:fs/promises";

// T-108 clause 3: this list is explicitly generational by its own
// surrounding comment ("The menu button was renamed to 'Upload & tools'
// (older builds: 'Open upload file menu')") — newest build's selector
// first, older builds after. It used to be joined into one CSS selector
// and resolved with `.first()`, which means DOM-earliest, not
// list-earliest: under a join the ordering below carries no meaning at
// all. Selectors themselves are unchanged from before this ticket —
// walked in order now, by resolveVisibleInOrder, so the newest-build
// selector actually IS tried first when more than one happens to match.
const UPLOAD_MENU_BUTTON_SELECTORS = [
  'gem-icon-button[arialabel="Upload & tools"]',
  'gem-icon-button[aria-label="Upload & tools"]',
  'button[aria-label="Upload & tools"]',
  '[aria-label="Upload & tools"]',
  '[aria-label="Open upload file menu"]',
  'button[aria-label*="upload file menu" i]',
];

// Gemini renders an uploaded image as a thumbnail chip above the composer
// once ingestion finishes — this is the same evidence the settle-wait below
// is timed around, made explicit rather than trusted on faith.
export const GEMINI_ATTACHMENT_EVIDENCE =
  'img[src^="blob:" i], [data-test-id*="file-preview" i], [class*="file-preview" i], ' +
  '[class*="uploaded-file" i], [class*="attachment-chip" i]';

export async function uploadFileToGemini(page, filePath, evidenceOut = null) {
  // T-038: mirrors uploadFile.js's own file-existence throw — this is a
  // second, previously-unlisted site for the exact same NOT_OFFERED cause
  // (the shared uploadFileToPage() below is only reached when the menu
  // branch isn't visible, so this check can't be deleted in favour of its).
  try {
    await fs.access(filePath);
  } catch {
    throw new UploadOutcomeError(
      `Upload file not found: ${filePath}`,
      UPLOAD_CAUSES.NOT_OFFERED,
    );
  }

  // Gemini's composer button opens a sub-menu; the OS file chooser only
  // appears after clicking the "Files" / "Upload from computer" item inside
  // that menu, not the top-level button. The menu button was renamed to
  // "Upload & tools" (older builds: "Open upload file menu"). It is a
  // <gem-icon-button> custom element wrapping a plain <button>; the inner
  // button reports as pointer-intercepted, so we target the host element and
  // force the click. Generic uploadFileToPage Strategy 2 times out on the
  // filechooser because the first click only opens a sub-menu.
  // Poll for the upload-menu button rather than giving up after one short
  // check. After a fresh "new chat" the composer toolbar can take several
  // seconds to mount; if we fall through too early the generic fallback
  // (which has no Gemini-matching selector) fails and the prompt is silently
  // sent TEXT-ONLY — fatal for image transcription.
  // T-108 review: this used to read "up to ~3×(4s+1.5s)", from a
  // `menuBtn.isVisible({timeout:4000})` whose timeout option Playwright
  // marks `@deprecated ... ignored` — that check never waited 4s regardless
  // of the number in the comment. It's really 3 near-instant probes and up
  // to two 1.5s sleeps between them (~3s total in the worst case, not
  // ~16.5s) — pre-existing, not something this ticket's own resolveVisibleInOrder
  // (which has no timeout parameter at all, for the same documented reason)
  // introduced.
  let menuBtn = null;
  for (let attempt = 0; attempt < 3 && !menuBtn; attempt++) {
    menuBtn = await resolveVisibleInOrder(
      page,
      "gemini",
      "upload_menu_button",
      UPLOAD_MENU_BUTTON_SELECTORS,
    );
    if (!menuBtn) {
      logger.warn(
        `[Gemini] Upload menu button not ready (attempt ${attempt + 1}/3) — waiting…`,
      );
      await page.waitForTimeout(1500);
    }
  }

  if (menuBtn) {
    // T-093 review: hoisted to the TOP of this branch, not just above
    // waitForAttachmentEvidence — menuBtn.click, uploadItem.waitFor,
    // page.waitForEvent("filechooser"), and fileChooser.setFiles can all
    // throw before that later point (this branch polls up to three times
    // for the menu button precisely because the composer toolbar can take
    // several seconds to mount, so these are not hypothetical failures),
    // and every one of them used to leave evidenceOut at {} for a row that
    // then reached gemini/index.js's catch with no evidence at all — the
    // same fault this ticket opened with, at copilot. Setting it here
    // makes it survive every throw in this branch except the fs.access
    // check ~40 lines above (that one is common to every provider and
    // genuinely has no selector yet to name — see this file's own
    // READER-FACING comment at the caller for the line this covers).
    if (evidenceOut)
      evidenceOut.evidenceSelectorUsed = GEMINI_ATTACHMENT_EVIDENCE;
    await menuBtn.click({ force: true });
    // The menu item is "Files" in current builds; older builds used
    // "Upload from computer".
    // 2026-11-18: the menu now renders each item twice, a visible one and a
    // hidden 16px-wide copy (data-test-id="local-images-files-uploader-button")
    // that `.first()` landed on, so every upload timed out on a hidden item and
    // went out text-only. Take the first VISIBLE match instead.
    const uploadItems = page.locator(
      '[role="menuitem"]:has-text("Upload files"), ' +
        'button:has-text("Upload from computer"), ' +
        '[role="menuitem"]:has-text("Upload from computer"), ' +
        '[role="menuitem"]:has-text("computer"), ' +
        'button:text-is("Files"), [role="menuitem"]:text-is("Files"), ' +
        'button:has-text("Files")',
    );
    let uploadItem = null;
    for (let waited = 0; waited <= 5000 && !uploadItem; waited += 250) {
      for (const cand of await uploadItems.all()) {
        if (await cand.isVisible().catch(() => false)) {
          uploadItem = cand;
          break;
        }
      }
      if (!uploadItem) await page.waitForTimeout(250);
    }
    if (!uploadItem)
      throw new UploadOutcomeError(
        "Gemini's upload menu opened but no visible upload item was found",
        UPLOAD_CAUSES.NOT_OFFERED,
      );
    // The menu panel animates in and can briefly sit partly off-screen, so
    // scroll the item into view before clicking.
    await uploadItem.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 10000 }),
      uploadItem.click({ force: true }).catch(async () => {
        // Fallback: dispatch a DOM click if the normal click is blocked by
        // viewport/animation state. Playwright still catches the chooser.
        await uploadItem.dispatchEvent("click");
      }),
    ]);
    await fileChooser.setFiles(filePath);
    // Gemini ingests the file before the prompt can be sent; large files
    // (multi-MB audio renders) take noticeably longer than a small PNG.
    // Scale the settle wait by file size: ~1.5s base + 1s per MB, capped 30s.
    let settleMs = 1500;
    try {
      const { size } = await fs.stat(filePath);
      settleMs = Math.min(30000, 1500 + Math.round(size / 1024 / 1024) * 1000);
    } catch {}
    await page.waitForTimeout(settleMs);
    // evidenceOut.evidenceSelectorUsed was already set at the top of this
    // branch (T-093 review) — not repeated here, so there is only one
    // place to keep in sync with GEMINI_ATTACHMENT_EVIDENCE.
    const attached = await waitForAttachmentEvidence(page, {
      selector: GEMINI_ATTACHMENT_EVIDENCE,
      timeoutMs: 6000,
    });
    if (attached) {
      logger.info(
        `[Gemini] Uploaded file via sub-menu file chooser (${filePath}) — attachment confirmed`,
      );
      // T-053: this bespoke path never calls the shared uploadFileToPage(),
      // so it has to record its own evidence. Presence-only, same as
      // uploadFileToPage's own requireGrowth:false default (this call site
      // does not pass requireGrowth either) — `grew` stays null because it
      // was never checked, not because it was false.
      if (evidenceOut) {
        evidenceOut.strategy = "gemini_submenu";
        evidenceOut.requireGrowth = false;
        evidenceOut.grew = null;
      }
      return true;
    }
    // T-038: this branch used to `return false` here — a second,
    // previously-unlisted OFFERED-shaped site alongside uploadFile.js:193's
    // (the chooser DID accept the file; only the confirming evidence did
    // not appear). Throw the same UNCONFIRMED cause instead of returning a
    // bare false the wrapper's catch can never see.
    logger.warn(
      `[Gemini] Sub-menu file chooser accepted the file but no thumbnail/chip appeared for ${filePath}`,
    );
    throw new UploadOutcomeError(
      `Sub-menu file chooser accepted the file but no thumbnail/chip appeared for ${filePath}`,
      UPLOAD_CAUSES.UNCONFIRMED,
    );
  }

  return uploadFileToPage(page, filePath, {
    attachmentBtnSelector:
      'button[aria-label*="attach" i], button[aria-label*="image" i], [aria-label="Add image"], [aria-label="Add file"]',
    timeoutMs: 10000,
    verifySelector: GEMINI_ATTACHMENT_EVIDENCE,
    evidenceOut,
  });
}

export async function injectGeminiText(page, text) {
  await clearAndType(
    page,
    page
      .locator('div.ql-editor[contenteditable="true"], rich-textarea > div')
      .first(),
    text,
    { useEvalClear: false, triggerEvents: true, chunkSize: 3000 },
  );
}

export async function clickGeminiSend(page) {
  const snackbar = page
    .locator(GEMINI_SNACKBAR)
    .last();

  await clickOrFallbackToEnter(
    page,
    page
      .locator(
        'button[aria-label*="Send message"], .send-button-container button, button.send-button, [data-test-id="send-button"]',
      )
      .last(),
    page
      .locator('div.ql-editor[contenteditable="true"], rich-textarea > div')
      .first(),
    page
      .locator('button[aria-label*="Stop"], [data-testid="stop-button"]')
      .last(),
    {
      retries: 4,
      ctrlEnterFallback: true,
      shouldAbort: async () => {
        const visible = await snackbar
          .isVisible({ timeout: 200 })
          .catch(() => false);
        if (!visible) return null;
        const txt = await snackbar.innerText().catch(() => "");
        if (
          txt.includes("(13)") ||
          txt.toLowerCase().includes("something went wrong")
        ) {
          const e = new Error("GEMINI_SNACKBAR_ERROR_13");
          e.isUiError = true;
          e.snackText = txt.split("\n")[0].trim();
          return e;
        }
        return null;
      },
    },
  );
}
