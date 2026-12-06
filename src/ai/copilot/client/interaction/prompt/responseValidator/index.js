import { extractLastMessage } from "../extract/index.js";
import { checkDomForErrors } from "./domChecks.js";
import { checkTextForErrors } from "./textChecks.js";
import { detectCopilotLimit } from "../limitCheck.js";
import { describeLimit } from "#ai/shared/usageLimit.js";
import { cooldownManager } from "../../../../../../session/CooldownManager.js";

export async function validateAndExtractResponse(page) {
  const responseText = await extractLastMessage(page);

  //[[ A used-up Copilot answers with its refusal, so this runs BEFORE the answer can be
  //   accepted. See ../limitCheck.js. The cooldown is recorded here, as gemini's error
  //   handler does, because Copilot's pipeline never reaches promptWorkflow's writer. ]]
  const limit = await detectCopilotLimit(page, responseText);
  if (limit) {
    cooldownManager.trigger("copilot", limit.seconds, limit.notice);
    return {
      action: "return",
      result: {
        ok: false,
        needsRotation: true,
        rateLimited: true,
        cooldownSeconds: limit.seconds,
        reason: describeLimit("Copilot", limit.seconds, limit.notice),
      },
    };
  }

  const domError = await checkDomForErrors(page, responseText);
  if (domError) return domError;

  const textError = checkTextForErrors(responseText);
  if (textError) return textError;

  return { action: "success", text: responseText };
}
