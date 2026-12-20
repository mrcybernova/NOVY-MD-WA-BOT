'use strict';

/**
 * lib/pair-utils.js — shared pairing helpers (used by lib/subbot.js and lib/telegram-pair.js)
 *
 *  getWaVersion()        WhatsApp Web version to connect with (cached 30 min). A stale version makes
 *                        WhatsApp drop the socket straight away = "Connection Closed" while pairing.
 *  waitForHandshake()    resolves when WhatsApp is ready for a pairing request, rejects (err.closed)
 *                        if the socket closes first. (The 'qr' event is only WhatsApp's "ready" signal;
 *                        no QR is shown to anyone.)
 *  requestCode()         asks WhatsApp for the 8-character code, retries, and falls back to a
 *                        WhatsApp-generated code if the custom PAIR_CODE is refused.
 */

const https = require('https');

const PINNED_VERSION = [2, 3000, 1035194821];
let _ver = null, _verAt = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function fetchUpstreamVersion() {
    return new Promise(resolve => {
        const req = https.get('https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json', r => {
            let d = '';
            r.on('data', c => d += c);
            r.on('end', () => {
                try { const p = JSON.parse(d); resolve(Array.isArray(p.version) && p.version.length === 3 ? p.version : null); }
                catch { resolve(null); }
            });
        });
        req.on('error', () => resolve(null));
        req.setTimeout(8000, () => { req.destroy(); resolve(null); });
    });
}

async function getWaVersion() {
    if (_ver && Date.now() - _verAt < 30 * 60 * 1000) return _ver;
    let version = null;
    try {
        const { fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
        const r = await fetchLatestBaileysVersion();
        if (r?.version?.length === 3) version = r.version;
    } catch { /* ignore */ }
    const upstream = await fetchUpstreamVersion();      // authoritative, same source novy.js uses
    if (upstream) version = upstream;
    _ver = version || _ver || PINNED_VERSION;
    _verAt = Date.now();
    return _ver;
}

/** The custom 8-char pairing code (env PAIR_CODE, default NOVYPAIR), or undefined for a random one. */
function customPairCode() {
    const c = String(process.env.PAIR_CODE || 'NOVYPAIR').toUpperCase();
    return /^[A-Z0-9]{8}$/.test(c) ? c : undefined;
}

function waitForHandshake(sock, ms = 15000) {
    return new Promise((resolve, reject) => {
        let t;
        const done = (fn, v) => { clearTimeout(t); sock.ev.off('connection.update', h); fn(v); };
        const h = u => {
            if (u.qr) return done(resolve, 'ready');
            if (u.connection === 'close') {
                const sc = u.lastDisconnect?.error?.output?.statusCode;
                const e = new Error(`Connection closed${sc ? ` (${sc})` : ''}`);
                e.closed = true; e.statusCode = sc;
                return done(reject, e);
            }
        };
        t = setTimeout(() => done(resolve, 'timeout'), ms);
        sock.ev.on('connection.update', h);
    });
}

const TRANSIENT = /closed|not open|timed out|timeout/i;

async function requestCode(sock, number, custom) {
    let lastErr, useCustom = custom;
    for (let i = 0; i < 4; i++) {
        try {
            return await sock.requestPairingCode(number, useCustom);
        } catch (e) {
            lastErr = e;
            if (sock.ws?.isClosed || sock.ws?.isClosing) break;          // dead socket: let the caller restart it
            if (TRANSIENT.test(e?.message || '')) { await sleep(1200); continue; }
            if (useCustom) { useCustom = undefined; continue; }          // custom code refused → WhatsApp makes one
            break;
        }
    }
    throw lastErr || new Error('no pairing code');
}

/** How long one pairing code is kept before a fresh one is made (env PAIR_CODE_MINUTES, default 2, max 10). */
function pairMinutes() {
    return Math.min(10, Math.max(1, Number(process.env.PAIR_CODE_MINUTES) || 2));
}

module.exports = { pairMinutes, getWaVersion, customPairCode, waitForHandshake, requestCode, TRANSIENT };
