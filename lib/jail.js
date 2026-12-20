'use strict';
/**
 * Novy MD — jail system (ported from Vynx MD, adapted for Novy's handler).
 *
 * A jailed member can still sit in the group, but every message they send is deleted
 * (bot must be group admin) until the timer runs out or an admin uses .unjail.
 *
 * Storage: data/jail/<groupId>.json  ->  { "<userKey>": { expiresAt, by, jid, forever? } }
 *
 * WhatsApp reports the same person as a phone JID (123@s.whatsapp.net) or a LID (456@lid)
 * depending on the event. Every write/read goes through ALL known variants of the id
 * (Novy's global.lidPhoneCache + the group's participant list), so a jail set on the
 * @mention always matches the id on the member's next message.
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'jail');
try { fs.mkdirSync(DIR, { recursive: true }); } catch { /* read-only fs: stays in memory */ }

const FOREVER_AT = 8.64e15;                    // "until .unjail"
const MAX_JAIL_MS = 30 * 24 * 60 * 60 * 1000; // typo guard: 30 days max

const cache = new Map(); // groupKey -> data

const rawKey = (jid) => String(jid || '').split('@')[0].split(':')[0];
const digits = (s) => String(s || '').replace(/\D/g, '');

// ── id variants (phone <-> LID) ───────────────────────────────────────────
function variantKeys(jid) {
    const base = rawKey(jid);
    if (!base) return [];
    const keys = new Set([base]);
    const c = global.lidPhoneCache;
    if (c && c.size) {
        const direct = c.get(base) || c.get(base + '@lid');
        if (direct) keys.add(rawKey(direct));
        // reverse: phone -> LID(s)
        if (/^\d{7,15}$/.test(base)) {
            for (const [k, v] of c) if (rawKey(v) === base) keys.add(rawKey(k));
        }
    }
    return [...keys];
}

// ── persistence ───────────────────────────────────────────────────────────
const fileFor = (g) => path.join(DIR, `${rawKey(g)}.json`);

function load(groupId) {
    const g = rawKey(groupId);
    if (cache.has(g)) return cache.get(g);
    let data = {};
    try {
        const f = fileFor(g);
        if (fs.existsSync(f)) data = JSON.parse(fs.readFileSync(f, 'utf8')) || {};
    } catch (e) { console.error(`[jail] load error for ${g}: ${e.message}`); }
    const ceiling = Date.now() + MAX_JAIL_MS;
    for (const k of Object.keys(data)) {
        const e = data[k];
        if (!e || typeof e.expiresAt !== 'number' || !isFinite(e.expiresAt)) delete data[k];
        else if (!e.forever && e.expiresAt > ceiling) e.expiresAt = ceiling;
    }
    cache.set(g, data);
    return data;
}

function persist(groupId, data) {
    const g = rawKey(groupId);
    cache.set(g, data);
    try { fs.writeFileSync(fileFor(g), JSON.stringify(data, null, 2), 'utf8'); }
    catch (e) { console.error(`[jail] save error for ${g}: ${e.message}`); }
}

// ── durations ─────────────────────────────────────────────────────────────
function parseDuration(str) {
    if (!str || typeof str !== 'string') return null;
    const m = str.trim().match(/^(\d{1,9})\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)$/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    if (!n) return null;
    const mult = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2].toLowerCase()[0]];
    return Math.min(n * mult, MAX_JAIL_MS);
}

function findDuration(args) {
    for (let i = 0; i < args.length; i++) {
        const one = parseDuration(args[i]);
        if (one) return one;
        if (args[i + 1]) {
            const two = parseDuration(`${args[i]} ${args[i + 1]}`);
            if (two) return two;
        }
    }
    return null;
}

