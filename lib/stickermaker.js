'use strict';
/**
 * lib/stickermaker.js — make WhatsApp stickers and turn them back into images.
 * Uses only sharp + ffmpeg (both already in your dependencies) and writes the pack/author EXIF by hand,
 * so it does not depend on wa-sticker-formatter (whose file-type override can break it).
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

function ffmpegBin() {
    if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
    return 'ffmpeg';
}

function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        const p = spawn(ffmpegBin(), ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
        let err = '';
        p.stderr.on('data', d => { err += d; });
        p.on('error', reject);
        p.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim().slice(-300)}`)));
    });
}

async function withTmp(fn, ext = '') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
    try { return await fn(dir); }
    finally { fs.rm(dir, { recursive: true, force: true }, () => {}); }
}

// ── WebP EXIF (sticker pack name / author) ────────────────────────────────
function exifChunkData(pack, author) {
    const json = Buffer.from(JSON.stringify({
        'sticker-pack-id': crypto.randomBytes(16).toString('hex'),
        'sticker-pack-name': pack, 'sticker-pack-publisher': author, emojis: [''],
    }), 'utf8');
    const head = Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
    head.writeUInt32LE(json.length, 14);
    return Buffer.concat([head, json]);
}

function chunk(fourcc, data) {
    const h = Buffer.alloc(8);
    h.write(fourcc, 0, 'ascii'); h.writeUInt32LE(data.length, 4);
    return Buffer.concat([h, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** Return `webp` with its EXIF replaced by sticker-pack metadata. */
async function setExif(webp, pack, author) {
    if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') throw new Error('not a webp');
    const chunks = [];
    for (let o = 12; o + 8 <= webp.length;) {
        const id = webp.toString('ascii', o, o + 4), len = webp.readUInt32LE(o + 4);
        chunks.push({ id, data: webp.subarray(o + 8, o + 8 + len) });
        o += 8 + len + (len % 2);
    }
    let body = chunks.filter(c => c.id !== 'EXIF');
    if (body[0]?.id !== 'VP8X') {                      // simple (VP8 / VP8L) file → add a VP8X header
        const meta = await sharp(webp).metadata();
        const vp8x = Buffer.alloc(10);
        vp8x[0] = 0x10;                                // alpha flag
        vp8x.writeUIntLE(meta.width - 1, 4, 3); vp8x.writeUIntLE(meta.height - 1, 7, 3);
        body.unshift({ id: 'VP8X', data: vp8x });
    }
    body[0] = { id: 'VP8X', data: Buffer.from(body[0].data) };
    body[0].data[0] |= 0x08;                           // EXIF flag
    body.push({ id: 'EXIF', data: exifChunkData(pack, author) });
    const payload = Buffer.concat(body.map(c => chunk(c.id, c.data)));
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 'ascii'); riff.writeUInt32LE(payload.length + 4, 4); riff.write('WEBP', 8, 'ascii');
    return Buffer.concat([riff, payload]);
}

function isWebp(b) { return b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'; }
function isAnimatedWebp(b) {
    for (let o = 12; o + 8 <= b.length;) {
        const id = b.toString('ascii', o, o + 4), len = b.readUInt32LE(o + 4);
        if (id === 'ANIM' || id === 'ANMF') return true;
        o += 8 + len + (len % 2);
    }
    return false;
}

// ── Make a sticker ────────────────────────────────────────────────────────
async function staticSticker(buffer, { crop }) {
    return sharp(buffer, { failOn: 'none' }).rotate()
        .resize(512, 512, crop ? { fit: 'cover' } : { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp({ quality: 80 }).toBuffer();
}

async function animatedSticker(buffer, { crop, maxSeconds = 8 }) {
    return withTmp(async (dir) => {
        const inp = path.join(dir, 'in'), out = path.join(dir, 'out.webp');
        fs.writeFileSync(inp, buffer);
        const fit = crop
            ? 'scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512'
            : 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
        let result = null;
        for (const q of [55, 40, 28]) {                // WhatsApp rejects animated stickers over ~1 MB
            await runFfmpeg(['-i', inp, '-t', String(maxSeconds), '-vf', `${fit},fps=15`, '-an', '-loop', '0', '-vsync', '0',
                '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(q), '-compression_level', '6', '-preset', 'default', out]);
            result = fs.readFileSync(out);
            if (result.length <= 900 * 1024) break;
        }
        return result;
    });
}

/**
 * @param {Buffer} buffer   image / gif / video / sticker bytes
 * @param {object} o        { pack, author, animated (video/gif input), crop }
 */
async function makeSticker(buffer, { pack = 'Novy MD', author = 'Novy MD', animated = false, crop = false } = {}) {
    let webp;
    if (isWebp(buffer)) webp = buffer;                                         // already a sticker → just re-pack it
    else if (animated) webp = await animatedSticker(buffer, { crop });
    else webp = await staticSticker(buffer, { crop });
    return setExif(webp, pack, author);
}

// ── Sticker → image / video ───────────────────────────────────────────────
/** @returns {{ type: 'image'|'video', buffer: Buffer, mimetype: string }} */
async function stickerToMedia(webp) {
    if (!isAnimatedWebp(webp)) {
        return { type: 'image', mimetype: 'image/png', buffer: await sharp(webp, { failOn: 'none' }).png().toBuffer() };
    }
    // ffmpeg cannot decode animated WebP, so go through an animated GIF made by sharp
    return withTmp(async (dir) => {
        const gif = path.join(dir, 'in.gif'), mp4 = path.join(dir, 'out.mp4');
        fs.writeFileSync(gif, await sharp(webp, { animated: true, failOn: 'none' }).gif().toBuffer());
        await runFfmpeg(['-i', gif, '-movflags', 'faststart', '-pix_fmt', 'yuv420p',
            '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', mp4]);
        return { type: 'video', mimetype: 'video/mp4', buffer: fs.readFileSync(mp4) };
    });
}

module.exports = { makeSticker, stickerToMedia, setExif, isWebp, isAnimatedWebp };
