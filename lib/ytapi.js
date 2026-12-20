'use strict';

/**
 * lib/ytapi.js — YouTube download links with automatic fallbacks.
 *
 * David's API stays the FIRST choice. If it is down, slow or returns junk, the bot moves on to the
 * APIs from the Veyra bot, one by one, until a link really works. A source that fails because of a
 * network problem is skipped for 10 minutes so the bot stops wasting time on it.
 *
 *   const { audioLink, videoLink, audioByName } = require('../lib/ytapi');
 *   const a = await audioLink('https://youtu.be/xxxx', 'song title');  // { url, source }
 *   const v = await videoLink('https://youtu.be/xxxx');                // { url, source }
 *   const n = await audioByName('burna boy last last');                // { url, title, artist, thumbnail, source }
 *
 * Each function throws an Error that lists why every source failed, when none worked.
 * Env (all optional): YTAPI_DAVID_URL, YTAPI_PREXZY_URL, YTAPI_OMEGA_URL, YTAPI_CURIOUS_URL, YTAPI_SIPUTZX_URL
 */

const env = process.env;
let EXTRA = { YT_AUDIO_EXTRA: [], YT_VIDEO_EXTRA: [] };
try { EXTRA = require('./apis'); } catch {}
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';
const enc = encodeURIComponent;

const HOST = {
    david:   env.YTAPI_DAVID_URL   || 'https://apis.davidcyriltech.my.id',
    prexzy:  env.YTAPI_PREXZY_URL  || 'https://prexzyapis.com',
    omega:   env.YTAPI_OMEGA_URL   || 'https://api.omegatech.app',
    curious: env.YTAPI_CURIOUS_URL || 'https://curiousapis.name.ng',
    siputzx: env.YTAPI_SIPUTZX_URL || 'https://api.siputzx.my.id',
};

const MAX_VIDEO_BYTES = 49 * 1024 * 1024;     // WhatsApp-friendly size for a normal video message
const COOL_MS = 10 * 60 * 1000;
const NETWORK_ERR = /HTTP 5|HTTP 429|timeout|aborted|fetch failed|ECONN|ENOTFOUND/i;

const isUrl = (s) => typeof s === 'string' && /^https?:\/\//i.test(s);

