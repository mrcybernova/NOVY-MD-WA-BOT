'use strict';

/**
 * lib/restyle.js — Novy MD reply style (ported from Vynx MD "Style C").
 *
 * EVERY text reply and media caption the bot sends becomes small caps and gets an emoji that fits
 * what the message is about:
 *
 *     ✅ ɴᴏᴠʏ ᴍᴅ
 *     ┈┈┈┈┈┈┈┈┈┈┈┈
 *     ᴅᴏᴡɴʟᴏᴀᴅɪɴɢ ᴅᴏɴᴇ ...
 *
 *  Never touched: @mentions, links, .commands, `code`, <placeholders>, anything with a digit,
 *  emojis, and the * _ ~ markers. Code blocks and long outputs are left alone.
 *  Commands whose output must stay exact (base64, hash, passwords, eval, pair codes...) are skipped.
 *
 *  Switch off:  REPLY_SMALLCAPS=off  in config.env  (everything back to normal text)
 *  Technical errors (stack traces, ECONNRESET ...) are never shown in chat. The chat gets one friendly
 *  line, the real error goes to the console.
 */

const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();

// ── small caps ──────────────────────────────────────────────────────────────────────────────
const SC = { a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ꜰ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'ꜱ',t:'ᴛ',u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ' };
const sc = (s) => String(s).replace(/[A-Za-z]/g, (c) => SC[c.toLowerCase()]);
const SEP = '▰▰▰▰▰▰▰▰▰▰▰▰';
const botName = () => { try { return require('./theme').getStr('botName') || 'Novy MD'; } catch { return 'Novy MD'; } };
const TAG = () => `— ${sc(botName().toLowerCase())}`;

const PROTECTED = new Set(('menu allmenu help commands list guide base64 b64 encode decode binary unbinary hash md5 sha256 password password2 passgen genpass ' +
    'morse unmorse json jsonformat prettyjson urlencode encodeurl urldecode decodeurl encode64 decode64 hex unhex rot13 reverse upper lower mock tiny flip bold italic ' +
    'strike bubble space aesthetic zalgo leetspeak snake camel ascii ascii2 figlet art eval exec run sh getcode paircode getpair pair subbot fetch get qrcode qr ' +
    'errors errlog failed tempmail tempinbox gitclone imgbb tourl imgtourl imgurl paste carbon codeimg code2img vcfgen cron cronhelp regex testregex code').split(' '));

function off() { return String(process.env.REPLY_SMALLCAPS || '').toLowerCase() === 'off'; }

const KEEP = /(`[^`\n]*`|https?:\/\/\S+|www\.\S+|@\S+|(?<![\p{L}\p{N}])[.\/!#][A-Za-z][\w-]*|<[^>\n]*>|\S*\d\S*|[\p{Extended_Pictographic}\uFE0F\u200d\u20e3]+|[*_~])/u;
function smallAll(text) {
    return String(text).split(KEEP).map((seg, i) => (i % 2 ? seg : sc(seg))).join('');
}

// ── emoji that fits the function ──────────────────────────────────────────────────────────
const ACTION_EMOJI = [
    [/\bunban/i, '🕊️'], [/\bban/i, '🔨'], [/\bkick|\bremov(?:e|ed) from/i, '🦵'], [/\bpromot/i, '⬆️'], [/\bdemot/i, '⬇️'],
    [/\bunmut/i, '🔊'], [/\bmut(?:e|ed)\b/i, '🔇'], [/\bwarn/i, '⚠️'], [/\bunpin/i, '📌'], [/\bpin/i, '📌'],
    [/\bdelet|\bclean|\bpurge|\bclear/i, '🗑️'], [/\badd(?:ed)?\b/i, '➕'], [/\bopen/i, '🔓'], [/\bclos|\block/i, '🔒'],
    [/\blink|\binvite/i, '🔗'], [/\btag(?:ging|ged)?\b|\bmention/i, '🏷️'], [/\bwelcome/i, '👋'], [/\bgoodbye|\bbye\b/i, '👋'],
    [/\bsticker/i, '🎭'], [/\bsong|\bmusic|\baudio|\bplay/i, '🎵'], [/\bvideo|\btiktok|\binstagram|\bfacebook/i, '🎬'],
    [/\bimage|\bphoto|\bpicture|\bwallpaper/i, '🖼️'], [/\bdownload/i, '📥'], [/\bupload/i, '📤'],
    [/\bcoin|\bmoney|\bbalance|\bwallet|\bbank|\bcash|\bcurrency/i, '💰'], [/\bwin\b|\bwon\b|\bgame|\btrivia|\briddle/i, '🎮'],
    [/\bai\b|\bgpt|\bgemini|\bchatbot/i, '🤖'], [/\btranslat/i, '🌐'], [/\bweather|\btemperature/i, '🌤️'], [/\bquote/i, '💬'],
    [/\bjoke|\bmeme|\bfunny|\blaugh/i, '😂'], [/\blyrics/i, '🎤'], [/\bnews/i, '📰'], [/\bgroup/i, '👥'], [/\badmin/i, '🛡️'],
    [/\bowner/i, '👑'], [/\buser|\bmember|\bnumber/i, '👤'], [/\busage|\bexample|\bcommand/i, '📖'],
    [/\bsearch|\bfind|\bfound/i, '🔎'], [/\btime|\bminute|\bhour|\bsecond|\bremind/i, '⏱️'],
    [/\bfail|\bcould not|\bcouldn't|\bcan't|\bcannot|\binvalid|\bnot found|\bno\s|\bnot\s|\bonly\b|\bneed|\bbusy|\bunavailable/i, '❌'],
    [/\boff\b|\bdisabled?|\bturned off/i, '🚫'],
    [/\bon\b|\benabled?|\bturned on|\bactivated|\bdone|\bsuccess|\bsaved|\bset\b|\bupdated|\bonline/i, '✅'],
];
function emojiFor(text) {
    const t = String(text);
    for (const [re, em] of ACTION_EMOJI) if (re.test(t)) return em;
    return '💬';
}
const hasLeadEmoji = (l) => /^\s*(?:\*{0,2}\s*)?[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u.test(l);

function styleLine(l) {
    if (!l.trim() || l.includes('▸')) return l;
    return (hasLeadEmoji(l) ? '' : emojiFor(l) + ' ') + smallAll(l);
}

// ── whole message ─────────────────────────────────────────────────────────────────────────
const MAX_LEN = 1500;
const MAX_LINES = 22;
const EMOJI_LEAD = /^((?:[\p{Extended_Pictographic}\uFE0F\u200d\u20e3]|[\u{1F1E6}-\u{1F1FF}])+)\s*(.*)$/u;

function parseTitle(line) {
    const boldWrapped = /^\*[^*\n]+\*[:!.]?$/.test(line.trim());
    const core = line.replace(/\*/g, '').trim();
    const m = core.match(EMOJI_LEAD);
    const emoji = m ? m[1].trim() : '';
    const text = (m ? m[2] : core).trim();
    if (!emoji && !boldWrapped) return null;
    if (!text || text.length > 42 || text.split(/\s+/).length > 6) return null;
    if (!/^[A-Za-z]/.test(text) || /@|https?:|www\./i.test(text) || /[A-Za-z][:]\s+\S/.test(text)) return null;
    return { emoji, text: text.replace(/[.:]+$/, '') };
}

function styleText(raw) {
    if (typeof raw !== 'string' || off()) return raw;
    let t = raw.replace(/\r/g, '');
    if (!t.trim() || t.includes('```') || t.includes(SEP) || t.length > MAX_LEN) return raw;
    if (!/\p{L}/u.test(t) || /^https?:\/\/\S+$/.test(t.trim())) return raw;

    // drop the theme footer line `_Novy MD_` (the style adds its own tag)
    const foot = (() => { try { return require('./theme').getStr('footer'); } catch { return null; } })();
    for (const f of [foot, botName()].filter(Boolean)) {
        t = t.replace(new RegExp(`\\n*\\s*_${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\s*$`), '');
    }
    t = t.trim();

    const lines = t.split('\n');
    const filled = lines.filter((l) => l.trim()).length;
    if (filled > MAX_LINES) return raw;
    if (filled < 2) return styleLine(t);

    const title = parseTitle(lines[0]);
    let out;
    if (title) {
        const body = lines.slice(1);
        while (body.length && !body[0].trim()) body.shift();
        if (!body.length) return styleLine(t);
        const emoji = title.emoji || emojiFor(body.join(' '));
        const bodyLines = body.filter((b) => b.trim());
        const divider = bodyLines.length > 1 ? SEP : '';
        out = [`${emoji} ${sc(title.text)}`, divider, ...body.map((b) => styleLineBody(b))];
    } else {
        out = lines.map((l, i) => (i === 0 ? styleLine(l) : styleLineBody(l)));
    }
    let text = out.join('\n').replace(/\n{3,}/g, '\n\n');
    if (filled >= 3) text += `\n\n${TAG()}`;
    return text;
}
function styleLineBody(l) {
    if (!l.trim()) return l;
    return smallAll(l);
}

