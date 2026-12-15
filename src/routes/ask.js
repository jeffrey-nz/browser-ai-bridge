import express from "express";
import crypto from "node:crypto";
import { sessionManager } from "../session/index.js";
import { validateRequest, validatePromptLimit } from "./ask/validation.js";
import { resolveSession, cleanupAutoSession } from "./ask/sessionHandler.js";
import { executeAskTurn } from "./ask/executor/index.js";
import { withSessionLock } from "./ask/withSessionLock.js";
import {
  resolveTiers,
  skipTier,
  logFallback,
  anyRateLimited,
} from "./ask/tiers.js";
import { disabledProviders } from "../config/disabled.js";
import { sendSuccess, sendError } from "../middleware/respond.js";
import { logger } from "#utils/logger.js";
import { eventBus } from "#web/eventBus.js";
import { describeUploadFailure } from "#ai/shared/uploadOutcome.js";

const router = express.Router();

router.post("/", async (req, res, next) => {
  const {
    sessionId,
    provider,
    prompt,
    label,
    skipConstraint,
    mode,
    images,
    projectDir,
  } = req.body;
  const isReviewerTurn = /reviewer/i.test(label ?? "");
  const pollTimeoutMs = isReviewerTurn ? 3 * 60 * 1000 : 7 * 60 * 1000;
  const requestId = crypto.randomUUID();

  //[[ The tier chain, and why the cooldown check below is conditional on it.
  //
  //   `validateRequest` 429s when the NAMED provider is cooling down, which is
  //   right for a single-provider request and exactly backwards for a chain:
  //   being on cooldown is the condition a fallback exists to answer. So the
  //   chain is resolved first, and a request that has somewhere else to go
  //   skips the gate and picks the first tier that is free. ]]
  const tiers = resolveTiers(req.body);
  const chained = tiers.length > 1;

  //[[ Validate against the chain's HEAD, not the bare `provider` field.
  //
  //   `{"providers": ["gemini", "chatgpt"]}` names a provider perfectly well
  //   and has no `provider` key at all, so validating the raw field rejected it
  //   as "Missing provider or sessionId". Second bug of this exact shape: the
  //   chain resolver was unit-tested and the thing CONSUMING it was not, so
  //   both times the tests were green and the bridge answered nothing. ]]
  //   The head is the chain's first tier when there is a chain: the named provider
  //   may have been dropped from it for being turned off (tiers.js).
  const head = tiers[0] ?? provider;
  if (!sessionId && head && disabledProviders().has(head)) {
    return sendError(
      res,
      503,
      `${head} is turned off in the bridge's settings (dashboard → Preference).`,
      {},
      requestId,
    );
  }
  const v = validateRequest(req, sessionId, head, { skipCooldown: chained });
  if (!v.valid) {
    if (v.retryAfter) res.set("Retry-After", String(v.retryAfter));
    return sendError(
      res,
      v.status,
      v.error,
      { retryAfter: v.retryAfter },
      requestId,
    );
  }

  //[[ ONE ATTEMPT PER TIER, in order.
  //
  //   The chain is walked rather than sampled: tier 0 is asked whenever it is
  //   available, so a fallback lasts exactly as long as the cooldown that
  //   caused it and nothing has to remember to switch back.
  //
  //   A tier is skipped without being asked when it is already cooling down,
  //   and dropped mid-turn when it rate-limits -- `yieldOnRateLimit` makes the
  //   executor return immediately instead of sleeping 90s+ waiting for the same
  //   provider to forgive us. That sleep is right when there is nowhere else to
  //   go and is the whole problem when there is.
  const attempted = [];
  let lastRetryAfter;

  for (let i = 0; i < Math.max(tiers.length, 1); i++) {
    const candidate = chained ? tiers[i] : head;
    const remaining = chained ? tiers.slice(i + 1) : [];

    if (chained) {
      const cd = skipTier(candidate);
      if (cd.skip) {
        lastRetryAfter = Math.min(
          lastRetryAfter ?? Infinity,
          cd.remainingSeconds,
        );
        attempted.push({ provider: candidate, outcome: "cooldown" });
        continue;
      }
    }

    const { session, autoCreated, error, status, retryAfter, rateLimited } =
      await resolveSession(sessionId, candidate, mode);
    if (error) {
      if (autoCreated && session) await cleanupAutoSession(true, session);
      if (remaining.length) {
        attempted.push({ provider: candidate, outcome: error });
        logFallback(candidate, remaining[0], error);
        continue;
      }
      if (retryAfter) res.set("Retry-After", String(retryAfter));
      return sendError(
        res,
        status,
        error,
        {
          ...(retryAfter ? { retryAfter } : {}),
          ...(rateLimited ? { rateLimited: true } : {}),
        },
        requestId,
      );
    }

    const pLimit = validatePromptLimit(session, prompt);
    if (!pLimit.valid) {
      await cleanupAutoSession(autoCreated, session);
      return sendError(
        res,
        pLimit.status,
        pLimit.error,
        { max: pLimit.max },
        requestId,
      );
    }

    // If the HTTP client disconnects before we finish writing the response
    // (e.g. a fetch AbortController fires), force-release the session lock so
    // subsequent turns don't pile up with 409. The background browser-AI turn
    // may still be running — needsReset ensures it cleans up before the next
    // caller uses the session.
    //
    //[[ req "close" STOPPED MEANING "THE CLIENT LEFT", AND NOTHING NOTICED.
    //
    //   The note that used to sit here said: use req.on("close") not
    //   res.on("close"), because req close "fires immediately when the client
    //   drops the TCP connection". That was true of older Node. Since Node 16 an
    //   IncomingMessage emits "close" when the REQUEST STREAM completes — for a
    //   POST, as soon as body-parser has read the body — which is BEFORE
    //   withSessionLock below sets session.locked = true. The guard therefore saw
    //   locked === false, did nothing, and the event never came again.
    //
    //   Measured 2026-09-24: "Client disconnected mid-turn" had fired ZERO times
    //   in the whole log, and a deliberate abort probe — start an ask, abort at
    //   6s — produced none either. So the bridge never learned that any caller
    //   had gone, clientGone was never set on any session, and TabJanitor's
    //   abandoned-turn rule (which requires it) could never fire. Nothing else
    //   can reclaim a LOCKED session: the per-provider ceiling only evicts idle
    //   ones. Result, while generating tl-en/learn-tagalog: 22 tabs, chatgpt
    //   holding 7 sessions and perplexity 5 against a cap of 3, every one locked,
    //   and `wouldClose: []` — the janitor correctly reporting that under its
    //   rules there was nothing it was allowed to touch.
    //
    //   res "close" is the signal that still means what this needs: it fires when
    //   the response finishes OR the connection is destroyed, and the
    //   `!res.writableEnded` guard tells those apart — a completed response has
    //   ended, an abandoned one has not. req "close" is kept as well because it
    //   costs nothing and still fires on a genuine early drop; the handler
    //   re-checks session.locked, so whichever arrives first wins and the second
    //   is a no-op. ]]
    const onClose = () => {
      if (!res.writableEnded && session.locked) {
        logger.warn(
          `[Ask] Client disconnected mid-turn for session ${session.id?.slice(0, 8)} - force-releasing stale lock`,
        );
        session.locked = false;
        session.needsReset = true;
        // Nobody is waiting for this turn any more: the rate-limit back-off in
        // executor/index.js stops re-submitting for it, and TabJanitor treats it
        // as abandoned. See src/session/TabJanitor.js.
        session.clientGone = true;
        eventBus.emit(`session_abort:${session.id}`);
      }
    };
    req.on("close", onClose);
    res.on("close", onClose);

    //[[ HOW LONG THE CALLER SAID IT WOULD WAIT. See TabJanitor rule 1c.
    //   A disconnect is the bridge's normal signal that a turn was abandoned, and
    //   it does not survive a pooled HTTP client: an abort there stops the caller
    //   waiting without closing the socket, so the server is never told. This
    //   number is the caller's own patience, sent in the request, and past it
    //   nobody is waiting whatever the socket looks like. ]]
    const declared = Number(req.body?.clientTimeoutMs);
    session.clientTimeoutMs =
      Number.isFinite(declared) && declared > 0 ? declared : null;

    const outcome = await withSessionLock(session, autoCreated, async () => {
      try {
        const {
          response,
          data,
          turnIndex,
          sessionAgeMs,
          selfHealEscape,
          htmlSnapshot,
          imageAttached,
          imageAttachedCause,
          imageAttachedEvidence,
          visionModeVerdict,
        } = await executeAskTurn(
          session,
          prompt,
          requestId,
          label,
          pollTimeoutMs,
          {
            skipConstraint: !!skipConstraint,
            mode,
            images: Array.isArray(images) ? images : [],
            projectDir: projectDir || "",
            // Only yield when there is somewhere to yield TO.
            yieldOnRateLimit: remaining.length > 0,
          },
        );

        if (selfHealEscape) {
          return {
            done: true,
            send: () =>
              sendSuccess(
                res,
                {
                  selfHealEscape: true,
                  htmlSnapshot: htmlSnapshot || "",
                  response: "",
                  data: null,
                  provider: session.providerId,
                },
                requestId,
              ),
          };
        }

        //[[ WHO ANSWERED, always. A caller comparing scores between turns
        //   cannot tell two judges apart without it, and averaging two models'
        //   scales is the failure this field exists to make impossible. ]]
        //
        //   imageAttached is the honest companion to that: present only when
        //   this turn carried an image, and false when the upload could not
        //   be confirmed on the provider's page — success:true still means
        //   the HTTP turn completed, but a caller that asked a question about
        //   a picture and gets imageAttached:false is looking at a text-only
        //   answer wearing a confident face (T-001 on the crew board).
        //
        //   imageAttached:false used to mean less than it looked like it
        //   meant: thirteen different sites could produce it, for reasons as
        //   different as "this provider has no upload path at all" and "a
        //   file was handed to the composer and might well have landed, but
        //   nothing confirmed it in time" — one boolean plus one constant
        //   warning string could not tell those apart, and 30 of 30 recorded
        //   false rows (including the flag's one known refutation) were
        //   unattributable as a result (T-038). imageAttachedCause is the
        //   split: present exactly when imageAttached is false, one of
        //   not_offered / unconfirmed / no_upload_path / text_only_retry /
        //   upload_error (src/ai/shared/uploadOutcome.js). `unconfirmed` is
        //   the one worth treating differently from the rest — it is the
        //   only value consistent with an image that actually arrived.
        //
        //   turnIndex/sessionAgeMs replace the old messageCount field
        //   (T-011): messageCount was computed for one provider (copilot) of
        //   ten and hardcoded 0 for the rest, and nothing read it, but it
        //   LOOKED like it told a caller how far into a session an answer
        //   was taken — the actual thing a corpus collected over an
        //   unattended run needs to order its own answers by. These two
        //   fields say that honestly instead: turnIndex is this session's
        //   own turn counter (1 on a fresh session), sessionAgeMs is how
        //   long the session has existed at the moment this turn finished.
        const payload = {
          response,
          data,
          turnIndex,
          sessionAgeMs,
          provider: session.providerId,
        };
        if (imageAttached !== undefined) {
          payload.imageAttached = imageAttached;
          if (!imageAttached) {
            payload.imageAttachedCause = imageAttachedCause;
            payload.warning = describeUploadFailure(imageAttachedCause);
          }
          // T-053: `true` has multiple distinguishable producing conditions
          // and used to record none of them. T-053 review: not gated to the
          // `true` branch any more — a FALSE row can carry evidence too (at
          // minimum which selector was actually in effect), which is what
          // lets a deliberate evidence-break test prove its own claim
          // instead of relying on a filename or a hand-typed note.
          // T-058: a has-keys check, not a bare truthiness one — an empty
          // {} (uploadFileToPage threw before uploadFile.js ever set a
          // field on it, e.g. the NOT_OFFERED path) is truthy and would
          // otherwise ride onto the payload reading as "evidence was
          // recorded and it was empty" instead of "there is none".
          if (
            imageAttachedEvidence &&
            Object.keys(imageAttachedEvidence).length > 0
          ) {
            payload.imageAttachedEvidence = imageAttachedEvidence;
          }
          // T-073: present only alongside imageAttached (this provider/turn
          // carried an image at all) — deepseek-only today, undefined and
          // therefore dropped by JSON.stringify for every other provider.
          if (visionModeVerdict !== undefined) {
            payload.visionModeVerdict = visionModeVerdict;
          }
        }
        return {
          done: true,
          send: () => sendSuccess(res, payload, requestId),
        };
      } catch (err) {
        sessionManager.logTranscript(session.id, "SYSTEM_ERROR", err.message, {
          requestId,
        });

        // A persistent submission failure means the browser tab is stuck (rate-limit
        // modal, auth wall, DOM in bad state). Close the page so _recycleOrClose
        // doesn't put a broken tab back into the pool for the next request.
        if (err.message?.includes("Failed to submit prompt")) {
          // T-023: mark this as OUR close, not a browser-side collapse — see
          // the matching comment in askOne.js.
          session.closedByBridge = true;
          session.page?.close().catch(() => {});
        }

        if (err.rateLimited && remaining.length) {
          return { done: false, why: "rate limit" };
        }

        if (err.stalled) {
          //[[ A STALL THAT KNOWS WHEN IT ENDS MUST SAY SO ON THE FIRST REPLY.
          //   The executor throws `cooldownSeconds` when a provider stated its
          //   own quota window (grok: "18 hours 29 minutes before limit is
          //   gone"). Dropping it here cost the caller a whole extra request to
          //   learn the span: the first answer was a bare "STALLED", and only
          //   the SECOND — refused by the cooldown gate — carried retryAfter.
          //   A client that backs off on its own default instead of the stated
          //   figure is the exact mistake this change exists to stop. ]]
          const quotaSeconds = Number.isFinite(err.cooldownSeconds)
            ? err.cooldownSeconds
            : undefined;
          if (quotaSeconds) res.set("Retry-After", String(quotaSeconds));
          return {
            done: true,
            send: () =>
              sendError(
                res,
                503,
                quotaSeconds ? err.message : "STALLED",
                {
                  stalled: true,
                  rateLimited: !!err.rateLimited,
                  attempted,
                  ...(quotaSeconds ? { retryAfter: quotaSeconds } : {}),
                },
                requestId,
              ),
          };
        }
        return {
          done: true,
          send: () => sendError(res, 500, err.message, {}, requestId),
        };
      }
    });

    req.off("close", onClose);
    res.off("close", onClose);

    if (outcome.done) return outcome.send();

    attempted.push({ provider: candidate, outcome: outcome.why });
    logFallback(candidate, remaining[0], outcome.why);
  }

  //[[ Every tier was cooling down or rate-limited. The caller is told the
  //   SHORTEST remaining wait, because that is when the chain comes back --
  //   reporting tier 0's would send a client to sleep past a provider that was
  //   already free. ]]
  if (lastRetryAfter && Number.isFinite(lastRetryAfter)) {
    res.set("Retry-After", String(lastRetryAfter));
  }
  return sendError(
    res,
    503,
    "STALLED",
    {
      stalled: true,
      // T-113: this used to be a hardcoded `true` — the chain-exhausted 503
      // is reachable with every tier skipped purely for cooldown, zero
      // rate-limit events that turn. Computed from what `attempted` itself
      // recorded instead, the same record the caller can already read.
      rateLimited: anyRateLimited(attempted),
      retryAfter: lastRetryAfter,
      attempted,
    },
    requestId,
  );
});

export default router;
