// novy.js — Updated with fixes for group functionality and error handling
const { File: BufferFile } = require('node:buffer');
global.File = BufferFile;

// ── ffmpeg fallback for hosts without it (e.g. Pterodactyl) ───────────────
// Uses the system ffmpeg if there is one; otherwise the bundled static binary.
(() => {
    try {
        const { spawnSync } = require('node:child_process');
        const path = require('node:path');
        if (spawnSync('ffmpeg', ['-version']).status === 0) return;
        const ff = require('ffmpeg-static');
        if (ff) {
            process.env.FFMPEG_PATH = ff;
            process.env.PATH = path.dirname(ff) + path.delimiter + process.env.PATH;
        }
        try { process.env.FFPROBE_PATH = require('ffprobe-static').path; } catch {}
    } catch (e) { /* ffmpeg not found — continuing */ }
})();

// ── Suppress noisy libsignal / Baileys internal console output ─────────────
// libsignal calls console.error() directly on Bad MAC decryption failures.
// libsignal also console.log()s raw SessionEntry objects during retry floods.
// Neither is fatal — we filter them so only bot-level messages appear in logs.
const _origConsoleError = console.error.bind(console);
console.error = (...args) => {
    const msg = args.map(a => (typeof a === 'string' ? a : (a?.message || String(a)))).join(' ');
    if (/bad mac|failed to decrypt|session error/i.test(msg)) return;
    _origConsoleError(...args);
};
// Also filter stdout to catch libsignal session dumps that bypass console.log
// (libsignal may capture console.log by reference before our override)
const _origStdoutWrite = process.stdout.write.bind(process.stdout);
let _stdoutBuf = '';
process.stdout.write = function (chunk, ...rest) {
    _stdoutBuf += (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    let nl;
    while ((nl = _stdoutBuf.indexOf('\n')) !== -1) {
        const line = _stdoutBuf.slice(0, nl + 1);
        _stdoutBuf = _stdoutBuf.slice(nl + 1);
        if (/Closing session:|Opening session:|_chains|chainKey|chainType|messageKeys|pendingPreKey|registrationId|currentRatchet|ephemeralKeyPair|lastRemoteEphemeralKey|rootKey|indexInfo|baseKey|privKey|pubKey|remoteIdentityKey|previousCounter|signedKeyId|SessionEntry/.test(line)) continue;
        if (/^\s*closed:\s*-?\d|^\s*used:\s*\d|^\s*created:\s*\d/.test(line)) continue;
        if (/^\{"level":\d+,.*"msg":"/.test(line)) continue;
        _origStdoutWrite(line);
    }
    return true;
};

// ✅ NOVY Property 2025
const baileys = require('@whiskeysockets/baileys');
const {
    makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    Browsers,
    DisconnectReason,
    isJidGroup,
    isJidBroadcast,
    isJidStatusBroadcast,
    areJidsSameUser,
    jidNormalizedUser,
    downloadContentFromMessage,
    proto,
    generateMessageIDV2
} = baileys;

// Minimal in-memory message store (makeInMemoryStore was removed in Baileys 7)
function makeInMemoryStore() {
    const messages = new Map(); // jid -> Map(id -> message)
    const MAX_PER_JID = 200;
    return {
        bind(ev) {
            ev.on('messages.upsert', ({ messages: msgs }) => {
                for (const m of msgs) {
                    if (!m.key?.id || !m.key?.remoteJid) continue;
                    const jid = m.key.remoteJid;
                    if (!messages.has(jid)) messages.set(jid, new Map());
                    const chat = messages.get(jid);
                    chat.set(m.key.id, m);
                    if (chat.size > MAX_PER_JID) {
                        const oldest = chat.keys().next().value;
                        chat.delete(oldest);
                    }
                }
            });
        },
        loadMessage(jid, id) {
            return messages.get(jid)?.get(id) || null;
        }
    };
}

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib'); // Added for session decompression
const P = require('pino');
try { require('axios').defaults.timeout = 30000; } catch {} // stop hung APIs blocking commands
const { handleMessages } = require('./handler');
const { handleStatusBroadcast } = require('./lib/statusManager');
const { isDuplicateMessage, rememberMessageIfContent } = require('./lib/message-gate');
const { trackUndecryptableMessage } = require('./lib/session-recovery');
const { initCallHandler } = require('./plugins/anticall');
const config = require('./config.js');
if (typeof global.antivvEnabled === 'undefined') global.antivvEnabled = config.ANTIVV !== false;
const store = makeInMemoryStore({ logger: P({ level: 'silent' }) });

// ── Reconnect state — module-level so it persists across connectToWhatsApp() calls ──
let _reconnectCount   = 0;   // how many consecutive failed reconnect attempts
let _isReconnecting   = false; // guard: only one reconnect in flight at a time
let _keepAliveTimer   = null;  // handle for the keep-alive presence interval
let _cacheSweepTimer  = null;  // one cache-clean interval, not one per reconnect
let _lendExpiryTimer  = null;  // one hourly lend-expiry interval, not one per reconnect
let _pairFails        = 0;     // consecutive 'closed before linking' events (stops hammering WhatsApp)

function _scheduleReconnect(fn) {
    if (_isReconnecting) {
        logMessage('DEBUG', '[Reconnect] Skipped — reconnect already in progress');
        return;
    }
    _isReconnecting = true;
    _reconnectCount++;
    // Exponential backoff: 3s → 6s → 12s → 24s → ... capped at 5 minutes
    const delay = Math.min(3000 * Math.pow(2, _reconnectCount - 1), 5 * 60 * 1000);
    logMessage('INFO', `[Reconnect] Attempt #${_reconnectCount} in ${Math.round(delay / 1000)}s`);
    setTimeout(() => {
        _isReconnecting = false;
        fn();
    }, delay);
}

function _resetReconnect() {
    _reconnectCount = 0;
    _isReconnecting = false;
}

const prefix = config.PREFIX || '.';
const tempDir = path.join(os.tmpdir(), 'novy-cache');
const pluginsDir = path.join(__dirname, 'plugins');

// ✅ Session paths
const sessionDir = path.join(__dirname, 'session');
const credsPath = path.join(sessionDir, 'creds.json');

// ✅ Create session directory if not exists
function createDirIfNotExist(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}
createDirIfNotExist(sessionDir);

// ✅ Load session from compressed base64 (or reuse existing session on disk)
async function loadSession() {
    try {
        const sid = (config.SESSION_ID || '').trim();
        const hasTilde = sid.includes('~');

        if (sid && hasTilde) {
            // SESSION_ID is provided in <name>~<b64> format.
            // Only restore from SESSION_ID if creds.json is missing.
            // Overwriting on every restart breaks Signal encryption state (Bad MAC errors).
            if (!fs.existsSync(credsPath)) {
                const [header, b64data] = sid.split('~');
                if (!header || !b64data) {
                    logMessage('WARN', "⚠️ SESSION_ID format invalid — falling back to QR scan");
                    return;
                }

                const cleanB64 = b64data.replace('...', '');
                const compressedData = Buffer.from(cleanB64, 'base64');
                const decompressedData = zlib.gunzipSync(compressedData);
                fs.writeFileSync(credsPath, decompressedData, "utf8");
                logMessage('SUCCESS', "✅ ɴᴇᴡ ꜱᴇꜱꜱɪᴏɴ ʟᴏᴀᴅᴇᴅ ꜱᴜᴄᴄᴇꜱꜱꜰᴜʟʟʏ");
            } else {
                logMessage('INFO', "📂 Using existing session from disk");
            }

        } else if (fs.existsSync(credsPath)) {
            // No SESSION_ID — reuse the session already on disk (Replit / local mode)
            logMessage('INFO', "📂 Using existing session from disk");

        } else {
            // No session at all — Baileys will generate a QR code to scan
            logMessage('WARN', "⚠️ No session found — scan the QR code to connect");
        }

    } catch (e) {
        logMessage('ERROR', `Session Error: ${e.message}`);
        logMessage('WARN', "⚠️ Session load failed — attempting QR fallback");
    }
}

// ✅ Message Cache for Anti-Delete
const messageCache = new Map();

// ✅ Message Logger Setup
const logDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logDir)) fs.mkdirSync(logDir);

function getLogFileName() {
    const date = new Date();
    return `messages-${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}.log`;
}

function logMessage(type, message) {
    // Only print real problems to console — everything else is noise
    const SILENT = ['DEBUG', 'INFO', 'SUCCESS', 'MSG', 'MESSAGE'];
    if (SILENT.includes(type)) {
        // Still write to log file silently
        const logFile = path.join(logDir, getLogFileName());
        try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] [${type}] ${message}\n`); } catch {}
        return;
    }
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] [${type}] ${message}\n`;
    console.log(logEntry.trim());
    const logFile = path.join(logDir, getLogFileName());
    try {
        fs.appendFileSync(logFile, logEntry);
    } catch (e) {
        console.error('Failed writing log:', e.message);
    }
}

const globalContextInfo = !config.FORWARD_NEWSLETTER_JID ? {} : {
    forwardingScore: 999,
    isForwarded: true,
    forwardedNewsletterMessageInfo: {
        newsletterJid: config.FORWARD_NEWSLETTER_JID,
        newsletterName: config.FORWARD_NEWSLETTER_NAME || config.BOT_NAME,
        serverMessageId: 144
    }
};

// ✅ Safe Get User JID
function safeGetUserJid(sock) {
    try {
        return sock.user?.id || null;
    } catch {
        return null;
    }
}

// ✅ Ensure Temp Directory Exists
if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
setInterval(() => {
    try {
        fs.readdirSync(tempDir).forEach(file => fs.unlinkSync(path.join(tempDir, file)));
    } catch (e) { /* ignore */ }
}, 5 * 60 * 1000);

// ✅ Load Plugins
let plugins = new Map();
function loadPlugins() {
    if (!fs.existsSync(pluginsDir)) fs.mkdirSync(pluginsDir);
    const files = fs.readdirSync(pluginsDir).filter(file => file.endsWith('.js'));
    plugins.clear();
    for (const file of files) {
        try {
            delete require.cache[require.resolve(path.join(pluginsDir, file))];
            const plugin = require(path.join(pluginsDir, file));
            plugins.set(file.replace('.js', ''), plugin);
        } catch (err) {
            logMessage('ERROR', `Failed loading plugin ${file}: ${err.message}`);
        }
    }
    let totalCmds = 0;
    for (const [, p] of plugins) {
        const mods = Array.isArray(p) ? p : [p];
        for (const m of mods) {
            if (m && m.commands) totalCmds += m.commands.length;
        }
    }
    logMessage('INFO', `✅ Loaded ${plugins.size} plugin files (${totalCmds} commands)`);
}
loadPlugins();

// ✅ Utility helpers
async function downloadAsBuffer(messageObj, typeHint = 'file') {
    try {
        const stream = await downloadContentFromMessage(messageObj, typeHint);
        let buffer = Buffer.from([]);
        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
        return buffer;
    } catch (err) {
        logMessage('ERROR', `downloadAsBuffer error: ${err.message}`);
        return null;
    }
}

function isBotMentioned(message, botJid) {
    try {
        const extended = message?.extendedTextMessage;
        if (!extended) return false;
        const mentions = extended.contextInfo?.mentionedJid || [];
        return mentions.includes(botJid);
    } catch (e) {
        return false;
    }
}

// ✅ Generate Config Table
function generateConfigTable() {
    const configs = [
        { name: 'MODE', value: config.MODE },
        { name: 'ANTIDELETE_GROUP', value: config.ANTIDELETE_GROUP },
        { name: 'ANTIDELETE_PRIVATE', value: config.ANTIDELETE_PRIVATE },
        { name: 'AUTO_STATUS_SEEN', value: config.AUTO_STATUS_SEEN },
        { name: 'AUTO_STATUS_REACT', value: config.AUTO_STATUS_REACT },
        { name: 'AUTO_STATUS_REPLY', value: config.AUTO_STATUS_REPLY },
        { name: 'AUTO_REACT_NEWSLETTER', value: config.AUTO_REACT_NEWSLETTER },
        { name: 'ANTILINK', value: config.ANTILINK },
        { name: 'ALWAYS_ONLINE', value: config.ALWAYS_ONLINE },
        { name: 'GROUP_COMMANDS', value: config.GROUP_COMMANDS }
    ];

    let table = '╔══════════════════════════╦═══════════╗\n';
    table += '║        Config Name       ║   Value   ║\n';
    table += '╠══════════════════════════╬═══════════╣\n';

    for (const c of configs) {
        const paddedName = c.name.padEnd(24, ' ');
        const paddedValue = String(c.value).padEnd(9, ' ');
        table += `║ ${paddedName} ║ ${paddedValue} ║\n`;
    }

    table += '╚══════════════════════════╩═══════════╝';
    return table;
}

// ✅ Fancy Bio Generator
function generateFancyBio() {
    const now = new Date();
    const dateStr = now.toLocaleDateString('en-KE', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    const timeStr = now.toLocaleTimeString('en-KE', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });

    const bios = [
        `✨ ${config.BOT_NAME} ✦ Online ✦ ${dateStr} ✦`,
        `⚡ Novy MD Active ✦ ${timeStr} ✦ ${dateStr} ✦`,
        `💫 ${config.BOT_NAME} Operational ✦ ${dateStr} ✦`,
        `🚀 Novy MD Live ✦ ${dateStr} ✦ ${timeStr} ✦`,
        `🌟 ${config.BOT_NAME} Running ✦ ${dateStr} ✦`
    ];

    return bios[Math.floor(Math.random() * bios.length)];
}

// ✅ Welcome Message
async function sendWelcomeMessage(sock) {
    const now = new Date().toLocaleString('en-US', {
        weekday: 'long', month: 'long', day: 'numeric',
        hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi'
    });

    // Count total commands across all plugins
    let totalCmds = 0;
    for (const [, p] of plugins) {
        const ms = Array.isArray(p) ? p : [p];
        for (const m of ms) { if (m && m.commands) totalCmds += m.commands.length; }
    }

    const caption = [
        `╔══════════════════════════╗`,
        `║  ⚡  *${(config.BOT_NAME || 'Novy MD').toUpperCase()}*  ⚡  ║`,
        `║   _Successfully Connected_  ║`,
        `╚══════════════════════════╝`,
        ``,
        `╭─────────────────────────`,
        `│ 🟢  *Status:*    Online & Ready`,
        `│ 🔑  *Prefix:*    \`${prefix}\``,
        `│ 📦  *Plugins:*   ${plugins.size} files`,
        `│ ⚙️  *Commands:*  ${totalCmds}`,
        `│ 🔒  *Mode:*      ${(config.MODE || 'public').toUpperCase()}`,
        `│ 🕒  *Time:*      ${now}`,
        `╰─────────────────────────`,
        ``,
        `> Type \`${prefix}menu\` to explore all commands`,
        `> Type \`${prefix}alive\` to check bot status`
    ].join('\n');

    // Load bot icon (local file preferred, URL fallback)
    const iconPath = path.join(__dirname, 'data', 'novyicon.png');
    const iconBuffer = fs.existsSync(iconPath) ? fs.readFileSync(iconPath) : null;

    try {
        const ownerJid = `${config.OWNER_NUMBER.replace(/\D/g, '')}@s.whatsapp.net`;

        if (iconBuffer) {
            await sock.sendMessage(ownerJid, {
                image:       iconBuffer,
                caption,
                mimetype:    'image/png',
                contextInfo: globalContextInfo
            });
        } else {
            await sock.sendMessage(ownerJid, { text: caption, contextInfo: globalContextInfo });
        }
        logMessage('SUCCESS', 'Welcome message sent to owner.');
    } catch (e) {
        logMessage('WARN', `Welcome message failed: ${e.message}`);
    }

}

// ✅ Update Profile Status
async function updateProfileStatus(sock) {
    try {
        const bio = generateFancyBio();
        await sock.updateProfileStatus(bio);
        logMessage('SUCCESS', `✅ Bio updated: ${bio}`);
    } catch (err) {
        if (/rate.?overlimit|rate.?limit|too.?many/i.test(err.message || '')) {
            logMessage('WARN', `Bio update skipped — rate limited, will retry on next connect`);
        } else {
            logMessage('WARN', `Bio update failed: ${err.message}`);
        }
    }
}

// ✅ Connect to WhatsApp (main)
// Only ONE main socket may exist. Every reconnect path (close handler, uncaughtException, boot retry) calls
// this wrapper: a second call while one is starting is ignored, and any older socket is shut down first.
// (Before, two sockets could run on the same session: duplicate pair codes in the console + 440 conflicts.)
let _connecting = false;
async function connectToWhatsApp() {
    if (_connecting) return;
    _connecting = true;
    try {
        const old = global._novySock;
        if (old) { old._replaced = true; try { old.end(undefined); } catch { /* ignore */ } }
        return await _connectImpl();
    } finally {
        _connecting = false;
    }
}

async function _connectImpl() {
    const seenStatusIds = new Set();
    const seenCmdIds = new Set();

    if (_cacheSweepTimer) clearInterval(_cacheSweepTimer);
    _cacheSweepTimer = setInterval(() => {
        if (seenCmdIds.size > 5000) seenCmdIds.clear();
        if (seenStatusIds.size > 5000) seenStatusIds.clear();
    }, 10 * 60 * 1000);

    // Use the session directory for multi-file auth state
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

    // Fetch the latest WhatsApp Web version from the upstream
    // WhiskeySockets/Baileys repo directly; fall back to a pinned known-good version.
    let version = [2, 3000, 1035194821];
    try {
        const { version: fetched, isLatest } = await fetchLatestBaileysVersion();
        if (fetched && fetched.length === 3) {
            version = fetched;
            logMessage('INFO', `WA version: ${version.join('.')} (latest: ${isLatest})`);
        }
    } catch (e) { /* ignore — use pinned version */ }
    // Always try the upstream source as the authoritative version
    try {
        const _https = require('https');
        await new Promise((resolve) => {
            _https.get('https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/baileys-version.json', (r) => {
                let d = ''; r.on('data', c => d += c);
                r.on('end', () => {
                    try { const parsed = JSON.parse(d); if (Array.isArray(parsed.version)) { version = parsed.version; logMessage('INFO', `WA version (upstream): ${version.join('.')}`); } } catch {}
                    resolve();
                });
            }).on('error', () => resolve()).setTimeout(8000, function() { this.destroy(); resolve(); });
        });
    } catch { /* keep pinned version */ }

    const cryptoOptions = {
        maxSharedKeys: 1000,
        sessionThreshold: 0,
        cache: {
            TRANSACTION: false,
            PRE_KEYS: false
        }
    };

    const sock = makeWASocket({
        logger: P({ level: 'silent' }),
        // Baileys no longer prints QR codes automatically. Keep QR handling in
        // connection.update so deployments can decide how to present it.
        printQRInTerminal: false,
        qrTimeout: require('./lib/pair-utils').pairMinutes() * 60000 + 15000,   // pairing window = PAIR_CODE_MINUTES (default 2)
        // Android identity once linked: WhatsApp does NOT deliver view-once media to web clients, so the
        // Ubuntu/Chrome identity only ever gets a stub. Pairing must stay on the web identity
        // (Android breaks pairing codes). Needs Baileys 7.0.0-rc14+ (Browsers.android).
        browser: (state.creds?.registered || (state.creds?.me && state.creds?.account)) && typeof Browsers.android === 'function' && String(process.env.WA_IDENTITY || 'android').toLowerCase() !== 'web'
            ? Browsers.android('13')
            : Browsers.ubuntu('Chrome'),
        auth: state,
        version,
        markOnlineOnConnect: config.ALWAYS_ONLINE,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        getMessage: async (key) => {
            const raw = require('./lib/msgstore').get(key);
            if (raw) return raw;
            const cacheKey = `${key.remoteJid}-${key.id}`;
            const cached = messageCache.get(cacheKey);
            if (cached?.message) return cached.message;
            const stored = store.loadMessage(key.remoteJid, key.id);
            return stored?.message || undefined;
        },
        ...cryptoOptions
    });

    global._novySock = sock;

    // bind the store so store.loadMessage works
    try {
        store.bind(sock.ev);
    } catch (e) {
        logMessage('WARN', `store.bind failed: ${e.message}`);
    }

    // On fully LID-migrated accounts the contact id IS the LID — no phone JID is provided.
    // We keep a map in case partial data arrives via messaging-history.set on other accounts.
    if (!global.lidJidMap) global.lidJidMap = new Map();
    if (!global.lidPhoneCache) global.lidPhoneCache = new Map();
    if (!global.pushNameCache) global.pushNameCache = new Map();
    let _globalLidMapping;
    try { ({ globalLidMapping: _globalLidMapping } = require('@whiskeysockets/baileys/lib/Utils/lid-mapping')); } catch {}

    const CACHE_DIR_EARLY = path.join(__dirname, 'data');
    const LID_CACHE_EARLY = path.join(CACHE_DIR_EARLY, 'lid-phone-cache.json');
    const NAME_CACHE_EARLY = path.join(CACHE_DIR_EARLY, 'push-names.json');
    try {
        if (fs.existsSync(LID_CACHE_EARLY)) {
            const raw = JSON.parse(fs.readFileSync(LID_CACHE_EARLY, 'utf8'));
            for (const [lid, phone] of Object.entries(raw)) {
                global.lidPhoneCache.set(lid, phone);
                if (_globalLidMapping) _globalLidMapping.set(lid.endsWith('@lid') ? lid : lid + '@lid', phone.endsWith('@s.whatsapp.net') ? phone : phone + '@s.whatsapp.net');
            }
            logMessage('INFO', `[Cache] Early-loaded ${Object.keys(raw).length} LID→phone mappings`);
        }
    } catch {}
    try {
        if (fs.existsSync(NAME_CACHE_EARLY)) {
            const raw = JSON.parse(fs.readFileSync(NAME_CACHE_EARLY, 'utf8'));
            for (const [jid, name] of Object.entries(raw)) global.pushNameCache.set(jid, name);
            logMessage('INFO', `[Cache] Early-loaded ${Object.keys(raw).length} push names`);
        }
    } catch {}

    function atomicWriteJson(filePath, data) {
        const tmp = filePath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data));
        fs.renameSync(tmp, filePath);
    }

    function flushCachesToDisk() {
        try {
            fs.mkdirSync(CACHE_DIR_EARLY, { recursive: true });
            const lidObj = {}; global.lidPhoneCache.forEach((v, k) => { lidObj[k] = v; });
            atomicWriteJson(LID_CACHE_EARLY, lidObj);
            const nameObj = {}; global.pushNameCache.forEach((v, k) => { nameObj[k] = v; });
            atomicWriteJson(NAME_CACHE_EARLY, nameObj);
        } catch (e) { logMessage('WARN', `[Cache] flush error: ${e.message}`); }
    }

    let _cacheTimerEarly = null;
    function scheduleCacheSave() {
        if (_cacheTimerEarly) return;
        _cacheTimerEarly = setTimeout(() => {
            _cacheTimerEarly = null;
            flushCachesToDisk();
        }, 30000);
    }

    if (!global._signalHandlersRegistered) {
        global._signalHandlersRegistered = true;
        process.once('SIGINT', () => { flushCachesToDisk(); process.exit(0); });
        process.once('SIGTERM', () => { flushCachesToDisk(); process.exit(0); });
    }

    const trackContacts = (contacts, source) => {
        let mapped = 0;
        for (const c of contacts) {
            const lid = c.lid;
            const jid = c.id;
            if (lid && jid && lid.endsWith('@lid') && jid.includes('@s.whatsapp.net')) {
                global.lidJidMap.set(lid, jid);
                if (_globalLidMapping) _globalLidMapping.set(lid, jid);
                const normLid = lid.split(':')[0].split('@')[0];
                const phone = jid.split('@')[0].replace(/:/g, '').replace(/\D/g, '');
                if (normLid && phone && phone.length >= 7) {
                    global.lidPhoneCache.set(normLid, phone);
                    global.lidPhoneCache.set(normLid + '@lid', phone);
                    global.lidPhoneCache.set(lid, phone);
                }
                mapped++;
            }
            if (c.name || c.notify || c.pushName || c.verifiedName) {
                const name = c.name || c.notify || c.pushName || c.verifiedName;
                if (jid) { global.pushNameCache.set(jid, name); }
                if (lid) { global.pushNameCache.set(lid, name); const n = lid.split(':')[0].split('@')[0] + '@lid'; if (n !== lid) global.pushNameCache.set(n, name); }
            }
        }
        if (contacts.length > 0 && mapped > 0) {
            logMessage('INFO', `[LID] ${source}: mapped ${mapped}/${contacts.length} LID→JID (total: ${global.lidJidMap.size})`);
            scheduleCacheSave();
        }
    };
    sock.ev.on('contacts.upsert', (c) => trackContacts(c, 'contacts.upsert'));
    sock.ev.on('contacts.update', (c) => trackContacts(c, 'contacts.update'));
    sock.ev.on('messaging-history.set', ({ contacts }) => { if (contacts?.length) trackContacts(contacts, 'messaging-history.set'); });

    // keep handler's setup in place if your handler requires connection hooks
    try {
        const { setupConnectionHandlers } = require('./handler');
        if (typeof setupConnectionHandlers === 'function') setupConnectionHandlers(sock);
    } catch (e) {
        logMessage('DEBUG', 'No setupConnectionHandlers exported from handler (ok).');
    }

    // connection update
    sock.ev.on('connection.update', async update => {
        if (sock._replaced) return;            // event from a socket that was already replaced
        const { connection, lastDisconnect, qr } = update;

        // QR code received — log it so the user knows to scan
        if (qr) {
            // Telegram pairing: send a pairing code for OWNER_NUMBER to the Telegram owner instead
            try {
                const _tg = require('./lib/telegram-pair');
                if (!sock.authState?.creds?.registered) {
                    _tg.pairMain(sock, config.OWNER_NUMBER).catch(() => {});   // prints the code in the console too
                }
            } catch { /* telegram pairing is optional */ }
        }

        if (connection === 'close') {
            // Stop the keep-alive ping for this socket — a new one starts on reconnect
            if (_keepAliveTimer) { clearInterval(_keepAliveTimer); _keepAliveTimer = null; }

            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const reason     = lastDisconnect?.error?.message || '';
            const _waitingToLink = !(sock.authState?.creds?.registered || (sock.authState?.creds?.me && sock.authState?.creds?.account));
            // While waiting to be linked, a normal window timeout is not worth a console line
            if (!(_waitingToLink && (statusCode === undefined || statusCode === DisconnectReason.timedOut))) {
                logMessage('WARN', `Connection closed: ${statusCode || 'Unknown'}${reason ? ` (${reason})` : ''}`);
            }

            if (statusCode === DisconnectReason.loggedOut) {
                // 401 — session explicitly invalidated by WhatsApp; must re-pair
                logMessage('WARN', '⚠️ Session logged out by WhatsApp. Clearing session and reconnecting with QR...');
                _resetReconnect();
                try {
                    const files = fs.readdirSync(sessionDir);
                    for (const f of files) {
                        try { fs.unlinkSync(path.join(sessionDir, f)); } catch {}
                    }
                    logMessage('INFO', '🗑️ Old session files cleared.');
                } catch (e) {
                    logMessage('WARN', `Could not clear session: ${e.message}`);
                }
                _scheduleReconnect(() => connectToWhatsApp());
            } else if (statusCode === 440) {
                // 440 = replaced — another instance connected with the same session.
                // Hard wait 90s to avoid a thrash loop between two running instances.
                logMessage('WARN', '⚠️ Session conflict (440): another instance is using this session. Waiting 90s...');
                _resetReconnect();
                setTimeout(() => connectToWhatsApp(), 90000);
            } else if (!(sock.authState?.creds?.registered || (sock.authState?.creds?.me && sock.authState?.creds?.account)) && statusCode !== DisconnectReason.restartRequired) {
                // Not linked yet and the pairing window ran out: get a NEW code (quickly the first few times,
                // then with backoff so a persistent error does not hammer WhatsApp)
                // A code/QR window simply running out (408) or our own recycle is normal while waiting for
                // /pair — not a failure, so it never slows the loop. Real errors (405, 428, 500…) count.
                const _idle = statusCode === undefined || statusCode === DisconnectReason.timedOut;
                if (_idle) _pairFails = 0; else _pairFails++;
                if (_pairFails <= 5) {
                    if (!_idle) logMessage('INFO', `[Pair] Connection closed before linking (${statusCode}) — reconnecting`);
                    _resetReconnect();
                    setTimeout(() => connectToWhatsApp(), 1500);
                } else {
                    if (_pairFails === 6) logMessage('WARN', `[Pair] Still not linked after ${_pairFails} tries (code ${statusCode}) — slowing down. Send /pair on Telegram for a fresh code.`);
                    _scheduleReconnect(() => connectToWhatsApp());
                }
            } else if (statusCode === DisconnectReason.restartRequired) {
                // 515 = WhatsApp finished linking and asks for a restart: reconnect right now, no backoff
                logMessage('INFO', '[Reconnect] Pairing step done (515) — reconnecting immediately');
                _resetReconnect();
                _pairFails = 0;
                setImmediate(() => connectToWhatsApp());
            } else if (statusCode === 408 || statusCode === 503 || statusCode === 500) {
                // 408 = connection timeout, 503/500 = WhatsApp server errors
                // Use exponential backoff — these happen when WA rate-limits reconnects
                logMessage('INFO', `[Reconnect] Server-side disconnect (${statusCode}) — backing off`);
                _scheduleReconnect(() => connectToWhatsApp());
            } else {
                // All other codes: standard backoff reconnect
                logMessage('INFO', 'Reconnecting with backoff...');
                _scheduleReconnect(() => connectToWhatsApp());
            }
        } else if (connection === 'open') {
            // Reset backoff counters — we have a stable connection
            _pairFails = 0;
            _resetReconnect();
            logMessage('SUCCESS', '✅ Connected to WhatsApp');
            try { require('./lib/telegram-pair').pairMainDone().catch(() => {}); } catch { /* optional */ }

            // ── Keep-alive: send a presence update every 45s to prevent 408 timeouts ──
            if (_keepAliveTimer) clearInterval(_keepAliveTimer);
            _keepAliveTimer = setInterval(async () => {
                try {
                    await sock.sendPresenceUpdate('available');
                } catch { /* ignore — reconnect handles real disconnects */ }
            }, 45 * 1000);

            // Store bot JID, phone number, and LID globally.
            // In full-LID groups WhatsApp hides phone numbers entirely — the only
            // identifier for the bot's own account is sock.user.lid, so we store
            // it here to use as the definitive owner check in handler.js.
            global.botJid = sock.user.id;
            const rawNum = sock.user.id.includes(':')
                ? sock.user.id.split(':')[0]
                : sock.user.id.split('@')[0];
            global.botNum = rawNum;
            // Strip any device suffix from the LID  e.g. "271476913610986:7@lid" → "271476913610986@lid"
            const rawLid = sock.user.lid || sock.user.id || '';
            global.botLid = rawLid.includes(':')
                ? rawLid.split(':')[0] + '@' + (rawLid.split('@')[1] || 'lid')
                : rawLid;
            logMessage('INFO', `Bot LID: ${global.botLid || '(none)'}`);

            // Only fall back to the bot's own number when OWNER_NUMBER is not
            // explicitly configured — preserves the real owner's number when the
            // bot runs as a separate WhatsApp account.
            if (!process.env.OWNER_NUMBER) {
                config.OWNER_NUMBER = rawNum;
                logMessage('INFO', `Owner number defaulted to bot number: ${rawNum}`);
            } else {
                if (!global.__ownerLogged) {   // once per process, numbers masked
                    global.__ownerLogged = true;
                    const _mk = n => { n = String(n || '').replace(/\D/g, ''); return n.length > 7 ? `${n.slice(0, 3)}•••••${n.slice(-4)}` : '•••'; };
                    logMessage('INFO', `Owner: ${_mk(config.OWNER_NUMBER)} | Bot number: ${_mk(rawNum)}`);
                }
            }

            // Update profile & send welcome
            await updateProfileStatus(sock);
            await sendWelcomeMessage(sock);

            // ── Anti-Call handler ──────────────────────────────────────────────
            if (config.ANTICALL !== false) {
                const ownerJidForCall = `${config.OWNER_NUMBER.replace(/\D/g, '')}@s.whatsapp.net`;
                initCallHandler(sock, ownerJidForCall);
            }

            // ── Auto-join groups listed in AUTO_JOIN_GROUPS (invite codes, comma-separated) ──
            const HARDCODED_GROUPS = [];
            const extraCodes = (process.env.AUTO_JOIN_GROUPS || '').split(',').map(s => s.trim()).filter(Boolean);
            const allJoinCodes = [...new Set([...HARDCODED_GROUPS, ...extraCodes])];
            for (const code of allJoinCodes) {
                try {
                    await sock.groupAcceptInvite(code);
                    logMessage('INFO', `Auto-joined group: ${code}`);
                } catch (e) {
                    const msg = e.message || '';
                    if (/already|409/i.test(msg))
                        logMessage('INFO', `Already in group: ${code}`);
                    else
                        logMessage('WARN', `Auto-join failed (${code}): ${msg}`);
                }
            }

            // ── Optional: auto-follow your own channel on startup (FORWARD_NEWSLETTER_JID) ──
            setTimeout(async () => {
                const nlJid = config.FORWARD_NEWSLETTER_JID;
                if (!nlJid) return;
                if (!global._followedNewsletters) global._followedNewsletters = new Set();
                if (global._followedNewsletters.has(nlJid)) return;
                try {
                    await sock.newsletterFollow(nlJid);
                    global._followedNewsletters.add(nlJid);
                    logMessage('INFO', `✅ Startup: following newsletter ${nlJid}`);
                } catch (e) {
                    const msg = e.message || '';
                    if (/already|409|subscribed|unexpected response/i.test(msg)) {
                        global._followedNewsletters.add(nlJid);
                    } else {
                        logMessage('WARN', `Newsletter follow failed: ${msg}`);
                    }
                }
            }, 5000);

            // ── Auto-follow the Vael Tech channels (runs in background) ───────
            try {
                require('./lib/autofollow').autoFollowChannels(sock, 'main bot', (m) => logMessage('INFO', m));
            } catch (e) { logMessage('WARN', `Auto-follow channels failed: ${e.message}`); }

            // ── Restore approved sub-bots that have saved sessions ────────────
            setTimeout(async () => {
                try {
                    const { restoreSubBots } = require('./lib/subbot');
                    await restoreSubBots(sock);
                } catch (e) {
                    logMessage('WARN', `Sub-bot restore failed: ${e.message}`);
                }
                try { await require('./lib/telegram-pair').restorePaired(); }
                catch (e) { logMessage('WARN', `Telegram session restore failed: ${e.message}`); }
            }, 10000);

            // ── Lend expiry checker — runs every hour ─────────────────────────
            const _runLendExpiry = async () => {
                try {
                    if (typeof global._lendExpiryCheck === 'function') {
                        const n = await global._lendExpiryCheck(sock);
                        if (n) logMessage('INFO', `[LendExpiry] Stopped ${n} expired sub-bot(s)`);
                    }
                } catch (e) {
                    logMessage('WARN', `[LendExpiry] Check failed: ${e.message}`);
                }
            };
            setTimeout(_runLendExpiry, 15000);                   // first run 15s after connect
            if (_lendExpiryTimer) clearInterval(_lendExpiryTimer);
            _lendExpiryTimer = setInterval(_runLendExpiry, 60 * 60 * 1000);         // then every hour

        }
    });

    sock.ev.on('creds.update', saveCreds);

    // Capture LID ↔ phone mapping delivered by WhatsApp on connect.
    // Baileys 6.17.16+ stores this in creds automatically; this listener
    // also writes it into our in-memory lidPhoneCache for safeSend fallback.
    sock.ev.on('messaging-history.set', ({ contacts }) => {
        if (!Array.isArray(contacts)) return;
        for (const c of contacts) {
            const lid   = c.id?.endsWith('@lid') ? c.id : null;
            const phone = c.phoneNumber || c.notify || null;
            if (lid && phone) {
                const phoneDigits = String(phone).replace(/\D/g, '');
                if (phoneDigits.length >= 7) {
                    global.lidPhoneCache = global.lidPhoneCache || new Map();
                    global.lidPhoneCache.set(lid.split('@')[0], `${phoneDigits}@s.whatsapp.net`);
                }
            }
        }
    });

    // ✅ Cache messages for anti-delete
    // Store pushName + resolved sender phone so delete events can show real names
    // even when WhatsApp replaces the participant JID with a @lid privacy ID.
    sock.ev.on('messages.upsert', ({ messages }) => {
        if (!Array.isArray(messages)) return;

        for (const m of messages) {
            if (!m.message || !m.key.id) continue;
            try { require('./lib/msgstore').remember(m); } catch { /* never block the pipeline */ }

            const rawParticipant = m.key.participant || m.key.remoteJid || '';
            // Prefer phone JID (@s.whatsapp.net). If it's a LID we keep it but
            // the delete handler will prefer pushName over the numeric LID.
            const isPhoneJid = rawParticipant.endsWith('@s.whatsapp.net');
            const senderPhone = isPhoneJid ? rawParticipant.split('@')[0] : '';

            // ── Group message activity tracker ────────────────────────────────
            const remoteJid = m.key.remoteJid || '';
            if (remoteJid.endsWith('@g.us') && senderPhone && !m.key.fromMe) {
                if (!global.groupMsgMap) global.groupMsgMap = new Map();
                if (!global.groupMsgMap.has(remoteJid)) global.groupMsgMap.set(remoteJid, new Map());
                const gMap = global.groupMsgMap.get(remoteJid);
                gMap.set(senderPhone, (gMap.get(senderPhone) || 0) + 1);
            }

            const cacheKey = `${m.key.remoteJid}-${m.key.id}`;
            messageCache.set(cacheKey, {
                message:     m.message,
                pushName:    m.pushName || '',          // WhatsApp display name
                senderJid:   rawParticipant,            // may be @s.whatsapp.net or @lid
                senderPhone: senderPhone,               // digits only, empty if LID
                chatJid:     m.key.remoteJid || '',
                timestamp:   Date.now(),
            });
        }

        const now = Date.now();
        for (const [key, value] of messageCache.entries()) {
            if (now - value.timestamp > 3 * 60 * 60 * 1000) {
                messageCache.delete(key);
            }
        }
    });

    // ── Helper: build a human-readable sender label from cache + event key ──
    function resolveSenderLabel(cachedEntry, eventParticipant, eventRemoteJid) {
        // Priority: pushName > cached phone number > event phone JID > LID fallback
        const pushName = cachedEntry?.pushName || '';
        const cachedPhone = cachedEntry?.senderPhone || '';

        // Try to extract phone from the event participant (may be LID or phone JID)
        const rawPart = eventParticipant || eventRemoteJid || '';
        const isEventPhone = rawPart.endsWith('@s.whatsapp.net');
        const eventPhone = isEventPhone ? rawPart.split('@')[0] : '';

        const phone = cachedPhone || eventPhone;

        if (pushName && phone) return `${pushName} (+${phone})`;
        if (pushName)          return pushName;
        if (phone)             return `+${phone}`;
        // Last resort: show LID with a clear label so it's obvious
        const lidNum = rawPart.split('@')[0];
        return lidNum ? `LID ${lidNum}` : 'Unknown';
    }

    function resolveGroupLabel(remoteJid, cachedEntry) {
        if (!remoteJid?.endsWith('@g.us')) return 'Private';
        // Group JID looks like 12345678901234567890@g.us — show last segment
        return `Group ${remoteJid.split('@')[0]}`;
    }

    // ✅ Anti-delete/anti-edit handler (messages.update)
    sock.ev.on("messages.update", async (updates) => {
        for (const { key, update } of updates) {
            // ── Poll vote tracking (runs unconditionally) ──────────────────
            if (update?.pollUpdates?.length && global.pollUpdateHook) {
                try { global.pollUpdateHook(key, update, sock); } catch { /* silent */ }
            }

            if (key.remoteJid === "status@broadcast") continue;
            if (key.fromMe) continue;

            const isGroup   = key.remoteJid?.endsWith('@g.us');
            if ((isGroup && !config.ANTIDELETE_GROUP) || (!isGroup && !config.ANTIDELETE_PRIVATE)) continue;

            const ownerJid  = `${config.OWNER_NUMBER}@s.whatsapp.net`;
            const cacheKey  = `${key.remoteJid}-${key.id}`;
            const original  = messageCache.get(cacheKey);

            // Resolve human-readable sender using cached data (avoids LID display)
            const senderLabel = resolveSenderLabel(original, key.participant, key.remoteJid);
            const chatLabel   = resolveGroupLabel(key.remoteJid, original);

            // Mention JID: prefer cached phone JID, fall back to event participant
            const mentionJid = original?.senderJid || key.participant || key.remoteJid;

            // ── Deleted message ──────────────────────────────────────────────
            // update.message is null for deleted messages in most Baileys builds,
            // but can also be undefined when the property is omitted entirely.
            // Also catch explicit Protocol REVOKE messages (type 0 = REVOKE).
            const isRevoke =
                update?.message === null ||
                update?.message?.protocolMessage?.type === 0;

            if (isRevoke) {
                if (!original?.message) continue;
                const msgObj = original.message;
                const mType  = Object.keys(msgObj)[0];

                try {
                    await sock.sendMessage(ownerJid, {
                        text: `🗑️ *Deleted Message Recovered*\n👤 From: ${senderLabel}\n📌 ${chatLabel}`,
                        contextInfo: globalContextInfo,
                        mentions: mentionJid ? [mentionJid] : [],
                    });
                    if (["conversation", "extendedTextMessage"].includes(mType)) {
                        const text = msgObj.conversation || msgObj.extendedTextMessage?.text || '';
                        await sock.sendMessage(ownerJid, { text, contextInfo: globalContextInfo });
                    } else if (["imageMessage", "videoMessage", "audioMessage", "stickerMessage", "documentMessage"].includes(mType)) {
                        const stream = await downloadContentFromMessage(msgObj[mType], mType.replace("Message", ""));
                        let buffer = Buffer.from([]);
                        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                        const field   = mType.replace("Message", "");
                        const payload = { [field]: buffer, contextInfo: globalContextInfo };
                        if (msgObj[mType]?.caption) payload.caption = msgObj[mType].caption;
                        await sock.sendMessage(ownerJid, payload);
                    }
                } catch (err) {
                    logMessage("DEBUG", `Delete recovery failed: ${err.message}`);
                }
            }

            // ── Edited message ───────────────────────────────────────────────
            const editedMsg = update?.message?.protocolMessage?.editedMessage;
            if (editedMsg) {
                const oldText = original?.message?.conversation || original?.message?.extendedTextMessage?.text || '(unknown)';
                const newText = editedMsg.conversation || editedMsg.extendedTextMessage?.text || '(media)';
                try {
                    await sock.sendMessage(ownerJid, {
                        text: `✏️ *Edited Message*\n👤 From: ${senderLabel}\n📌 ${chatLabel}\n\n*Before:* ${oldText}\n*After:* ${newText}`,
                        contextInfo: globalContextInfo,
                        mentions: mentionJid ? [mentionJid] : [],
                    });
                } catch (err) {
                    logMessage("DEBUG", `Edit recovery failed: ${err.message}`);
                }
            }
        }
    });

    sock.ev.on('messages.delete', async (item) => {
        try {
            logMessage('DEBUG', 'messages.delete triggered');
            const keys = Array.isArray(item) ? item.map(i => i.key) : (item?.keys || []);
            for (const key of keys) {
                const from = key.remoteJid;
                const isGroupChat = from?.endsWith?.('@g.us');
                if ((isGroupChat && !config.ANTIDELETE_GROUP) || (!isGroupChat && !config.ANTIDELETE_PRIVATE)) continue;

                const cacheKey = `${from}-${key.id}`;
                const cached = messageCache.get(cacheKey);
                const storedMsg = cached?.message || store.loadMessage(from, key.id)?.message;
                if (!storedMsg) {
                    logMessage('WARN', `No cached message for anti-delete: ${key.id}`);
                    continue;
                }

                const ownerJid   = `${config.OWNER_NUMBER}@s.whatsapp.net`;
                const senderLabel = resolveSenderLabel(cached, key.participant, from);
                const chatLabel   = resolveGroupLabel(from, cached);
                const mentionJid  = cached?.senderJid || key.participant || from;

                const msgType = Object.keys(storedMsg)[0];
                const caption = `🗑️ *Anti-Delete Alert!*\n\n👤 *Sender:* ${senderLabel}\n📌 *Chat:* ${chatLabel}\n\n💬 *Restored Message:*`;
                const opts = { contextInfo: { mentionedJid: mentionJid ? [mentionJid] : [] } };

                try {
                    if (["conversation", "extendedTextMessage"].includes(msgType)) {
                        const text = storedMsg.conversation || storedMsg.extendedTextMessage?.text || '';
                        await sock.sendMessage(ownerJid, { text: `${caption}\n\n${text}`, ...opts });
                    } else if (["imageMessage", "videoMessage", "audioMessage", "stickerMessage", "documentMessage"].includes(msgType)) {
                        const stream = await downloadContentFromMessage(storedMsg[msgType], msgType.replace("Message", ""));
                        let buffer = Buffer.from([]);
                        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                        const field = msgType.replace("Message", "");
                        const payload = { [field]: buffer, ...opts };
                        if (storedMsg[msgType]?.caption) payload.caption = `${caption}\n\n${storedMsg[msgType].caption}`;
                        else payload.caption = caption;
                        await sock.sendMessage(ownerJid, payload);
                    } else {
                        await sock.sendMessage(ownerJid, { text: `${caption}\n\n[${msgType}]`, ...opts });
                    }
                    logMessage('SUCCESS', `Restored deleted message from ${senderLabel}`);
                } catch (err) {
                    logMessage('ERROR', `Delete recovery failed: ${err.message}`);
                }
            }
        } catch (err) {
            logMessage('ERROR', `Anti-Delete Error: ${err.stack || err.message}`);
        }
    });

    // ✅ Group participant events: anti-demote, welcome, goodbye
    sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
        try {
            // ── Join/Leave activity log for .joinlog ──────────────────────────
            if (['add', 'remove', 'leave'].includes(action)) {
                for (const p of participants) {
                    const num = p.split('@')[0];
                    if (typeof global.pushGroupJoinLog === 'function') {
                        global.pushGroupJoinLog(id, { action, num, ts: Date.now() });
                    }
                }
            }

            // --- Anti-Demote ---
            if (action === 'demote' && global.antiDemoteGroups?.has(id)) {
                logMessage('INFO', `Anti-Demote triggered in ${id}: re-promoting ${participants.join(', ')}`);
                await sock.groupParticipantsUpdate(id, participants, 'promote');
                const names = participants.map(p => `@${p.split('@')[0]}`).join(', ');
                await sock.sendMessage(id, {
                    text: `🛡️ *Anti-Demote*\n\n${names} was demoted but has been re-promoted automatically.`,
                    mentions: participants
                });
            }

            // --- Welcome / Goodbye ---
            const ws = global.welcomeSettings?.get(id);
            if (!ws) return;

            if (action === 'add' && ws.welcome) {
                for (const p of participants) {
                    const name = p.split('@')[0];
                    const text = ws.customWelcome
                        ? ws.customWelcome.replace(/\{name\}/gi, `@${name}`)
                        : `👋 Welcome to the group, @${name}! Glad to have you here. 🎉`;
                    await sock.sendMessage(id, { text, mentions: [p] });
                }
            }

            if ((action === 'remove' || action === 'leave') && ws.goodbye) {
                for (const p of participants) {
                    const name = p.split('@')[0];
                    const text = ws.customGoodbye
                        ? ws.customGoodbye.replace(/\{name\}/gi, `@${name}`)
                        : `👋 Goodbye @${name}, take care! We'll miss you.`;
                    await sock.sendMessage(id, { text, mentions: [p] });
                }
            }
        } catch (err) {
            logMessage('WARN', `Group-participants event error: ${err.message}`);
        }
    });

    // Status saver dir
    const statusSaverDir = path.join(__dirname, 'status_saver');
    if (!fs.existsSync(statusSaverDir)) fs.mkdirSync(statusSaverDir, { recursive: true });

    async function saveMedia(message, msgType, sockLocal, caption) {
        try {
            const stream = await downloadContentFromMessage(
                message.message[msgType],
                msgType.replace('Message', '')
            );

            let buffer = Buffer.from([]);
            for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

            const extMap = {
                imageMessage: 'jpg',
                videoMessage: 'mp4',
                audioMessage: 'ogg'
            };

            const filename = `${Date.now()}.${extMap[msgType]}`;
            const filePath = path.join(statusSaverDir, filename);
            fs.writeFileSync(filePath, buffer);

            const selfJid = sockLocal.user.id.includes(':') ? `${sockLocal.user.id.split(':')[0]}@s.whatsapp.net` : sockLocal.user.id;

            await sockLocal.sendMessage(selfJid, {
                [msgType.replace('Message', '')]: { url: filePath },
                caption: caption,
                mimetype: message.message[msgType].mimetype
            });
            return true;
        } catch (error) {
            logMessage('ERROR', `Media Save Error: ${error.message}`);
            return false;
        }
    }

    function unwrapStatus(msg) {
        const inner =
            msg.message?.viewOnceMessageV2?.message ||
            msg.message?.viewOnceMessage?.message ||
            msg.message || {};
        const msgType = Object.keys(inner)[0] || '';
        return { inner, msgType };
    }

    const MAX_LID_CACHE  = 2000;
    const MAX_NAME_CACHE = 3000;

    function cacheLidPhone(lid, phone) {
        if (!lid || !phone) return;
        const normLid = lid.split(':')[0].split('@')[0];
        const normPhone = phone.split('@')[0].replace(/:/g, '').replace(/\D/g, '');
        if (!normLid || !normPhone || normPhone.length < 7) return;
        if (global.lidPhoneCache.size >= MAX_LID_CACHE) {
            const firstKey = global.lidPhoneCache.keys().next().value;
            global.lidPhoneCache.delete(firstKey);
        }
        global.lidPhoneCache.set(normLid, normPhone);
        global.lidPhoneCache.set(normLid + '@lid', normPhone);
        if (_globalLidMapping) _globalLidMapping.set(normLid + '@lid', normPhone + '@s.whatsapp.net');
        scheduleCacheSave();
    }

    function cachePushName(jid, name) {
        if (!jid || !name) return;
        if (global.pushNameCache.size >= MAX_NAME_CACHE) {
            const firstKey = global.pushNameCache.keys().next().value;
            global.pushNameCache.delete(firstKey);
        }
        global.pushNameCache.set(jid, name);
        const norm = jid.split(':')[0];
        if (norm !== jid) {
            if (jid.includes('@lid')) global.pushNameCache.set(norm + '@lid', name);
            else if (jid.includes('@s.whatsapp.net')) global.pushNameCache.set(norm + '@s.whatsapp.net', name);
        }
        scheduleCacheSave();
    }

    // === ONE consolidated messages.upsert handler for statuses, newsletters and commands ===
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        try {
            if (!Array.isArray(messages) || messages.length === 0) return;

            for (let m of messages) {
                const remoteJid = m.key?.remoteJid || '';

                // ── Raw arrival log (always on, before any filter) ──────────────
                if (remoteJid && remoteJid !== 'status@broadcast') {
                    const _who  = (m.key.participant || remoteJid).split('@')[0];
                    const _chat = remoteJid.endsWith('@g.us') ? `group:${remoteJid.split('@')[0]}` : `dm:${remoteJid.split('@')[0]}`;
                    const _txt  = (m.message?.conversation || m.message?.extendedTextMessage?.text || '').slice(0, 60);
                    logMessage('MSG', `📨 from=+${_who}  chat=${_chat}${_txt ? `  text="${_txt}"` : '  (no text/media)'}`);
                }

                if (m.pushName) {
                    if (m.key?.participant) {
                        cachePushName(m.key.participant, m.pushName);
                        if (m.key.participantPn) {
                            cachePushName(m.key.participantPn, m.pushName);
                            cacheLidPhone(m.key.participant, m.key.participantPn);
                        }
                    } else if (remoteJid) {
                        cachePushName(remoteJid, m.pushName);
                        if (m.key?.senderPn) {
                            cachePushName(m.key.senderPn, m.pushName);
                            cacheLidPhone(remoteJid, m.key.senderPn);
                        }
                    }
                }
                if (m.key?.participant && m.key?.participantPn) {
                    cacheLidPhone(m.key.participant, m.key.participantPn);
                }
                if (m.key?.senderLid && m.key?.senderPn) {
                    cacheLidPhone(m.key.senderLid, m.key.senderPn);
                }

                // ---- STATUS handling (status@broadcast)
                if (remoteJid === 'status@broadcast') {
                    await handleStatusBroadcast(sock, m, saveMedia);
                    continue;
                }

                // ── Muted-member enforcement: delete messages from muted users ───────
                if (remoteJid.endsWith('@g.us') && !m.key.fromMe && m.key.participant) {
                    const mutedSet = global.groupMutedMembers?.get(remoteJid);
                    if (mutedSet?.has(m.key.participant)) {
                        try {
                            await sock.sendMessage(remoteJid, { delete: m.key });
                        } catch { /* ignore */ }
                        continue;
                    }
                }

                // ── Anti-Flood enforcement ────────────────────────────────────────────
                if (remoteJid.endsWith('@g.us') && !m.key.fromMe && m.key.participant) {
                    const isFlooding = global.antifloodTrack?.(remoteJid, m.key.participant);
                    if (isFlooding) {
                        try {
                            const floodGs = global.antifloodSettings?.get(remoteJid);
                            if (floodGs?.enabled) {
                                const num = m.key.participant.split('@')[0];
                                await sock.sendMessage(remoteJid, {
                                    text: `⚠️ @${num} has been removed for flooding.`,
                                    mentions: [m.key.participant],
                                });
                                await sock.groupParticipantsUpdate(remoteJid, [m.key.participant], 'remove');
                            }
                        } catch { /* ignore */ }
                    }
                }

                // Compute timestamp first — used by both the stale-message and type filters.
                const msgTs = (m.messageTimestamp || 0) * 1000;

                // Skip messages older than 5 minutes to avoid re-processing a very stale
                // backlog on reconnect. 30 s was too short — on Heroku / slow-start
                // environments the bot takes >30 s to come online and messages sent
                // during that window were silently dropped. The dedup set below already
                // prevents the same message being processed twice.
                if (msgTs && (Date.now() - msgTs) > 5 * 60 * 1000) {
                    // Offline backlog: only chats with the chatbot ON get these (up to 12 h old), and
                    // the handler gives them to the chatbot only — old commands are never replayed.
                    const _cb = (global.NOVY_PLUGINS || []).find(p => p.backlog && typeof p.isOn === 'function');
                    if (!(_cb && !m.key.fromMe && (Date.now() - msgTs) < 12 * 60 * 60 * 1000 && _cb.isOn(remoteJid))) continue;
                    m.__stale = true;
                }

                // Process all messages that passed the 5-min stale check, regardless of
                // type.  WhatsApp Business, multi-device, and the owner's own commands
                // from their linked phone all arrive as type='append', not 'notify'.
                // Filtering by type here silently drops them.  The 5-min stale check
                // above + the dedup set below are the correct guards against replaying
                // old history on reconnect.
                // (No isRecent / isNotify filter — stale check + dedup is enough.)

                // Dedup: only check (not record) here — we record AFTER confirming content.
                // Recording before the !m.message check poisons the dedup set: an empty
                // stub delivery (no text/media) would lock the ID, then the real delivery
                // (with text) would be silently dropped as a "duplicate". This was the
                // root cause of LID users' commands never reaching the handler.
                const cmdMsgId = m.key.id;
                if (isDuplicateMessage(m, seenCmdIds)) continue;
                // (seenCmdIds.add is deferred — see below after content is confirmed)

                // ── LID session auto-heal ────────────────────────────────────────────
                // When a fromMe LID message fails to decrypt (messageStubType=CIPHERTEXT=2),
                // the Signal session for that sub-device is missing. assertSessions() was
                // called earlier with the @s.whatsapp.net JID format and got not-acceptable
                // (so the device got blacklisted in that format). Re-try with the native
                // @lid format — WhatsApp does provide prekeys for @lid addresses, which
                // establishes the session so FUTURE messages from that sub-device decrypt.
                if (!m.message && m.messageStubType === 2 /* CIPHERTEXT */) {
                    const senderLid = m.key?.senderLid
                        || (m.key?.remoteJid?.endsWith('@lid') ? m.key.remoteJid : null);
                    if (senderLid && typeof sock.assertSessions === 'function') {
                        sock.assertSessions([senderLid], false).catch(() => {});
                    }
                    // Track undecryptable messages for diagnostics. Do not delete
                    // Signal session files here: a single bad/stale sender session
                    // must not destroy the account's encryption state. The previous
                    // reset-after-10 behavior caused "No sessions" errors and made
                    // every other contact stop decrypting until the account was
                    // paired again.
                    const recoveryState = trackUndecryptableMessage(
                        { count: global._nullMsgCount || 0 },
                        count => logMessage('WARN', `[Session] ${count} undecryptable messages — keeping existing keys and continuing; the affected sender session will be retried.`)
                    );
                    global._nullMsgCount = recoveryState.count;
                } else if (m.message) {
                    // Reset counter as soon as a message decrypts successfully
                    global._nullMsgCount = 0;
                }

                // ---- For other messages: newsletter / broadcast / group / private commands
                // For fromMe stub messages (multi-device sync), try recovering content from store
                if (!m.message) {
                    if (m.key.fromMe) {
                        const _stored = store.loadMessage(m.key.remoteJid, m.key.id);
                        if (_stored?.message) m = { ...m, message: _stored.message };
                        else continue;
                    } else {
                        // No content — skip but do NOT add to seenCmdIds so the real
                        // delivery (with text) is processed when it arrives.
                        continue;
                    }
                }

                // Content confirmed — now lock this ID so we don't process it twice.
                rememberMessageIfContent(m, seenCmdIds);

                // ── View-once: always keep a copy at arrival (so .vv can serve it later), and
                //    forward it to the owner when Anti-ViewOnce is on ─────────────────────────
                try {
                    const vvEntry = await require('./lib/vv-cache').capture(m, downloadContentFromMessage);
                    if (vvEntry && global.antivvEnabled && !m.key.fromMe) {
                        const rawBotJid = global.botJid || sock.user?.id || `${config.OWNER_NUMBER}@s.whatsapp.net`;
                        const ownerJid  = rawBotJid.includes(':') ? `${rawBotJid.split(':')[0]}@s.whatsapp.net` : rawBotJid;
                        const senderNum = String(vvEntry.sender).split('@')[0].split(':')[0];
                        const chatLabel = vvEntry.chat.endsWith('@g.us') ? `Group: ${vvEntry.chat.split('@')[0]}` : 'Private';
                        const header = `👁️ *Anti-ViewOnce*\n👤 From: @${senderNum}\n📌 ${chatLabel}`;
                        if (vvEntry.type === 'imageMessage') {
                            await sock.sendMessage(ownerJid, { image: vvEntry.buffer, caption: header, mimetype: vvEntry.mimetype || 'image/jpeg' });
                        } else if (vvEntry.type === 'videoMessage') {
                            await sock.sendMessage(ownerJid, { video: vvEntry.buffer, caption: header, mimetype: vvEntry.mimetype || 'video/mp4' });
                        } else {
                            await sock.sendMessage(ownerJid, { audio: vvEntry.buffer, mimetype: vvEntry.mimetype || 'audio/ogg; codecs=opus', ptt: vvEntry.ptt });
                            await sock.sendMessage(ownerJid, { text: header });
                        }
                        logMessage('INFO', `Anti-VV: forwarded ${vvEntry.type} from ${senderNum} to owner`);
                    }
                } catch (e) {
                    logMessage('WARN', `View-once handling failed: ${e.message}`);
                }

                // Use m.key.remoteJid as-is — never remap @lid to @s.whatsapp.net.
                // @s.whatsapp.net = regular WA DM, @lid = Business/privacy DM, @g.us = group.
                // handleMessages and safeSend both accept all three suffix types.
                const sender = m.key.remoteJid;
                const isGroupMsg = sender.endsWith('@g.us');
                const isLidDm = sender.endsWith('@lid');
                const isNewsletter = sender.endsWith('@newsletter');
                const isBroadcast = isJidBroadcast(sender) || isJidStatusBroadcast(sender);

                // --- Newsletter messages — autofollow + react then skip
                if (isNewsletter) {
                    if (process.uptime() > 25) {
                        const nlJid    = m.key.remoteJid;
                        // server_id is required for newsletterReactMessage
                        const serverId = m.key.server_id || m.key.id;

                        // Auto-follow: newsletters only push to you if you're subscribed OR WhatsApp surfaces them.
                        // Follow each new newsletter JID we receive a message from (once per session).
                        if (true) { // always auto-follow newsletters that message us
                            if (!global._followedNewsletters) global._followedNewsletters = new Set();
                            if (!global._followedNewsletters.has(nlJid)) {
                                try {
                                    await sock.newsletterFollow(nlJid);
                                    global._followedNewsletters.add(nlJid);
                                    logMessage('INFO', `✅ Auto-followed newsletter: ${nlJid}`);
                                } catch (e) {
                                    const emsg = e.message || '';
                                    if (/already|409|subscribed|unexpected response/i.test(emsg)) {
                                        global._followedNewsletters.add(nlJid);
                                        logMessage('INFO', `✅ Already following newsletter: ${nlJid}`);
                                    } else {
                                        logMessage('WARN', `Newsletter follow failed (${nlJid}): ${emsg}`);
                                    }
                                    void 0; // suppress original stack log
                                }
                            }
                        }

                        // React using the correct newsletter API (not sendMessage)
                        if (serverId) {
                            const isOwnNewsletter = !!config.FORWARD_NEWSLETTER_JID && nlJid === config.FORWARD_NEWSLETTER_JID;
                            const reactEmoji = isOwnNewsletter
                                ? '❤️'
                                : config.AUTO_REACT_NEWSLETTER
                                    ? (['🤖','🔥','💫','❤️','👍','💯','✨','👏','😎'])[Math.floor(Math.random() * 9)]
                                    : null;
                            if (reactEmoji) {
                                try {
                                    await sock.newsletterReactMessage(nlJid, serverId, reactEmoji);
                                    logMessage('INFO', `Reacted ${reactEmoji} to newsletter ${nlJid} msg ${serverId}`);
                                } catch (e) {
                                    logMessage('WARN', `Newsletter react failed: ${e.message}`);
                                }
                            }
                        }
                    }
                    continue;
                }

                logMessage('MESSAGE', `New ${isGroupMsg ? 'group' : isLidDm ? 'lid-dm' : isBroadcast ? 'broadcast' : 'private'} message from ${sender}`);

                // Delegate all command dispatch to handler.js
                // (handles prefix check, permissions, group admin, run() API)
                if (config.READ_MESSAGE) {
                    try { await sock.readMessages([m.key]); } catch (e) { /* ignore */ }
                }
                await handleMessages(sock, m);
            }
        } catch (err) {
            logMessage('ERROR', `messages.upsert consolidated handler error: ${err.stack || err.message}`);
        }
    });

    return sock;
}

