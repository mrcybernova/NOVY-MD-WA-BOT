'use strict';

/**
 * lib/apis.js — shared API fallback chains for Novy MD.
 *
 * APIs collected from the Veyra and Vynx bots. Every chain tries its sources in order and the
 * first usable answer wins. A source that fails with a network error (HTTP 5xx/429, timeout,
 * DNS) is paused for 10 minutes. Nothing here throws on a dead source; only when ALL sources
 * of a chain fail does the call throw one Error that lists why.
 *
 *   const apis = require('../lib/apis');
 *   await apis.ai('hello')                      -> 'text answer'
 *   await apis.tiktok(url)                      -> { videoUrl, audioUrl?, author?, title? }
 *   await apis.instagram(url)                   -> [{ url, type: 'video'|'image' }]
 *   await apis.facebook(url)                    -> { videoUrl, title? }
 *   await apis.twitter(url) / apis.pinterest(url)
 *   await apis.quote()  apis.joke()  apis.fact()  apis.riddle()  apis.meme()  apis.trivia()
 *   await apis.reaction('hug')                  -> gif url
 *   await apis.animeImage('waifu')              -> image url
 *   await apis.wallpaper('lagos')               -> image url
 *   await apis.translate('hello', 'fr')         -> text
 *   await apis.define('word')  apis.currency('USD')  apis.lyrics('song')  apis.imagine('a cat')
 *   await apis.videoGen('a cat running') -> video url (slow: can take 1-2+ minutes)
 *
 * Optional env keys (everything works without them):
 *   PRINCE_API_KEY, GIPHY_API_KEY, REMOVEBG_API_KEY
 */

const env = process.env;
const { omega, omegaItems } = require('./omega');
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';
const enc = encodeURIComponent;
const COOL_MS = 10 * 60 * 1000;
const NETWORK_ERR = /HTTP 5|HTTP 429|timeout|aborted|fetch failed|ECONN|ENOTFOUND/i;
const cooling = new Map();

const isUrl = (s) => typeof s === 'string' && /^https?:\/\//i.test(s);

