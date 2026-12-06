//[[ COPILOT LIVES AT copilot.com NOW. 2026-12-05, laptop bridge: copilot.microsoft.com
//   redirects to copilot.com/chat (and copilot.com/en-gb/ for the landing page), and this
//   matched only the old host. Every Copilot tab therefore read as "not a provider page":
//   the janitor never counted or closed one (providerForUrl → null), and the session's
//   own urlMatch could not recognise the tab it had just opened. Six copilot.com tabs
//   piled up in one morning against a cap of three sessions. Matched on the HOST, so a
//   page that merely mentions copilot.com in its query string is not taken for one. ]]
const COPILOT_HOSTS = new Set([
  "copilot.microsoft.com",
  "copilot.com",
  "www.copilot.com",
]);

export function isCopilotUrl(url) {
  const u = (url || "").toLowerCase();
  let host = "";
  try {
    host = new URL(u).hostname;
  } catch {
    return false;
  }
  if (COPILOT_HOSTS.has(host)) return true;
  return (
    (host === "bing.com" || host === "www.bing.com") &&
    new URL(u).pathname.startsWith("/chat")
  );
}

export function isCopilot365Url(url) {
  const u = (url || "").toLowerCase();

  return (
    u.includes("m365.cloud.microsoft") ||
    (u.includes("cloud.microsoft") && u.includes("copilot"))
  );
}
