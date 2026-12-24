import { test } from "node:test";
import assert from "node:assert/strict";
import { readCodeBlockSource } from "../src/ai/gemini/interaction/prompt/codeText.js";

const JSON_TEXT = '{\n  "Il dit : « Viens »": "He says, \\"Come\\"."\n}';

/** A page with just what the function touches. `copy` is what the button does. */
function page({ pre = null, button = true, copy = () => {} }) {
  class Clipboard {
    writeText() {
      throw new Error("the real clipboard was written");
    }
  }
  const clipboard = new Clipboard();
  class Doc {
    execCommand() {
      throw new Error("the real execCommand ran");
    }
  }
  const document = new Doc();
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard },
    configurable: true,
  });
  globalThis.document = document;
  globalThis.window = { getSelection: () => "" };
  const block = {
    querySelector: (selector) => {
      if (selector.startsWith("pre")) return pre && { textContent: pre };
      return button ? { click: () => copy({ clipboard, document }) } : null;
    },
  };
  return { block, clipboard, document };
}

test("the code element's own text is used when the block has one", async () => {
  const { block } = page({
    pre: JSON_TEXT,
    copy: () => assert.fail("copied"),
  });
  assert.equal(await readCodeBlockSource(block), JSON_TEXT);
});

test("a drawn tree is read through its Copy button, not the clipboard", async () => {
  const { block, clipboard, document } = page({
    copy: ({ clipboard }) => clipboard.writeText(JSON_TEXT),
  });
  const text = await readCodeBlockSource(block);
  assert.deepEqual(JSON.parse(text), JSON.parse(JSON_TEXT));
  //   Put back as they were: no own property left over the real methods.
  assert.deepEqual(Object.keys(clipboard), []);
  assert.deepEqual(Object.keys(document), []);
});

test("a button that copies with execCommand is caught too", async () => {
  const { block } = page({
    copy: ({ document }) => {
      document.activeElement = { value: JSON_TEXT };
      document.execCommand("copy");
    },
  });
  assert.equal(await readCodeBlockSource(block), JSON_TEXT);
});

test("no code and no button gives nothing, so the caller keeps its reading", async () => {
  const { block } = page({ button: false });
  assert.equal(await readCodeBlockSource(block), "");
});