// ── friendly errors ────────────────────────────────────────────────────────────────────────
const ERR_TECH = /(TypeError|ReferenceError|SyntaxError|ECONN\w*|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|status code \d{3}|Request failed|socket hang up|rate-overlimit|Cannot read propert|is not a function|\bundefined\b|\bnull\b|ERR_[A-Z_]+|ffmpeg|spawn |not-authorized|forbidden|bad-request|internal-server-error|item-not-found|HTTP \d{3}|fetch failed|\bat .*\(.*:\d+:\d+\))/i;
function isTechnicalError(text) {
    const first = String(text).split('\n').find((l) => l.trim() && !/^\*?[^*]*\*?$/.test(l.trim()) || /[❌⚠️🚫⛔]/u.test(l)) || '';
    const marked = /[❌⚠️🚫⛔]|\berror\b|\bfailed\b/i.test(String(text).slice(0, 120));
    return marked && ERR_TECH.test(text);
}
function friendly(detail) {
    const d = String(detail || '');
    let hint = 'Something went wrong. Try again in a minute.';
    if (/(not-authorized|permission|not admin)/i.test(d) || (/forbidden/i.test(d) && !/HTTP \d{3}/i.test(d))) hint = 'I need admin rights for that.';
    else if (/(404|not found|no result|item-not-found)/i.test(d)) hint = "Couldn't find that. Check it and try again.";
    else if (/(ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|timeout|timed out|HTTP (5\d\d|429|40[13])|Request failed|socket hang up|fetch failed|network|rate|too many)/i.test(d)) hint = 'The service is busy right now. Try again in a minute.';
    return `❌ ${sc("couldn't do that")}\n${SEP}\n${smallAll(hint)}`;
}

