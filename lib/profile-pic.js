'use strict';
// Shared helper: get a member's WhatsApp profile picture as a Buffer (or null if private/none).
const axios = require('axios');

async function getProfilePicBuffer(sock, jid, resolveLid) {
    const tries = [jid];
    try { const r = resolveLid && resolveLid(jid); if (r && r !== jid) tries.push(r); } catch { /* ignore */ }
    for (const j of tries) {
        for (const kind of ['image', 'preview']) {
            try {
                const url = await sock.profilePictureUrl(j, kind);
                if (!url) continue;
                const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
                const buf = Buffer.from(res.data);
                if (buf.length > 500) return buf;
            } catch { /* private / none -> next */ }
        }
    }
    return null;
}

function contextOf(message) {
    for (const v of Object.values(message.message || {})) {
        if (v && typeof v === 'object' && v.contextInfo) return v.contextInfo;
    }
    return null;
}

/**
 * Image to work on: a photo sent with the command, a replied-to photo, otherwise a profile picture
 * (@mention > replied-to member > yourself). Returns { buffer } or { error }.
 */
async function getInputImage(sock, message, ctx) {
    const ci = contextOf(message);
    const msg = message.message || {};
    const imgMsg = msg.imageMessage || ci?.quotedMessage?.imageMessage || null;
    if (imgMsg) {
        try { return { buffer: await ctx.download(imgMsg, 'image') }; } catch { /* fall back to profile picture */ }
    }
    const who = (ctx.mentionedJid && ctx.mentionedJid[0]) || ci?.mentionedJid?.[0]
        || (ci?.quotedMessage ? ci.participant : null) || ctx.from;
    const buffer = await getProfilePicBuffer(sock, who, ctx.resolveLid);
    if (!buffer) return { error: '❌ I couldn’t get a profile picture (it may be private or not set).\nTip: reply to a photo with the command to use that photo instead.' };
    return { buffer };
}

module.exports = { getProfilePicBuffer, contextOf, getInputImage };
