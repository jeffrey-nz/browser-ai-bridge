// Which Google account Gemini runs as. The bridge's Chrome can hold several
// Google sign-ins: /u/0 is whichever signed in first. GEMINI_ACCOUNT (an email)
// picks one by address, so the order of sign-ins no longer decides it — Google
// answers ?authuser=<email> by redirecting to that account's /u/N/app.
// Unset: the first account, as before.
const BASE = "https://gemini.google.com/app";

export function geminiAppUrl(env = process.env) {
  const who = (env.GEMINI_ACCOUNT || "").trim();
  return who ? `${BASE}?authuser=${encodeURIComponent(who)}` : BASE;
}

// A fresh chat, for any account: /app or /u/N/app, with or without a query.
export function isFreshGeminiUrl(url) {
  return /^https:\/\/gemini\.google\.com\/(u\/\d+\/)?app(\?.*)?$/.test(
    url || "",
  );
}

// Is this tab signed in as GEMINI_ACCOUNT? Gemini names the account in the
// avatar button's aria-label ("Google Account: Name (email)"). An existing
// /app tab may be on another account, so a fresh-looking tab is not enough.
export async function onGeminiAccount(page, env = process.env) {
  const who = (env.GEMINI_ACCOUNT || "").trim().toLowerCase();
  if (!who) return true;
  const labels = await page
    .evaluate(() =>
      [...document.querySelectorAll('[aria-label*="@"]')]
        .map((e) => e.getAttribute("aria-label"))
        .join(" "),
    )
    .catch(() => "");
  return labels.toLowerCase().includes(who);
}
