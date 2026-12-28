import { sessionManager } from "../../session/index.js";
import {
  cooldownManager,
  cooldownKey,
  RATE_LIMIT_TEXT_RE,
} from "../../session/CooldownManager.js";

export async function resolveSession(sessionId, provider, mode) {
  let session;
  let autoCreated = false;

  if (sessionId) {
    session = sessionManager.getSession(sessionId);
    if (!session) {
      return { error: "Session expired or invalid", status: 404 };
    }
  } else {
    try {
      const newId = await sessionManager.createSession(provider, mode);
      session = sessionManager.getSession(newId);
      autoCreated = true;
      if (!session) {
        return {
          error: "Session created but immediately unavailable (page closed)",
          status: 500,
        };
      }
    } catch (err) {
      if (err.alreadyHeld)
        return {
          error: `Failed to create session: ${err.message}`,
          status: 429,
          rateLimited: true,
          retryAfter: err.cooldownSeconds,
        };
      //[[ THIS IS THE PATH CHATGPT'S THROTTLE ACTUALLY TAKES.
      //   Its "Too many requests" is met while the fresh chat is being opened,
      //   so it arrives as a thrown Error from startNewChat (err.rateLimited),
      //   never as a rate-limited turn. Reported as a 500 "Failed to create
      //   session", it recorded no cooldown: the next request opened another
      //   tab against the same throttled account, and a caller had to pattern-
      //   match the message to learn anything. It is a limit like any other —
      //   recorded on the lane (escalating, since ChatGPT states no span) and
      //   answered as a 429 that says how long. A signed-out or suspended
      //   account is not a limit and keeps its own handling. ]]
      const limited =
        err.rateLimited === true || RATE_LIMIT_TEXT_RE.test(err.message || "");
      if (limited && !err.signedOut && !err.suspended) {
        const lane = cooldownKey(provider, mode);
        const { seconds } = cooldownManager.noteLimit(lane, {
          seconds: Number.isFinite(err.cooldownSeconds)
            ? err.cooldownSeconds
            : null,
          reason: err.limitNotice || err.message,
        });
        return {
          error: `Failed to create session: ${err.message}`,
          status: 429,
          rateLimited: true,
          retryAfter: seconds,
        };
      }
      return { error: `Failed to create session: ${err.message}`, status: 500 };
    }
  }

  if (session.locked) {
    return {
      error: "Session is busy processing another prompt",
      status: 409,
      retryAfter: 0.5,
      autoCreated,
      session,
    };
  }

  return { session, autoCreated };
}

export async function cleanupAutoSession(autoCreated, session) {
  if (autoCreated && session) {
    // Let closeSession handle page lifecycle via _recycleOrClose — closing the
    // page here before closeSession runs prevents the pool from recycling the
    // tab, causing a new browser tab to be opened for every subsequent request.
    await sessionManager.closeSession(session.id);
  }
}