async function getJson(url, ms = 20000, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json, */*', ...(opts.headers || {}) }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new Error('not JSON'); }
}
async function getText(url, ms = 20000) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const t = (await res.text()).trim();
    if (/^<(!doctype|html)/i.test(t)) throw new Error('got a web page');
    return t;
}

// ── helpers to dig an answer out of differently shaped replies ──────────────────────────────
const TEXT_KEYS = ['answer', 'response', 'reply', 'message', 'text', 'content', 'result', 'data', 'output'];
function pickText(d, depth = 0) {
    if (d == null || depth > 4) return undefined;
    if (typeof d === 'string') return d.trim().length > 1 ? d.trim() : undefined;
    if (Array.isArray(d)) { for (const x of d) { const r = pickText(x, depth + 1); if (r) return r; } return undefined; }
    if (typeof d === 'object') { for (const k of TEXT_KEYS) { const r = pickText(d[k], depth + 1); if (r) return r; } }
    return undefined;
}
const MEDIA_RE = /\.(mp4|mp3|m4a|webm|jpg|jpeg|png|gif|webp)(\?|$)|download|cdn|media|video|audio|fbcdn|tiktok|akamai/i;
function findUrls(d, out = [], depth = 0) {
    if (d == null || depth > 6 || out.length > 40) return out;
    if (isUrl(d)) { if (MEDIA_RE.test(d)) out.push(d); return out; }
    if (Array.isArray(d)) { d.forEach((x) => findUrls(x, out, depth + 1)); return out; }
    if (typeof d === 'object') Object.values(d).forEach((v) => findUrls(v, out, depth + 1));
    return out;
}
function pickKey(d, keys) {
    for (const r of [d, d && d.result, d && d.data, d && d.data && d.data.data].filter((x) => x && typeof x === 'object')) {
        for (const k of keys) if (isUrl(r[k])) return r[k];
    }
    return undefined;
}
const firstUrl = (d, keys) => pickKey(d, keys) || findUrls(d)[0];

// ── chain runner ────────────────────────────────────────────────────────────────────────────
async function run(label, steps, ...args) {
    const log = [];
    const now = Date.now();
    let list = steps.filter(([name]) => (cooling.get(`${label}:${name}`) || 0) <= now);
    if (!list.length) list = steps;
    for (const [name, fn] of list) {
        try {
            const out = await fn(...args);
            if (out == null || out === '' || (Array.isArray(out) && !out.length)) { log.push(`${name}: empty`); continue; }
            if (log.length) console.log(`[apis] ${label}: ${name} worked after ${log.join(' | ')}`);
            return out;
        } catch (e) {
            const msg = (e && e.message) || String(e);
            log.push(`${name}: ${msg}`);
            if (NETWORK_ERR.test(msg)) cooling.set(`${label}:${name}`, Date.now() + COOL_MS);
        }
    }
    console.warn(`[apis] ${label} failed -> ${log.join(' | ')}`);
    throw new Error(`all ${label} sources failed (${log.join('; ').slice(0, 200) || 'none available'})`);
}

// ════════════════════════════════════════════════════════════════════════════════════════════
// AI chat (text)
// ════════════════════════════════════════════════════════════════════════════════════════════
const AI = [
    ['omegatech',    async (q) => pickText(await getJson(`https://api.omegatech.app/api/ai/Claude-pro?action=chat&prompt=${enc(q)}&model=gpt-5-nano&chatStyle=chat&tools=none&clearSession=true`))],
    ['prexzy-gemini', async (q) => pickText(await getJson(`https://prexzyapis.com/ai/gemini?prompt=${enc(q)}`))],
    ['prexzy-deepseek-v4-1-1017', async (q) => pickText(await getJson(`https://prexzyapis.com/ai/deepseek-v4-1-flash-1017?text=${enc(q)}`))],
    ['prexzy-deepseek-v4-1', async (q) => pickText(await getJson(`https://prexzyapis.com/ai/deepseek-v4-1-flash?text=${enc(q)}`))],
    ['prexzy-deepseek', async (q) => pickText(await getJson(`https://prexzyapis.com/ai/deepseek-v4-flash?text=${enc(q)}`))],
    ['prexzy',     async (q) => pickText(await getJson(`https://prexzyapis.com/ai/ch?q=${enc(q)}`))],
    ['shizo',      async (q) => pickText(await getJson(`https://api.shizo.top/ai/gpt?apikey=shizo&query=${enc(q)}`))],
    ['princetechn', async (q) => {
        if (!env.PRINCE_API_KEY) throw new Error('no PRINCE_API_KEY');
        return pickText(await getJson(`https://api.princetechn.com/api/ai/chat?apikey=${enc(env.PRINCE_API_KEY)}&q=${enc(q)}`));
    }],
    ['siputzx',    async (q) => pickText(await getJson(`https://api.siputzx.my.id/api/ai/gpt?prompt=${enc(q)}`))],
    ['hector',     async (q) => pickText(await getJson(`https://all-in-1-ais.officialhectormanuel.workers.dev/?query=${enc(q)}&model=gpt-4`))],
    ['pollinations', async (q) => getText(`https://text.pollinations.ai/${enc(q.slice(0, 800))}?model=openai`, 25000)],
];

// ════════════════════════════════════════════════════════════════════════════════════════════
// Downloaders
// ════════════════════════════════════════════════════════════════════════════════════════════
const TIKTOK = [
    ['tikwm', async (u) => {
        const d = await getJson(`https://www.tikwm.com/api/?url=${enc(u)}&hd=1`);
        const x = d && d.data; if (!x || !x.play) throw new Error('no video');
        const abs = (p) => (p && p.startsWith('/') ? 'https://www.tikwm.com' + p : p);
        return { videoUrl: abs(x.hdplay || x.play), audioUrl: abs(x.music), author: x.author, title: x.title, likes: x.digg_count };
    }],
    ['siputzx', async (u) => { const v = firstUrl(await getJson(`https://api.siputzx.my.id/api/d/tiktok?url=${enc(u)}`), ['nowm', 'video', 'play', 'url']); return v && { videoUrl: v }; }],
    ['deline',  async (u) => { const v = firstUrl(await getJson(`https://api.deline.web.id/downloader/tiktok?url=${enc(u)}`), ['nowm', 'video', 'play', 'url']); return v && { videoUrl: v }; }],
    ['agatz',   async (u) => { const v = firstUrl(await getJson(`https://api.agatz.xyz/api/tiktok?url=${enc(u)}`), ['nowm', 'video', 'play', 'url']); return v && { videoUrl: v }; }],
    ['princetechn', async (u) => { const v = firstUrl(await getJson(`https://api.princetechn.com/api/download/tiktok?apikey=${enc(env.PRINCE_API_KEY || 'prince')}&url=${enc(u)}`), ['video', 'nowm', 'url']); return v && { videoUrl: v }; }],
    ['omega', async (u) => { const r = await omega(u); return r.videoUrl && { videoUrl: r.videoUrl, audioUrl: r.audioUrl, author: r.author, title: r.title }; }],
];

const INSTAGRAM = [
    ['siputzx', async (u) => toItems(await getJson(`https://api.siputzx.my.id/api/d/igdl?url=${enc(u)}`))],
    ['vreden',  async (u) => toItems(await getJson(`https://api.vreden.web.id/api/igdownload?url=${enc(u)}`))],
    ['ryzendesu', async (u) => toItems(await getJson(`https://api.ryzendesu.vip/api/downloader/igdl?url=${enc(u)}`))],
    ['agatz',   async (u) => toItems(await getJson(`https://api.agatz.xyz/api/instagram?url=${enc(u)}`))],
    ['davidcyril', async (u) => toItems(await getJson(`https://apis.davidcyriltech.my.id/instagram?url=${enc(u)}`))],
    ['omega', (u) => omegaItems(u)],
];
function toItems(d) {
    const urls = [...new Set(findUrls(d))];
    return urls.map((url) => ({ url, type: /\.(jpg|jpeg|png|webp)(\?|$)/i.test(url) ? 'image' : 'video' }));
}

const FACEBOOK = [
    ['siputzx', async (u) => { const v = firstUrl(await getJson(`https://api.siputzx.my.id/api/d/fbdl?url=${enc(u)}`), ['hd', 'sd', 'video', 'url']); return v && { videoUrl: v }; }],
    ['agatz',   async (u) => { const v = firstUrl(await getJson(`https://api.agatz.xyz/api/facebook?url=${enc(u)}`), ['hd', 'sd', 'video', 'url']); return v && { videoUrl: v }; }],
    ['davidcyril', async (u) => { const v = firstUrl(await getJson(`https://apis.davidcyriltech.my.id/facebook?url=${enc(u)}`), ['hd', 'sd', 'video', 'url']); return v && { videoUrl: v }; }],
    ['omega', async (u) => { const r = await omega(u); return r.videoUrl && { videoUrl: r.videoUrl, audioUrl: r.audioUrl, author: r.author, title: r.title }; }],
];

const TWITTER = [
    ['princetechn', async (u) => { const v = firstUrl(await getJson(`https://api.princetechn.com/api/download/twitter?apikey=${enc(env.PRINCE_API_KEY || 'prince')}&url=${enc(u)}`), ['video', 'url']); return v && { videoUrl: v }; }],
    ['eliteprotech', async (u) => { const v = firstUrl(await getJson(`https://eliteprotech-apis.zone.id/x?url=${enc(u)}`), ['video', 'url']); return v && { videoUrl: v }; }],
    ['omega', async (u) => { const r = await omega(u); return r.videoUrl && { videoUrl: r.videoUrl, audioUrl: r.audioUrl, author: r.author, title: r.title }; }],
];

const PINTEREST = [
    ['nexray',  async (u) => toItems(await getJson(`https://api.nexray.web.id/downloader/pinterest?url=${enc(u)}`))],
    ['omega', (u) => omegaItems(u)],
];

// Extra YouTube sources (used by lib/ytapi.js after its own sources)
const YT_AUDIO_EXTRA = [
    ['yupra',    (u) => getJson(`https://api.yupra.my.id/api/downloader/ytmp3?url=${enc(u)}`).then((d) => firstUrl(d, ['download_url', 'downloadUrl', 'url', 'link']))],
    ['okatsu',   (u) => getJson(`https://okatsu-rolezapiiz.vercel.app/downloader/ytmp3?url=${enc(u)}`).then((d) => firstUrl(d, ['dl', 'download', 'url']))],
    ['izumi',    (u) => getJson(`https://izumiiiiiiii.dpdns.org/downloader/youtube?url=${enc(u)}&format=mp3`).then((d) => firstUrl(d, ['download', 'url']))],
    ['shizo',    (u) => getJson(`https://api.shizo.top/downloader/ytmp3?apikey=shizo&url=${enc(u)}`).then((d) => firstUrl(d, ['url', 'download']))],
    ['deline',   (u) => getJson(`https://api.deline.web.id/downloader/youtube?url=${enc(u)}`).then((d) => firstUrl(d, ['mp3', 'audio', 'url']))],
    ['eliteprotech', (u) => getJson(`https://eliteprotech-apis.zone.id/ytdown?url=${enc(u)}`).then((d) => firstUrl(d, ['audio', 'mp3', 'url']))],
    ['agatz',    (u) => getJson(`https://api.agatz.xyz/api/ytmp3?url=${enc(u)}`).then((d) => firstUrl(d, ['url', 'download']))],
    ['kord',     (u) => getJson(`https://api.kord.live/api/yt-song?url=${enc(u)}`).then((d) => firstUrl(d, ['url', 'download']))],
];
const YT_VIDEO_EXTRA = [
    ['yupra',    (u) => getJson(`https://api.yupra.my.id/api/downloader/ytmp4?url=${enc(u)}`).then((d) => firstUrl(d, ['download_url', 'downloadUrl', 'url', 'link']))],
    ['okatsu',   (u) => getJson(`https://okatsu-rolezapiiz.vercel.app/downloader/ytmp4?url=${enc(u)}`).then((d) => firstUrl(d, ['mp4', 'download', 'url']))],
    ['izumi',    (u) => getJson(`https://izumiiiiiiii.dpdns.org/downloader/youtube?url=${enc(u)}&format=720`).then((d) => firstUrl(d, ['download', 'url']))],
];

// ════════════════════════════════════════════════════════════════════════════════════════════
// Fun / info
// ════════════════════════════════════════════════════════════════════════════════════════════
const QUOTE = [
    ['zenquotes', async () => { const d = await getJson('https://zenquotes.io/api/random', 8000); const x = d && d[0]; return x && x.q ? { content: x.q, author: x.a } : null; }],
    ['quotable',  async () => { const d = await getJson('https://api.quotable.io/random', 8000); return d && d.content ? { content: d.content, author: d.author } : null; }],
];
const JOKE = [
    ['official-joke', async () => { const d = await getJson('https://official-joke-api.appspot.com/random_joke', 8000); return d && d.setup ? `${d.setup}\n\n${d.punchline}` : null; }],
];
const FACT = [
    ['uselessfacts', async () => { const d = await getJson('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', 8000); return d && d.text; }],
];
const RIDDLE = [
    ['riddles', async () => { const d = await getJson('https://riddles-api.vercel.app/random', 8000); return d && d.riddle ? { question: d.riddle, answer: d.answer } : null; }],
];
const MEME = [
    ['meme-api', async () => { const d = await getJson('https://meme-api.com/gimme', 10000); return d && isUrl(d.url) ? { url: d.url, title: d.title, subreddit: d.subreddit } : null; }],
    ['shizo',    async () => { const d = await getJson('https://api.shizo.top/tools/meme-search?apikey=shizo&query=funny', 10000); const u = firstUrl(d, ['url', 'image']); return u && { url: u, title: 'Meme' }; }],
];
const dec = (s) => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&eacute;/g, 'é').replace(/&ldquo;|&rdquo;/g, '"').replace(/&rsquo;/g, "'");
const TRIVIA = [
    ['opentdb', async () => {
        const d = await getJson('https://opentdb.com/api.php?amount=1&type=multiple', 10000);
        const q = d && d.results && d.results[0]; if (!q) return null;
        return { question: dec(q.question), correct: dec(q.correct_answer), incorrect: q.incorrect_answers.map(dec), category: dec(q.category), difficulty: q.difficulty };
    }],
];

const REACTION = [
    ['nekos.best', async (t) => { const d = await getJson(`https://nekos.best/api/v2/${enc(t)}`, 10000); return d && d.results && d.results[0] && d.results[0].url; }],
    ['waifu.pics', async (t) => { const d = await getJson(`https://api.waifu.pics/sfw/${enc(t)}`, 10000); return d && d.url; }],
    ['otakugifs', async (t) => { const d = await getJson(`https://api.otakugifs.xyz/gif?reaction=${enc(t)}`, 10000); return d && d.url; }],
    ['giphy',     async (t) => {
        if (!env.GIPHY_API_KEY) throw new Error('no GIPHY_API_KEY');
        const d = await getJson(`https://api.giphy.com/v1/gifs/search?api_key=${enc(env.GIPHY_API_KEY)}&q=${enc('anime ' + t)}&limit=10&rating=pg-13`, 10000);
        const x = d && d.data && d.data[Math.floor(Math.random() * d.data.length)];
        return x && x.images && x.images.original && x.images.original.mp4;
    }],
];
const ANIME_IMG = [
    ['waifu.pics', async (t) => { const d = await getJson(`https://api.waifu.pics/sfw/${enc(t)}`, 10000); return d && d.url; }],
    ['nekos.best', async (t) => { const d = await getJson(`https://nekos.best/api/v2/${enc(t)}`, 10000); return d && d.results && d.results[0] && d.results[0].url; }],
    ['princetechn', async (t) => firstUrl(await getJson(`https://api.princetechn.com/api/anime/${enc(t)}?apikey=${enc(env.PRINCE_API_KEY || 'prince')}`), ['url', 'image'])],
];
const WALLPAPER = [
    ['wallhaven', async (q) => { const d = await getJson(`https://wallhaven.cc/api/v1/search?q=${enc(q)}&sorting=random&purity=100`, 12000); const x = d && d.data && d.data[0]; return x && (x.path || x.url); }],
    ['picsum',    async () => 'https://picsum.photos/1080/1920'],
];

const TRANSLATE = [
    ['google', async (t, to) => {
        const d = await getJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${enc(to)}&dt=t&q=${enc(t)}`, 12000);
        return d && d[0] ? d[0].map((x) => x[0]).join('') : null;
    }],
    ['mymemory', async (t, to) => { const d = await getJson(`https://api.mymemory.translated.net/get?q=${enc(t)}&langpair=${enc('en|' + to)}`, 12000); return d && d.responseData && d.responseData.translatedText; }],
    ['dreaded',  async (t, to) => pickText(await getJson(`https://api.dreaded.site/api/translate?text=${enc(t)}&dl=${enc(to)}`, 12000))],
];
const DEFINE = [
    ['dictionaryapi', async (w) => {
        const d = await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${enc(w)}`, 10000);
        const e = Array.isArray(d) && d[0]; if (!e) return null;
        const m = e.meanings && e.meanings[0], def = m && m.definitions && m.definitions[0];
        return def ? { word: e.word, partOfSpeech: m.partOfSpeech, definition: def.definition, example: def.example, phonetic: e.phonetic } : null;
    }],
];
const CURRENCY = [
    ['exchangerate', async (base) => { const d = await getJson(`https://api.exchangerate-api.com/v4/latest/${enc(String(base).toUpperCase())}`, 10000); return d && d.rates ? d : null; }],
];
const LYRICS = [
    ['siputzx',    async (q) => { const d = await getJson(`https://api.siputzx.my.id/api/s/lyrics?query=${enc(q)}`); return pickText(d); }],
    ['vreden',     async (q) => pickText(await getJson(`https://api.vreden.my.id/api/lyrics?query=${enc(q)}`))],
    ['davidcyril', async (q) => pickText(await getJson(`https://apis.davidcyriltech.my.id/lyrics?title=${enc(q)}`))],
];
// Code generation returns structured data (title/language/code/explanation), not a single
// value, so it doesn't fit the run()/chain pattern used above — one source for now.
async function promptToCode(prompt, language = 'javascript') {
    const d = await getJson(`https://prexzyapis.com/ai/prompttocode?prompt=${enc(prompt)}&language=${enc(language)}`, 40000);
    if (!d || d.status === false || !d.code) throw new Error('no code returned');
    return { title: d.title || '', language: d.language || language, code: d.code, explanation: d.explanation || '' };
}

const VIDEOGEN = [
    // Slow (can take 1-2+ minutes) and uses "credits" on prexzy's side, so keep the timeout high.
    ['prexzy', async (p) => firstUrl(await getJson(`https://prexzyapis.com/ai/hapgeta-video?prompt=${enc(p)}`, 180000), ['video_url', 'url'])],
];
const IMAGINE = [
    ['prexzy',       async (p) => firstUrl(await getJson(`https://prexzyapis.com/ai/genimage?prompt=${enc(p)}`, 40000), ['image_url', 'url', 'image'])],
    ['pollinations', async (p) => `https://image.pollinations.ai/prompt/${enc(p)}?width=1024&height=1024&nologo=true&model=flux&seed=${Date.now() % 99999}`],
    ['shizo',        async (p) => firstUrl(await getJson(`https://api.shizo.top/ai/imagine/flux?apikey=shizo&prompt=${enc(p)}`, 40000), ['url', 'image'])],
];


// ════════════════════════════════════════════════════════════════════════════════════════════
// More chains (Vynx / Veyra): weather, screenshot, apk, quran, removebg
// ════════════════════════════════════════════════════════════════════════════════════════════
const WEATHER = [
    ['siputzx', async (city) => {
        const d = await getJson(`https://api.siputzx.my.id/api/tools/weather?city=${enc(city)}`, 12000);
        const x = d && (d.data || d.result); if (!x) return null;
        return { raw: x };
    }],
    ['wttr', async (city) => {
        const d = await getJson(`https://wttr.in/${enc(city)}?format=j1`, 12000);
        const c = d && d.current_condition && d.current_condition[0]; const a = d && d.nearest_area && d.nearest_area[0];
        if (!c) return null;
        return { name: a && a.areaName && a.areaName[0] && a.areaName[0].value, country: a && a.country && a.country[0] && a.country[0].value,
            tempC: c.temp_C, feelsC: c.FeelsLikeC, humidity: c.humidity, windKmh: c.windspeedKmph, desc: c.weatherDesc && c.weatherDesc[0] && c.weatherDesc[0].value };
    }],
];
const SCREENSHOT = [
    ['thum.io',      async (u) => `https://image.thum.io/get/width/1280/crop/720/png/${u}`],
    ['eliteprotech', async (u) => `https://eliteprotech-apis.zone.id/ssweb?url=${enc(u)}`],
];
const APK = [
    ['davidcyril', async (q) => {
        const d = await getJson(`https://apis.davidcyriltech.my.id/download/apk?text=${enc(q)}`, 25000);
        const x = d && (d.result || d.data || d);
        const link = firstUrl(d, ['download_link', 'dllink', 'url', 'link']);
        return link ? { url: link, name: (x && (x.apk_name || x.name || x.title)) || q } : null;
    }],
];
const QURAN = [
    ['alquran.cloud', async (ref) => {
        const d = await getJson(`https://api.alquran.cloud/v1/ayah/${enc(ref)}/editions/quran-uthmani,en.sahih`, 12000);
        const a = d && d.data; if (!a || !a[0]) return null;
        return { arabic: a[0].text, english: a[1] && a[1].text, surah: a[0].surah && a[0].surah.englishName, number: a[0].numberInSurah };
    }],
];
const REMOVEBG = [
    ['remove.bg', async (buf) => {
        if (!env.REMOVEBG_API_KEY) throw new Error('no REMOVEBG_API_KEY');
        const form = new FormData();
        form.append('image_file', new Blob([buf]), 'image.png'); form.append('size', 'auto');
        const res = await fetch('https://api.remove.bg/v1.0/removebg', { method: 'POST', headers: { 'X-Api-Key': env.REMOVEBG_API_KEY }, body: form, signal: AbortSignal.timeout(40000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
    }],
];

module.exports = {
    ai:        (q) => run('ai', AI, String(q)),
    tiktok:    (u) => run('tiktok', TIKTOK, u),
    instagram: (u) => run('instagram', INSTAGRAM, u),
    facebook:  (u) => run('facebook', FACEBOOK, u),
    twitter:   (u) => run('twitter', TWITTER, u),
    pinterest: (u) => run('pinterest', PINTEREST, u),
    quote:     () => run('quote', QUOTE),
    joke:      () => run('joke', JOKE),
    fact:      () => run('fact', FACT),
    riddle:    () => run('riddle', RIDDLE),
    meme:      () => run('meme', MEME),
    trivia:    () => run('trivia', TRIVIA),
    reaction:  (t) => run('reaction', REACTION, t),
    animeImage: (t) => run('anime', ANIME_IMG, t),
    wallpaper: (q) => run('wallpaper', WALLPAPER, q),
    translate: (t, to = 'en') => run('translate', TRANSLATE, String(t), to),
    define:    (w) => run('define', DEFINE, w),
    currency:  (b = 'USD') => run('currency', CURRENCY, b),
    lyrics:    (q) => run('lyrics', LYRICS, q),
    imagine:   (p) => run('imagine', IMAGINE, p),
    videoGen:  (p) => run('videoGen', VIDEOGEN, p),
    promptToCode,
    weather:   (c) => run('weather', WEATHER, c),
    screenshot: (u) => run('screenshot', SCREENSHOT, u),
    apk:       (q) => run('apk', APK, q),
    quran:     (r) => run('quran', QURAN, r),
    removebg:  (b) => run('removebg', REMOVEBG, b),
    // for lib/ytapi.js
    YT_AUDIO_EXTRA, YT_VIDEO_EXTRA,
    _internals: { getJson, pickText, findUrls, firstUrl, run, cooling },
};
