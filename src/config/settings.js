import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

//[[ SETTINGS THE DASHBOARD CAN CHANGE, kept in one JSON file beside the Chrome profile.
//
//   Every one of these was already an environment variable, read somewhere in the bridge.
//   The file does not replace them: it supplies a value only where the environment has
//   none, so a launcher that sets BROWSER_AI_PROVIDERS or PROVIDER_TIERS for one job
//   still gets exactly what it asked for, and the dashboard says that variable is
//   overriding the file. `live` settings take effect at once (apply()); the rest are read
//   once at startup and say "after restart". ]]

export const SETTINGS_FILE =
  process.env.BRIDGE_SETTINGS_FILE ||
  path.join(os.homedir(), ".browser-ai-bridge", "settings.json");

const ms = (label, def, help, extra = {}) => ({
  type: "number",
  unit: "ms",
  default: def,
  label,
  help,
  min: 0,
  ...extra,
});

/** The schema the dashboard draws. Order within a group is display order. */
export const SETTINGS = {
  PROVIDER_TIERS: {
    group: "Preference",
    type: "providerOrder",
    default: "",
    live: true,
    label: "Fallback order",
    help: "When a request names one provider and it is cooling down or rate-limited, the bridge tries these next, in this order. A request that names its own chain is not changed.",
  },
  DISABLED_PROVIDERS: {
    group: "Preference",
    type: "providerSet",
    default: "",
    live: true,
    label: "Turned off",
    help: "Never warmed, and skipped in every fallback chain. A request naming only a turned-off provider is refused with 503, so a caller learns why rather than getting a different model.",
  },
  MAX_TABS_PER_PROVIDER: {
    group: "Performance",
    type: "number",
    default: 3,
    min: 1,
    live: true,
    label: "Tabs per provider",
    help: "Sessions one provider may hold at once (the warm standby tab not counted). Fewer tabs, less memory; more, more parallel turns.",
  },
  POOL_SIZE: {
    group: "Performance",
    type: "number",
    default: 1,
    min: 0,
    label: "Warm standby tabs",
    help: "Ready tabs kept per provider so a new session skips the page load. 0 saves the most memory.",
  },
  TAB_POOL_IDLE_MS: ms(
    "Close idle standby after",
    600000,
    "A standby tab unused this long is closed while its provider has no sessions.",
    { live: true },
  ),
  TAB_IDLE_GRACE_MS: ms(
    "Idle session grace",
    90000,
    "An idle session younger than this is never evicted for being over the tab cap.",
    { live: true },
  ),
  CHROME_RENDERER_LIMIT: {
    group: "Performance",
    type: "number",
    default: 4,
    min: 1,
    label: "Chrome renderer processes",
    help: "Upper bound on Chrome's renderer processes when the bridge launches Chrome itself. Lower uses less memory; tabs then share processes.",
  },
  SESSION_TTL_MS: ms(
    "Session lifetime",
    900000,
    "An unused session is closed after this long.",
  ),
  LONG_RUNNING_THRESHOLD_MS: ms(
    "Long-running turn",
    120000,
    "A turn past this is flagged as long-running on the dashboard and in /api/ping.",
  ),
  SOLVE_CAPTCHAS: {
    group: "Behaviour",
    type: "choice",
    choices: ["", "owner"],
    default: "",
    live: true,
    label: "Captchas",
    help: "'owner': bring a captcha tab to the front, notify, and hold the provider off until a person clears it. Empty: the provider just fails.",
  },
  DASHBOARD_TAB: {
    group: "Behaviour",
    type: "choice",
    choices: ["window", "tab", "0"],
    default: "window",
    label: "Dashboard",
    help: "window: its own window on the left with the AI tabs in a window on the right, so it stays in view while the bridge works the tabs (tiled once; move them as you like). tab: Chrome's first tab, hidden whenever a provider is brought forward. 0: none.",
  },
};

for (const [key, s] of Object.entries(SETTINGS)) {
  s.key = key;
  s.group ??= "Performance";
  s.live ??= false;
}

/** The values stored in the file (only keys the schema knows). */
export function readSettingsFile(file = SETTINGS_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return Object.fromEntries(
      Object.entries(raw).filter(([k]) => SETTINGS[k] !== undefined),
    );
  } catch {
    return {};
  }
}

/** Keys whose value came from the real environment, not from the file. */
export const ENV_OVERRIDES = new Set();

//[[ Called once, before any module reads the environment (settingsPreload.js is the
//   first import of index.js). ]]
export function loadSettingsIntoEnv(env = process.env, file = SETTINGS_FILE) {
  const stored = readSettingsFile(file);
  for (const key of Object.keys(SETTINGS)) {
    if (env[key] !== undefined && env[key] !== "") {
      ENV_OVERRIDES.add(key);
      continue;
    }
    if (stored[key] !== undefined) env[key] = String(stored[key]);
  }
  return stored;
}

/** Check one value against its schema; returns the string to store or throws. */
export function normalise(key, value, knownProviders = []) {
  const s = SETTINGS[key];
  if (!s) throw new Error(`unknown setting ${key}`);
  if (s.type === "number") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < (s.min ?? -Infinity))
      throw new Error(
        `${key} must be a number${s.min !== undefined ? ` ≥ ${s.min}` : ""}`,
      );
    return String(Math.round(n));
  }
  if (s.type === "choice") {
    const v = String(value ?? "");
    if (!s.choices.includes(v))
      throw new Error(
        `${key} must be one of ${s.choices.map((c) => JSON.stringify(c)).join(", ")}`,
      );
    return v;
  }
  // providerOrder / providerSet: comma list of known ids, no repeats.
  const ids = (Array.isArray(value) ? value : String(value ?? "").split(","))
    .map((x) => String(x).trim().toLowerCase())
    .filter(Boolean);
  const unknown = ids.filter((id) => !knownProviders.includes(id));
  if (unknown.length)
    throw new Error(`${key}: unknown provider(s) ${unknown.join(", ")}`);
  return [...new Set(ids)].join(",");
}

/** The current value of every setting, with where it came from. */
export function describeSettings(env = process.env, file = SETTINGS_FILE) {
  const stored = readSettingsFile(file);
  return Object.values(SETTINGS).map((s) => ({
    key: s.key,
    group: s.group,
    type: s.type,
    label: s.label,
    help: s.help,
    unit: s.unit,
    min: s.min,
    choices: s.choices,
    live: s.live,
    default: s.default,
    value: env[s.key] ?? String(s.default),
    stored: stored[s.key],
    source: ENV_OVERRIDES.has(s.key)
      ? "environment"
      : stored[s.key] !== undefined
        ? "settings file"
        : "default",
  }));
}

/**
 * Save changes to the file and the running process.
 * Returns { saved, restartNeeded, keptByEnvironment }.
 * A key overridden by the real environment is still saved (it applies when that
 * variable is gone) but not applied now: the environment wins.
 */
export function saveSettings(
  changes,
  { knownProviders, apply, env = process.env, file = SETTINGS_FILE },
) {
  const stored = readSettingsFile(file);
  const saved = {};
  const restartNeeded = [];
  const keptByEnvironment = [];
  for (const [key, value] of Object.entries(changes)) {
    const v = normalise(key, value, knownProviders);
    stored[key] = v;
    saved[key] = v;
    if (ENV_OVERRIDES.has(key)) {
      keptByEnvironment.push(key);
      continue;
    }
    env[key] = v;
    if (SETTINGS[key].live) apply?.(key, v);
    else restartNeeded.push(key);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(stored, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return { saved, restartNeeded, keptByEnvironment };
}
