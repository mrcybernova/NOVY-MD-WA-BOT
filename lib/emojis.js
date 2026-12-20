'use strict';
/**
 * Telegram custom (premium) emoji IDs
 * ───────────────────────────────────
 * Put your custom emoji IDs in the `id` field below.
 *   • id: ''            → the normal fallback emoji is shown (safe default)
 *   • id: '5368324170671202286' → the custom animated emoji is shown
 *
 * How to get an ID: forward/send the custom emoji to a bot like @getidsbot,
 * or read `custom_emoji_id` from the message entities in the Bot API update.
 *
 * Works in HTML messages (parse_mode: 'HTML'), which is what telegram-pair.js uses.
 *
 * Usage in telegram-pair.js:
 *   const { em } = require('./emojis');
 *   `${em('success')} <b>Paired!</b>`
 *
 * Add as many entries as you like — just keep the key name unique.
 */

const EMOJIS = {
    // key         : { id: 'CUSTOM_EMOJI_ID', fallback: '🙂' }
    success   : { id: '', fallback: '✅' },
    error     : { id: '', fallback: '❌' },
    warning   : { id: '', fallback: '⚠️' },
    loading   : { id: '', fallback: '⏳' },
    online    : { id: '', fallback: '🟢' },
    offline   : { id: '', fallback: '🔴' },
    bot       : { id: '', fallback: '🤖' },
    phone     : { id: '', fallback: '📱' },
    link      : { id: '', fallback: '🔗' },
    lock      : { id: '', fallback: '🔒' },
    key       : { id: '', fallback: '🔑' },
    fire      : { id: '', fallback: '🔥' },
    star      : { id: '', fallback: '⭐' },
    crown     : { id: '', fallback: '👑' },
    rocket    : { id: '', fallback: '🚀' },
    sparkles  : { id: '', fallback: '✨' },
    megaphone : { id: '', fallback: '📢' },
    gear      : { id: '', fallback: '⚙️' },
    user      : { id: '', fallback: '👤' },
    clock     : { id: '', fallback: '🕒' },
};

/** Returns the HTML for an emoji by key: custom if an id is set, otherwise the plain fallback. */
function em(name) {
    const e = EMOJIS[name];
    if (!e) return '';
    if (!e.id) return e.fallback;
    return `<tg-emoji emoji-id="${e.id}">${e.fallback}</tg-emoji>`;
}

module.exports = { EMOJIS, em };
