/**
 * Sites that need no bespoke provider — just their selectors.
 *
 * The five existing providers each own a directory of 330 to 4,277 lines, and
 * most of that is the same shape: type into the composer, click send, wait for
 * the answer to stop growing, read the last block. What actually differs
 * between sites is a handful of selectors. Five more hand-written directories
 * would have been ~1,650 lines of near-duplicate to keep in step with five
 * changing web apps.
 *
 * So: one implementation, parameterised. A site that outgrows it — a mode menu,
 * a thinking block to strip, an upsell modal that has to be dismissed by name —
 * graduates to its own directory, which is what chatgpt/gemini/copilot already
 * did. This is where a provider STARTS, not a cage.
 *
 * EVERY SELECTOR BELOW WAS READ OFF THE LIVE PAGE while signed in, on
 * 2026-08-18, not guessed. The survey that produced them is the same thing
 * `npm run audit` does when one breaks.
 */

/** Text has stopped growing for this many consecutive polls → the turn is done. */
export const DEFAULT_STABLE_POLLS = 3;

export const GENERIC_SPECS = {
  //[[ Kimi's composer is a contenteditable div, and its send control is a plain
  //   div with no role and no aria-label — so `clickOrFallbackToEnter` cannot find
  //   it by any accessible name and the class is the only handle there is.
  //
  //   MEASURED AND UNRESOLVED (2026-08-18): Kimi accepted a prompt, rendered the
  //   answer with its Copy/Share controls, then WITHDREW it and put the text back
  //   in the composer, showing "Too many people are chatting with Kimi right now.
  //   Subscribe to enter a dedicated priority queue!". That is a capacity refusal,
  //   not a selector fault, and it is why `rateLimit` matches that sentence: the
  //   bridge should fall through to another provider rather than sit in a queue.
  //
  //   T-006: THE REAL FAULT WAS responseBlock, AND IT WAS A REDESIGN, NOT THE
  //   RATE LIMIT. Kimi's site was rebuilt since the note above was written —
  //   `.message-list` does not exist anywhere in the current DOM (0 matches,
  //   confirmed live), so readAnswer() always returned "", the completion
  //   poll's `len > 0` check never passed, and every turn ran out the full
  //   300s poll timeout regardless of whether the model had already answered.
  //   It had: live-verified turns show the answer rendered and complete
  //   ("PONG", with its Copy/regenerate/Share/thumbs row) while the bridge
  //   was still waiting. Same failure shape as T-005's mistral/qwen — a
  //   completion check with nothing to read — except here the selector
  //   matches NOTHING at all rather than the wrong element, so it was never
  //   going to intermittently work the way T-005's bug did.
  //
  //   Current structure: the assistant's final answer is a `.markdown-
  //   container` inside `.chat-content-item-assistant`; Kimi's own visible
  //   "Think" reasoning toggle renders as a SIBLING `.markdown-container`
  //   that additionally carries `.toolcall-content-text` — excluding that
  //   class is what keeps the reasoning block from being mistaken for the
  //   answer, the same shape as T-005's exclusions for mistral and qwen.
  //
  //   NOT FULLY RELIABLE EVEN WITH THE FIX (2026-08-21): the selector above
  //   is verified correct — it reads the right element when Kimi answers —
  //   but Kimi still does not complete every turn. 4 runs post-fix: 3
  //   completed in 28-38s each, 1 (run1, t006-kimi-run1.json) ran out the
  //   full 300s poll timeout with no answer, confirmed via bridge-server
  //   log timestamps to have happened AFTER this fix was already loaded,
  //   not before it. So: 3 of 4 (~75%), not "fixed" in the sense of
  //   reliably completing — the responseBlock bug is gone, but some other,
  //   undiagnosed cause still occasionally stalls the turn entirely. ]]
  kimi: {
    id: "kimi",
    name: "Kimi",
    url: "https://www.kimi.ai/?chat_enter_method=new_chat",
    urlMatch: (u) => u.includes("kimi.ai"),
    maxPromptChars: 100000,
    locators: {
      newChatBtn: "a.new-chat-btn",
      inputBox:
        ".chat-input-editor[contenteditable='true'], .chat-input-editor",
      sendBtn: ".send-button-container:not(.disabled)",
      stopBtn: "[class*='stop' i]",
      responseBlock:
        "div.chat-content-item-assistant div.markdown-container:not(.toolcall-content-text)",
      doneSignal: null,
    },
    // The composer placeholder says "Ask anything. Images work too.", but no
    // input[type=file] exists until the toolkit is opened; the shared uploader's
    // click-then-chooser strategy is the one that applies here.
    //
    // T-030, LIVE-VERIFIED: opening the toolkit is only the FIRST click — it
    // reveals a `.toolkit-popover` menu ("Add files & photos", Plugins,
    // Skills, Web search), and no file input or chooser exists until the
    // "Add files & photos" item is ALSO clicked. That item is a
    // `<label class="toolkit-item">` wrapping the real hidden input, so
    // clicking it fires a native `filechooser` event directly — confirmed via
    // CDP against the live kimi.ai composer (attach-diagnose-style probe).
    attachBtn: ".icon-button.toolkit-trigger-btn, input[type='file']",
    attachMenuItem: "label.toolkit-item:has-text('Add files & photos')",
    //[[ T-031, LIVE-VERIFIED: an upload that errors client-side (a
    //   malformed/too-small file) leaves an `.image-thumbnail.error` node in
    //   `.chat-editor-attachment-area` that clicking "New Chat" (the SPA
    //   button, not a reload) does NOT clear — confirmed surviving three
    //   consecutive New Chat clicks in one live session, still matching
    //   DEFAULT_ATTACHMENT_EVIDENCE's `[class*="thumbnail" i]` and still
    //   satisfying waitForAttachmentEvidence() (verify()'s own call)
    //   afterwards. An unsent SUCCESS thumbnail left the same way (upload
    //   without sending) is just as sticky. Two independent defects, one
    //   fix each:
    //     1. SAME-TURN: a malformed upload's OWN error thumbnail satisfies
    //        the default evidence selector just as readily as a real one —
    //        attachEvidence narrows kimi to `.image-thumbnail.success`,
    //        which `.error` never carries.
    //     2. LATER-TURN: a stuck thumbnail (either state) surviving New
    //        Chat can satisfy THAT selector for a turn that never
    //        genuinely re-verified — requireGrowth (uploadFile.js) makes
    //        verify() require the match count to grow past what it already
    //        was when this call's own upload attempt started, so a stale
    //        leftover from an earlier turn can't stand in for this turn's
    //        own evidence. (Tried first: clicking the stuck thumbnail's own
    //        `.image-delete-icon` away in startNewChat. Abandoned — it
    //        isn't just CSS-hidden pre-hover, it doesn't mount in the DOM
    //        until its thumbnail is hovered, and automating that reliably
    //        through repeated live runs proved too flaky to stand behind;
    //        requireGrowth reaches the same guarantee without touching the
    //        page at all.) ]]
    attachEvidence: ".image-thumbnail.success",
    requireGrowth: true,
    // 2026-11-17: leftovers piled up to Kimi's 50-file cap and every upload after failed validation; each turn
    // now starts with an empty attachment area (clearStaleAttachments, interaction.js).
    attachClear: {
      thumb: ".chat-editor-attachment-area .image-thumbnail",
      remove: ".image-delete-icon",
    },
    //[[ T-035, MEASURED (2026-08-21): the inherited 6000ms default
    //   (uploadFile.js) was never chosen for kimi — nothing in src/ ever
    //   passed a verifyTimeoutMs override before this. 10 unthrottled, live
    //   uploads of a real valid image on kimi.ai, timed from
    //   uploadFileToPage() entry to .image-thumbnail.success count reaching
    //   baseline+1 (an independent 100ms-poll watcher, not gated by any
    //   timeout): 4627, 4697, 4737, 4792, 4836, 4941, 5148, 5244, 5866,
    //   8785ms (min 4627 / max 8785 — reports/vision-probe/
    //   t035-kimi-verify-timeout.json). The 8785ms run (the first of the
    //   batch, a cold navigation) ALREADY exceeds the 6000ms default, so
    //   that default was reading a genuinely valid, landed upload as
    //   imageAttached:false roughly 1 run in 10 in this sample. 15000ms
    //   carries ~1.7x headroom over the single worst observed sample —
    //   deliberately more than the observed max alone, since 10 runs does
    //   not bound the true tail and another cold-start-shaped run is
    //   plausible. This constant only lengthens the SUCCESS path's ceiling;
    //   the failure-path cost this also raises is measured and accepted
    //   separately (same report, failurePath field). ]]
    verifyTimeoutMs: 15000,
    //[[ ONE FIXED SENTENCE IS A HOSTAGE TO THE SITE'S COPYWRITER.
    //   This was the single string "Too many people are chatting with Kimi",
    //   which is exactly what kimi.ai showed in 2026-08 and is still the most
    //   common form. A site reserves the right to reword its own overload
    //   notice, and when it does the per-provider gate below stops firing: the
    //   turn then sits out the full 300s completion poll and lands in manual
    //   recovery instead of handing off to the next provider — which is the
    //   "stuck on the Kimi modal" report this list answers (2026-09-22).
    //   Every phrase here is one only a capacity notice says. Deliberately NOT
    //   included: "rate limit" and "try again later", which a model can easily
    //   write inside a perfectly good answer — this gate reads the whole page,
    //   so a false positive throws away a turn that had already succeeded. ]]
    rateLimit: [
      "Too many people are chatting with Kimi",
      "Too many people are chatting",
      "dedicated priority queue",
      "Too many requests",
      //   2026-12-05: a "Tips / Credits used up. / Got it / Upgrade" modal on send,
      //   the composer left holding the prompt. Only a credit notice says it.
      "Credits used up",
    ],
    //[[ 2026-12-05: a signed-in account over its quota is sent to
    //   /membership/pricing?from=reason_quota_exceeded_chat, a page with no
    //   composer and none of the phrases above. ]]
    rateLimitUrl: /[?&]from=reason_quota_exceeded/i,
    dismiss: ["Got it", "Close"],
  },

  qwen: {
    id: "qwen",
    name: "Qwen",
    url: "https://chat.qwen.ai/",
    urlMatch: (u) => u.includes("qwen.ai"),
    maxPromptChars: 100000,
    locators: {
      newChatBtn: "a[href='/'], [class*='new-chat' i]",
      inputBox:
        "textarea.message-input-textarea, textarea[placeholder*='Ask Qwen' i]",
      sendBtn: ".message-input-right-button-send",
      stopBtn: "[class*='stop' i]",
      //[[ WRONG ABOUT WHICH SIDE "message"+"content" MATCHES (T-005). Qwen's
      //   own paragraph carries `user-message-content` — a class containing
      //   BOTH "message" and "content" on the QUESTION, not the answer. The
      //   assistant's markdown spans already match the first alternative, but
      //   `.last()` over BOTH alternatives together doesn't guarantee DOM
      //   order puts an assistant element after the user's, and for a fast
      //   short answer the user's bubble alone can be the only thing
      //   rendered when the completion poll's stability check runs, giving a
      //   verbatim echo of the prompt. The assistant's own class is
      //   `response-message-content` — excluding anything with "user" in its
      //   class keeps the second alternative's intent (a message/content
      //   block) while dropping the one turn it was never meant to match.
      //   Verified live: chat.qwen.ai, T-005 hand-back. ]]
      responseBlock:
        "[class*='markdown' i], [class*='message' i][class*='content' i]:not([class*='user' i])",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    dismiss: [],
  },

  zai: {
    id: "zai",
    name: "Z.ai (GLM)",
    url: "https://chat.z.ai/",
    urlMatch: (u) => u.includes("z.ai"),
    maxPromptChars: 100000,
    //[[ The cleanest of the five: a textarea with a stable id, a send button with
    //   a real class, and a file input that names .png/.jpg in its accept list —
    //   so image work needs no click-through-to-chooser dance.
    //
    //   T-014, THEN REVERTED ON RE-CHECK. imageAttached was false on every
    //   recorded zai run, yet t006-zai-r2-run1.json is a PASS with the count and
    //   colour both correct — a real read reported as unconfirmed. First fix
    //   tried `.chip-scroll` (the class wrapping the composer's file-attachment
    //   card) as a per-provider verifySelector. WRONG: a negative control on a
    //   genuinely empty composer — a brand-new tab, nothing uploaded this turn —
    //   still found `.chip-scroll` present and visible, because zai persists
    //   UNSENT draft attachments against the account itself, across tabs, once a
    //   submission fails (the same "input did not clear and generation did not
    //   start" fault T-006 already documents leaves its half-sent image sitting
    //   in the composer rather than clearing it). A live check found three such
    //   stuck drafts, each a real `<img>`-bearing chip identical in shape to a
    //   genuine new upload, left over from this repo's own earlier test runs.
    //   `.chip-scroll` cannot tell "attached this turn" from "some earlier
    //   turn's upload never got dismissed", so it would have reported
    //   imageAttached:true on every future zai turn regardless of whether that
    //   turn's own upload worked — worse than the bug it was meant to fix.
    //   Reverted to the shared DEFAULT_ATTACHMENT_EVIDENCE (i.e. no
    //   attachEvidence override): zai is back to reporting imageAttached:false
    //   unconfirmed, same as before this ticket, which is the conservative,
    //   correct-when-uncertain answer. A real fix needs either a selector that
    //   can identify THIS turn's own chip specifically (nothing in the DOM
    //   distinguishes one chip from another) or zai's stuck-draft accumulation
    //   fixed at the source — both out of this ticket's scope. ]]
    locators: {
      newChatBtn: "a[href='/'], button:has-text('New Chat')",
      inputBox: "textarea#chat-input",
      //[[ 2026-12-05: the class went; the button is now #send-message-button,
      //   aria-label "Send Message". The class stays last for a rollback. ]]
      sendBtn:
        "#send-message-button, button[aria-label='Send Message' i], button.sendMessageButton",
      stopBtn: "button[class*='stop' i]",
      responseBlock: "[class*='markdown' i], [class*='prose' i]",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    //[[ 2026-12-05: a "GLM-5.4 Launches" announcement (role=dialog, two pages,
    //   an icon button labelled "Close") opens over the composer for the account. ]]
    dismiss: ["Close"],
    //[[ GLM prefixes its answer with a collapsed reasoning block that renders as
    //   the literal words "Thought Process". Left in, every answer arrives as
    //   "Thought Process <answer>" and anything parsing a one-word reply breaks. ]]
    stripPrefix: /^Thought Process\s*/i,
  },

  //[[ Mistral and Perplexity expose no send button until the composer has text,
  //   so `sendBtn` is a best-effort and Enter is the real path. clickOrFallbackToEnter
  //   already prefers the button and falls back, which is exactly this case. ]]
  mistral: {
    id: "mistral",
    name: "Mistral Le Chat",
    // Chat was merged into Work in 2026-11; /chat only redirects here.
    url: "https://chat.mistral.ai/work",
    urlMatch: (u) => u.includes("mistral.ai"),
    maxPromptChars: 100000,
    locators: {
      newChatBtn:
        "button[aria-label='New chat' i], a[aria-label='New chat' i], a[href='/chat'], button:has-text('New Chat')",
      //[[ EDITABLE ONLY. Every sent user message is rendered as a read-only
      //   `div.rich-text-editor.ProseMirror[contenteditable=false]`, ABOVE the
      //   composer in document order. The old bare `div.ProseMirror` fallback
      //   therefore made `.first()` the first sent message once a chat had
      //   one: the send check read "Reply with OK" out of that bubble, judged
      //   the send failed, reloaded and sent the prompt again. ]]
      inputBox:
        "div.rich-text-editor[contenteditable='true'], div.ProseMirror[contenteditable='true'], div[contenteditable='true'][role='textbox']",
      sendBtn: "button[type='submit'], button[aria-label*='send' i]",
      stopBtn: "button[aria-label*='stop' i]",
      //[[ Mistral styles with Tailwind utilities and no semantic class, so there
      //   is nothing like ".markdown" to match. Each turn is a [class*="group/message"]
      //   and the USER's bubble is the one carrying ms-auto (right-aligned) on an
      //   inner div. My first attempt matched "prose" and "markdown", found
      //   neither, and the poll waited on empty text for five minutes while the
      //   answer sat on screen.
      //
      //   WRONG ABOUT WHAT ".last()" WOULD DO (T-005). The user's turn is the
      //   ONLY [class*="group/message"] element that exists for the first few
      //   seconds of a turn — Mistral does not create the assistant's own
      //   group/message wrapper until its reply actually starts streaming. With
      //   the plain selector, `.last()` on a one-element list IS the user's
      //   bubble, its text never changes, and the stability poll below saw a
      //   constant non-empty length from its very first read — "done" fired
      //   before Mistral had rendered a single token of an answer, extracting
      //   the prompt (or, once stripSuffix stripped it to nothing and the
      //   never-empty guard restored the original, a bare timestamp) instead.
      //   Excluding the ms-auto branch means the selector matches NOTHING
      //   until the assistant's own bubble exists, so the poll's `len > 0`
      //   check correctly keeps waiting instead of stabilizing on the wrong
      //   element. Verified live: chat.mistral.ai/chat, T-005 hand-back.
      //
      //   2026-11-14: each turn now also carries data-message-author-role, which
      //   names the side outright; it leads, and the ms-auto rule stays as the
      //   fallback for a build without it. ]]
      responseBlock:
        "[data-message-author-role='assistant'], [class*='group/message']:not([data-message-author-role]):not(:has([class*='ms-auto']))",
      doneSignal: null,
    },
    //[[ T-030, LIVE-VERIFIED: the composer's leftmost "+" icon is a real
    //   button — misleadingly `aria-label="Open settings menu"`, not
    //   anything attach-shaped, which is why the generic button-guessing
    //   fallback in uploadFile.js never found it — that opens a dropdown
    //   ("Upload Files", Connectors, Tools, Projects, Libraries, Workflows,
    //   Agents). No input[type="file"] exists anywhere in the DOM until
    //   its "Upload Files" item is ALSO clicked; that click fires a native
    //   `filechooser` event directly. Confirmed via CDP against the live
    //   chat.mistral.ai composer. ]]
    attachBtn: "button[aria-label='Open settings menu']",
    attachMenuItem: "button:has-text('Upload Files')",
    //[[ T-030: DEFAULT_ATTACHMENT_EVIDENCE never matches here — the uploaded
    //   image renders as `<img src="data:image/...">`, not `blob:`, with no
    //   "attachment"/"thumbnail"/"preview"/"chip"/"file" class of its own.
    //   Its nearest distinguishing ancestor is `.group/zoomable-image`
    //   (Mistral's own hover-to-zoom wrapper). NEGATIVE CONTROL RUN, same
    //   standard T-014's zai revert set: on a fresh chat with nothing
    //   uploaded, `[class*="zoomable-image" i]` matches 0 elements — unlike
    //   zai's `.chip-scroll`, this does not persist a stuck draft across a
    //   reload. ]]
    attachEvidence: "[class*='zoomable-image' i]",
    rateLimit: null,
    //[[ "COMPOSER HOLDS 1 OF 13 CHARACTERS" WAS A DIALOG, NOT THE EDITOR.
    //   2026-11-14: Mistral merged Chat into Work (/chat now redirects to /work)
    //   and greets the account once with a "We've merged Chat into Work" Radix
    //   dialog. Its focus trap swallows every real keystroke, so execCommand,
    //   keyboard.insertText and Ctrl+A/Backspace all did nothing; the only event
    //   that reached the editor was clearAndType's own synthetic keydown "a",
    //   dispatched straight onto the element — which is the "1" of "1 of 13".
    //   Closed, the same clearAndType lands all 42 of 42 characters. The close
    //   button's label is "Close Chat and Work introduction"; matching on
    //   "introduction" also catches the next "Close … introduction" tour. Not
    //   "Skip": the feedback row under every answer has a Skip button too. ]]
    //   2026-12-05, signed in: a "New Connectors, powered by MCP" announcement
    //   (Later / View Connectors) did the same, "composer holds 2 of 57". "Later"
    //   and "Not now" are announcement-only words; the feedback row has neither.
    dismiss: ["introduction", "Later", "Not now"],
    //[[ The message group carries the turn timestamp and the feedback row, so a
    //   one-word reply came back as "ready 2:24am Was this helpful? Skip". ]]
    //[[ 2026-12-05: signed in, Mistral opens each answer with its reasoning line,
    //   "Thought for 1s", inside the same message group, so PONG came back as
    //   "Thought for 1s PONG". ]]
    stripPrefix:
      /^\s*Thought for (?:a few |\d+\s*)?(?:s|sec(?:ond)?s?|min(?:ute)?s?)\b\s*/i,
    stripSuffix: /\s*\d{1,2}:\d{2}\s*(?:am|pm)\b[\s\S]*$/i,
  },

  perplexity: {
    id: "perplexity",
    name: "Perplexity",
    url: "https://www.perplexity.ai/",
    urlMatch: (u) => u.includes("perplexity.ai"),
    maxPromptChars: 100000,
    locators: {
      newChatBtn: "a[href='/'], button[aria-label*='new' i]",
      //[[ 2026-11-14: #ask-input is gone. The composer is now a Lexical editor,
      //   div.composer-editable[contenteditable][role=textbox]
      //   [aria-label="Ask anything…"][data-lexical-editor]. Role and the
      //   Lexical marker lead, so a renamed class or label does not break it;
      //   the old id stays last for a rollback. ]]
      inputBox:
        "div[contenteditable='true'][role='textbox'][data-lexical-editor], " +
        "div.composer-editable[contenteditable='true'], " +
        "div[contenteditable='true'][role='textbox'][aria-label*='Ask' i], " +
        "div#ask-input[contenteditable='true'], textarea#ask-input",
      sendBtn:
        "button[aria-label*='submit' i], button[data-testid*='submit' i]",
      stopBtn: "button[aria-label*='stop' i]",
      responseBlock: "[class*='prose' i], [class*='markdown' i]",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    dismiss: [],
  },

  //[[ DUCK.AI (DuckDuckGo), READ OFF THE LIVE PAGE ON 2026-12-12.
  //   No account at all: DuckDuckGo anonymises the chat and the free tier has a
  //   daily cap it does not publish. Its free models (help page, 2026-12): Claude
  //   4.5 Haiku, GPT-5.4 mini/nano, Mistral Small 4, gpt-oss-120b, Gemma 4 31B;
  //   the picker defaulted to "GPT-6 Luna" in this Chrome. A fenced-json PONG came
  //   back in ~40 s, the Stop control showing throughout.
  //   The page:
  //     - composer <textarea name="user-prompt" aria-label="Ask anything privately">;
  //     - send <button aria-label="Ask">, relabelled "Send" once there is text; while a turn runs, aria-label
  //       "Stop generating";
  //     - each answer is div[id$="-assistant-message-<n>-<m>"] holding a header
  //       ("Duck.ai said <model>") and a "2nd Opinion" footer, so the reader takes
  //       the .whitespace-normal body inside it, which is the answer alone;
  //     - "New Chat" is a real button.
  //   A code block renders its language as a first line ("json"), as Mistral's
  //   does; callers already look for the JSON object rather than the first line. ]]
  duck: {
    id: "duck",
    name: "Duck.ai",
    url: "https://duck.ai/",
    urlMatch: (u) => /^https?:\/\/([a-z0-9-]+\.)*duck\.ai(\/|$)/i.test(u),
    //[[ MEASURED 2026-12-12: the composer has no maxlength attribute, but past
    //   16,000 characters it shows "Please try a shorter message. 20000/16000"
    //   and disables Send. The bridge then typed the prompt, saw nothing start,
    //   and failed as "input did not clear and generation did not start" after
    //   its retries — every long comprehension prompt cost minutes that way.
    //   15,000 leaves room for the text the executor appends to a prompt, so a
    //   prompt that would be refused is answered 413 before a tab is touched
    //   and the caller moves on at once. ]]
    maxPromptChars: 15000,
    locators: {
      newChatBtn: "button:has-text('New Chat')",
      inputBox:
        "textarea[name='user-prompt'], textarea[aria-label*='Ask anything' i]",
      //   "Ask" on an empty composer, "Send" once it holds text (2026-12-12).
      sendBtn: "button[aria-label='Send'], button[aria-label='Ask']",
      stopBtn: "button[aria-label='Stop generating']",
      //   Not the [id*='-assistant-message-'] element itself: a second element
      //   with that id fragment holds only the model's name ("GPT-6 Luna"), and
      //   the first carries the header and footer around the answer.
      responseBlock: "[id*='-assistant-message-'] div.whitespace-normal",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    dismiss: [],
  },

  //[[ LONGCAT (longcat.chat, Meituan), READ OFF THE LIVE PAGE ON 2026-12-12.
  //   Answers SIGNED OUT: a PONG came back from the English site with no account,
  //   so there is nothing to sign in to yet. What a signed-out visitor may send
  //   before the site asks for a login is not known; the shared detector is the
  //   only limit check until it is seen. Its Vue page:
  //     - composer: a tiptap/ProseMirror contenteditable (role=textbox,
  //       placeholder "Tell me what you need.");
  //     - send is div.send-btn (no role, no label); while a turn runs it becomes
  //       div.stop-generate;
  //     - each answer is .v-chat-assistant-message, its text in .mt-markdown-body;
  //     - "Start New Chat" is div.new-content in the sidebar header.
  //   Think and Search are off by default and stay off: an answer then carries no
  //   reasoning block. ]]
  longcat: {
    id: "longcat",
    name: "LongCat",
    url: "https://longcat.chat/",
    urlMatch: (u) => /^https?:\/\/([a-z0-9-]+\.)*longcat\.chat(\/|$)/i.test(u),
    //   Provisional, as for duck: no stated limit was found.
    maxPromptChars: 30000,
    locators: {
      newChatBtn: ".new-content",
      inputBox:
        "div.tiptap.ProseMirror[contenteditable='true'], div[contenteditable='true'][role='textbox']",
      sendBtn: ".send-btn",
      stopBtn: ".stop-generate",
      responseBlock: ".v-chat-assistant-message .mt-markdown-body",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    dismiss: [],
  },

  //[[ META MUSE (muse.ai), READ OFF THE SIGNED-IN PAGE ON 2026-12-05.
  //   Muse is a Meta Account product (US 2026-09, Australia 2026-11-17, UK
  //   2026-11-24): an address on our own domain, no password. Signing in is a mailed code,
  //   then "Continue with your Meta Account", and for a new account Meta's
  //   checkpoints: a reCAPTCHA, a verification selfie, and a credit-card age
  //   check. All three are the owner's (he did them on 5 Dec), so a sign-out is
  //   not something the bridge can repair.
  //   The page (its own class prefix is "hatch"):
  //     - the composer is a plain <textarea aria-label="Message">;
  //     - Send appears once there is text; while a turn runs it is replaced by
  //       data-testid="hatch-composer-stop-button" (aria-label "Stop");
  //     - each assistant bubble is [data-hatch-assistant-message-body="true"], and
  //       its innerText is the answer alone (no timestamp or reaction row). An
  //       ordinary answer is ONE bubble; only the scripted onboarding split a
  //       turn into several.
  //   THERE IS NO "NEW CHAT". Muse is one continuing conversation with the
  //   agent, plus optional "side chats" that pile up in a sidebar. newChatBtn
  //   matches nothing on purpose, so startNewChat reloads muse.ai, which is the
  //   main conversation: every prompt must carry its own context. Muse also
  //   keeps memory across prompts and runs tasks on its own computer; it may ask
  //   for approval before acting ("Approvals"), which reads as a question rather
  //   than an answer. Send it self-contained text work, never tasks.
  //   Meta says interactions with its AIs are used to develop them: do not send
  //   anything private through it.
  //   Its free tier is metered; the meter's wording is not known yet, so the
  //   shared detectLimitOnPage is the only limit check. ]]
  muse: {
    id: "muse",
    name: "Meta Muse",
    url: "https://muse.ai/",
    //   One conversation, never a fresh page: see interaction.js, turnBaseline.
    continuingThread: true,
    //   One tab, no standby: see TabJanitor.js, capFor.
    maxSessions: 1,
    urlMatch: (u) => /^https?:\/\/([a-z0-9-]+\.)*muse\.ai(\/|$)/i.test(u),
    maxPromptChars: 100000,
    locators: {
      newChatBtn: "[data-testid='hatch-new-chat-does-not-exist']",
      inputBox: "textarea[aria-label='Message']",
      sendBtn: "button[aria-label='Send']",
      stopBtn:
        "[data-testid='hatch-composer-stop-button'], button[aria-label='Stop']",
      responseBlock: "[data-hatch-assistant-message-body='true']",
      doneSignal: null,
    },
    attachBtn: "input[type='file']",
    rateLimit: null,
    dismiss: [],
  },
};
