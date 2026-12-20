const fs = require('fs');
const path = require('path');
// Load .env first (standard dotenv), then config.env (overrides .env if both exist).
// Paths are built from __dirname so it works on Pterodactyl no matter which folder the panel starts node from.
const ENV_PATH  = path.join(__dirname, '.env');
const CONF_PATH = path.join(__dirname, 'config.env');
if (fs.existsSync(ENV_PATH))  require('dotenv').config({ path: ENV_PATH });
if (fs.existsSync(CONF_PATH)) require('dotenv').config({ path: CONF_PATH, override: true });
if (!global.__novyConfigLogged) {   // print once per process, never the owner number
    global.__novyConfigLogged = true;
    console.log(`[config] config.env ${fs.existsSync(CONF_PATH) ? 'loaded' : 'NOT FOUND'}`);
}

function toBool(val, defaultOn = true) {
    if (val === undefined || val === null || val === '') return defaultOn;
    return val.toLowerCase() !== 'false';
}

module.exports = {
    SESSION_ID:            process.env.SESSION_ID || "",
    // PREFIX supports comma-separated list: ".,!,/,?"
    // Use "any" to accept any leading symbol, or "" / "none" for no prefix
    PREFIX:                process.env.PREFIX || ".",
    BOT_NAME:              process.env.BOT_NAME || "Novy MD",
    OWNER_NUMBER:          process.env.OWNER_NUMBER || "2348080396292",
    OWNER_NAME:            process.env.OWNER_NAME || "Novy MD",
    DESCRIPTION:           process.env.DESCRIPTION || "Novy MD",
    ALIVE_IMG:             process.env.ALIVE_IMG || require("path").join(__dirname, "data", "novy-bot.jpg"),
    LIVE_MSG:              process.env.LIVE_MSG || "Novy MD is active",
    MODE:                  process.env.MODE || "both",
    AUTO_STATUS_SEEN:      toBool(process.env.AUTO_STATUS_SEEN,      true),
    AUTO_STATUS_REACT:     toBool(process.env.AUTO_STATUS_REACT,     true),
    AUTO_STATUS_REPLY:     toBool(process.env.AUTO_STATUS_REPLY,     false),
    AUTO_STATUS_MSG:       process.env.AUTO_STATUS_MSG || "Seen by Novy MD",
    CUSTOM_REACT_EMOJIS:   process.env.CUSTOM_REACT_EMOJIS || "❤️,🔥,💯,😍,👏,💙,🙌",
    Status_Saver:          process.env.Status_Saver  || process.env.STATUS_SAVER  || 'false',
    STATUS_REPLY:          process.env.STATUS_REPLY  || 'false',
    STATUS_MSG:            process.env.STATUS_MSG    || 'Novy MD 💖 SUCCESSFULLY VIEWED YOUR STATUS',
    READ_MESSAGE:          toBool(process.env.READ_MESSAGE,          false),
    AUTO_REACT_NEWSLETTER:   toBool(process.env.AUTO_REACT_NEWSLETTER,   true),
    ANTI_BAD:              toBool(process.env.ANTI_BAD,              false),
    ALWAYS_ONLINE:         toBool(process.env.ALWAYS_ONLINE,         true),
    AUTO_TYPING:           toBool(process.env.AUTO_TYPING,           true),
    AUTO_RECORDING:        toBool(process.env.AUTO_RECORDING,        false),
    DELETE_LINKS:          toBool(process.env.DELETE_LINKS,          false),
    ANTIDELETE_GROUP:      toBool(process.env.ANTIDELETE_GROUP,      true),
    ANTIDELETE_PRIVATE:    toBool(process.env.ANTIDELETE_PRIVATE,    true),
    ANTILINK:              toBool(process.env.ANTILINK,               false),
    ANTICALL:              toBool(process.env.ANTICALL,               true),
    ANTIVV:                toBool(process.env.ANTIVV,                 true),
    DEBUG:                 toBool(process.env.DEBUG,                 false),
    THEME:                 (process.env.THEME || 'novy').toLowerCase().trim(),
    GREETING:              process.env.GREETING || '',
    APP_URL:               process.env.APP_URL || '',
    INSTAGRAM_SESSION:     process.env.INSTAGRAM_SESSION || '',
    // Optional: tag private replies as forwarded from YOUR channel (leave empty to disable)
    FORWARD_NEWSLETTER_JID:  process.env.FORWARD_NEWSLETTER_JID  || '',
    FORWARD_NEWSLETTER_NAME: process.env.FORWARD_NEWSLETTER_NAME || '',
    // ── Telegram pairing (lib/telegram-pair.js) ─────────────────────────────
    TELEGRAM_BOT_TOKEN:    process.env.TELEGRAM_BOT_TOKEN || '',
    TELEGRAM_OWNER_ID:     process.env.TELEGRAM_OWNER_ID  || '',   // comma-separated numeric Telegram user IDs
    TELEGRAM_ADMIN_ID:     process.env.TELEGRAM_ADMIN_ID  || '',   // comma-separated admin Telegram IDs (Admin panel access)
    TELEGRAM_PUBLIC:       toBool(process.env.TELEGRAM_PUBLIC, false), // true = anyone may /pair
    TELEGRAM_MAX_BOTS:     parseInt(process.env.TELEGRAM_MAX_BOTS || '25', 10),
};
