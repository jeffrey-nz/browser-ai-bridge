import express from "express";
import { getBrowserContext } from "../browser.js";
import { surveyAuth } from "../browser/authState.js";
import { PROVIDERS_TO_LOGIN } from "../startup/providers.js";

//[[ IS EACH PROVIDER SIGNED IN? The check itself is src/browser/authState.js, shared with startup. ]]

const router = express.Router();

// GET /api/auth[?providers=chatgpt,grok]   one state per provider
router.get("/", async (req, res) => {
  try {
    const wanted = String(req.query.providers || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const providers = PROVIDERS_TO_LOGIN.filter(
      (p) => !wanted.length || wanted.includes(p.id),
    );
    const { context } = await getBrowserContext();
    const states = await surveyAuth(context, providers);
    res.json({ success: true, providers: states });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
