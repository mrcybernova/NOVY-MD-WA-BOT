'use strict';
/**
 * lib/msgstore.js — raw message store (Pasqua tech view-once fix, step 2).
 *
 * Every incoming message is kept (metadata only, no media buffers) so that
 *   - Baileys' getMessage() can resolve retries / reuploads, and
 *   - .vv can re-download from the ORIGINAL copy instead of the stripped quoted copy.
 * Insertion-ordered Map = simple LRU. Limit: 1500 messages.
 */
const LIMIT = 1500;
const store = new Map(); // messageId -> { message, jids:Set }

function aliases(list) {
    const out = new Set();
    for (const j of list || []) {
        if (!j) continue;
        out.add(j);
        out.add(String(j).split(':')[0].split('@')[0]); // bare number / lid, no device suffix
    }
    return out;
}

function remember(msg) {
    const id = msg?.key?.id;
    if (!id || !msg.message) return;
    store.delete(id);
    store.set(id, { message: msg.message, jids: aliases([msg.key.remoteJid, msg.key.remoteJidAlt]) });
    while (store.size > LIMIT) store.delete(store.keys().next().value);
}

/** key = { id, remoteJid, remoteJidAlt? } -> message content or undefined */
function get(key) {
    const id = key?.id;
    const entry = id ? store.get(id) : null;
    if (!entry) return undefined;
    const wanted = aliases([key.remoteJid, key.remoteJidAlt]);
    if (wanted.size && entry.jids.size && ![...wanted].some(j => entry.jids.has(j))) return undefined;
    store.delete(id); store.set(id, entry); // refresh LRU position
    return entry.message;
}

module.exports = { remember, get, size: () => store.size };
