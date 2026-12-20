'use strict';

/**
 * lib/omega.js — Omegatech "download all" API helper.
 * Used as an extra fallback for TikTok, Instagram, Facebook, X, Pinterest, Threads, CapCut, SoundCloud.
 * YouTube links are always rejected here.
 *
 * Env (optional):
 *   OMEGA_API_URL   default https://api.omegatech.app/api/download/all  (called as ?url=<link>)
 *   OMEGA_API_KEY   sent as ?apikey= when set
 */

const BASE = process.env.OMEGA_API_URL || 'https://api.omegatech.app/api/download/all';
const YT = /(^|\/\/|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)(\/|$|\?)/i;

async function omega(link) {
    if (!link || YT.test(link)) throw new Error('omega: unsupported link');
    const key = process.env.OMEGA_API_KEY ? `&apikey=${encodeURIComponent(process.env.OMEGA_API_KEY)}` : '';
    const res = await fetch(`${BASE}?url=${encodeURIComponent(link)}${key}`, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    if (j.success === false) throw new Error('omega: api said no');
    const d = j.data || j.result || j;
    const urlOf = (x) => (typeof x === 'string' ? x : x && x.url);
    const videoUrl = urlOf((d.video || [])[0]);
    const audioUrl = urlOf((d.audio || [])[0]);
    const images = (d.image || []).map(urlOf).filter(Boolean);
    if (!videoUrl && !audioUrl && !images.length) throw new Error('omega: nothing found');
    return { videoUrl, audioUrl, images, title: d.title, author: d.author, thumbnail: d.thumbnail };
}

// same result as above, but as [{ url, type }] (for multi-media commands)
async function omegaItems(link) {
    const r = await omega(link);
    const out = [];
    if (r.videoUrl) out.push({ url: r.videoUrl, type: 'video' });
    r.images.forEach((url) => out.push({ url, type: 'image' }));
    if (!out.length && r.audioUrl) out.push({ url: r.audioUrl, type: 'audio' });
    return out;
}

module.exports = { omega, omegaItems };