function formatRemaining(ms) {
    if (!ms || ms <= 0) return '0 seconds';
    const units = [['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3]];
    const parts = [];
    let left = ms;
    for (const [label, u] of units) {
        const v = Math.floor(left / u);
        if (v > 0) { parts.push(`${v} ${label}${v === 1 ? '' : 's'}`); left -= v * u; }
        if (parts.length === 2) break;
    }
    return parts.length ? parts.join(' ') : '0 seconds';
}

// ── core operations ───────────────────────────────────────────────────────
function jailUser(groupId, target, ms, by, aliases = [], forever = false) {
    const data = load(groupId);
    const entry = (forever || !ms)
        ? { expiresAt: FOREVER_AT, forever: true, by: by || null, jid: target }
        : { expiresAt: Date.now() + Math.min(ms, MAX_JAIL_MS), by: by || null, jid: target };
    const keys = new Set(variantKeys(target));
    for (const a of aliases) for (const k of variantKeys(a)) keys.add(k);
    for (const k of keys) data[k] = entry;
    persist(groupId, data);
    return entry;
}

function unjailUser(groupId, target, aliases = []) {
    const data = load(groupId);
    const keys = new Set(variantKeys(target));
    for (const a of aliases) for (const k of variantKeys(a)) keys.add(k);
    const was = [...keys].some((k) => k in data);
    for (const k of keys) delete data[k];
    if (was) persist(groupId, data);
    return was;
}

/** True if `sender` (and optionally their alternate id) is jailed in the group. Self-cleans expired entries. */
function isJailed(groupId, sender, alt) {
    const data = load(groupId);
    let any = false;
    for (const _ in data) { any = true; break; }
    if (!any) return false;                       // fast path: nobody jailed here
    const keys = new Set([...variantKeys(sender), ...(alt ? variantKeys(alt) : [])]);
    const hit = [...keys].find((k) => k in data);
    if (!hit) return false;
    if (Date.now() >= data[hit].expiresAt) {
        for (const k of keys) delete data[k];
        persist(groupId, data);
        return false;
    }
    return true;
}

function getRemaining(groupId, target) {
    const data = load(groupId);
    const hit = variantKeys(target).find((k) => k in data);
    if (!hit) return 0;
    const left = data[hit].expiresAt - Date.now();
    return left > 0 ? left : 0;
}

function listJailed(groupId) {
    const data = load(groupId);
    const seen = new Set();
    const out = [];
    for (const [key, e] of Object.entries(data)) {
        if (!e || Date.now() >= e.expiresAt) continue;
        const id = String(e.jid || key);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ jid: e.jid || `${key}@s.whatsapp.net`, until: e.expiresAt, forever: !!e.forever });
    }
    return out;
}

/** Every id (LID + phone) a member goes by, from the group's participant list. */
async function resolveAliases(sock, groupId, jid) {
    const out = [];
    try {
        const meta = await sock.groupMetadata(groupId);
        const want = new Set(variantKeys(jid));
        for (const p of meta?.participants || []) {
            const ids = [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean);
            if (ids.some((i) => want.has(rawKey(i)))) out.push(...ids);
        }
    } catch { /* fall back to the single id */ }
    return out;
}

/** Fire-and-forget delete of a jailed member's message (needs the bot to be admin). */
const _warnAt = new Map();
function deleteJailedMessage(sock, groupId, message, sender) {
    try {
        const key = {
            remoteJid: groupId,
            id: message.key.id,
            participant: message.key.participant || sender,
            fromMe: false,
        };
        sock.sendMessage(groupId, { delete: key }).catch((e) => {
            const now = Date.now();
            if (now - (_warnAt.get(groupId) || 0) > 60000) {
                _warnAt.set(groupId, now);
                console.error(`[jail] could not delete a jailed member's message in ${groupId} (is the bot admin?): ${e?.message || e}`);
            }
        });
    } catch (e) { console.error('[jail] delete error:', e.message); }
}

// ── who can never be jailed: the bot owner, sudo users, the bot itself ────
function sameTail(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const t = Math.min(a.length, b.length, 9);
    return t >= 6 && a.slice(-t) === b.slice(-t);
}

function isExempt(jid, alt) {
    try {
        const ownerNum = digits(process.env.OWNER_NUMBER || require('../config').OWNER_NUMBER);
        const botNum = digits(global.botNum);
        const botLid = rawKey(global.botLid);
        const ids = [...variantKeys(jid), ...(alt ? variantKeys(alt) : [])];
        for (const id of ids) {
            if (botLid && id === botLid) return true;
            if (ownerNum && sameTail(id, ownerNum)) return true;
            if (botNum && sameTail(id, botNum)) return true;
        }
        if (global.sudoUsers?.size) {
            for (const s of global.sudoUsers) if (ids.some((id) => sameTail(id, digits(s)))) return true;
        }
    } catch { /* fail open (not exempt) */ }
    return false;
}

function sweepExpired() {
    let files = [];
    try { files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')); } catch { return; }
    for (const f of files) {
        const g = f.replace(/\.json$/, '');
        const data = load(g);
        let changed = false;
        for (const k of Object.keys(data)) if (Date.now() >= data[k].expiresAt) { delete data[k]; changed = true; }
        if (changed) persist(g, data);
    }
}
setInterval(sweepExpired, 5 * 60 * 1000).unref?.();

module.exports = {
    parseDuration, findDuration, formatRemaining, MAX_JAIL_MS,
    jailUser, unjailUser, isJailed, getRemaining, listJailed,
    resolveAliases, deleteJailedMessage, isExempt, sweepExpired,
};
