'use strict';

/**
 * lib/card.js — dark, modern picture cards (ported from Vynx MD's utils/card.js).
 *
 *   card.sendSong(sock, jid, message, { title, artist, duration, thumbnail })
 *   card.send(sock, jid, message, { kind:'ban', jid: targetJid, rows:[[label,value]], footer, mentions })
 *
 * Needs `sharp` (already in package.json). If sharp/network/anything fails, or cards are switched
 * off, the same info goes out as a clean text message instead — nothing ever blocks on this.
 *   Switch off:  CARDS=off  in config.env   or   .cards off  at runtime (owner-only, see plugins/cards.js)
 */

let sharp = null;
try { sharp = require('sharp'); } catch { sharp = null; }

const BRAND = 'NOVY MD';
const FONT = "Inter, 'Segoe UI', 'DejaVu Sans', 'Liberation Sans', Helvetica, Arial, sans-serif";

const KINDS = {
    jail:    { title: 'JAILED',   icon: '🚔', a: '#ff4d6d', b: '#ff9a5c', message: 'This member has been put in jail. Their messages will be deleted until they are released.' },
    unjail:  { title: 'RELEASED', icon: '🔓', a: '#34d399', b: '#22d3ee', message: 'You are free to chat again. Please follow the group rules.' },
    ban:     { title: 'BANNED',   icon: '🔨', a: '#ff4d6d', b: '#ff9a5c', message: 'This member can no longer use the bot in this group.' },
    unban:   { title: 'UNBANNED', icon: '✅', a: '#34d399', b: '#22d3ee', message: 'Access is back. Welcome back.' },
    kick:    { title: 'KICKED',   icon: '👢', a: '#ff8a3d', b: '#ffc247', message: 'This member has been removed from the group.' },
    warn:    { title: 'WARNING',  icon: '⚠️', a: '#ffc247', b: '#ff8a3d', message: 'Please follow the group rules.' },
    promote: { title: 'PROMOTED', icon: '⬆️', a: '#34d399', b: '#22d3ee', message: 'Congratulations! You can now help manage this group.' },
    demote:  { title: 'DEMOTED',  icon: '⬇️', a: '#8b90a3', b: '#6b7bd6', message: 'Admin rights have been removed.' },
    song:    { title: 'AUDIO',    icon: '🎧', a: '#7c5cff', b: '#22d3ee', message: 'Your song is on the way. Give me a moment.' },
};

