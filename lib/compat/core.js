'use strict';
// Adapter: TheMystic-Bot-MD plugins (ESM, handler(m, { conn, ... })) -> Novy MD plugin objects.
const fs = require('fs'), path = require('path'), { pathToFileURL, fileURLToPath } = require('url');
const config = require('../../config');
const U = require('./util');
const ES_EN = {};

function toEnglish(list) {
    const en = [];
    for (const n of list) { const e = ES_EN[n]; if (e && !en.includes(e)) en.push(e); }
    return [...new Set([...en, ...list])];
}

function vivify(make) {
    return new Proxy({}, { get(t, k) { if (typeof k === 'symbol') return t[k]; if (!(k in t)) t[k] = make(); return t[k]; }, has: () => true });
}
function setupGlobals() {
    // some ported plugins call global.__dirname(import.meta.url)
    if (typeof global.__dirname !== 'function') global.__dirname = (url) => path.dirname(fileURLToPath(url));
    const owner = String(config.OWNER_NUMBER).replace(/\D/g, '');
    global.db = global.db && global.db.data ? global.db : {
        data: {
            users: vivify(() => ({ exp: 0, limit: 20, level: 0, role: 'Novice', money: 0, joincount: 0, language: 'en', registered: true, premiumTime: 0, afk: -1, warn: 0 })),
            chats: vivify(() => ({ isBanned: false, welcome: true, antiLink: false, modohorny: false, audios: false })),
            settings: vivify(() => ({ self: false, autoread: false, restrict: true })),
            stats: {}, msgs: {}, sticker: {},
        },
        write: async () => {},
    };
    global.defaultLenguaje = 'en';

    // ── Globals the legacy (Mystic-style) plugins expect ─────────────────────────
    // 161 of them call fs.readFileSync(...) for their language strings but the import line is
    // gone, and several call global.API / global.dfail / global.wait. Nothing defined these, so
    // those commands threw "X is not defined" the moment they ran. Defined once, here.
    const lazy = (name, get) => { if (global[name] === undefined) { try { global[name] = get(); } catch { /* optional dep */ } } };
    lazy('fs', () => require('fs'));
    lazy('path', () => require('path'));
    lazy('os', () => require('os'));
    lazy('axios', () => require('axios'));
    lazy('cheerio', () => require('cheerio'));
    // Decorations / constants the legacy plugins reference but nothing defined (each use threw ReferenceError).
    global.htki = global.htki || '\u2b50'; global.htka = global.htka || '\u2b50';
    global.cmenut = global.cmenut || '\u256d\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500'; global.cmenub = global.cmenub || '\u2502';
    global.cmenuf = global.cmenuf || '\u2570\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500'; global.cmenua = global.cmenua || '';
    global.pajak = global.pajak ?? 0;                       // limit-transfer tax (.addlimit / .addxp)
    global.md = global.md || '';
    global.lolkeysapi = global.lolkeysapi || process.env.LOLKEYS_API_KEY || '';   // key for api.lolhuman.xyz commands
    const _img = (p) => { try { return fs.readFileSync(path.join(__dirname, '..', '..', p)); } catch { return undefined; } };
    global.imagen1 = global.imagen1 || _img('src/avatar_contact.png');
    global.imagen2 = global.imagen2 || _img('src/assets/images/menu/languages/en/menu.png');
    global.imagen4 = global.imagen4 || _img('src/assets/images/menu/main/admin.png');
    global.flaaa = global.flaaa || { getRandom: () => 'https://flamingtext.com/net-fu/proxy_form.cgi?&imageoutput=true&script=water-logo&fontsize=90&text=' };
    const _emo = { limit: '\ud83d\udc8e', money: '\ud83e\ude99', exp: '\u26a1', potion: '\ud83e\udd64', diamond: '\ud83d\udc8e', health: '\u2764\ufe0f', level: '\ud83d\udcc8' };
    global.rpgshop = global.rpgshop || { emoticon: (k) => _emo[k] || '\ud83d\udd39' };
    global.rpgshopp = global.rpgshopp || global.rpgshop;
    global.wait = global.wait || '⏳ Please wait...';
    global.math = global.math || {};
    global.conns = global.conns || [];
    global.plugins = global.plugins || {};
    global.videoList = global.videoList || [];
    global.suittag = global.suittag || [];
    global.BASE_API_DELIRIUS = process.env.BASE_API_DELIRIUS || 'https://delirius-apiofc.vercel.app';
    global.APIs = global.APIs || {};
    global.APIKeys = global.APIKeys || {};
    // global.API('https://host', '/path', { q: 1 }, 'apikey')  ->  'https://host/path?q=1&apikey=<key>'
    global.API = global.API || function API(name, pth = '', query = {}, apikeyqueryname) {
        const base = (name in global.APIs) ? global.APIs[name] : name;
        const params = { ...(query || {}) };
        if (apikeyqueryname) params[apikeyqueryname] = global.APIKeys[base] || global.APIKeys[name] || '';
        const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();
        return base + (pth === '/' && !qs ? '' : pth) + (qs ? '?' + qs : '');
    };
    // permission-denied replies used by legacy plugins: global.dfail('admin', m, conn)
    global.dfail = global.dfail || function dfail(type, m, conn) {
        const msgs = {
            rowner: '⛔ This command is only for the bot owner.', owner: '⛔ This command is only for the bot owner.',
            mods: '⛔ This command is only for moderators.', premium: '⛔ This command is for premium users only.',
            group: '❗ This command only works in groups.', private: '❗ This command only works in private chat.',
            admin: '⛔ This command is for group admins only.', botAdmin: '❗ Please make me a group admin first.',
            unreg: '❗ You need to register first.', restrict: '⚠️ This feature is disabled.',
        };
        return (m && m.reply) ? m.reply(msgs[type] || '⛔ You can’t use this command.') : undefined;
    };
    global.owner = [[owner, 'Novy MD', true]];
    global.botname = global.wm = global.packname = global.author = 'Novy MD';
    global.prefix = /^[./!#]/;
    global.mods = []; global.prems = []; global.opts = global.opts || {};
    global.timestamp = global.timestamp || { start: Date.now() };
}

function makeConn(sock, ctx) {
    const o = {
        reply: (jid, text, quoted, opts = {}) => sock.sendMessage(jid, { text: String(text), ...opts }, { quoted }),
        getName: async (jid) => {
            try { if (String(jid).endsWith('@g.us')) return (await sock.groupMetadata(jid)).subject; } catch {}
            return (sock.store?.contacts?.[jid]?.name) || String(jid).split('@')[0];
        },
        parseMention: (t = '') => [...String(t).matchAll(/@([0-9]{5,16})/g)].map(v => v[1] + '@s.whatsapp.net'),
        sendFile: async (jid, data, filename = '', caption = '', quoted, ptt = false, opts = {}) => {
            const ext = (filename.split('.').pop() || opts.ext || '').toLowerCase();
            const src = typeof data === 'string' ? { url: data } : data;
            let content;
            if (opts.asDocument) content = { document: src, fileName: filename || 'file', mimetype: opts.mimetype || 'application/octet-stream', caption };
            else if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext) || opts.mimetype?.startsWith('image')) content = { image: src, caption };
            else if (['mp4', 'mkv', 'mov', 'webm'].includes(ext) || opts.mimetype?.startsWith('video')) content = { video: src, caption };
            else if (['mp3', 'm4a', 'ogg', 'opus', 'wav'].includes(ext) || ptt) content = { audio: src, ptt, mimetype: ptt ? 'audio/ogg; codecs=opus' : 'audio/mpeg' };
            else content = { document: src, fileName: filename || 'file', mimetype: opts.mimetype || 'application/octet-stream', caption };
            return sock.sendMessage(jid, content, { quoted });
        },
    };
    return new Proxy(sock, {
        get(t, k) { if (k in o) return o[k]; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; },
    });
}