// Web server removed: Telegram is the only pairing and control channel.


// ✅ Error handling
process.on('uncaughtException', (err) => {
    const msg = err.message || '';
    // Bad MAC = Signal decryption failure from stale session keys on ephemeral filesystems
    // (e.g. Heroku). Non-fatal — never reconnect for this.
    if (/bad mac/i.test(msg)) {
        try { logMessage('DEBUG', `[Signal] Bad MAC on decrypt (stale session key) — skipping`); } catch (_) {}
        return;
    }
    // EADDRINUSE = port already held by previous process during restart.
    // The HTTP server handled it gracefully; bot continues without dashboard.
    if (err.code === 'EADDRINUSE' || /EADDRINUSE|address already in use/i.test(msg)) {
        try { logMessage('WARN', `⚠️ Port in use (EADDRINUSE) — bot continues without dashboard`); } catch (_) {}
        return;
    }
    try {
        logMessage('CRITICAL', `Uncaught Exception: ${err.stack || err.message}`);
    } catch (_) {}
    setTimeout(() => {
        // a healthy connection must not be restarted because of an unrelated error
        if (global._novySock?.ws?.isOpen) return;
        connectToWhatsApp().catch(e => {
            try { logMessage('CRITICAL', `Reconnect failed: ${e.message}`); } catch (_) {}
        });
    }, 5000);
});
process.on('unhandledRejection', (reason, promise) => {
    const msg = String(reason?.message || reason || '');
    if (/bad mac/i.test(msg)) {
        try { logMessage('DEBUG', `[Signal] Bad MAC rejection (stale session key) — skipping`); } catch (_) {}
        return;
    }
    try {
        logMessage('WARN', `Unhandled Rejection: ${reason}`);
    } catch (_) {}
});

