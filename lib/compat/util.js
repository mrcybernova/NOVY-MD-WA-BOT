'use strict';
const { downloadMediaMessage } = require('@whiskeysockets/baileys');

// expand a simple regex source like (a|b(c|d)?) into plain command names
function expand(s) {
    let i = 0;
    function alt() { const r = [...seq()]; while (s[i] === '|') { i++; r.push(...seq()); } return r; }
    function seq() {
        let res = [''];
        while (i < s.length && s[i] !== '|' && s[i] !== ')') {
            let opts;
            if (s[i] === '(') { i++; if (s[i] === '?' && s[i + 1] === ':') i += 2; opts = alt(); i++; }
            else if (s[i] === '[') { const j = s.indexOf(']', i); opts = s.slice(i + 1, j).split(''); i = j + 1; }
            else if (s[i] === '\\') { opts = [s[i + 1]]; i += 2; }
            else { opts = [s[i]]; i++; }
            if (s[i] === '?') { opts = ['', ...opts]; i++; } else if (s[i] === '+' || s[i] === '*') i++;
            res = res.flatMap(a => opts.map(o => a + o));
        }
        return res;
    }
    return alt();
}

function names(cmd) {
    const out = [];
    const add = c => {
        if (c instanceof RegExp) { try { expand(c.source.replace(/^\^/, '').replace(/\$$/, '')).forEach(x => out.push(x)); } catch {} }
        else if (typeof c === 'string') out.push(c);
    };
    Array.isArray(cmd) ? cmd.forEach(add) : add(cmd);
    return [...new Set(out.map(x => x.toLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '')).filter(Boolean))];
}

function quotedOf(sock, message, jid) {
    const ci = message.message?.extendedTextMessage?.contextInfo
        || Object.values(message.message || {}).find(v => v && v.contextInfo)?.contextInfo;
    if (!ci?.quotedMessage) return null;
    const qm = ci.quotedMessage;
    const mtype = Object.keys(qm)[0];
    const msg = qm[mtype];
    const key = { remoteJid: jid, id: ci.stanzaId, participant: ci.participant, fromMe: false };
    const wa = { key, message: qm };
    return {
        key, id: ci.stanzaId, sender: ci.participant, chat: jid, message: qm, mtype, msg,
        text: typeof msg === 'string' ? msg : (msg?.text || msg?.caption || qm.conversation || ''),
        mimetype: msg?.mimetype || '',
        download: () => downloadMediaMessage(wa, 'buffer', {}),
        _wa: wa,
    };
}

function bodyOf(message) {
    const m = message.message || {};
    return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';
}

function mediaContent(data, type, opts = {}) {
    const src = typeof data === 'string' ? { url: data } : data;
    switch (type) {
        case 'image': return { image: src, ...opts };
        case 'video': return { video: src, ...opts };
        case 'audio': return { audio: src, mimetype: opts.mimetype || 'audio/mpeg', ...opts };
        case 'sticker': return { sticker: src };
        case 'document': return { document: src, mimetype: opts.mimetype || 'application/octet-stream', fileName: opts.fileName || 'file', ...opts };
        default: return { text: String(data), ...opts };
    }
}
module.exports = { names, quotedOf, bodyOf, mediaContent, downloadMediaMessage };
