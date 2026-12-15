import { log } from "#app/ui/log.js";
import { colors } from "#app/ui/colors.js";
import { checkForCopilotError } from "../errorChecker.js";
import { detectCopilotLimit } from "../limitCheck.js";

export function createErrorMonitor() {
  let errorDetectionCount = 0;

  return {
    async check(page) {
      //[[ A usage-limit banner ends the poll at once: no answer is coming, and
      //   validateAndExtractResponse (which runs next) records the cooldown. ]]
      if (await detectCopilotLimit(page)) {
        log(
          colors.yellow(
            "  (Copilot usage-limit notice on the page. Ending poll.)",
          ),
        );
        return true;
      }
      const isError = await checkForCopilotError(page);
      if (isError) {
        errorDetectionCount++;

        if (errorDetectionCount > 2) {
          log(
            colors.yellow(
              "  (Confirmed 'Something went wrong' UI error. Aborting poll.)",
            ),
          );
          return true;
        }
      }
      return false;
    },
  };
}
