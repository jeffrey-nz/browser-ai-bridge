import test from "node:test";
import assert from "node:assert/strict";
import { GEMINI_SNACKBAR } from "#ai/gemini/locators.js";

// The toast Gemini showed on 2026-11-29 after a run of image turns (snapshot
// copilot-helper-snapshot-2026-11-29T09-52-30-617Z.html, trimmed). The send was
// retried into it four times and reported as "input did not clear".
const MEASURED_1095 =
  '<mat-snack-bar-container class="mdc-snackbar mat-mdc-snack-bar-container custom-snackbar bard-multi-action-snack-bar">' +
  '<bard-multi-action-snack-bar class="lm-enabled ng-star-inserted"><div class="container">' +
  '<div matsnackbarlabel="" class="mat-mdc-snack-bar-label mdc-snackbar__label label">Something went wrong (1095)</div>' +
  "</div></bard-multi-action-snack-bar></mat-snack-bar-container>";

test("the snackbar selector names the element the 1095 toast is drawn in", () => {
  const tags = GEMINI_SNACKBAR.split(",")
    .map((s) => s.trim())
    .filter((s) => /^[a-z-]+$/.test(s));
  assert.ok(
    tags.some((t) => MEASURED_1095.includes(`<${t} `)),
    GEMINI_SNACKBAR,
  );
});

test("the older simple snackbar is still matched", () => {
  assert.ok(GEMINI_SNACKBAR.includes("bard-simple-snack-bar"));
});
