'use strict';

/**
 * lib/telegram-pair.js — "Nova": button-first Telegram pairing bridge
 *
 * Plain Bot API over HTTPS long-polling (no extra npm packages). Links WhatsApp
 * numbers to this bot using lib/subbot.js. Everything is driven by buttons; every
 * screen after the welcome is ONE text message that is edited in place.
 *
 * Commands: /start /pair [number] /unpair <number> /list /help /id
 * Owner extras: /panel /broadcast
 *
 * Config (config.env):
 *   TELEGRAM_BOT_TOKEN   token from @BotFather            (required to enable)
 *   TELEGRAM_OWNER_ID    your numeric Telegram id(s), comma-separated
 *   TELEGRAM_ADMIN_ID    admin id(s), comma-separated. Admins get the Admin panel, all devices,
 *                        broadcast and can pair without limits. Owners can also use /addadmin <id>,
 *                        /deladmin <id> and /admins inside Telegram (saved in data/tg-admins.json).
 *   TELEGRAM_PUBLIC      true = anyone can pair (1 number each), default false
 *   TELEGRAM_MAX_BOTS    cap on linked numbers, default 25
 *   TELEGRAM_FORCE_JOIN  false = turn the join-our-channels gate off, default true
 * Optional look & links (all have safe defaults):
 *   TELEGRAM_SUPPORT      support @username or https link  (default: WhatsApp owner link)
 *   TELEGRAM_CHANNEL_URL  link for the [Channel] button    (default: first force-join channel)
 *   TELEGRAM_BANNER       banner image path or https URL   (default: lib/botpic.js picture)
 *   TELEGRAM_BUTTON_STYLE off = plain buttons (no blue/red/green accent)
 */

const fs     = require('fs');
const path   = require('path');
const config = require('../config');
const botpic = require('./botpic');

const DB_PATH = path.join(__dirname, '../data/tg-paired.json');
const TOKEN   = (config.TELEGRAM_BOT_TOKEN || '').trim();
const OWNERS  = String(config.TELEGRAM_OWNER_ID || '').split(',').map(s => s.trim()).filter(Boolean);
const API     = `https://api.telegram.org/bot${TOKEN}`;
const ENV_ADMINS = String(config.TELEGRAM_ADMIN_ID || '').split(',').map(s => s.trim()).filter(Boolean);
const ADMIN_PATH = path.join(__dirname, '../data/tg-admins.json');

const BRAND        = 'NOVA MD';
const DIV          = '━━━━━━━━━━━━━━';
const NUMBER_WAIT  = 2 * 60 * 1000;   // how long we wait for the number after [Pair device]
const PAGE         = 6;               // devices per page
const STYLED       = String(process.env.TELEGRAM_BUTTON_STYLE || '').toLowerCase() !== 'off';
const STARTED_AT   = Date.now();

let _started = false;
let _offset  = 0;
let _stop    = false;

