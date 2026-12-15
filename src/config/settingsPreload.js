//[[ FIRST IMPORT OF index.js. ES modules run their imports in order before the importing
//   file's body, and several modules read the environment at import time (TabJanitor's
//   LIMITS, Pool's POOL_SIZE), so the settings file has to be in process.env before any
//   of them is evaluated. ]]
import { loadSettingsIntoEnv } from "./settings.js";

loadSettingsIntoEnv();
