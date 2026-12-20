'use strict';
/**
 * View-once cache.
 *
 * Why: when you reply to a view-once message and type .vv, WhatsApp only hands the bot a
 * stripped "quoted" copy that has no media key, so downloading from it always fails.
 * The only time the real media is available is when the message ARRIVES. So we download it
 * then (in memory, short-lived) and let .vv serve it from here by message id.
 */
const MAX_ENTRIES = 80;
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_ONE = 40 * 1024 * 1024;
const TTL_MS = 12 * 60 * 60 * 1000;

const store = new Map(); // messageId -> entry
let total = 0;

const WRAPPERS = ['ephemeralMessage', 'documentWithCaptionMessage', 'deviceSentMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'editedMessage'];
const VO_WRAPPERS = new Set(['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension']);
const TYPES = ['imageMessage', 'videoMessage', 'audioMessage'];

/** -> { type, node, viewOnce } or null. Works on full messages and on quoted copies. */
function findMedia(content) {
    let cur = content, wrapped = false;
    for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
        for (const t of TYPES) {
            if (cur[t]) return { type: t, node: cur[t], viewOnce: wrapped || cur[t].viewOnce === true };
        }
        const key = WRAPPERS.find((w) => cur[w]?.message);
        if (!key) break;
        if (VO_WRAPPERS.has(key)) wrapped = true;
        cur = cur[key].message;
    }
    return null;
}

function evict() {
    const now = Date.now();
    for (const [id, e] of store) {
        if (now - e.at > TTL_MS || store.size > MAX_ENTRIES || total > MAX_BYTES) {
            total -= e.buffer.length; store.delete(id);
        } else break; // Map keeps insertion order: the rest are newer
    }
}

/** Download and keep a view-once message's media. Returns the entry, or null if not view-once / failed. */
async function capture(m, downloadContentFromMessage) {
    try {
        const id = m?.key?.id;
        if (!id || store.has(id)) return store.get(id) || null;
        const found = findMedia(m.message);
        if (!found || !found.viewOnce) return null;
        console.log(`[vv-cache] view-once ${found.type} received (${id}) — saving a copy`);
        if (Number(found.node.fileLength || 0) > MAX_ONE) return null;
        if (!found.node.mediaKey) {
            console.warn(`[vv-cache] view-once ${id} arrived WITHOUT a media key — WhatsApp did not hand the media to this linked device, so it cannot be revealed (not a Baileys-version problem).`);
            return null;
        }

        const stream = await downloadContentFromMessage(found.node, found.type.replace('Message', ''));
        const chunks = [];
        for await (const c of stream) chunks.push(c);
        const buffer = Buffer.concat(chunks);
        if (!buffer.length || buffer.length > MAX_ONE) return null;

        const entry = {
            id, type: found.type, buffer, at: Date.now(),
            mimetype: found.node.mimetype || '', caption: found.node.caption || '',
            ptt: !!found.node.ptt, seconds: found.node.seconds || 0,
            chat: m.key.remoteJid, sender: m.key.participant || m.key.remoteJid,
        };
        store.set(id, entry); total += buffer.length;
        evict();
        return entry;
    } catch (e) {
        console.warn('[vv-cache] capture failed:', e.message);
        return null;
    }
}

function get(id) {
    const e = store.get(id);
    if (!e) return null;
    if (Date.now() - e.at > TTL_MS) { total -= e.buffer.length; store.delete(id); return null; }
    return e;
}

module.exports = { capture, get, findMedia, size: () => store.size };