async function getJson(url, ms = 20000) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json, */*' }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new Error('not JSON'); }
}

// Known field names first, then a bounded search for any link in the answer.
const KEYS = ['download_url', 'downloadUrl', 'download', 'dl', 'audioUrl', 'videoUrl', 'fileUrl', 'mp3', 'mp4', 'url', 'link'];
function deepFind(d, depth = 0) {
    if (d == null || depth > 5) return undefined;
    if (isUrl(d)) return /\.(mp4|mp3|m4a|webm)(\?|$)|download|cdn|media|audio|video/i.test(d) ? d : undefined;
    if (Array.isArray(d)) { for (const x of d) { const r = deepFind(x, depth + 1); if (r) return r; } return undefined; }
    if (typeof d === 'object') { for (const v of Object.values(d)) { const r = deepFind(v, depth + 1); if (r) return r; } }
    return undefined;
}
function pickUrl(d) {
    if (isUrl(d)) return d;
    if (!d || typeof d !== 'object') return undefined;
    for (const r of [d, d.result, d.data].filter((x) => x && typeof x === 'object')) {
        for (const k of KEYS) if (isUrl(r[k])) return r[k];
    }
    return deepFind(d);
}

// ── is this link really a media file? (an API can answer 200 with an error page) ──────────────
function looksLikeAudio(b) {
    if (!b || b.length < 8) return false;
    const s = (a, z) => b.toString('latin1', a, z);
    return s(4, 8) === 'ftyp' || s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || s(0, 4) === 'OggS'
        || s(0, 4) === 'RIFF' || s(0, 4) === 'fLaC' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3);
}
function looksLikeVideo(b) {
    if (!b || b.length < 8) return false;
    const s = (a, z) => b.toString('latin1', a, z);
    return s(4, 8) === 'ftyp' || s(0, 4) === 'RIFF' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3);
}

/** Read only the first bytes of the link and check they are real media of the wanted kind. */
async function probe(url, kind) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Range: 'bytes=0-4095', Accept: '*/*', 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok && res.status !== 206) throw new Error(`link HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    if (/text\/html|application\/json/i.test(type)) throw new Error('link is a web page, not media');
    const size = Number(res.headers.get('content-range')?.split('/')[1] || res.headers.get('content-length') || 0);
    if (kind === 'video' && size > MAX_VIDEO_BYTES) throw new Error('video too big');
    const chunks = []; let got = 0;
    for await (const c of res.body) {
        chunks.push(c); got += c.length;
        if (got >= 4096) break;
    }
    try { await res.body.cancel(); } catch { /* already closed */ }
    const head = Buffer.concat(chunks);
    const ok = kind === 'video' ? looksLikeVideo(head) : looksLikeAudio(head);
    if (!ok) throw new Error(`link is not real ${kind}`);
}

// ── sources ────────────────────────────────────────────────────────────────────────────────────
const cooling = new Map();

const davidPick = (d) => pickUrl(d && (d.result || d));

// prexzy ytmp4 lists many formats; take the best small h264 one that already has sound.
function prexzyVideoPick(d) {
    const all = [...((d && d.qualities) || [])];
    if (d && d.format && d.format.download_url) all.push(d.format);
    const ok = all.filter((f) => f && f.download_url && f.ext === 'mp4' && /^avc1/.test(f.vcodec || '')
        && f.acodec && f.acodec !== 'none' && f.filesize && f.filesize <= MAX_VIDEO_BYTES);
    ok.sort((a, b) => (b.height || 0) - (a.height || 0));
    return ok[0] ? ok[0].download_url : undefined;
}

// Pick prexzy's best video-only stream (no audio track) as a mux source.
function prexzyBestVideoOnly(d) {
    const all = [...((d && d.qualities) || [])];
    if (d && d.format && d.format.download_url) all.push(d.format);
    const ok = all.filter((f) => f && f.download_url && f.ext === 'mp4' && /^avc1/.test(f.vcodec || '')
        && f.filesize && f.filesize <= MAX_VIDEO_BYTES);
    ok.sort((a, b) => (b.height || 0) - (a.height || 0));
    return ok[0] ? ok[0].download_url : undefined;
}

// prexzy's ytmp4 can come back video-only (common on Shorts). Rather than give up, reuse
// prexzy's own ytmp3 endpoint — which reliably returns a real audio link — and mux the two
// locally with ffmpeg. Returns a Buffer (handled specially by run(), see below).
async function prexzyMux(ytUrl) {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { execFile } = require('child_process');
    let ffmpegPath = 'ffmpeg';
    try { ffmpegPath = require('ffmpeg-static') || 'ffmpeg'; } catch {}

    const videoUrl = await getJson(`${HOST.prexzy}/download/ytmp4?url=${enc(ytUrl)}`).then(prexzyBestVideoOnly);
    if (!videoUrl) throw new Error('no video-only stream to mux');
    const audioUrl = await getJson(`${HOST.prexzy}/download/ytmp3?url=${enc(ytUrl)}`).then(pickUrl);
    if (!audioUrl) throw new Error('no audio stream to mux');

    const dl = async (u) => {
        const res = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
    };
    const [videoBuf, audioBuf] = await Promise.all([dl(videoUrl), dl(audioUrl)]);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytmux-'));
    const vPath = path.join(tmp, 'v.mp4');
    const aPath = path.join(tmp, 'a.audio');
    const outPath = path.join(tmp, 'out.mp4');
    fs.writeFileSync(vPath, videoBuf);
    fs.writeFileSync(aPath, audioBuf);

    try {
        await new Promise((resolve, reject) => {
            execFile(ffmpegPath, [
                '-y', '-i', vPath, '-i', aPath,
                '-c:v', 'copy', '-c:a', 'aac', '-shortest',
                outPath
            ], { timeout: 60000 }, (err, _o, stderr) => err ? reject(new Error(stderr || err.message)) : resolve());
        });
        const outBuf = fs.readFileSync(outPath);
        if (outBuf.length > MAX_VIDEO_BYTES) throw new Error('muxed file too large');
        return outBuf;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// omegatech lists several formats; the 360p one (itag 18) is the one with sound.
function omegaVideoPick(d) {
    const m = (d && d.data && d.data.allMedias) || [];
    const hit = m.find((x) => /[?&]itag=18(&|$)/.test((x && x.url) || '')) || m.find((x) => x && x.url && /360p/i.test(x.quality || ''));
    return hit ? hit.url : undefined;
}

const AUDIO = [
    ['david',        (u)    => getJson(`${HOST.david}/download/ytmp3?url=${enc(u)}`, 30000).then(davidPick)],
    ['prexzy',       (u)    => getJson(`${HOST.prexzy}/download/ytmp3?url=${enc(u)}`).then(pickUrl)],
    ['omega-play',   (u, h) => getJson(`${HOST.omega}/api/download/play?query=${enc(h || u)}`).then(pickUrl)],
    ['curious-aio',  (u)    => getJson(`${HOST.curious}/yt_download_aiov2/download/aiov2?url=${enc(u)}`).then((d) => {
        const r = d && Array.isArray(d.result) ? d.result[0] : null;
        return r && isUrl(r.audio_download) ? r.audio_download : undefined;
    })],
    ['siputzx',      (u)    => getJson(`${HOST.siputzx}/api/d/ytmp3?url=${enc(u)}`).then(pickUrl)],
    ...EXTRA.YT_AUDIO_EXTRA,   // more sources from Veyra/Vynx (lib/apis.js)
];

const VIDEO = [
    ['david',        (u) => getJson(`${HOST.david}/download/ytmp4?url=${enc(u)}`, 30000).then(davidPick)],
    ['prexzy',       (u) => getJson(`${HOST.prexzy}/download/ytmp4?url=${enc(u)}`).then(prexzyVideoPick)],
    ['curious-aio',  (u) => getJson(`${HOST.curious}/yt_download_aiov2/download/aiov2?url=${enc(u)}`).then((d) => {
        const r = d && Array.isArray(d.result) ? d.result[0] : null;
        return r && isUrl(r.video_download) ? r.video_download : undefined;
    })],
    ['omega-360p',   (u) => getJson(`${HOST.omega}/api/download/yt-dl?url=${enc(u)}`).then(omegaVideoPick)],
    // Last resort before the extra Veyra/Vynx sources: mux prexzy's own video-only + audio-only
    // streams together, so a muted "no acodec" prexzy result still isn't a total loss.
    ['prexzy-mux',   (u) => prexzyMux(u)],
    ...EXTRA.YT_VIDEO_EXTRA,   // more sources from Veyra/Vynx (lib/apis.js)
];

// Song NAME in, audio out. Used when YouTube search itself is not available.
const BY_NAME = [
    ['curious', async (q) => {
        const d = await getJson(`${HOST.curious}/yt_music_audio/yt_music_audio?q=${enc(q)}`, 25000);
        const x = d && d.data;
        if (!d || d.status !== 'success' || !x || !isUrl(x.audioUrl)) throw new Error('no audioUrl');
        return { url: x.audioUrl, title: x.title, artist: x.artist, thumbnail: [x.thumbnail, x.cover, x.image, x.thumb].find(isUrl) };
    }],
    ['omega-play', async (q) => {
        const d = await getJson(`${HOST.omega}/api/download/play?query=${enc(q)}`, 25000);
        const url = pickUrl(d);
        if (!url) throw new Error('no download link');
        const x = (d && (d.data || d.result)) || {};
        return { url, title: x.title || d.title, artist: x.artist || x.author, thumbnail: [x.thumbnail, x.cover, x.image].find(isUrl) };
    }],
];

/** Try each source in order; the first one whose link really works wins. */
async function run(label, steps, kind, ...args) {
    const log = [];
    const now = Date.now();
    let list = steps.filter(([name]) => (cooling.get(`${label}:${name}`) || 0) <= now);
    if (!list.length) list = steps;                      // everything paused: try anyway
    for (const [name, fn] of list) {
        try {
            const found = await fn(...args);
            if (Buffer.isBuffer(found)) {
                if (!found.length) { log.push(`${name}: empty buffer`); continue; }
                if (log.length) console.log(`[ytapi] ${label}: ${name} worked after ${log.join(' | ')}`);
                return { buffer: found, source: name };
            }
            const meta = found && typeof found === 'object' && !Array.isArray(found) && found.url ? found : { url: found };
            if (!isUrl(meta.url)) { log.push(`${name}: no link`); continue; }
            if (kind) await probe(meta.url, kind);
            if (log.length) console.log(`[ytapi] ${label}: ${name} worked after ${log.join(' | ')}`);
            return { ...meta, source: name };
        } catch (e) {
            const msg = (e && e.message) || String(e);
            log.push(`${name}: ${msg}`);
            if (NETWORK_ERR.test(msg)) cooling.set(`${label}:${name}`, Date.now() + COOL_MS);
        }
    }
    console.warn(`[ytapi] ${label} failed -> ${log.join(' | ')}`);
    throw new Error(`all sources failed (${log.length ? log.join('; ').slice(0, 160) : 'none available'})`);
}

// skip = source names to leave out (used when a link passed the check but the real download was refused, e.g. HTTP 403)
const audioLink   = (ytUrl, hint = '', skip = []) => run('audio', AUDIO.filter(([n]) => !skip.includes(n)), 'audio', ytUrl, String(hint || '').trim());
const videoLink   = (ytUrl)            => run('video', VIDEO, 'video', ytUrl);
const audioByName = (query)            => run('by-name', BY_NAME, 'audio', String(query || '').trim());

module.exports = { audioLink, videoLink, audioByName, _internals: { pickUrl, prexzyVideoPick, omegaVideoPick, probe, cooling } };
