import { test } from "node:test";
import assert from "node:assert/strict";
import { stateOf } from "../src/browser/authState.js";

//[[ A stand-in page: a composer with a dialog over it, which Escape closes or does not. ]]
function contextWith({ escapeCloses }) {
  let open = true;
  const pressed = [];
  const hidden = {
    first: () => hidden,
    locator: () => hidden,
    isVisible: async () => false,
    count: async () => 0,
    getAttribute: async () => null,
    innerText: async () => "",
  };
  const modal = {
    ...hidden,
    first: () => modal,
    isVisible: async () => open,
    getAttribute: async () => "Computer is available for you to try",
  };
  const composer = {
    ...hidden,
    first: () => composer,
    isVisible: async () => true,
    count: async () => 1,
  };
  const page = {
    goto: async () => {},
    waitForTimeout: async () => {},
    url: () => "https://example.com/",
    title: async () => "Example",
    evaluate: async () => null,
    getByRole: () => hidden,
    keyboard: {
      press: async (key) => {
        pressed.push(key);
        if (escapeCloses) open = false;
      },
    },
    locator: (sel) =>
      sel.includes("dialog")
        ? modal
        : sel.includes("contenteditable")
          ? composer
          : hidden,
    close: async () => {},
  };
  return { context: { newPage: async () => page }, pressed };
}
const provider = { id: "example", url: "https://example.com/" };

test("a dialog Escape closes is an advert: the page behind it decides", async () => {
  const { context, pressed } = contextWith({ escapeCloses: true });
  const got = await stateOf(context, provider);
  assert.equal(got.state, "signedIn");
  assert.deepEqual(pressed, ["Escape"]);
});

test("a dialog that stays decides nothing, and is named", async () => {
  const { context } = contextWith({ escapeCloses: false });
  const got = await stateOf(context, provider);
  assert.equal(got.state, "unknown");
  assert.match(got.detail, /Computer is available for you to try/);
});

//[[ Duck.ai, 2026-12-29: a hidden "Search chats" box comes before the composer. The first match is hidden, so only a
//   locator narrowed to what is on screen finds the box a person types into. ]]
test("a hidden box ahead of the composer does not hide the composer", async () => {
  const { context } = contextWith({ escapeCloses: true });
  const page = await context.newPage();
  const plain = page.locator;
  page.locator = (sel) =>
    sel.includes("contenteditable") && !sel.includes("visible=true")
      ? plain("nothing")
      : plain(sel);
  const got = await stateOf(context, provider);
  assert.equal(got.state, "signedIn");
});
