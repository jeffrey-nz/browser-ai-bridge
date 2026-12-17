/**
 * Refuses requests that a web page, rather than a local program, sent.
 *
 * Binding to 127.0.0.1 keeps other machines out, but not the pages open in a
 * browser on this one. A plain HTML form can POST a urlencoded body to
 * http://127.0.0.1:3333/api/devserver with no CORS preflight, and that route
 * runs its `command` through a shell; /api/evaluate runs a script in the
 * signed-in Chrome. A DNS-rebinding page reaches the same routes under its own
 * hostname, so the Host header is checked as well as Origin.
 *
 * Local programs (curl, the Node client, agents) send no Origin and a loopback
 * Host, so they pass. The dashboard is served from this origin, so it passes.
 * BRIDGE_ALLOWED_HOSTS adds hostnames for a proxy or tunnel in front of the bridge.
 */

const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/;

function extraHosts(env) {
  return (env.BRIDGE_ALLOWED_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowedHostname(hostname, env = process.env) {
  const host = String(hostname).toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "[::1]" || LOOPBACK_IPV4.test(host)) return true;
  return extraHosts(env).includes(host);
}

function hostnameFromHostHeader(hostHeader) {
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return null;
  }
}

function hostnameFromOrigin(origin) {
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname;
  } catch {
    // Includes the literal "null" a sandboxed frame or file:// page sends.
    return null;
  }
}

export function localOnly(req, res, next) {
  const env = process.env;
  const hostHeader = req.headers.host;
  if (hostHeader !== undefined) {
    const hostname = hostnameFromHostHeader(hostHeader);
    if (!hostname || !isAllowedHostname(hostname, env)) {
      return res
        .status(403)
        .json({ success: false, error: "Forbidden: host not allowed" });
    }
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    const hostname = hostnameFromOrigin(origin);
    if (!hostname || !isAllowedHostname(hostname, env)) {
      return res
        .status(403)
        .json({ success: false, error: "Forbidden: cross-origin request" });
    }
  }

  return next();
}
