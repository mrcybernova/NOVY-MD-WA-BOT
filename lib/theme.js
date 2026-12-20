'use strict';

const fs   = require('fs');
const path = require('path');

const THEMES_DIR = path.join(__dirname, '..', 'themes');

function listThemes() {
    return fs.readdirSync(THEMES_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => f.replace('.json', '').toLowerCase())
        .sort();
}

function loadTheme(name) {
    const key  = (name || 'novy').toLowerCase().trim();
    const file = path.join(THEMES_DIR, `${key}.json`);
    if (!fs.existsSync(file)) return null;
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return raw.STRINGS || null;
    } catch {
        return null;
    }
}

function getActiveTheme() {
    if (global._activeThemeStrings) return global._activeThemeStrings;
    const config = require('../config');
    const strings = loadTheme(config.THEME) || loadTheme('novy');
    global._activeThemeStrings = strings;
    return strings;
}

function setActiveTheme(name) {
    const strings = loadTheme(name);
    if (!strings) return false;
    global._activeThemeStrings = strings;
    return true;
}

function getStr(key) {
    const t = getActiveTheme();
    const v = (t && t.global && t.global[key]) || null;
    // pic1..pic7 may be a local file (e.g. "data/novy-bot.jpg") — resolve to an absolute path
    if (v && /^pic\d+$/.test(key) && !/^https?:\/\//i.test(v)) {
        return path.resolve(path.join(__dirname, '..'), v);
    }
    return v;
}

/**
 * fmt(body) — Wrap any plugin response body with the active theme's
 * bot-name header and footer, so every plugin "feels" the current theme.
 *
 * Usage inside a plugin:
 *   const { fmt } = require('../lib/theme');
 *   return reply(fmt('✅ Done!'));
 *
 * Output (novy theme):
 *   *Novy MD*
 *
 *   ✅ Done!
 *
 *   _Novy MD_
 */
function fmt(body) {
    const name = getStr('botName') || 'Novy MD';
    const foot = getStr('footer')  || '';
    const parts = [`*${name}*`, '', body];
    if (foot) parts.push('', `_${foot}_`);
    return parts.join('\n');
}

module.exports = { listThemes, loadTheme, getActiveTheme, setActiveTheme, getStr, fmt };
