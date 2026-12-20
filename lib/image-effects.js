'use strict';
// Local image effects (sharp) — replaces the dead some-random-api.com/canvas endpoints.
const EFFECTS = ['greyscale', 'invert', 'brightness', 'threshold', 'sepia', 'red', 'green', 'blue', 'blurple', 'pixelate', 'blur'];

async function applyEffect(input, effect) {
    const sharp = require('sharp');
    let img = sharp(input).rotate().resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true });
    switch (effect) {
        case 'greyscale': case 'grayscale': img = img.greyscale(); break;
        case 'invert': img = img.negate({ alpha: false }); break;
        case 'brightness': img = img.modulate({ brightness: 1.5 }); break;
        case 'threshold': img = img.greyscale().threshold(128); break;
        case 'sepia': img = img.recomb([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]]); break;
        case 'red': img = img.recomb([[1, 0, 0], [0, 0, 0], [0, 0, 0]]); break;
        case 'green': img = img.recomb([[0, 0, 0], [0, 1, 0], [0, 0, 0]]); break;
        case 'blue': img = img.recomb([[0, 0, 0], [0, 0, 0], [0, 0, 1]]); break;
        case 'blurple': img = img.greyscale().tint('#5865F2'); break;
        case 'blur': img = img.blur(14); break;
        case 'pixelate': {
            const base = await img.png().toBuffer();
            const { width, height } = await sharp(base).metadata();
            const small = Math.max(12, Math.round(width / 18));
            const tiny = await sharp(base).resize({ width: small }).png().toBuffer();
            return sharp(tiny).resize(width, height, { kernel: 'nearest' }).jpeg({ quality: 90 }).toBuffer();
        }
        default: throw new Error(`unknown effect: ${effect}`);
    }
    return img.jpeg({ quality: 90 }).toBuffer();
}

async function toSticker(buf) {
    const sharp = require('sharp');
    return sharp(buf).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 90 }).toBuffer();
}

module.exports = { EFFECTS, applyEffect, toSticker };