function off() { return !sharp || String(process.env.CARDS || '').toLowerCase() === 'off' || global.cardsEnabled === false; }
function cardsEnabled() { return !off(); }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const clean = (s, max = 28) => {
    let t = String(s || '').replace(/[^\p{L}\p{N}\s.,:;!?@#&()'"+\-_/~|]/gu, '').replace(/\s+/g, ' ').trim();
    if (t.length > max) t = t.slice(0, max - 1).trimEnd() + '…';
    return t;
};
const numberOf = (jid) => String(jid || '').split('@')[0].split(':')[0];

async function fetchBuf(url, timeout = 5000) {
    if (!url) return null;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
        if (!res.ok) return null;
        return Buffer.from(await res.arrayBuffer());
    } catch { return null; }
}

async function getAvatar(sock, jid) {
    try {
        const url = await Promise.race([
            sock.profilePictureUrl(jid, 'image'),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
        ]);
        return await fetchBuf(url, 5000);
    } catch { return null; }
}

async function roundImage(buf, size, radius) {
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}"/></svg>`);
    const out = await sharp(buf).resize(size, size, { fit: 'cover' }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
}

// ── moderation-style picture card (ban/kick/jail/warn/promote/demote...) ──
async function renderCard(o) {
    const k = KINDS[o.kind] || KINDS.jail;
    const title = clean(o.title || k.title, 16).toUpperCase();
    const rows = (o.rows || []).slice(0, 3);
    const rowsEnd = 156 + 28 * Math.max(0, rows.length - 1);
    const hasBar = typeof o.progress === 'number';
    const barY = rowsEnd + 18;
    const footY = hasBar ? barY + 26 : rowsEnd + 36;
    const H = footY + 40;
    const badgeW = Math.round(26 + title.length * 8.6);
    const name = '@' + clean(o.name || numberOf(o.jid), 16);
    const initial = (clean(o.name || '', 2)[0] || '?').toUpperCase();

    let avatar = '';
    if (o.avatar) { try { avatar = await roundImage(o.avatar, 112, 56); } catch { avatar = ''; } }
    const avatarSvg = avatar
        ? `<image x="40" y="54" width="56" height="56" href="${avatar}"/>`
        : `<circle cx="68" cy="82" r="28" fill="#1d2030"/><text x="68" y="89" text-anchor="middle" font-size="20" font-weight="700" fill="#cbd5ff">${esc(initial)}</text>`;

    const rowsSvg = rows.map(([l, v], i) => {
        const y = 156 + 28 * i;
        return `<text x="44" y="${y}" font-size="12" fill="#8b90a3">${esc(clean(l, 14))}</text>` +
            `<text x="336" y="${y}" font-size="14" fill="#ffffff" text-anchor="end">${esc(clean(v, 30))}</text>`;
    }).join('');
    const barSvg = hasBar
        ? `<rect x="44" y="${barY}" width="292" height="6" rx="3" fill="#1f2230"/><rect x="44" y="${barY}" width="${Math.max(6, Math.round(292 * Math.min(1, o.progress)))}" height="6" rx="3" fill="url(#g)"/>`
        : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${380 * 2}" height="${H * 2}" viewBox="0 0 380 ${H}" font-family="${FONT}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${k.a}"/><stop offset="1" stop-color="${k.b}"/></linearGradient></defs>
<rect width="380" height="${H}" fill="#0b0c10"/>
<rect x="20" y="20" width="340" height="${H - 40}" rx="18" fill="#12141a" stroke="#2a2d38" stroke-width="0.5"/>
<rect x="44" y="20" width="292" height="4" rx="2" fill="url(#g)"/>
<circle cx="68" cy="82" r="29" fill="none" stroke="url(#g)" stroke-width="2.5"/>
${avatarSvg}
<text x="108" y="76" font-size="17" font-weight="700" fill="#ffffff">${esc(name)}</text>
<text x="108" y="96" font-size="12" fill="#8b90a3">${esc(clean(o.subtitle || 'Group member', 26))}</text>
<rect x="${340 - badgeW}" y="44" width="${badgeW}" height="24" rx="12" fill="${k.a}" fill-opacity="0.16" stroke="${k.a}" stroke-width="0.5"/>
<text x="${340 - badgeW / 2}" y="60" font-size="12" font-weight="700" fill="${k.a}" text-anchor="middle" letter-spacing="1.4">${esc(title)}</text>
<line x1="44" y1="128" x2="336" y2="128" stroke="#2a2d38" stroke-width="0.5"/>
${rowsSvg}${barSvg}
<text x="44" y="${footY}" font-size="12" fill="#8b90a3">${esc(clean(o.footer || '', 34))}</text>
<text x="336" y="${footY}" font-size="12" fill="#6b7090" text-anchor="end" letter-spacing="1.5">${BRAND}</text>
</svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
}

/** send(sock, jid, message, { kind, jid: targetJid, name, subtitle, rows, footer, caption, message, mentions }) */
async function send(sock, jid, message, o) {
    const mentions = o.mentions || (o.jid ? [o.jid] : []);
    const quoted = { quoted: message };
    const k = KINDS[o.kind] || KINDS.jail;
    if (cardsEnabled()) {
        try {
            const [avatar] = await Promise.all([getAvatar(sock, o.jid)]);
            const png = await renderCard({ ...o, avatar });
            const caption = (o.caption || `${k.icon} @${numberOf(o.jid)}`) + ((o.message || k.message) ? `\n\n${o.message || k.message}` : '');
            return await sock.sendMessage(jid, { image: png, caption, mentions }, quoted);
        } catch (e) { console.error('[card] picture failed, sending text:', e.message); }
    }
    const text = `${k.icon} *${o.title || k.title}*\n\n@${numberOf(o.jid)}\n${o.message || k.message}${o.footer ? `\n\n_${o.footer}_` : ''}`;
    return sock.sendMessage(jid, { text, mentions }, quoted);
}

// ── song card ───────────────────────────────────────────────────────────────
async function renderSong(o) {
    const k = KINDS.song;
    let cover = '';
    if (o.cover) { try { cover = await roundImage(o.cover, 208, 24); } catch { cover = ''; } }
    const coverSvg = cover
        ? `<image x="36" y="36" width="104" height="104" href="${cover}"/>`
        : `<rect x="36" y="36" width="104" height="104" rx="12" fill="#2a2450"/><path d="M82 77 L82 99 L100 88 Z" fill="#ffffff"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="760" height="400" viewBox="0 0 380 200" font-family="${FONT}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${k.a}"/><stop offset="1" stop-color="${k.b}"/></linearGradient></defs>
<rect width="380" height="200" fill="#0b0c10"/>
<rect x="20" y="20" width="340" height="160" rx="18" fill="#12141a" stroke="#2a2d38" stroke-width="0.5"/>
${coverSvg}
<rect x="156" y="38" width="62" height="20" rx="10" fill="#1d2030" stroke="${k.a}" stroke-width="0.5"/>
<text x="187" y="52" font-size="11" font-weight="700" fill="#b8a8ff" text-anchor="middle" letter-spacing="1">AUDIO</text>
<text x="156" y="84" font-size="17" font-weight="700" fill="#ffffff">${esc(clean(o.title, 21))}</text>
<text x="156" y="104" font-size="12" fill="#8b90a3">${esc(clean(o.artist || '', 30))}</text>
<rect x="156" y="122" width="184" height="5" rx="2.5" fill="#1f2230"/>
<rect x="156" y="122" width="62" height="5" rx="2.5" fill="url(#g)"/>
<text x="156" y="146" font-size="12" fill="#8b90a3">0:00</text>
<text x="340" y="146" font-size="12" fill="#8b90a3" text-anchor="end">${esc(clean(o.duration || '', 8))}</text>
<text x="36" y="164" font-size="11" fill="#6b7090" letter-spacing="1.5">${BRAND}</text>
</svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
}

/** sendSong(sock, jid, message, { title, artist, duration, thumbnail }) — "now downloading" preview card */
async function sendSong(sock, jid, message, o) {
    const caption = `🎧 Now downloading\n🎵 Title: ${o.title || 'Your song'}`
        + (o.artist ? `\n🎤 Artist: ${o.artist}` : '')
        + (o.duration ? `\n⏱️ Time: ${o.duration}` : '')
        + `\n\n${KINDS.song.message}`;

    if (cardsEnabled() && o.title) {
        try {
            const cover = await fetchBuf(o.thumbnail, 5000);
            const png = await renderSong({ ...o, cover });
            return await sock.sendMessage(jid, { image: png, caption: `🎧 Now downloading\n🎵 ${o.title || 'Your song'}` }, { quoted: message });
        } catch (e) { console.error('[card] song card failed:', e.message); }
    }
    return sock.sendMessage(jid, o.thumbnail ? { image: { url: o.thumbnail }, caption } : { text: caption }, { quoted: message });
}

module.exports = { send, sendSong, renderCard, renderSong, cardsEnabled, KINDS };