// ── plumbing: wrap sock.sendMessage once ───────────────────────────────────────────────────
function install(sock) {
    if (!sock || sock.__novyStyled || typeof sock.sendMessage !== 'function') return sock;
    sock.__novyStyled = true;
    const orig = sock.sendMessage.bind(sock);
    sock.__origSend = orig;
    sock.sendMessage = async (jid, content, opts) => {
        if (!content || off()) return orig(jid, content, opts);
        try {
            const store = als.getStore();
            if (!(store && store.skip)) {
                if (typeof content.text === 'string' && !content.react && !content.edit && !content.delete) {
                    let text = content.text;
                    if (isTechnicalError(text)) {
                        console.error(`[reply-error${store ? ':' + store.cmd : ''}]`, text);
                        try {   // keep the last 40 hidden errors so the owner can read them with .errors
                            const buf = (global._cmdErrors = global._cmdErrors || []);
                            buf.push({ at: Date.now(), cmd: (store && store.cmd) || '?', err: String(text).replace(/\s+/g, ' ').slice(0, 300) });
                            while (buf.length > 40) buf.shift();
                        } catch { /* never block */ }
                        text = friendly(text);
                    }
                    content = { ...content, text: styleText(text) };
                }
                if (typeof content.caption === 'string' && content.caption.trim()) {
                    content = { ...content, caption: styleText(content.caption) };
                }
            }
        } catch { /* styling must never block a reply */ }
        return orig(jid, content, opts);
    };
    return sock;
}

/** run a command; output of PROTECTED commands is left exactly as the plugin wrote it */
function run(cmd, fn) {
    const skip = PROTECTED.has(String(cmd || '').toLowerCase());
    return als.run({ cmd, skip }, fn);
}

module.exports = { install, run, styleText, smallAll, sc, emojiFor, friendly, PROTECTED };