function log(msg) { console.log(`[Telegram] ${msg}`); }
function isEnabled() { return !!TOKEN; }
function isOwner(id) { return OWNERS.includes(String(id)); }
function fileAdmins() {
    try { if (fs.existsSync(ADMIN_PATH)) return JSON.parse(fs.readFileSync(ADMIN_PATH, 'utf8')).map(String); } catch { /* ignore */ }
    return [];
}
function saveAdmins(list) {
    try {
        fs.mkdirSync(path.dirname(ADMIN_PATH), { recursive: true });
        fs.writeFileSync(ADMIN_PATH, JSON.stringify([...new Set(list.map(String))], null, 2));
    } catch (e) { log(`could not save admins: ${e.message}`); }
}
const allAdmins = () => [...new Set([...OWNERS, ...ENV_ADMINS, ...fileAdmins()])];
/** Owners and admins: may open the Admin panel and manage every device. */
function isAdmin(id) { return allAdmins().includes(String(id)); }
const SETTINGS_PATH = path.join(__dirname, '../data/tg-settings.json');
function loadSettings() {
    try { if (fs.existsSync(SETTINGS_PATH)) return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); } catch { /* ignore */ }
    return {};
}
function setSetting(key, value) {
    try {
        fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
        fs.writeFileSync(SETTINGS_PATH, JSON.stringify({ ...loadSettings(), [key]: value }, null, 2));
    } catch (e) { log(`could not save settings: ${e.message}`); }
}
/** Public pairing and the join gate can be flipped from the Admin panel (saved in data/tg-settings.json). */
const pubOn = () => loadSettings().public ?? !!config.TELEGRAM_PUBLIC;
function addAdminId(id) {
    saveAdmins([...fileAdmins(), id]);
    tg('setMyCommands', { commands: adminCommands(), scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
}
function removeAdminId(id) {
    saveAdmins(fileAdmins().filter(a => a !== id));
    tg('deleteMyCommands', { scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
}
function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── small caps ────────────────────────────────────────────────────────────────
// "Hello World" -> "ʜᴇʟʟᴏ ᴡᴏʀʟᴅ". Digits, emoji and symbols are left alone.
const SC_MAP = { a:'ᴀ', b:'ʙ', c:'ᴄ', d:'ᴅ', e:'ᴇ', f:'ꜰ', g:'ɢ', h:'ʜ', i:'ɪ', j:'ᴊ', k:'ᴋ', l:'ʟ', m:'ᴍ',
                 n:'ɴ', o:'ᴏ', p:'ᴘ', q:'ǫ', r:'ʀ', s:'ꜱ', t:'ᴛ', u:'ᴜ', v:'ᴠ', w:'ᴡ', x:'x', y:'ʏ', z:'ᴢ' };
const smallCaps = t => String(t).replace(/[a-z]/gi, c => SC_MAP[c.toLowerCase()]);
const SC_ON = String(process.env.TELEGRAM_SMALL_CAPS || '').toLowerCase() !== 'off';
/** Small-cap the readable text of an HTML message; tags, entities and <code>/<pre> blocks stay untouched. */
function scHtml(html) {
    if (!SC_ON) return html;
    let keep = 0;
    return String(html).split(/(<[^>]*>|&[a-z#0-9]+;)/i).map(part => {
        if (/^<code|^<pre/i.test(part)) keep++;
        else if (/^<\/(code|pre)/i.test(part)) keep = Math.max(0, keep - 1);
        if (part.startsWith('<') || part.startsWith('&') || keep) return part;
        return smallCaps(part);
    }).join('');
}
const scText = t => SC_ON ? smallCaps(t) : String(t);

// ── storage ───────────────────────────────────────────────────────────────────
function loadDb() {
    try { if (fs.existsSync(DB_PATH)) return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch { /* ignore */ }
    return {};
}
function saveDb(db) {
    try {
        fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
        fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
    } catch (e) { log(`could not save db: ${e.message}`); }
}

// ── Telegram API helpers ──────────────────────────────────────────────────────
async function tg(method, params = {}, timeoutMs = 40000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(`${API}/${method}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(params),
            signal: ctrl.signal,
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.description || `HTTP ${res.status}`);
        return data.result;
    } finally { clearTimeout(t); }
}

const NOPREVIEW = { link_preview_options: { is_disabled: true } };

/** Send a new text message (HTML). Returns the sent message or undefined. */
async function say(chatId, html, extra = {}) {
    try {
        return await tg('sendMessage', { chat_id: chatId, text: scHtml(html), parse_mode: 'HTML', ...NOPREVIEW, ...extra });
    } catch (e) { log(`sendMessage failed: ${e.message}`); }
}

/** Edit a message in place; if it cannot be edited, send a fresh one. → message id */
async function show(chatId, msgId, screen) {
    const extra = screen.rows ? { reply_markup: { inline_keyboard: screen.rows } } : {};
    if (msgId) {
        try {
            await tg('editMessageText', { chat_id: chatId, message_id: msgId, text: scHtml(screen.text), parse_mode: 'HTML', ...NOPREVIEW, ...extra });
            return msgId;
        } catch (e) {
            if (/not modified/i.test(e.message)) return msgId;
            log(`edit failed (${e.message}) — sending a new message`);
        }
    }
    const m = await say(chatId, screen.text, extra);
    return m?.message_id;
}

const ack = (cq, text, alert = false) =>
    tg('answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text: scText(text) } : {}), ...(alert ? { show_alert: true } : {}) }).catch(() => {});

/** Banner photo, sent once with the welcome (no caption → no 1024-char limit). */
async function sendBanner(chatId) {
    try {
        const src = (process.env.TELEGRAM_BANNER || '').trim();
        if (/^https?:\/\//i.test(src)) return await tg('sendPhoto', { chat_id: chatId, photo: src });
        const _own = path.join(__dirname, '..', 'data', 'tg-banner.jpg');
        if (!src && fs.existsSync(_own)) {
            const form = new FormData();
            form.append('chat_id', String(chatId));
            form.append('photo', new Blob([fs.readFileSync(_own)], { type: 'image/jpeg' }), 'banner.jpg');
            const r = await fetch(`${API}/sendPhoto`, { method: 'POST', body: form });
            const d = await r.json();
            if (!d.ok) throw new Error(d.description);
            return;
        }
        if (!src && botpic.PIC_URL) return await tg('sendPhoto', { chat_id: chatId, photo: botpic.PIC_URL });
        const buf = src ? fs.readFileSync(path.resolve(__dirname, '..', src)) : botpic.getBuffer();
        if (!buf) return;
        const form = new FormData();
        form.append('chat_id', String(chatId));
        form.append('photo', new Blob([buf], { type: 'image/jpeg' }), 'nova-banner.jpg');
        const res = await fetch(`${API}/sendPhoto`, { method: 'POST', body: form });
        const data = await res.json();
        if (!data.ok) throw new Error(data.description);
    } catch (e) { log(`sendPhoto failed (${e.message}) — continuing without banner`); }
}

async function notifyOwners(html) {
    for (const id of OWNERS) await say(id, html);
}

/** Keep the "typing…" indicator alive until the returned function is called. */
function typing(chatId) {
    const ping = () => tg('sendChatAction', { chat_id: chatId, action: 'typing' }, 8000).catch(() => {});
    ping();
    const iv = setInterval(ping, 4000);
    return () => clearInterval(iv);
}

// ── Nova look ─────────────────────────────────────────────────────────────────
const ICONS = {
    'NOVA MD': '🌌', 'ACCESS REQUIRED': '🔒', 'PAIR DEVICE': '🔗', 'YOUR CODE': '🔑', 'MAIN BOT CODE': '🔑',
    'CONNECTED': '🟢', 'ALREADY LINKED': '🟢', 'COULD NOT PAIR': '🔴', 'LOGGED OUT': '🔴', 'DISCONNECTED': '🔴',
    'DISCONNECT?': '🔴', 'ADMINS': '🛡️', 'ADD ADMIN': '➕', 'REMOVE ADMIN?': '🔴', 'RE-PAIR?': '🟡', 'IN PROGRESS': '⏳', 'TIMED OUT': '⌛', 'CANNOT PAIR': '⛔', 'ADMIN ONLY': '⛔',
    'MY DEVICES': '📱', 'ALL DEVICES': '📱', 'HELP': '💡', 'RUNTIME': '⚡', 'ADMIN PANEL': '👑',
    'BROADCAST': '📢', 'ANNOUNCEMENT': '📢', 'YOUR ID': '🆔', 'UNPAIR': '🔌',
};
const title  = t => `${ICONS[t] || '✦'} <b>${t}</b>\n${DIV}`;
const screen = (t, lines, rows) => ({ text: [title(t), ...lines].join('\n'), rows });
const btn    = (text, data, style) => ({ text: scText(text), callback_data: data, ...(STYLED && style ? { style } : {}) });
const link   = (text, url, style) => ({ text: scText(text), url, ...(STYLED && style ? { style } : {}) });
const last4  = n => `••${String(n).slice(-4)}`;
const BACK   = [btn('⬅️ Back to menu', 'm:home')];

function statusOf(s) {
    if (s === 'connected')  return '🟢 Connected';
    if (s === 'connecting') return '🟡 Connecting…';
    return '🔴 Offline';
}
function uptime() {
    const s = Math.floor((Date.now() - STARTED_AT) / 1000);
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
}

// ── links ─────────────────────────────────────────────────────────────────────
function supportUrl() {
    const s = (process.env.TELEGRAM_SUPPORT || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (s) return `https://t.me/${s.replace(/^@/, '')}`;
    return `https://wa.me/${String(config.OWNER_NUMBER || '').replace(/\D/g, '')}`;
}
function channelUrl() {
    return (process.env.TELEGRAM_CHANNEL_URL || '').trim() || fjUrl(FORCE_JOIN[0] || {});
}

// ── force-join gate ───────────────────────────────────────────────────────────
// Non-owners must be a member of every chat below before the bot talks to them.
// Public chats are checked/linked by @username; private ones by chatId + invite url.
// The bot MUST be an admin (all rights off is fine) in each of these chats, or
// Telegram will not tell it who is a member — the check then fails closed.
// `label` is the name shown on the join button.
// Set TELEGRAM_FORCE_JOIN=false in config.env to switch the gate off.
const FORCE_JOIN = [
    { type: 'channel', username: '@Mr_CyberNovaBio',   label: 'Cyber Nova Bio' },
    { type: 'channel', username: '@Mr_CyberNovaTech2', label: 'Cyber Nova Tech 2' },
    { type: 'channel', username: '@Mr_CyberNovaTech1', label: 'Cyber Nova Tech 1' },
    { type: 'channel', chatId: '-1003467750894', url: 'https://t.me/Mr_CyberNovaGc1', label: 'Cyber Nova Private' },
];
const FORCE_JOIN_ENV = FORCE_JOIN.length > 0 &&
    String(process.env.TELEGRAM_FORCE_JOIN ?? config.TELEGRAM_FORCE_JOIN ?? 'true').toLowerCase() !== 'false';

const gateOn = () => FORCE_JOIN.length > 0 && (loadSettings().forceJoin ?? FORCE_JOIN_ENV);

const _fjCache  = new Map();   // userId -> timestamp of last successful check
const _fjWarned = new Set();   // chats we already warned the owners about
const FJ_CACHE_MS = 60 * 1000;

function fjTarget(e) { return e.username || e.chatId; }
function fjUrl(e)    { return e.username ? `https://t.me/${String(e.username).replace(/^@/, '')}` : (e.url || ''); }
function fjLabel(e)  { return e.label || String(e.username || 'Channel').replace(/^@/, '').replace(/_/g, ' '); }

/** → { ok: boolean, missing: entry[] }.  Any API error counts as "not ok" (fail closed). */
async function checkForceJoin(userId, { fresh = false } = {}) {
    if (!gateOn()) return { ok: true, missing: [] };
    const last = _fjCache.get(userId);
    if (!fresh && last && Date.now() - last < FJ_CACHE_MS) return { ok: true, missing: [] };

    const checks = await Promise.all(FORCE_JOIN.map(async e => {
        const target = fjTarget(e);
        if (!target) return null;
        try {
            const m = await tg('getChatMember', { chat_id: target, user_id: userId }, 15000);
            const isMember = ['creator', 'administrator', 'member'].includes(m.status) ||
                             (m.status === 'restricted' && m.is_member);
            return isMember ? null : e;
        } catch (err) {
            log(`force-join check failed for ${target}: ${err.message} — is the bot an admin there?`);
            if (!_fjWarned.has(target)) {
                _fjWarned.add(target);
                notifyOwners(`⚠️ Force-join check failed for <code>${esc(target)}</code>: ${esc(err.message)}\nMake the bot an <b>admin</b> in that chat, otherwise nobody can use it.`).catch(() => {});
            }
            return e;
        }
    }));
    const missing = checks.filter(Boolean);
    if (missing.length === 0) { _fjCache.set(userId, Date.now()); return { ok: true, missing }; }
    _fjCache.delete(userId);
    return { ok: false, missing };
}

/** Screen 1 — Access gate. One URL button per channel, named by channel. */
function joinCard() {
    const rows = FORCE_JOIN.map(e => [link(`📣 ${fjLabel(e)}`, fjUrl(e), 'primary')]).filter(r => r[0].url);
    rows.push([btn("✅ I've joined, continue", 'fj:check', 'success')]);
    return screen('ACCESS REQUIRED', [
        `🔒 Join our channels to unlock <b>${BRAND}</b>.`,
        `Then tap the <b>green</b> button.`,
    ], rows);
}

/** true = let the user through; false = join card was shown (edited into msgId, or sent). */
async function gate(chatId, userId, msgId) {
    if (isAdmin(userId)) return true;
    const r = await checkForceJoin(userId);
    if (r.ok) return true;
    await show(chatId, msgId, joinCard());
    return false;
}

// ── number handling ───────────────────────────────────────────────────────────
function cleanNumber(raw) {
    const n = String(raw || '').replace(/\D/g, '');
    if (n.length < 8 || n.length > 15 || n.startsWith('0')) return null;
    return n;
}
/** Digits only (spaces, + and dashes are ignored). Letters make it invalid. */
function parseTypedNumber(text) {
    const t = String(text || '').trim();
    if (!/^[+\d\s()-]+$/.test(t)) return null;
    return cleanNumber(t);
}
function fmtCode(code) {
    return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

// ── state ─────────────────────────────────────────────────────────────────────
const _awaiting = new Map();   // userId -> { kind:'num'|'bc', chatId, msgId, timer, text? }
const _pairs    = new Map();   // number -> { userId, chatId, msgId, gen, open }
const _inflight = new Set();   // numbers whose code is being generated right now
let _gen = 0;

function clearAwaiting(userId) {
    const a = _awaiting.get(userId);
    if (a?.timer) clearTimeout(a.timer);
    _awaiting.delete(userId);
    return a;
}

// ── screens ───────────────────────────────────────────────────────────────────
const live = () => new Map(require('./subbot').listSubBots().map(b => [b.number, b.status]));
const myDevices = (db, userId) =>
    Object.entries(db).filter(([, r]) => isAdmin(userId) || String(r.userId) === String(userId));

/** Screen 2 — Home. */
function homeScreen(userId) {
    const db = loadDb(), st = live();
    const mine = myDevices(db, userId);
    const on = mine.filter(([n]) => st.get(n) === 'connected').length;
    const line = mine.length ? `🟢 Online  ·  ${on} of ${mine.length} device${mine.length > 1 ? 's' : ''} connected`
                             : `🟢 Online  ·  No devices yet`;
    const rows = [
        [btn('🔗 Pair device', 'm:pair', 'success')],
        [btn('📱 My devices', 'm:devices', 'primary'), btn('💡 Help', 'm:help', 'primary')],
        [btn('⚡ Runtime', 'm:runtime'), link('💬 Support', supportUrl())],
        [link('📣 Channel', channelUrl(), 'primary'), ...(isAdmin(userId) ? [btn('👑 Admin panel', 'o:panel', 'danger')] : [])],
    ].map(r => r.filter(b => b.url !== '')).filter(r => r.length);   // drop link buttons with no URL
    return screen(BRAND, [line, ``, `✨ Run the bot from your own WhatsApp number.`, `👇 Tap <b>Pair device</b> to start.`], rows);
}

const lockedScreen = userId => screen('ADMIN ONLY', [
    `Pairing is limited to admins.`,
    `Your ID: <code>${esc(userId)}</code>`,
], [[link('💬 Message owner', supportUrl(), 'primary')], BACK]);

const askNumberScreen = (note) => screen('PAIR DEVICE', [
    ...(note ? [note, ``] : []),
    `Send the WhatsApp number to link.`,
    `Country code first, digits only.`,
    `Example: <code>2348080396292</code>`,
    ``,
    `<i>Waiting 2 minutes…</i>`,
], [[btn('✖️ Cancel', 'p:cancel', 'danger')]]);

const workingScreen = number => screen('PAIR DEVICE', [`⏳ Getting a code for <b>+${number}</b>…`], [[btn('✖️ Cancel', 'p:cancel', 'danger')]]);

/** Screen 3 — the code card (also used for the main-session code). */
function codeScreen(number, code, { main = false } = {}) {
    return screen(main ? 'MAIN BOT CODE' : 'YOUR CODE', [
        `Number: <b>+${number}</b>`,
        ``,
        `<code>${esc(fmtCode(code))}</code>  <i>(tap to copy)</i>`,
        ``,
        `🔵 <b>01</b>  Open WhatsApp on that phone`,
        `🔵 <b>02</b>  ⋮ → <b>Linked Devices</b> → <b>Link a Device</b>`,
        `🔵 <b>03</b>  Tap <b>Link with phone number instead</b>`,
        `🟢 <b>04</b>  Enter the code above`,
        ``,
        `⏱ <i>This code is valid for ${require('./pair-utils').pairMinutes()} minutes. Enter it soon.</i>`,
    ], [
        [link('🟢 Open WhatsApp', `https://wa.me/${number}`, 'success')],
        [btn('🔄 New code', main ? 'p:main' : `p:new:${number}`, 'primary'), btn('✖️ Cancel', 'p:cancel', 'danger')],
    ]);
}

const connectedScreen = number => screen('CONNECTED', [
    `🟢 <b>+${number}</b> is live.`,
    ``,
    `Send <code>.menu</code> to that number on WhatsApp.`,
], [[link('🟢 Open WhatsApp', `https://wa.me/${number}`, 'success'), btn('📱 My devices', 'm:devices', 'primary')]]);

const failScreen = (number, msg) => screen('COULD NOT PAIR', [
    `🔴 +${number}: ${esc(msg)}`,
    ``,
    `Check the number (country code, no +) and try again.`,
], [[btn('🔄 Try again', `p:new:${number}`, 'success'), btn('✖️ Cancel', 'p:cancel', 'danger')]]);

/** Screen 4 — My devices (owners see every device; `all` just changes the title). */
function devicesScreen(userId, page = 0, { all = false, note = '' } = {}) {
    const mine = myDevices(loadDb(), userId), st = live();
    const pages = Math.max(1, Math.ceil(mine.length / PAGE));
    page = Math.min(Math.max(0, page), pages - 1);
    const slice = mine.slice(page * PAGE, page * PAGE + PAGE);
    const lines = [...(note ? [note, ``] : [])];
    if (!mine.length) lines.push(`📭 No devices yet.`, `Tap <b>Pair device</b> to link one.`);
    for (const [n, r] of slice) {
        lines.push(`${statusOf(st.get(n))}  <b>+${n}</b>` + (all && r.name ? `  <i>${esc(r.name)}</i>` : ''));
    }
    const rows = [];
    for (const [n] of slice) rows.push([btn(`🔴 Disconnect ${last4(n)}`, `s:del:${n}`, 'danger'), btn(`🔄 Re-pair ${last4(n)}`, `s:re:${n}`, 'primary')]);
    if (pages > 1) rows.push([
        ...(page > 0 ? [btn('⬅️ Prev', `d:${page - 1}${all ? 'a' : ''}`)] : []),
        ...(page < pages - 1 ? [btn('Next ➡️', `d:${page + 1}${all ? 'a' : ''}`)] : []),
    ]);
    rows.push([btn('➕ Pair another number', 'm:pair', 'success')]);
    rows.push(all ? [btn('⬅️ Admin panel', 'o:panel')] : BACK);
    return screen(all ? 'ALL DEVICES' : 'MY DEVICES', lines, rows);
}

const confirmScreen = (kind, number) => screen(kind === 'del' ? 'DISCONNECT?' : 'RE-PAIR?', [
    kind === 'del'
        ? `<b>+${number}</b> will be disconnected and its session deleted.`
        : `<b>+${number}</b> will be signed out and you will get a new code.`,
    ``,
    `Are you sure?`,
], [[btn('✅ Confirm', `s:${kind}ok:${number}`, kind === 'del' ? 'danger' : 'success'), btn('✖️ Cancel', 'm:devices', 'primary')]]);

/** Screen 5 — Help, one step at a time. */
const HELP = [
    ['Tap Pair device', `Open the menu and tap <b>Pair device</b>.`],
    ['Send your number', `Country code first, digits only.\nExample: <code>2348080396292</code>`],
    ['Get your code', `Nova shows an 8-character code. Tap it to copy.`],
    ['Link in WhatsApp', `⋮ → <b>Linked Devices</b> → <b>Link a Device</b> → <b>Link with phone number instead</b>, then enter the code.`],
    ['Send .menu', `When it says <b>CONNECTED</b>, send <code>.menu</code> to your number on WhatsApp.`],
];
function helpScreen(step) {
    step = Math.min(Math.max(1, step), HELP.length);
    const [head, body] = HELP[step - 1];
    return screen('HELP', [
        `<b>0${step}</b> / 0${HELP.length}  ·  <b>${head}</b>`,
        ``,
        body,
    ], [
        [btn('⬅️ Back', step === 1 ? 'm:home' : `h:${step - 1}`),
         step === HELP.length ? btn('✅ Done', 'm:home', 'success') : btn('Next ➡️', `h:${step + 1}`, 'primary')],
        [link('💬 Message owner', supportUrl())],
    ]);
}

function runtimeScreen(userId) {
    const st = live(), mine = myDevices(loadDb(), userId);
    const on = mine.filter(([n]) => st.get(n) === 'connected').length;
    return screen('RUNTIME', [
        `🟢 Online`,
        `Uptime: <b>${uptime()}</b>`,
        `Devices: <b>${on}</b> connected of <b>${mine.length}</b>`,
    ], [BACK]);
}

/** Screen 6 — Owner panel. */
function ownerScreen(userId) {
    const db = loadDb(), st = live();
    const total = Object.keys(db).length;
    const on = Object.keys(db).filter(n => st.get(n) === 'connected').length;
    const users = new Set(Object.values(db).map(r => String(r.userId))).size;
    const pub = pubOn(), gate = gateOn();
    const rows = [
        [btn('📱 All devices', 'd:0a', 'primary'), btn('📢 Broadcast', 'o:bc', 'success')],
        [btn('🛡️ Admins', 'o:adm', 'primary'), btn(pub ? '🌐 Public: on' : '🌐 Public: off', 'o:pub', pub ? 'success' : 'danger')],
    ];
    if (isOwner(userId)) rows.push([btn(gate ? '🔒 Join gate: on' : '🔓 Join gate: off', 'o:gate', gate ? 'success' : 'danger')]);
    rows.push(BACK);
    return screen('ADMIN PANEL', [
        `Devices: <b>${on}</b> connected of <b>${total}</b> (max ${config.TELEGRAM_MAX_BOTS || 25})`,
        `Users: <b>${users}</b>`,
        `Admins: <b>${allAdmins().length}</b>`,
        `Public pairing: <b>${pub ? 'on' : 'off'}</b>`,
        `Join gate: <b>${gate ? 'on' : 'off'}</b>`,
        `Uptime: <b>${uptime()}</b>`,
    ], rows);
}

/** Admins list. Owners can add and remove; admins just see who is on it. */
function adminsScreen(userId, note = '') {
    const lines = [...(note ? [note, ``] : [])];
    const removable = fileAdmins().filter(a => !OWNERS.includes(a) && !ENV_ADMINS.includes(a));
    for (const a of allAdmins()) {
        const tag = OWNERS.includes(a) ? '  <i>owner</i>' : ENV_ADMINS.includes(a) ? '  <i>config</i>' : '';
        lines.push(`${OWNERS.includes(a) ? '👑' : '🛡️'} <code>${esc(a)}</code>${tag}`);
    }
    const rows = [];
    if (isOwner(userId)) {
        rows.push([btn('➕ Add admin', 'o:addadm', 'success')]);
        for (const a of removable) rows.push([btn(`🔴 Remove ${a}`, `o:rm:${a}`, 'danger')]);
    }
    rows.push([btn('⬅️ Admin panel', 'o:panel')]);
    return screen('ADMINS', lines, rows);
}

// ── pairing rules (same as before) ────────────────────────────────────────────
/** → error text, or null when this user may pair this number. */
function pairRule(number, userId, db) {
    if (!isAdmin(userId)) {
        const mine = Object.entries(db).filter(([, r]) => String(r.userId) === String(userId));
        if (mine.length && !db[number]) return `You already linked +${mine[0][0]}. Disconnect it first.`;
        if (db[number] && String(db[number].userId) !== String(userId)) return `That number belongs to another user.`;
    }
    const other = _pairs.get(number);
    if (other && !other.open && String(other.userId) !== String(userId)) return `That number is being paired by another user.`;
    if (Object.keys(db).length >= (config.TELEGRAM_MAX_BOTS || 25) && !db[number]) return `The bot has reached its limit of linked numbers.`;
    return null;
}
const canManage = (userId, number, db) => isAdmin(userId) || (db[number] && String(db[number].userId) === String(userId));
const canPairNow = userId => isAdmin(userId) || pubOn();

const loggedOutScreen = number => screen('LOGGED OUT', [
    `🔴 <b>+${number}</b> was logged out of WhatsApp.`,
], [[btn('🔗 Pair again', 'm:pair', 'success')]]);

// ── pairing a number (sub-bot) ────────────────────────────────────────────────
async function pairNumber({ number, chatId, msgId, userId, userName }) {
    const { startSubBot, listSubBots } = require('./subbot');
    const existing = listSubBots().find(b => b.number === number);
    if (existing && existing.status === 'connected') {
        return show(chatId, msgId, screen('ALREADY LINKED', [`🟢 <b>+${number}</b> is connected.`], [[btn('📱 My devices', 'm:devices', 'primary')], BACK]));
    }
    if (_inflight.has(number)) {
        return show(chatId, msgId, screen('IN PROGRESS', [`A code for <b>+${number}</b> is already being generated.`, `Give it a moment.`], [[btn('✖️ Cancel', 'p:cancel', 'danger')]]));
    }

    _inflight.add(number);
    const gen = ++_gen;
    const stopTyping = typing(chatId);
    const rec = { userId, chatId, msgId: await show(chatId, msgId, workingScreen(number)), gen, open: false };
    _pairs.set(number, rec);
    let announced = false;
    try {
        await startSubBot({
            number,
            requestorJid: null,
            requestorNum: `tg:${userId}`,
            mainSock: null,
            quiet: true,
            onPairCode: async (code) => {
                if (_pairs.get(number)?.gen !== gen) return;          // stale code from an older request
                rec.msgId = (await show(chatId, rec.msgId, codeScreen(number, code))) || rec.msgId;
            },
            onError: async (e) => {
                if (_pairs.get(number)?.gen !== gen) return;
                rec.msgId = (await show(chatId, rec.msgId, failScreen(number, e.message))) || rec.msgId;
            },
            onOpen: async () => {
                const db = loadDb();
                db[number] = { chatId, userId, name: userName || '', at: db[number]?.at || Date.now() };
                saveDb(db);
                const cur = _pairs.get(number); if (cur) cur.open = true;
                if (announced) return;                                // reconnects shouldn't spam
                announced = true;
                rec.msgId = (await show(chatId, cur?.msgId || rec.msgId, connectedScreen(number))) || rec.msgId;
            },
            onLoggedOut: async () => {
                const db = loadDb(); delete db[number]; saveDb(db);
                _pairs.delete(number);
                await show(chatId, null, loggedOutScreen(number));
            },
        });
    } catch (e) {
        await show(chatId, rec.msgId, failScreen(number, e.message));
    } finally { stopTyping(); _inflight.delete(number); }
}

/** Stop and wipe a number's session (used by Disconnect, /unpair, Re-pair, New code). */
async function dropSession(number) {
    const { stopSubBot, wipeSubBotSession } = require('./subbot');
    await stopSubBot(number);
    wipeSubBotSession(number);
}
async function removeDevice(number) {
    await dropSession(number);
    const db = loadDb(); delete db[number]; saveDb(db);
    _pairs.delete(number);
}
/** Cancel pairings this user started that never finished. */
async function cancelPending(userId) {
    for (const [n, p] of [..._pairs]) {
        if (String(p.userId) === String(userId) && !p.open) { _pairs.delete(n); await dropSession(n); }
    }
}

// ── main-session pairing (no QR needed) ───────────────────────────────────────
let _mainSock = null;              // latest main socket that is waiting to be linked
let _mainNumber = null;
let _mainCard = null;              // { chatId, msgId } — the single main-code message
const PAIR_CODE = (() => {
    const c = String(process.env.PAIR_CODE || 'NOVYPAIR').toUpperCase();
    return /^[A-Z0-9]{8}$/.test(c) ? c : undefined;
})();

const maskNum = n => (String(n).length > 7 ? `${String(n).slice(0, 3)}•••••${String(n).slice(-4)}` : '•••');
let _mainCode = null, _mainCodeAt = 0, _mainCodeSock = null;
let _hintShown = false;            // the one-line "send /pair" hint prints once per start

/** Get (or reuse for 2 min) the main pairing code, so console + Telegram show the SAME code. */
async function getMainCode(sock, number, force = false) {
    if (!force && _mainCode && _mainCodeSock === sock && Date.now() - _mainCodeAt < 120000) return _mainCode;
    const code = await require('./pair-utils').requestCode(sock, number, PAIR_CODE);
    _mainCode = code; _mainCodeAt = Date.now(); _mainCodeSock = sock;
    armMainLife(sock);
    return code;
}

/**
 * Main bot is not linked yet. Works with or without the Telegram bot: the code is printed in the
 * console straight away (no /pair needed). Sub-bots (multi-session) are not affected.
 */
async function pairMain(sock, number) {
    const n = cleanNumber(number);
    if (!n) return false;
    const first = _mainSock !== sock;
    _mainSock = sock; _mainNumber = n;
    if (!first) return true;

    // The main bot never makes or prints a code on its own. A code is made only when the owner asks for one
    // (/pair on Telegram). Set PAIR_CONSOLE=always in config.env if you ever want the old console code back.
    const auto = String(process.env.PAIR_CONSOLE || '').toLowerCase() === 'always';
    if (!auto) {
        if (!_hintShown) {
            _hintShown = true;
            if (isEnabled()) console.log('[Pair] Main bot not linked — send /pair to the Telegram bot when you want a code.');
        }
        return true;
    }
    try {
        const code = await getMainCode(sock, n, true);
        const shown = String(code).replace(/^(.{4})(.{4})$/, '$1-$2');
        console.log(`[Pair] 📱 Link WhatsApp for ${maskNum(n)}\n[Pair] 🔑 Code: ${shown}  (WhatsApp > Linked devices > Link with phone number)`);
        console.log(`[Pair] ⏱ This code stays valid for ${require('./pair-utils').pairMinutes()} minutes, then a new one is made automatically.`);
    } catch (e) {
        log(`Could not get the pairing code yet (${e.message}). ${isEnabled() ? 'Send /pair to the Telegram bot.' : 'Restart to retry.'}`);
    }
    return true;
}

/** A code lives PAIR_CODE_MINUTES. After that the socket is recycled so the next code starts clean. */
let _mainLife = null;
function armMainLife(sock) {
    if (_mainLife) clearTimeout(_mainLife);
    _mainLife = setTimeout(() => {
        if (_mainSock === sock && !sock.authState?.creds?.registered) { try { sock.end(undefined); } catch { /* ignore */ } }
    }, require('./pair-utils').pairMinutes() * 60000);
    if (_mainLife.unref) _mainLife.unref();
}

/** Owner asked for the main code (/maincode). One card, edited in place. */
async function sendMainCode(chatId, userId, force = false) {
    if (!_mainSock || !_mainNumber) {
        return show(chatId, null, screen('MAIN BOT CODE', ['🟢 The main bot is already linked, or it is reconnecting.', 'If it is not linked, wait a few seconds and try again.']));
    }
    try {
        const code = await getMainCode(_mainSock, _mainNumber, force);
        const mid = await show(chatId, _mainCard && _mainCard.chatId === chatId ? _mainCard.msgId : null, codeScreen(_mainNumber, code, { main: true }));
        _mainCard = { chatId, msgId: mid };
    } catch (e) {
        log(`maincode failed: ${e.message}`);
        await show(chatId, null, screen('MAIN BOT CODE', [`❌ Could not get a code: ${esc(e.message)}`, `Try /pair again in a few seconds.`]));
    }
}

/** Called once the main bot is linked: turn the code card into a "connected" note. */
async function pairMainDone() {
    if (_mainCard) await show(_mainCard.chatId, _mainCard.msgId, screen('CONNECTED', ['🟢 Main bot is linked and online.'])).catch(() => {});
    _mainCard = null; _mainSock = null; _mainNumber = null; _mainCode = null; _mainCodeSock = null;
}

// ── restore saved sessions on boot ────────────────────────────────────────────
async function restorePaired() {
    if (!isEnabled()) return;
    const { startSubBot, getSubBotDir } = require('./subbot');
    const db = loadDb();
    for (const [number, rec] of Object.entries(db)) {
        const creds = path.join(getSubBotDir(number), 'creds.json');
        if (!fs.existsSync(creds)) { log(`no session for +${number} — skipping`); continue; }
        try {
            await startSubBot({
                number, requestorJid: null, requestorNum: `tg:${rec.userId}`, mainSock: null, quiet: true,
                onLoggedOut: async () => {
                    const d = loadDb(); delete d[number]; saveDb(d);
                    await show(rec.chatId, null, loggedOutScreen(number));
                },
            });
        } catch (e) { log(`restore failed for +${number}: ${e.message}`); }
    }
}

// ── waiting for the user's next message ───────────────────────────────────────
function setAwait(userId, a, expiredScreen) {
    clearAwaiting(userId);
    a.timer = setTimeout(() => {
        if (_awaiting.get(userId) !== a) return;
        _awaiting.delete(userId);
        show(a.chatId, a.msgId, expiredScreen).catch(() => {});
    }, NUMBER_WAIT);
    a.timer.unref?.();
    _awaiting.set(userId, a);
}

async function askNumber(chatId, userId, msgId, note) {
    const id = await show(chatId, msgId, askNumberScreen(note));
    setAwait(userId, { kind: 'num', chatId, msgId: id },
        screen('TIMED OUT', [`No number received.`], [[btn('🔗 Pair device', 'm:pair', 'success')], BACK]));
}

async function askAdmin(chatId, userId, msgId, note) {
    const id = await show(chatId, msgId, screen('ADD ADMIN', [
        ...(note ? [note, ``] : []),
        `Send the Telegram id of the new admin.`,
        `They can get it from @userinfobot or by sending /id to this bot.`,
        ``, `<i>Waiting 2 minutes…</i>`,
    ], [[btn('✖️ Cancel', 'o:adm', 'danger')]]));
    setAwait(userId, { kind: 'adm', chatId, msgId: id },
        screen('TIMED OUT', [`No id received.`], [[btn('🛡️ Admins', 'o:adm', 'primary')], BACK]));
}

async function askBroadcast(chatId, userId, msgId) {
    const id = await show(chatId, msgId, screen('BROADCAST', [
        `Send the announcement text.`, `It goes to everyone who linked a device.`, ``, `<i>Waiting 2 minutes…</i>`,
    ], [[btn('✖️ Cancel', 'p:cancel', 'danger')]]));
    setAwait(userId, { kind: 'bc', chatId, msgId: id },
        screen('TIMED OUT', [`No text received.`], [[btn('👑 Admin panel', 'o:panel', 'primary')], BACK]));
}

async function sendBroadcast(text) {
    const targets = [...new Set(Object.values(loadDb()).map(r => r.chatId).filter(Boolean))];
    let ok = 0, fail = 0;
    for (const id of targets) {
        const m = await say(id, screen('ANNOUNCEMENT', [esc(text)]).text);
        m ? ok++ : fail++;
        await sleep(60);
    }
    return { ok, fail };
}

/** Start a pairing for a typed or sent number, applying the ownership rules. */
async function beginPair({ number, chatId, msgId, userId, userName }) {
    // Every number (the owner's too) is paired the same way, as its own session. The idle main socket is not used.
    const err = pairRule(number, userId, loadDb());
    if (err) {
        return show(chatId, msgId, screen('CANNOT PAIR', [`⛔ ${esc(err)}`], [[btn('📱 My devices', 'm:devices', 'primary')], BACK]));
    }
    return pairNumber({ number, chatId, msgId, userId, userName });
}

// ── button presses ────────────────────────────────────────────────────────────
async function onCallback(cq) {
    const userId = cq.from?.id;
    const chatId = cq.message?.chat?.id;
    const msgId  = cq.message?.message_id;
    const d = String(cq.data || '');

    if (d === 'fj:check') {
        const r = await checkForceJoin(userId, { fresh: true });
        if (!r.ok) {
            return ack(cq, `Still missing: ${r.missing.map(fjLabel).join(', ')}`.slice(0, 190), true);
        }
        await ack(cq, '✅ Access accepted');
        if (chatId && msgId) await show(chatId, msgId, homeScreen(userId));
        return;
    }

    await ack(cq);                                   // always answer first, then edit
    if (!chatId || !msgId) return;
    if (!(await gate(chatId, userId, msgId))) return;

    const owner = isAdmin(userId);
    const name  = [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(' ');
    const [k, a, b] = d.split(':');
    const guarded = () => !canPairNow(userId);
    const lock = () => show(chatId, msgId, lockedScreen(userId));

    if (d === 'm:home')    { clearAwaiting(userId); return show(chatId, msgId, homeScreen(userId)); }
    if (d === 'm:pair')    { if (guarded()) return lock(); return askNumber(chatId, userId, msgId); }
    if (d === 'm:devices') { if (guarded()) return lock(); return show(chatId, msgId, devicesScreen(userId, 0)); }
    if (d === 'm:help')    return show(chatId, msgId, helpScreen(1));
    if (d === 'm:runtime') return show(chatId, msgId, runtimeScreen(userId));
    if (k === 'h')         return show(chatId, msgId, helpScreen(parseInt(a, 10) || 1));

    if (k === 'd') {                                  // device pages: d:<page>[a]
        if (guarded()) return lock();
        const all = /a$/.test(a) && owner;
        return show(chatId, msgId, devicesScreen(userId, parseInt(a, 10) || 0, { all }));
    }

    if (d === 'p:cancel') {
        clearAwaiting(userId);
        await cancelPending(userId);
        return show(chatId, msgId, homeScreen(userId));
    }

    if (d === 'p:main') {                             // New code for the main bot
        if (guarded()) return lock();
        if (!owner && !isAdmin(userId)) return ack(cq, 'Not allowed.', true);
        return sendMainCode(chatId, userId, true);
    }

    if (k === 'p' && a === 'new') {                   // New code / Try again
        if (guarded()) return lock();
        const db = loadDb();
        if (!(canManage(userId, b, db) || String(_pairs.get(b)?.userId) === String(userId))) return ack(cq, 'Not your number.', true);
        const err = pairRule(b, userId, db);
        if (err) return show(chatId, msgId, screen('CANNOT PAIR', [`⛔ ${esc(err)}`], [BACK]));
        if (_inflight.has(b)) return;                 // double tap
        await dropSession(b);
        return pairNumber({ number: b, chatId, msgId, userId, userName: name });
    }

    if (k === 's') {                                  // s:del / s:delok / s:re / s:reok
        if (guarded()) return lock();
        const db = loadDb();
        if (!db[b] || !canManage(userId, b, db)) {
            return show(chatId, msgId, devicesScreen(userId, 0, { note: `⛔ Not your number.` }));
        }
        if (a === 'del' || a === 're') return show(chatId, msgId, confirmScreen(a, b));
        if (a === 'delok') {
            await removeDevice(b);
            return show(chatId, msgId, devicesScreen(userId, 0, { note: `🗑 <b>+${b}</b> was disconnected.` }));
        }
        if (a === 'reok') {
            if (_inflight.has(b)) return;
            await dropSession(b);
            return pairNumber({ number: b, chatId, msgId, userId: db[b].userId, userName: db[b].name });
        }
    }

    if (k === 'o') {                                  // owner only
        if (!owner) return;
        if (d === 'o:panel') { clearAwaiting(userId); return show(chatId, msgId, ownerScreen(userId)); }
        if (d === 'o:adm')   { clearAwaiting(userId); return show(chatId, msgId, adminsScreen(userId)); }
        if (d === 'o:pub')   { setSetting('public', !pubOn()); return show(chatId, msgId, ownerScreen(userId)); }
        if (d === 'o:gate') {
            if (!isOwner(userId)) return ack(cq, 'Owner only.', true);
            setSetting('forceJoin', !gateOn()); _fjCache.clear();
            return show(chatId, msgId, ownerScreen(userId));
        }
        if (d === 'o:addadm' || a === 'rm' || a === 'rmok') {
            if (!isOwner(userId)) return ack(cq, 'Owner only.', true);
            if (d === 'o:addadm') return askAdmin(chatId, userId, msgId);
            if (a === 'rm') return show(chatId, msgId, screen('REMOVE ADMIN?', [`<code>${esc(b)}</code> will lose access to the Admin panel.`, ``, `Are you sure?`],
                [[btn('✅ Confirm', `o:rmok:${b}`, 'danger'), btn('✖️ Cancel', 'o:adm', 'primary')]]));
            removeAdminId(b);
            return show(chatId, msgId, adminsScreen(userId, `🔴 <code>${esc(b)}</code> was removed.`));
        }
        if (d === 'o:bc')    return askBroadcast(chatId, userId, msgId);
        if (d === 'o:bcok') {
            const w = clearAwaiting(userId);
            if (!w?.text) return show(chatId, msgId, ownerScreen(userId));
            await show(chatId, msgId, screen('BROADCAST', [`⏳ Sending…`]));
            const r = await sendBroadcast(w.text);
            return show(chatId, msgId, screen('BROADCAST', [`🟢 Sent: <b>${r.ok}</b>`, `🔴 Failed: <b>${r.fail}</b>`], [[btn('👑 Admin panel', 'o:panel', 'primary')]]));
        }
    }
}

// ── messages ──────────────────────────────────────────────────────────────────
/** Plain text while we are waiting for a number or a broadcast. */
async function onText(msg) {
    const chatId = msg.chat.id, userId = msg.from?.id;
    const w = _awaiting.get(userId);
    if (!w || w.chatId !== chatId) {
        // The "waiting for a number" state is gone (bot restarted, or another copy handled the button):
        // a plain number still starts a pairing instead of being ignored.
        const num = parseTypedNumber((msg.text || '').trim());
        if (!num || !canPairNow(userId)) return;
        if (!(await gate(chatId, userId))) return;
        const nm = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');
        return beginPair({ number: num, chatId, msgId: null, userId, userName: nm });
    }
    if (!(await gate(chatId, userId, w.msgId))) return;
    const text = (msg.text || '').trim();
    tg('deleteMessage', { chat_id: chatId, message_id: msg.message_id }, 8000).catch(() => {});   // keep the chat tidy

    if (w.kind === 'adm') {
        if (!isOwner(userId)) return;
        const id = text.replace(/\D/g, '');
        if (id.length < 5 || id.length > 15) return askAdmin(chatId, userId, w.msgId, `❌ That does not look like a Telegram id.`);
        clearAwaiting(userId);
        addAdminId(id);
        return show(chatId, w.msgId, adminsScreen(userId, `🟢 <code>${esc(id)}</code> is now an admin.`));
    }

    if (w.kind === 'bc') {
        if (!isAdmin(userId)) return;
        w.text = text;
        const id = await show(chatId, w.msgId, screen('BROADCAST', [`<b>Preview</b>`, ``, esc(text), ``, `Send to everyone?`],
            [[btn('🚀 Send', 'o:bcok', 'success'), btn('✖️ Cancel', 'p:cancel', 'danger')]]));
        w.msgId = id || w.msgId;
        return;
    }

    const number = parseTypedNumber(text);
    if (!number) return askNumber(chatId, userId, w.msgId, `❌ That does not look like a number.`);
    clearAwaiting(userId);
    const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');
    return beginPair({ number, chatId, msgId: w.msgId, userId, userName: name });
}

async function onMessage(msg) {
    const text = (msg.text || '').trim();
    if (!text) return;
    if (!text.startsWith('/')) return onText(msg);

    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    const owner  = isAdmin(userId);
    const [rawCmd, ...args] = text.split(/\s+/);
    const cmd  = rawCmd.slice(1).split('@')[0].toLowerCase();
    const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');

    if (cmd === 'id') return say(chatId, screen('YOUR ID', [`<code>${esc(userId)}</code>`]).text);

    if (cmd === 'start' || cmd === 'help') {
        clearAwaiting(userId);
        if (!(await gate(chatId, userId))) return;
        if (cmd === 'help') return show(chatId, null, helpScreen(1));
        await sendBanner(chatId);                                  // once, with the welcome
        return show(chatId, null, homeScreen(userId));
    }

    if (!canPairNow(userId)) return show(chatId, null, lockedScreen(userId));
    if (!(await gate(chatId, userId))) return;

    const db = loadDb();

    if (cmd === 'pair') {
        clearAwaiting(userId);
        if (!args.length) return askNumber(chatId, userId, null);
        const number = cleanNumber(args.join(''));
        if (!number) return askNumber(chatId, userId, null, `❌ That does not look like a number.`);
        return beginPair({ number, chatId, msgId: null, userId, userName: name });
    }

    if (cmd === 'unpair') {
        const number = cleanNumber(args.join(''));
        if (!number || !db[number]) return show(chatId, null, screen('UNPAIR', [`No linked number like that.`], [[btn('📱 My devices', 'm:devices', 'primary')]]));
        if (!canManage(userId, number, db)) return show(chatId, null, screen('UNPAIR', [`⛔ Not your number.`], [BACK]));
        await removeDevice(number);
        return show(chatId, null, screen('DISCONNECTED', [`🗑 <b>+${number}</b> was disconnected and its session deleted.`], [BACK]));
    }

    if (cmd === 'list') return show(chatId, null, devicesScreen(userId, 0));

    if (isOwner(userId) && ['addadmin', 'deladmin', 'admins'].includes(cmd)) {
        const id = String(args[0] || '').replace(/\D/g, '');
        const list = fileAdmins();
        if (cmd === 'admins') {
            const lines = allAdmins().map(a => `${isOwner(a) ? '👑' : '🛡️'} <code>${esc(a)}</code>${isOwner(a) ? '  <i>owner</i>' : ''}`);
            return show(chatId, null, screen('ADMINS', lines, [BACK]));
        }
        if (!id) return show(chatId, null, screen('ADMINS', [`Usage: <code>/${cmd} 123456789</code>`, `Get an id from @userinfobot or /id.`], [BACK]));
        if (cmd === 'addadmin') {
            saveAdmins([...list, id]);
            tg('setMyCommands', { commands: adminCommands(), scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
            return show(chatId, null, screen('ADMINS', [`🟢 <code>${esc(id)}</code> is now an admin.`], [BACK]));
        }
        if (isOwner(id) || ENV_ADMINS.includes(id)) return show(chatId, null, screen('ADMINS', [`⛔ That one is set in config.env. Remove it there.`], [BACK]));
        saveAdmins(list.filter(a => a !== id));
        tg('deleteMyCommands', { scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
        return show(chatId, null, screen('ADMINS', [`🔴 <code>${esc(id)}</code> is no longer an admin.`], [BACK]));
    }

    if (owner && cmd === 'panel')     return show(chatId, null, ownerScreen(userId));
    if (owner && cmd === 'broadcast') return askBroadcast(chatId, userId, null);
}

// ── polling loop ──────────────────────────────────────────────────────────────
async function poll() {
    while (!_stop) {
        try {
            const updates = await tg('getUpdates', { offset: _offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35000);
            for (const u of updates) {
                _offset = u.update_id + 1;
                if (u.message) onMessage(u.message).catch(e => log(`handler error: ${e.message}`));
                if (u.callback_query) onCallback(u.callback_query).catch(e => log(`callback error: ${e.message}`));
            }
        } catch (e) {
            if (/Unauthorized|401/.test(e.message)) { log('Invalid TELEGRAM_BOT_TOKEN — stopping.'); return; }
            if (/Conflict|409/.test(e.message)) log('Another copy of this bot is running with the same TELEGRAM_BOT_TOKEN — stop the other one, or replies will go missing.');
            await sleep(5000);
        }
    }
}

// ── bot profile (what people see before pressing Start) ──────────────────────
const DESCRIPTION = [
    `🌌 NOVA MD`,
    ``,
    `Run a WhatsApp bot from your own number.`,
    ``,
    `🟢 Pair in under a minute`,
    `🔵 Menus, tools, downloaders and more`,
    `🔴 Manage every device with buttons`,
    ``,
    `Tap START to begin.`,
].map(l => scText(l)).join('\n');
const SHORT_DESCRIPTION = scText('Pair your WhatsApp number and run Nova MD, all with buttons.');

const baseCommands = () => [
    { command: 'start', description: scText('Open the Nova menu') },
    { command: 'pair',  description: scText('Pair a WhatsApp number') },
    { command: 'list',  description: scText('My devices') },
    { command: 'help',  description: scText('How it works') },
];
const adminCommands = () => [
    ...baseCommands(),
    { command: 'panel',     description: scText('Admin panel') },
    { command: 'broadcast', description: scText('Message all users') },
    { command: 'unpair',    description: scText('Disconnect a number') },
    { command: 'id',        description: scText('Show my Telegram id') },
];

async function setupProfile() {
    await tg('setMyCommands', { commands: baseCommands() }).catch(() => {});
    for (const id of allAdmins()) {
        await tg('setMyCommands', { commands: adminCommands(), scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});
    }
    await tg('setMyDescription', { description: DESCRIPTION }).catch(() => {});
    await tg('setMyShortDescription', { short_description: SHORT_DESCRIPTION }).catch(() => {});
}

function start() {
    if (_started) return;
    if (!isEnabled()) { log('disabled (set TELEGRAM_BOT_TOKEN in config.env to enable pairing via Telegram)'); return; }
    if (typeof fetch !== 'function') { log('needs Node 18+ (global fetch) — disabled'); return; }
    _started = true;
    if (!OWNERS.length) log('TELEGRAM_OWNER_ID is empty — anyone can read /id, but only TELEGRAM_PUBLIC=true users can /pair');
    setupProfile();
    log(gateOn() ? `force-join ON (${FORCE_JOIN.length} chats) — bot must be admin in each` : 'force-join OFF');
    log('pairing bot started');
    poll();
}

module.exports = {
    start, isEnabled, pairMain, pairMainDone, restorePaired, notifyOwners, cleanNumber,
    _internals: { ownerScreen, adminsScreen, scHtml, onMessage, onCallback, checkForceJoin, joinCard, homeScreen, loadDb, saveDb, setupProfile },
};
