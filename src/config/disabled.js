import process from "node:process";

/** Providers turned off on the dashboard (DISABLED_PROVIDERS), read per call so a change is live. */
export function disabledProviders(env = process.env) {
  return new Set(
    String(env.DISABLED_PROVIDERS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}
