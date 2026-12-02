#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { chromium } from "playwright-core";

const SIGNUP_URL = "https://accounts.google.com/signup";
const PROFILE_DIR = path.join(
  os.homedir(),
  ".local",
  "share",
  "gmail-registration",
  "profile",
);
const BRAVE_PATH = process.env.BRAVE_PATH || "/usr/bin/brave-browser";

function usage() {
  console.log(`Gmail registration helper

Usage:
  node tools/gmail-registration/register.mjs [--help]

Opens one persistent, dedicated Brave profile at Google's official signup page.
You complete the form and any Google verification yourself. The helper watches
for verification checkpoints and likely completion; it does not solve CAPTCHAs,
submit forms, generate identities, or store passwords.
`);
}

function detectCheckpoint(url, body) {
  const text = body.toLowerCase();
  if (
    /captcha|challenge\/|sorry\/index|unusual traffic|automated quer|verify you are human|not a robot/.test(
      url.toLowerCase() + " " + text,
    )
  ) {
    return "Google verification / CAPTCHA checkpoint";
  }
  if (
    /verify it's you|verify it.?s you|confirm it.?s you|phone number|2-step verification|two-step verification|recovery phone/.test(
      text,
    )
  ) {
    return "Google identity, phone, or two-step verification checkpoint";
  }
  if (/welcome to your new account|your google account is ready|account created/.test(text)) {
    return "Possible account-creation success";
  }
  return null;
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    usage();
    return;
  }
  if (!fs.existsSync(BRAVE_PATH)) {
    throw new Error(
      `Brave executable not found at ${BRAVE_PATH}. Set BRAVE_PATH to the installed Brave binary.`,
    );
  }

  fs.mkdirSync(PROFILE_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(PROFILE_DIR), 0o700);
  fs.chmodSync(PROFILE_DIR, 0o700);

  console.log("Starting a separate Brave profile for Gmail registration.");
  console.log(`Profile: ${PROFILE_DIR}`);
  console.log("No existing Brave profile or open browser session will be reused.");
  console.log("Complete Google's form and any verification yourself.");
  console.log("Do not close this terminal until you finish or quit.");

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: BRAVE_PATH,
    headless: false,
    viewport: { width: 1120, height: 850 },
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1120,900",
    ],
  });

  let page = context.pages()[0];
  if (!page) page = await context.newPage();
  await page.goto(SIGNUP_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  console.log("\nGoogle signup opened.");
  console.log("When Google asks for CAPTCHA, phone, or MFA, complete it in the browser.");
  console.log("This helper will report the checkpoint; it will not attempt to bypass it.");
  console.log("Press Ctrl+C here when finished. The dedicated profile will be retained.");

  let lastState = "";
  let closed = false;
  context.on("close", () => {
    closed = true;
  });

  const poll = async () => {
    if (closed || page.isClosed()) return;
    try {
      const url = page.url();
      const body = await page.locator("body").innerText({ timeout: 2500 }).catch(() => "");
      const checkpoint = detectCheckpoint(url, body);
      const state = checkpoint ? checkpoint + " — " + url : "";
      if (state && state !== lastState) {
        console.log(`\n[CHECKPOINT] ${state}`);
        console.log("Please complete this step manually in the Brave window.");
        lastState = state;
      } else if (!state) {
        lastState = "";
      }
      if (/myaccount\.google\.com|accounts\.google\.com\/(?:welcome|signinchooser)/i.test(url)) {
        const successState = "Possible account completion / Google account landing page";
        if (lastState !== successState) {
          console.log(`\n[STATUS] ${successState}`);
          console.log("Verify the new Gmail address and inbox manually before treating registration as complete.");
          lastState = successState;
        }
      }
    } catch (error) {
      if (!closed) console.error("[Monitor]", error.message);
    }
  };

  const timer = setInterval(poll, 2500);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((resolve) => {
    rl.on("SIGINT", resolve);
    process.once("SIGINT", resolve);
  });
  clearInterval(timer);
  rl.close();
  await context.close().catch(() => {});
  console.log("Registration browser closed. Persistent profile retained for this workflow.");
}

main().catch((error) => {
  console.error("Gmail registration helper failed:", error.message);
  process.exitCode = 1;
});
