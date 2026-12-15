import { test } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";

process.env.CAPTCHA_NOTIFY_DESKTOP = "0"; // never pop a real notification from a test
delete process.env.CAPTCHA_NOTIFY_URL;
delete process.env.CAPTCHA_NOTIFY_CMD;

const { classifyCaptcha } = await import("../src/ai/shared/captcha.js");
const {
  captchaGate,
  captchaMode,
  pendingCaptchas,
  _lookNow,
  _resetCaptchaHandoffs,
} = await import("../src/session/CaptchaHandoff.js");
const { cooldownManager } = await import("../src/session/CooldownManager.js");
const { isInheritedPage } = await import("../src/browser/inherited.js");

const none = {
  frames: [],
  widgets: [],
  tokenFields: 0,
  tokens: 0,
  title: "Chat",
  dialogText: "",
  bodyText: "",
};

test.describe("classifyCaptcha: what counts as a human check", () => {
  test("an hCaptcha frame on screen", () => {
    const r = classifyCaptcha({
      ...none,
      frames: ["https://newassets.hcaptcha.com/captcha/v1/abc hCaptcha"],
    });
    assert.equal(r.kind, "hCaptcha");
  });
  test("a Cloudflare challenge frame and a 'Just a moment' title", () => {
    assert.equal(
      classifyCaptcha({
        ...none,
        frames: ["https://challenges.cloudflare.com/cdn-cgi/x"],
      }).kind,
      "Turnstile",
    );
    assert.equal(
      classifyCaptcha({ ...none, title: "Just a moment..." }).kind,
      "challenge page",
    );
  });
  test("a Turnstile seen only by its empty response field's box (closed shadow root)", () => {
    assert.equal(
      classifyCaptcha({ ...none, widgets: ["cf-turnstile"], tokenFields: 2 })
        .kind,
      "Turnstile",
    );
  });
  test("Qwen's Aliyun slider widget", () => {
    assert.equal(
      classifyCaptcha({ ...none, widgets: ["aliyunCaptcha-window-popup"] })
        .kind,
      "slider",
    );
  });
  test("a widget whose response field holds a token has been passed", () => {
    const passed = {
      ...none,
      frames: ["https://newassets.hcaptcha.com/x"],
      tokenFields: 1,
      tokens: 1,
    };
    assert.equal(classifyCaptcha(passed), null);
  });
  test("wording in a dialog or a composer-less body", () => {
    assert.equal(
      classifyCaptcha({ ...none, dialogText: "Verify you are human" }).kind,
      "challenge page",
    );
    assert.equal(
      classifyCaptcha({ ...none, bodyText: "Please slide to verify" }).kind,
      "challenge page",
    );
  });
  test("an ordinary chat page is not one", () => {
    assert.equal(classifyCaptcha(none), null);
    assert.equal(classifyCaptcha(null), null);
  });
});

test("captchaMode reads SOLVE_CAPTCHAS", () => {
  assert.equal(captchaMode({}), "off");
  assert.equal(captchaMode({ SOLVE_CAPTCHAS: "owner" }), "owner");
  assert.equal(captchaMode({ SOLVE_CAPTCHAS: "1" }), "owner");
  assert.equal(captchaMode({ SOLVE_CAPTCHAS: "0" }), "off");
});

/** A page whose captcha the test can clear. */
function fakePage(signals) {
  const page = {
    signals,
    closed: false,
    isClosed: () => page.closed,
    url: () => "https://chat.example.com/",
    bringToFront: async () => {},
    evaluate: async () => page.signals,
  };
  return page;
}
const captchaSignals = {
  ...none,
  frames: ["https://newassets.hcaptcha.com/x"],
};

test.describe("captchaGate", () => {
  test.afterEach(() => {
    _resetCaptchaHandoffs();
    delete process.env.SOLVE_CAPTCHAS;
    delete process.env.CAPTCHA_WAIT_MINUTES;
    cooldownManager.clear("zai");
  });

  test("no captcha → null, nothing held", async () => {
    assert.equal(await captchaGate(fakePage(none), "zai", "Z.ai"), null);
    assert.equal(cooldownManager.check("zai").active, false);
  });

  test("off: held off briefly, tab left with the bridge", async () => {
    const page = fakePage(captchaSignals);
    const hit = await captchaGate(page, "zai", "Z.ai");
    assert.equal(hit.captcha, "hCaptcha");
    assert.equal(cooldownManager.check("zai").active, true);
    assert.equal(isInheritedPage(page), false);
    assert.equal(pendingCaptchas().length, 0);
  });

  test("owner: tab released, provider held, lifted once the owner clears it", async () => {
    process.env.SOLVE_CAPTCHAS = "owner";
    const page = fakePage(captchaSignals);
    const hit = await captchaGate(page, "zai", "Z.ai");
    assert.ok(hit.seconds > 60);
    assert.equal(isInheritedPage(page), true);
    assert.equal(pendingCaptchas()[0].provider, "zai");

    // A second session meeting the same wall joins the first.
    await captchaGate(fakePage(captchaSignals), "zai", "Z.ai");
    assert.equal(pendingCaptchas().length, 1);

    page.signals = none;
    await _lookNow();
    assert.equal(
      cooldownManager.check("zai").active,
      true,
      "one clear look is not enough",
    );
    await _lookNow();
    assert.equal(cooldownManager.check("zai").active, false);
    assert.equal(isInheritedPage(page), false, "the bridge has its tab back");
    assert.equal(pendingCaptchas().length, 0);
  });

  test("owner: not solved in time → held off for the give-up span", async () => {
    process.env.SOLVE_CAPTCHAS = "owner";
    process.env.CAPTCHA_WAIT_MINUTES = "0.0001";
    const page = fakePage(captchaSignals);
    await captchaGate(page, "zai", "Z.ai");
    await new Promise((r) => setTimeout(r, 20));
    await _lookNow();
    const c = cooldownManager.check("zai");
    assert.equal(c.active, true);
    assert.ok(c.remainingSeconds > 50 * 60);
    assert.match(c.reason, /not solved in time/);
  });
});
