import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pickAcknowledge,
  describeCover,
  composerCover,
} from "../src/ai/shared/domInteraction/composerCover.js";

// What the page reports when nothing is in the way.
const clear = {
  inView: true,
  hitIsComposer: true,
  modal: false,
  title: "",
  role: "",
  signIn: "",
};

test.describe("describeCover: when is a composer covered", () => {
  test("the measured case: a Terms of Service dialog over a signed-out page", () => {
    const r = describeCover({
      ...clear,
      hitIsComposer: false,
      modal: true,
      role: "dialog",
      title: "Vibe Terms of Service",
      signIn: "Sign in",
    });
    assert.equal(
      r,
      'the composer is covered by a dialog "Vibe Terms of Service", and the page is signed out (it shows "Sign in")',
    );
  });

  test("a dialog with no title is named by its role", () => {
    const r = describeCover({
      ...clear,
      hitIsComposer: false,
      modal: true,
      role: "alertdialog",
    });
    assert.equal(r, "the composer is covered by an alertdialog");
  });

  test("a covered composer on a signed-in page does not claim to be signed out", () => {
    const r = describeCover({
      ...clear,
      hitIsComposer: false,
      modal: true,
      role: "dialog",
      title: "Rate limit",
    });
    assert.equal(r, 'the composer is covered by a dialog "Rate limit"');
  });

  test("nothing in the way is not covered", () => {
    assert.equal(describeCover(clear), null);
  });

  test("a guest page with a reachable composer is not covered (that is blockedPage's job)", () => {
    assert.equal(describeCover({ ...clear, signIn: "Log in" }), null);
  });

  test("something else on top but no modal anywhere is not covered: a placeholder layer must not stop a provider", () => {
    assert.equal(describeCover({ ...clear, hitIsComposer: false }), null);
  });

  test("a modal somewhere that is not on top of the composer is not covered", () => {
    assert.equal(
      describeCover({
        ...clear,
        modal: true,
        role: "dialog",
        title: "Cookies",
      }),
      null,
    );
  });

  test("a composer scrolled out of view cannot be judged, so it is not covered", () => {
    assert.equal(
      describeCover({
        ...clear,
        inView: false,
        hitIsComposer: false,
        modal: true,
      }),
      null,
    );
  });

  test("no signals (the page could not be read) is not covered", () => {
    assert.equal(describeCover(null), null);
  });
});

test.describe("composerCover: reading the page never breaks a turn", () => {
  test("an evaluate that throws reads as not covered", async () => {
    const locator = {
      evaluate: async () => {
        throw new Error("Target page has been closed");
      },
    };
    assert.equal(await composerCover(locator), null);
  });

  test("signals from the page are passed through describeCover", async () => {
    const locator = {
      evaluate: async () => ({
        ...clear,
        hitIsComposer: false,
        modal: true,
        role: "dialog",
        title: "Welcome",
      }),
    };
    assert.equal(
      await composerCover(locator),
      'the composer is covered by a dialog "Welcome"',
    );
  });
});

test("grok's 2026-12-12 'what's new' splash is acknowledged with its one button", () => {
  assert.equal(
    pickAcknowledge({
      text: "Grok is now more powerful Does the work for you Uses a browser and computer, like you would. Our newest video model Turn any idea into a video, right in chat. Coordinates hundreds of agents Runs as long as a job needs, or on a schedule.",
      buttons: ["Let's go"],
    }),
    "Let's go",
  );
});

test("a dialog that mentions terms, consent or a plan is never acknowledged", () => {
  for (const text of [
    "Vibe Terms of Service. Read them before you continue.",
    "We use cookies to improve your experience.",
    "Credits used up. Upgrade to keep chatting.",
  ]) {
    assert.equal(pickAcknowledge({ text, buttons: ["Got it"] }), null, text);
  }
});

test("Accept, Agree and Continue are never pressed, even on a harmless-looking dialog", () => {
  assert.equal(
    pickAcknowledge({ text: "Welcome back", buttons: ["Accept"] }),
    null,
  );
  assert.equal(
    pickAcknowledge({ text: "Welcome back", buttons: ["Continue"] }),
    null,
  );
  assert.equal(
    pickAcknowledge({ text: "Welcome back", buttons: ["I agree", "Close"] }),
    null,
  );
  assert.equal(
    pickAcknowledge({ text: "Welcome back", buttons: ["Upgrade", "Not now"] }),
    null,
  );
});

test("no buttons, or none with an acknowledgement's whole name, means nothing is pressed", () => {
  assert.equal(pickAcknowledge({ text: "Hello", buttons: [] }), null);
  assert.equal(
    pickAcknowledge({ text: "Hello", buttons: ["Try the new model"] }),
    null,
  );
  assert.equal(pickAcknowledge(null), null);
});
