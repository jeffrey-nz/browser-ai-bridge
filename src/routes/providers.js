import express from "express";
import { PROVIDER_CONFIG } from "../config/providers.js";
import { cooldownManager, cooldownKey } from "../session/CooldownManager.js";
import { sendSuccess, sendError } from "../middleware/respond.js";

// GET    /api/providers/cooldowns       every lane's cooldown, limit streak, strikes and benches
// POST   /api/providers/:id/outcome     a caller's verdict on an answer: { usable, reason?, mode? }
// DELETE /api/providers/:id/cooldown    lift a lane's cooldown and forget its history (?mode=)
//
//[[ The bridge can tell when a provider REFUSES (a rate limit, a captcha, a
//   suspension). It cannot tell when a provider answers with something the
//   caller cannot use — invalid JSON, a document cut off mid-sentence, a
//   refusal dressed as prose — because only the caller knows what it asked for.
//   Before this route every caller kept its own tally and its own bench, so two
//   callers on one bridge would each pay three wasted turns to learn the same
//   thing, and /api/ping showed neither. The verdict is reported here and the
//   bench lives in CooldownManager with the rate limits, where every reader of
//   `cooldown` already looks. ]]
const router = express.Router();

function laneOf(req) {
  const id = String(req.params.id || "");
  if (!PROVIDER_CONFIG[id])
    return { error: `Unknown provider specified: ${id}` };
  const mode = req.body?.mode ?? req.query?.mode ?? null;
  return { id, lane: cooldownKey(id, mode) };
}

router.get("/cooldowns", (_req, res) => {
  const lanes = cooldownManager.lanesSnapshot(Object.keys(PROVIDER_CONFIG));
  return sendSuccess(res, { lanes });
});

router.post("/:id/outcome", (req, res) => {
  const { id, lane, error } = laneOf(req);
  if (error) return sendError(res, 400, error);
  const usable = req.body?.usable;
  if (typeof usable !== "boolean") {
    return sendError(res, 400, "usable must be true or false");
  }
  const reason =
    req.body?.reason === undefined || req.body?.reason === null
      ? null
      : String(req.body.reason);
  const result = cooldownManager.noteOutcome(lane, { usable, reason });
  return sendSuccess(res, {
    provider: id,
    lane,
    ...result,
    cooldown: cooldownManager.check(lane),
  });
});

router.delete("/:id/cooldown", (req, res) => {
  const { id, lane, error } = laneOf(req);
  if (error) return sendError(res, 400, error);
  const before = cooldownManager.check(lane);
  cooldownManager.clear(lane);
  return sendSuccess(res, {
    provider: id,
    lane,
    lifted: before.active === true,
    cooldown: cooldownManager.check(lane),
  });
});

export default router;
