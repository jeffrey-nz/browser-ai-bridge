//[[ IS A HUMAN CHECK STANDING BETWEEN THE BRIDGE AND THE COMPOSER?
//   2026-12-05, laptop bridge: DeepSeek put an hCaptcha in front of its sign-in, Qwen a
//   slider puzzle in front of its chat, and Mistral and ChatGPT can each answer with a
//   Cloudflare "Verify you are human" page. The bridge saw none of them: the composer was
//   missing, so every turn met a locator timeout, a reload and a retry, and the run carried
//   on paying for a page only a person can clear.
//
//   This only DETECTS. Solving is the owner's (src/session/CaptchaHandoff.js hands the tab to
//   them); the bridge never clicks, drags or answers a challenge, and nothing here sends a
//   challenge anywhere.
//
//   FALSE POSITIVES BENCH A WORKING PROVIDER, so every signal is narrow:
//     - a widget or challenge iframe counts only when it is on screen at a real size, so the
//       0×0 Turnstile and the reCAPTCHA v3 corner badge many sites carry permanently are not
//       a captcha;
//     - a widget whose response field already holds a token has been passed;
//     - wording is read from the page title, open dialogs, and the page body ONLY when no
//       composer is showing, because the conversation holds our own prompts and course
//       material may say anything. ]]

const FRAME_RE =
  /hcaptcha\.com|challenges\.cloudflare\.com|recaptcha|arkoselabs|funcaptcha|captcha/i;

const WIDGETS = [
  ".h-captcha",
  ".g-recaptcha",
  ".cf-turnstile",
  "#challenge-stage",
  "#challenge-form",
  "#cf-challenge-running",
  '[id^="aliyunCaptcha"]',
  "#nc_1_wrapper",
  ".nc-container",
  '[id*="captcha" i]',
  '[class*="captcha" i]',
].join(", ");

const TEXT_RE =
  /verify (?:that )?you(?:'|’| a)re (?:a )?human|verifying you are human|confirm (?:that )?you(?:'|’| a)re (?:a )?human|are you a robot|i(?:'|’)?m not a robot|complete the security check|slide to (?:verify|complete|unlock)|drag the slider|(?:solve|complete) (?:the|this) (?:captcha|puzzle|challenge)|人机验证|请完成安全验证|拖动滑块/i;

const TITLE_RE =
  /^\s*(?:just a moment|attention required|security check|verify)/i;

/** Which challenge a set of page signals shows → { kind, detail } or null. Pure. */
export function classifyCaptcha(s) {
  if (!s) return null;
  const frames = s.frames || [];
  const widgets = s.widgets || [];
  const unsolved = !(s.tokens > 0 && s.tokens >= s.tokenFields);

  if (unsolved) {
    for (const f of frames) {
      if (!FRAME_RE.test(f)) continue;
      if (/hcaptcha/i.test(f))
        return { kind: "hCaptcha", detail: "hCaptcha frame on screen" };
      if (/challenges\.cloudflare/i.test(f))
        return {
          kind: "Turnstile",
          detail: "Cloudflare challenge frame on screen",
        };
      if (/recaptcha/i.test(f))
        return { kind: "reCAPTCHA", detail: "reCAPTCHA frame on screen" };
      if (/arkose|funcaptcha/i.test(f))
        return { kind: "Arkose", detail: "Arkose puzzle frame on screen" };
      return {
        kind: "captcha",
        detail: `challenge frame on screen (${f.slice(0, 80)})`,
      };
    }
    for (const w of widgets) {
      if (/aliyun|nc_1|nc-container/i.test(w))
        return { kind: "slider", detail: "slider puzzle on screen" };
      if (/turnstile|challenge/i.test(w))
        return { kind: "Turnstile", detail: "Cloudflare challenge on screen" };
      return {
        kind: "captcha",
        detail: `captcha widget on screen (${w.slice(0, 60)})`,
      };
    }
  }

  if (TITLE_RE.test(s.title || ""))
    return {
      kind: "challenge page",
      detail: `page title "${String(s.title).slice(0, 60)}"`,
    };
  for (const text of [s.dialogText, s.bodyText]) {
    const m = TEXT_RE.exec(text || "");
    if (m) return { kind: "challenge page", detail: `"${m[0]}"` };
  }
  return null;
}

/** Read the signals from a live page. Runs in the page; bounded. */
async function readSignals(page, widgets) {
  return page.evaluate((sel) => {
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 30) return false;
      const st = getComputedStyle(el);
      return (
        st.visibility !== "hidden" &&
        st.display !== "none" &&
        Number(st.opacity) > 0.05
      );
    };
    const frames = [...document.querySelectorAll("iframe")]
      .filter((f) => !f.closest(".grecaptcha-badge") && shown(f))
      .map((f) => `${f.src || ""} ${f.title || ""}`.trim())
      .slice(0, 20);
    const widgets = [...document.querySelectorAll(sel)]
      .filter((el) => !el.closest(".grecaptcha-badge") && shown(el))
      .map((el) =>
        `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`.trim(),
      )
      .slice(0, 10);
    const tokenEls = [
      ...document.querySelectorAll(
        'textarea[name="h-captcha-response"], textarea[name="g-recaptcha-response"], input[name="cf-turnstile-response"]',
      ),
    ];
    //[[ Cloudflare draws Turnstile inside a CLOSED shadow root, so its iframe is invisible to
    //   querySelectorAll (measured 2026-12-05 on a live Turnstile: no frame, no widget class,
    //   only the hidden response field). The field's own box is what is on screen: an empty
    //   field in a 300×65 container is an unsolved widget, one in a 0×0 box is invisible. ]]
    for (const t of tokenEls) {
      if ((t.value || "").length || !t.parentElement || !shown(t.parentElement))
        continue;
      widgets.push(t.name.replace(/-response$/, ""));
    }
    const dialogText = [
      ...document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      ),
    ]
      .filter(shown)
      .map((d) => (d.innerText || "").slice(0, 400))
      .join("\n");
    const composer = [
      ...document.querySelectorAll('textarea, [contenteditable="true"]'),
    ].some(shown);
    return {
      frames,
      widgets,
      tokenFields: tokenEls.length,
      tokens: tokenEls.filter((t) => (t.value || "").length > 0).length,
      title: document.title || "",
      dialogText,
      bodyText: composer ? "" : (document.body?.innerText || "").slice(0, 1500),
    };
  }, widgets);
}

/** Is a human check showing on this page? → { kind, detail } or null. */
export async function detectCaptcha(page) {
  if (!page || page.isClosed?.()) return null;
  const signals = await readSignals(page, WIDGETS).catch(() => null);
  return classifyCaptcha(signals);
}
