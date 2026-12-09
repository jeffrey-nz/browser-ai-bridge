// Which Google account's Gemini the bridge drives. Chrome numbers its signed-in Google accounts 0, 1, 2… in the
// order they signed in, and gemini.google.com/app is always account 0. GEMINI_AUTHUSER=1 drives the second one
// (gemini.google.com/u/1/app), so a personal Gemini plan can be used while another account stays signed in.
const n = String(process.env.GEMINI_AUTHUSER ?? "").trim();

export const GEMINI_APP_URL = /^[1-9]\d*$/.test(n)
  ? `https://gemini.google.com/u/${n}/app`
  : "https://gemini.google.com/app";
