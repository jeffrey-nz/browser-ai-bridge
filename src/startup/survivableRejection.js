// The unhandled rejections a bridge attached to a SHARED Chrome must survive (src/index.js).
// Each is a loss another CDP client causes; anything else still crashes the process.
//
// 1. Two tools attached to one Chrome race to dismiss a page's dialog. When the other one wins,
//    Playwright's own auto-dismiss rejects with "No dialog is showing" on a promise nobody holds
//    (2026-10-30: every bridge job on the Mac failed from a dialog in a tab that was not the bridge's).
// 2. A Chrome extension's service worker that another CDP client has attached to arrives with no
//    browserContextId, and Playwright's connectOverCDP asserts on it (2026-11-30: the :3334 image
//    bridge could not start at all while chrome-extension://nkeimhog.../thunk.js was attached).
//    The bridge drives pages, never service workers, so the worker is ignored.
export function survivableRejection(err) {
  const msg = String((err && err.message) || err || "");
  if (/Page\.handleJavaScriptDialog.*No dialog is showing/.test(msg)) {
    return "Another CDP client dismissed a dialog first; carrying on";
  }
  if (
    /^targetInfo: \{[\s\S]*"type": "service_worker"[\s\S]*\}$/.test(
      msg.trim(),
    ) &&
    !/"browserContextId"/.test(msg)
  ) {
    return "A service worker another CDP client attached to has no browser context; ignoring it";
  }
  return null;
}
