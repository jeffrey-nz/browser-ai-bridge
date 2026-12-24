/**
 * The source text of a reply's code block, not what the widget draws.
 *
 * Since December 2026 Gemini shows a ```json block in <json-yaml-tree-view>. While
 * the tree is loading, or when it cannot draw one, the block holds the usual
 * <pre><code>; once it is drawn, the visible text is a tree ("Tree { Copy path
 * word : "apple" …") that no JSON parser takes, and long branches are folded.
 *
 * So: the <pre><code> text when there is one, else what the block's own "Copy code"
 * button copies. The copy is caught inside the page, so the clipboard the rest of
 * the machine is using is neither read nor replaced.
 *
 * Runs in the page (Locator.evaluate), so it may use nothing outside itself.
 * Returns "" when it finds neither, and the caller keeps its own reading.
 */
export async function readCodeBlockSource(block) {
  const code = block.querySelector("pre code") || block.querySelector("pre");
  const written = code ? code.textContent || "" : "";
  if (written.trim()) return written;

  const button =
    block.querySelector('button[aria-label="Copy code"]') ||
    block.querySelector(".copy-button button, button.copy-button");
  if (!button) return "";

  let caught = "";
  const keep = (text) => {
    if (typeof text === "string" && text) caught = text;
  };
  const clipboard = navigator.clipboard;
  const realExec = document.execCommand;
  if (clipboard) {
    //   Own properties shadow the prototype's methods; deleting them restores it.
    clipboard.writeText = async (text) => keep(text);
    clipboard.write = async (items) => {
      for (const item of items || []) {
        if (!item.types.includes("text/plain")) continue;
        keep(await (await item.getType("text/plain")).text());
      }
    };
  }
  document.execCommand = function (command, ...rest) {
    if (String(command).toLowerCase() !== "copy") {
      return realExec.call(document, command, ...rest);
    }
    const field = document.activeElement;
    keep(
      field && typeof field.value === "string"
        ? field.value
        : String(window.getSelection()),
    );
    return true;
  };
  try {
    button.click();
    for (let i = 0; i < 20 && !caught; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    if (clipboard) {
      delete clipboard.writeText;
      delete clipboard.write;
    }
    delete document.execCommand;
  }
  return caught;
}
