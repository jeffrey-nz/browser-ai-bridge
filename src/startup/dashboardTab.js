import { logger } from "#utils/logger.js";

export function dashboardUrl(port) {
  return `http://127.0.0.1:${port}/dashboard`;
}

const isDashboard = (url, want) => {
  try {
    const a = new URL(url);
    const b = new URL(want);
    return (
      a.port === b.port &&
      a.pathname.startsWith("/dashboard") &&
      ["127.0.0.1", "localhost"].includes(a.hostname)
    );
  } catch {
    return false;
  }
};

//[[ ONE DASHBOARD TAB. A Chrome the bridge launched already has it as its first tab (the start
//   URL). A Chrome the bridge attached to may be somebody else's, whose tabs are never navigated
//   (browser/inherited.js), so a dashboard tab already open is kept and otherwise one is added —
//   at the end, because Chrome offers no way to move a tab without driving its UI. A tab left
//   from an earlier bridge on another port is reloaded onto this one only if it is a dashboard. ]]
export async function ensureDashboardTab(context, url) {
  try {
    const pages = context.pages();
    if (pages.some((pg) => isDashboard(pg.url(), url))) return "present";
    const stale = pages.find((pg) => {
      try {
        const u = new URL(pg.url());
        return (
          ["127.0.0.1", "localhost"].includes(u.hostname) &&
          u.pathname.startsWith("/dashboard")
        );
      } catch {
        return false;
      }
    });
    if (stale) {
      await stale.goto(url, { waitUntil: "domcontentloaded", timeout: 10000 });
      return "reloaded";
    }
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 10000 });
    return "opened";
  } catch (err) {
    logger.warn(`[Dashboard] could not open the dashboard tab: ${err.message}`);
    return "failed";
  }
}
