import process from "node:process";
import { PROVIDERS_TO_LOGIN } from "./providers.js";
import { promptChoice, makeRl, closeRl } from "#app/ui/readline/index.js";
import { colors } from "#app/ui/colors.js";
import { PROVIDER_CONFIG } from "../config/providers.js";
import {
  claimExternalPage,
  releaseExternalPage,
} from "#ai/shared/BaseProvider.js";
import { setupState } from "../setup/state.js";
import { isInheritedPage, stampBridgeOwned } from "../browser/inherited.js";
import { surveyAuth, summariseAuth } from "../browser/authState.js";
import { logger } from "#utils/logger.js";

export async function runLoginSequence(context) {
  console.log("\n=============================================");
  console.log("   AI Provider Authentication & Tab Setup");
  console.log("=============================================");

  const isNonInteractive = !process.stdout.isTTY || !process.stdin.isTTY;

  // Trust that every provider is already signed in: skip the per-provider login
  // detection and the Ready/Skip confirmation entirely. Tabs are still
  // opened/reused so providers are primed, just never verified. Enabled either
  // via BROWSER_AI_ASSUME_LOGGED_IN=1 or by choosing "Skip" in the setup menu.
  let assumeLoggedIn = /^(1|true|yes|on)$/i.test(
    process.env.BROWSER_AI_ASSUME_LOGGED_IN || "",
  );

  const rl = isNonInteractive || assumeLoggedIn ? null : makeRl();

  if (assumeLoggedIn) {
    console.log(
      colors.yellow(
        "   ⚡ BROWSER_AI_ASSUME_LOGGED_IN set — assuming all providers are logged in (no verification).",
      ),
    );
  }

  let providersToRun = PROVIDERS_TO_LOGIN;

  // Skip scope selection when BROWSER_AI_PROVIDERS is already set — the caller
  // has already made the selection, asking again is redundant.
  const scopeAlreadyChosen = !!process.env.BROWSER_AI_PROVIDERS;

  if (!isNonInteractive && !scopeAlreadyChosen && !assumeLoggedIn) {
    const scopeOptions = [
      { label: colors.green("Configure ALL providers"), value: "ALL" },
      ...PROVIDERS_TO_LOGIN.map((p) => ({
        label: `Configure only ${colors.bold(p.name)}`,
        value: p.id,
      })),
      {
        label: colors.yellow(
          "Skip setup — assume everything is already logged in",
        ),
        value: "SKIP_ALL",
      },
    ];

    const scope = await promptChoice(
      rl,
      "Which providers do you want to set up?",
      scopeOptions,
      { defaultOption: 1 },
    );

    if (scope === "SKIP_ALL") {
      assumeLoggedIn = true;
      console.log(
        colors.yellow(
          "   ⚡ Skipping setup — assuming all providers are already logged in (no verification).",
        ),
      );
    } else if (scope !== "ALL") {
      const chosen = PROVIDERS_TO_LOGIN.find((p) => p.id === scope);
      providersToRun = chosen ? [chosen] : PROVIDERS_TO_LOGIN;
      for (const p of PROVIDERS_TO_LOGIN) {
        if (p.id !== scope && PROVIDER_CONFIG[p.id]) {
          PROVIDER_CONFIG[p.id].disabled = true;
        }
      }
    }
  }

  for (const provider of providersToRun) {
    console.log(`\n-> Configuring ${colors.bold(provider.name)}...`);

    // Declared outside the try so the finally can release it. Inside, the finally's
    // `typeof page` was always "undefined", and a page claimed before an error stayed
    // claimed: createSession() would never adopt that tab and opened another instead.
    let page;
    try {
      let pages = context.pages();
      page = pages.find((p) => {
        try {
          if (isInheritedPage(p)) return false; // predates us — not ours to use
          const url = p.url();
          return url.includes(new URL(provider.url).hostname);
        } catch {
          return false;
        }
      });

      if (!page || page.isClosed()) {
        console.log(
          `   [New Tab] Opening dedicated tab for ${provider.name}...`,
        );
        page = await context.newPage();
        await page
          .goto(provider.url, { waitUntil: "domcontentloaded", timeout: 30000 })
          .catch(() => {});

        const landedUrl = page.url();
        if (landedUrl === "about:blank" || landedUrl === "") {
          console.log(
            `   [Retry] Page is still about:blank — retrying navigation...`,
          );
          await page
            .goto(provider.url, {
              waitUntil: "domcontentloaded",
              timeout: 60000,
            })
            .catch(() => {});
        }
      }

      claimExternalPage(page);
      await stampBridgeOwned(page);
      await page.bringToFront().catch(() => {});

      const isDetected = assumeLoggedIn
        ? true
        : await page
            .locator(provider.readySelector)
            .first()
            .isVisible({ timeout: 2500 })
            .catch(() => false);

      if (assumeLoggedIn) {
        console.log(
          colors.green(
            `   [Assumed] Skipping login check — treating as ready.`,
          ),
        );
      } else if (isDetected) {
        console.log(colors.green(`   [Detected] Interface found.`));
      } else {
        console.log(
          colors.yellow(
            `   [Pending] Manual login or navigation may be required in Chrome.`,
          ),
        );
      }

      if (isNonInteractive || assumeLoggedIn) {
        //[[ Nobody is at a terminal to confirm, so the tab is primed and the real sign-in check
        //   runs once setup ends (surveyAfterSetup). This line used to say "assuming X is ready"
        //   for every provider: on 2026-12-07 a lane started that way with nine of eleven signed
        //   out, and looked ready until its first jobs failed. ]]
        if (!assumeLoggedIn)
          console.log(
            `   ${colors.yellow("⚡")} [Auto] Non-interactive mode — tab primed; sign-in is checked after setup.`,
          );
        releaseExternalPage(page);
        continue;
      }

      let skip = false;

      if (scopeAlreadyChosen) {
        // Launched by VS Code extension — confirm via the HTTP setup API.
        console.log(
          `   ${colors.yellow("⏳")} [Extension] Waiting for confirmation from VS Code sidebar…`,
        );
        setupState.setWaiting({
          id: provider.id,
          name: provider.name,
          detected: isDetected,
        });
        const action = await setupState.waitForAction();
        releaseExternalPage(page);
        skip = action === "skip";
      } else {
        // Interactive terminal mode.
        const choice = await promptChoice(
          rl,
          `Action for ${colors.bold(provider.name)}:`,
          [
            { label: colors.green("Confirm Ready"), value: "READY" },
            {
              label: colors.red("Skip (Disable for this session)"),
              value: "SKIP",
            },
          ],
          { defaultOption: 1 },
        );
        releaseExternalPage(page);
        skip = choice === "SKIP";
      }

      if (skip) {
        console.log(
          `   ${colors.red("✖")} Skipping ${provider.name}. Disabling route.`,
        );
        if (PROVIDER_CONFIG[provider.id])
          PROVIDER_CONFIG[provider.id].disabled = true;
        await page.close().catch(() => {});
      } else {
        console.log(
          `   ${colors.green("✔")} ${provider.name} verified and ready.`,
        );
      }
    } catch (err) {
      console.log(
        `   ${colors.red("✖")} Error configuring ${provider.name}: ${err.message}`,
      );
      if (PROVIDER_CONFIG[provider.id])
        PROVIDER_CONFIG[provider.id].disabled = true;
    } finally {
      if (page) releaseExternalPage(page);
    }
  }

  if (rl) closeRl(rl);
  if (isNonInteractive && !assumeLoggedIn)
    surveyAfterSetup(context, providersToRun);

  console.log("\n=============================================");
  console.log("   Setup Complete. Active providers ready.");
  console.log("=============================================\n");
}

//[[ WHO IS ACTUALLY SIGNED IN, said once in the log after an unattended start. In the background,
//   so the server is ready as soon as the tabs are primed; the same check GET /api/auth runs. ]]
function surveyAfterSetup(context, providers) {
  surveyAuth(context, providers)
    .then((states) => {
      const { notOk, line } = summariseAuth(states);
      const log = notOk.length ? logger.warn : logger.info;
      log.call(logger, `[Auth] ${line}`);
      if (notOk.length)
        console.log(
          colors.yellow(
            `   ⚠ Signed out or unclear: sign these in, then GET /api/auth to re-check.`,
          ),
        );
    })
    .catch((err) => logger.warn(`[Auth] startup check failed: ${err.message}`));
}