function makeM(sock, message, ctx, file) {
    const text = U.bodyOf(message);
    const q = U.quotedOf(sock, message, ctx.jid);
    const m = {
        key: message.key, id: message.key.id, chat: ctx.jid, sender: ctx.from, fromMe: !!message.key.fromMe,
        isGroup: ctx.isGroup, pushName: message.pushName, text, message: message.message,
        mentionedJid: ctx.mentionedJid || [], quoted: q, plugin: file, mtype: Object.keys(message.message || {})[0],
        msg: Object.values(message.message || {})[0],
        reply: (t, c, o = {}) => sock.sendMessage(ctx.jid, { text: String(t), ...o }, { quoted: message }),
        download: () => U.downloadMediaMessage(message, 'buffer', {}),
        react: (e) => sock.sendMessage(ctx.jid, { react: { text: e, key: message.key } }),
    };
    return m;
}

function wrap(h, origNames, file) {
    const cmdNames = toEnglish(origNames);
    const origSet = new Set(origNames);
    const p = {
        commands: cmdNames,
        description: [].concat(h.help || []).join(', '),
        permission: (h.rowner || h.owner) ? 'owner' : (h.admin ? 'admin' : 'public'),
        tag: [].concat(h.tags || [])[0] || '',
        run: async (sock, message, args, ctx) => {
            const conn = makeConn(sock, ctx);
            global.conn = conn;
            const m = makeM(sock, message, ctx, file);
            const gm = ctx.groupMetadata || {};
            await h.call(h, m, {
                conn, args, text: args.join(' '), usedPrefix: ctx.usedPrefix, command: origSet.has(ctx.command) ? ctx.command : (origNames.find(n => ES_EN[n] === ctx.command) || ctx.command),
                isOwner: !!ctx.isOwner, isROwner: !!ctx.isOwner, isAdmin: !!ctx.isAdmin, isBotAdmin: !!ctx.isBotAdmin, isPrems: true,
                groupMetadata: gm, participants: gm.participants || [], chatUpdate: {}, __dirname: path.dirname(file), isBaileys: false,
            });
        },
    };
    if (h.botAdmin) p.botAdmin = true;
    if (h.group) p.private = false;
    if (h.private) p.group = false;
    return p;
}

async function build() {
    setupGlobals();
    const dir = path.join(__dirname, '..', '..', 'core-plugins');
    const out = [];
    const skipped = [];
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js') && !f.startsWith('_') && !f.startsWith('@'))) {
        try {
            const mod = await import(pathToFileURL(path.join(dir, f)).href);
            const h = mod.default;
            if (typeof h !== 'function' || !h.command || typeof h.command === 'function') continue;
            const cmdNames = U.names(h.command);
            if (cmdNames.length) out.push(wrap(h, cmdNames, f));
        } catch (e) { skipped.push(`${f}: ${String(e.message).split('\n')[0]}`); }
    }
    if (skipped.length) console.warn(`[Compat] ${skipped.length} core plugin(s) skipped:\n  ` + skipped.join('\n  '));
    return out;
}
module.exports = { build };
