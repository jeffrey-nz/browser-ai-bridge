import { PROVIDER_CONFIG } from "./providers.js";
import { LIMITS } from "../session/TabJanitor.js";
import { parseEnabledProviders } from "../startup/providers.js";
import { disabledProviders } from "./disabled.js";

export { disabledProviders };

//[[ WHAT A LIVE SETTING CHANGES IN THE RUNNING BRIDGE. PROVIDER_TIERS needs nothing here:
//   ask/tiers.js reads it from the environment on every request. ]]
const LIMIT_KEYS = {
  MAX_TABS_PER_PROVIDER: "maxSessionsPerProvider",
  TAB_POOL_IDLE_MS: "poolIdleMs",
  TAB_IDLE_GRACE_MS: "idleGraceMs",
};

//[[ A provider is off when BROWSER_AI_PROVIDERS (a launcher's whitelist) leaves it out OR
//   the dashboard turned it off. One function, so startup and a live change agree. ]]
export function applyProviderSwitches(env = process.env) {
  const enabled = parseEnabledProviders(env.BROWSER_AI_PROVIDERS);
  const off = disabledProviders(env);
  for (const [id, cfg] of Object.entries(PROVIDER_CONFIG)) {
    cfg.disabled = (enabled ? !enabled.has(id) : false) || off.has(id);
  }
}

export function applySetting(key, value) {
  if (key === "DISABLED_PROVIDERS") applyProviderSwitches();
  else if (LIMIT_KEYS[key]) LIMITS[LIMIT_KEYS[key]] = Number(value);
}
