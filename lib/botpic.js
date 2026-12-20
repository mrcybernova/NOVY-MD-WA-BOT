'use strict';
/**
 * lib/botpic.js — the bot's picture (data/novy-bot.jpg) in the forms plugins need.
 *   PIC_PATH      absolute path (use as { image: { url: PIC_PATH } })
 *   getBuffer()   full picture as a Buffer
 *   thumbOpts()   spread into externalAdReply: { thumbnail: <small Buffer> }
 * Override with BOT_PIC=<path or https url> in config.env.
 */
const fs   = require('fs');
const path = require('path');

const ROOT       = path.join(__dirname, '..');
const DEFAULT    = path.join(ROOT, 'data', 'novy-bot.jpg');
const THUMB      = path.join(ROOT, 'data', 'novy-thumb.jpg');
const override   = (process.env.BOT_PIC || '').trim();
const isUrl      = /^https?:\/\//i.test(override);
const PIC_PATH   = override && !isUrl ? path.resolve(ROOT, override) : DEFAULT;
const PIC_URL    = isUrl ? override : null;

let _buf = null, _thumb = null;

function getBuffer() {
    if (_buf) return _buf;
    try { _buf = fs.readFileSync(PIC_PATH); } catch { _buf = null; }
    return _buf;
}

function getThumb() {
    if (_thumb) return _thumb;
    try { _thumb = fs.readFileSync(THUMB); } catch { _thumb = getBuffer(); }
    return _thumb;
}

/** Image payload for sock.sendMessage: prefers a URL override, else the local file. */
function imagePayload() {
    if (PIC_URL) return { url: PIC_URL };
    const b = getBuffer();
    return b ? b : { url: PIC_PATH };
}

function thumbOpts() {
    const t = getThumb();
    return t ? { thumbnail: t } : {};
}

module.exports = { PIC_PATH, PIC_URL, getBuffer, getThumb, imagePayload, thumbOpts };
