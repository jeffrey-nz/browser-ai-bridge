//[[ 2026-11-29, MEASURED on the :3334 image bridge: Gemini's error toast after a run of
//   image turns ("Something went wrong (1095)") is a bard-multi-action-snack-bar in a
//   mat-snack-bar-container, not the bard-simple-snack-bar every check looked for. None
//   saw it: the send was retried four times into the toast and reported as "input did not
//   clear and generation did not start" (5 times on 2026-11-29, each ending a 20-minute
//   back-off for a refusal nobody could read). Every snackbar check uses this list. ]]
export const GEMINI_SNACKBAR =
  "bard-simple-snack-bar, .mat-mdc-simple-snack-bar, bard-multi-action-snack-bar";

export const GEMINI_LOCATORS = {
  newChatBtn:
    '.side-nav-action-button, button:has-text("New chat"), a[href*="/app"]',
  inputBox: 'rich-textarea .ql-editor[contenteditable="true"]',
  sendBtn: '.send-button.submit, button[aria-label*="Send message"]',
  stopBtn: 'button[aria-label*="Stop"], .send-button.stop',
  responseBlock: "model-response, message-content",
  doneSignal:
    'message-actions, .response-actions-container, button[aria-label*="Good response"]',

  // Mode menu. Option test-ids are opaque hashes
  // (bard-mode-option-<hash>) and labels are version-numbered
  // ("3.5 Flash", "3.5 Thinking", "3.1 Pro"), so options are matched by a
  // stable keyword on their visible text. NB: "Fast" mode is labelled
  // "Flash" in the UI.
  modeDropdown:
    '[data-test-id="bard-mode-menu-button"], button.input-area-switch',
  modes: {
    fast: '[data-test-id^="bard-mode-option-"]:has-text("Flash")',
    thinking: '[data-test-id^="bard-mode-option-"]:has-text("Thinking")',
    pro: '[data-test-id^="bard-mode-option-"]:has-text("Pro")',
  },
};