// ✅ Boot Bot
(async () => {
    try {
        console.log('\x1b[36m');
        console.log('  ███╗   ██╗ ██████╗ ██╗   ██╗██╗   ██╗    ███╗   ███╗██████╗ ');
        console.log('  ████╗  ██║██╔═══██╗██║   ██║╚██╗ ██╔╝    ████╗ ████║██╔══██╗');
        console.log('  ██╔██╗ ██║██║   ██║██║   ██║ ╚████╔╝     ██╔████╔██║██║  ██║');
        console.log('  ██║╚██╗██║██║   ██║╚██╗ ██╔╝  ╚██╔╝      ██║╚██╔╝██║██║  ██║');
        console.log('  ██║ ╚████║╚██████╔╝ ╚████╔╝    ██║       ██║ ╚═╝ ██║██████╔╝');
        console.log('  ╚═╝  ╚═══╝ ╚═════╝   ╚═══╝     ╚═╝       ╚═╝     ╚═╝╚═════╝ ');
        console.log('\x1b[0m');
        console.log('\x1b[32m  ● STATUS: ONLINE\x1b[0m');
        console.log('');

        // ── Load sudo users from disk ───────────────────────────────────────
        try {
            const sudoPath = require('path').join(__dirname, 'data', 'sudo.json');
            if (require('fs').existsSync(sudoPath)) {
                const sudoList = JSON.parse(require('fs').readFileSync(sudoPath, 'utf8'));
                global.sudoUsers = new Set(Array.isArray(sudoList) ? sudoList : []);
                logMessage('INFO', `Loaded ${global.sudoUsers.size} sudo user(s)`);
            } else {
                global.sudoUsers = new Set();
            }
        } catch (e) {
            global.sudoUsers = new Set();
            logMessage('WARN', `Could not load sudo list: ${e.message}`);
        }

        // loadSession is called ONCE here at startup.
        // connectToWhatsApp() and all reconnects reuse the saved state on disk.
        await loadSession();
        try { require('./lib/telegram-pair').start(); } catch (e) { logMessage('WARN', `Telegram pairing not started: ${e.message}`); }
        // Multi-session: bring paired devices back on boot, even when the main number is not linked
        setTimeout(() => { try { require('./lib/telegram-pair').restorePaired().catch(() => {}); } catch { /* optional */ } }, 8000);
        await connectToWhatsApp();
    } catch (e) {
        logMessage('CRITICAL', `Bot Init Failed: ${e.stack || e.message}`);
        setTimeout(() => connectToWhatsApp(), 5000);
    }
})();
