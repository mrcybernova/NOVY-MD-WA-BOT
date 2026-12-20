'use strict';

/**
 * lib/subbot.js — Sub-bot manager
 *
 * Each approved lend spins up a second Baileys connection.
 * The requestor connects their WhatsApp number as a "linked device"
 * via a pair code.  When they send messages from their phone,
 * message.key.fromMe === true  →  isOwner === true in handler.js.
 * No handler modifications needed.
 */

const fs   = require('fs');
const path = require('path');
const P    = require('pino');
const { pairMinutes, getWaVersion, customPairCode, waitForHandshake, requestCode, TRANSIENT } = require('./pair-utils');

const {
    makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    Browsers,
    DisconnectReason,
} = require('@whiskeysockets/baileys');

// Lazy-require handler to avoid circular dependency (handler→subbot→handler)
function getHandleMessages() {
    return require('../handler').handleMessages;
}

const SUBBOTS_DIR = path.join(__dirname, '../data/subbots');
const LENDS_PATH  = path.join(__dirname, '../data/lends.json');

if (!global.subBots) global.subBots = new Map();

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getSubBotDir(number) {
    return path.join(SUBBOTS_DIR, String(number).replace(/\D/g, ''));
}

function loadLends() {
    try {
        if (fs.existsSync(LENDS_PATH)) return JSON.parse(fs.readFileSync(LENDS_PATH, 'utf8'));
    } catch { /* ignore */ }
    return { pending: {}, approved: {}, rejected: {} };
}

function saveLends(db) {
    try {
        fs.mkdirSync(path.dirname(LENDS_PATH), { recursive: true });
        fs.writeFileSync(LENDS_PATH, JSON.stringify(db, null, 2));
    } catch { /* ignore */ }
}

function log(msg) { console.log(`[SubBot] ${msg}`); }

/** A session is really linked only when WhatsApp confirmed it (account is set after pairing).
 *  A half-finished attempt has creds.me but no account — logging in with that gives a 401. */
function isPaired(dir) {
    try {
        const c = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'));
        return c.registered === true || !!(c.me && c.account);
    } catch { return false; }
}

// ─── Core: start one sub-bot ──────────────────────────────────────────────────
async function startSubBot({ number, requestorJid, requestorNum, mainSock, quiet = false, onPairCode, onOpen, onLoggedOut, onError, _regen = 0 }) {
    const cleanNum   = String(number).replace(/\D/g, '');
    const sessionDir = getSubBotDir(cleanNum);
    fs.mkdirSync(sessionDir, { recursive: true });

    // If a sub-bot for this number is already running, kill old first
    const existing = global.subBots.get(cleanNum);
    if (existing?.sock) {
        existing.stopping = true;      // its close event must not trigger a reconnect
        try { existing.sock.end(undefined); } catch { /* ignore */ }
    }

    // Leftover from an unfinished pairing → start clean (otherwise WhatsApp answers 401 "logged out")
    if (fs.existsSync(path.join(sessionDir, 'creds.json')) && !isPaired(sessionDir)) {
        try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
        fs.mkdirSync(sessionDir, { recursive: true });
    }

    const { state, saveCreds }  = await useMultiFileAuthState(sessionDir);
    const version               = await getWaVersion();

    const sock = makeWASocket({
        logger:                     P({ level: 'silent' }),
        printQRInTerminal:          false,
        qrTimeout:                  pairMinutes() * 60000 + 15000,   // PAIR_CODE_MINUTES (default 2)
        browser: (isPaired(sessionDir) && typeof Browsers.android === 'function' && String(process.env.WA_IDENTITY || 'android').toLowerCase() !== 'web')
            ? Browsers.android('13')
            : Browsers.ubuntu('Chrome'),
        getMessage: async key => require('./msgstore').get(key),
        auth:                       state,
        version,
        markOnlineOnConnect:        true,
        syncFullHistory:            false,
        generateHighQualityLinkPreview: false,
    });

    // Register in global registry
    global.subBots.set(cleanNum, {
        sock,
        number:       cleanNum,
        requestorJid,
        requestorNum,
        status:       'connecting',
        startedAt:    Date.now(),
    });

    sock.ev.on('creds.update', saveCreds);

    // Linked = WhatsApp confirmed the pairing. Check the live creds first (the file may not be flushed yet
    // when the post-pairing restart (515) arrives, and a wrong "not linked" would wipe a good session).
    const linked = () => {
        const c = sock.authState?.creds;
        return !!(c && (c.registered === true || (c.me && c.account))) || isPaired(sessionDir);
    };

    // ── Connection state ───────────────────────────────────────────────────
    sock.ev.on('connection.update', async update => {
        const { connection, lastDisconnect } = update;
        const entry = global.subBots.get(cleanNum);

        if (connection === 'close') {
            // Stopped on purpose (Disconnect / Cancel / New code) or a stale socket: nothing to do.
            // Without this a stopped sub-bot reconnected by itself 8 s later and asked for a ghost pair code.
            if (!entry || entry.sock !== sock || entry.stopping) return;
            entry.status = 'disconnected';
            const code = lastDisconnect?.error?.output?.statusCode;
            log(`Sub-bot +${cleanNum} disconnected (code ${code})`);

            if (code === DisconnectReason.loggedOut) {
                // Wipe session; remove from registry and lends approved list
                log(`Sub-bot +${cleanNum} logged out — removing session`);
                try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
                global.subBots.delete(cleanNum);
                if (typeof onLoggedOut === 'function') { try { await onLoggedOut(); } catch { /* ignore */ } }

                // Update lends.json
                const db = loadLends();
                if (db.approved[requestorNum]) {
                    db.approved[requestorNum].status = 'logged_out';
                    saveLends(db);
                }

                if (mainSock && requestorJid) {
                    try {
                        await mainSock.sendMessage(requestorJid, {
                            text: `⚠️ *Sub-bot (+${cleanNum}) was logged out*\n\nYour linked WhatsApp session ended. Request a new lend with \`.lend ${cleanNum}\`.`
                        });
                    } catch { /* ignore */ }
                }
            } else if (code === DisconnectReason.restartRequired || linked()) {
                // 515 = pairing just finished and WhatsApp wants a restart (or a normal drop of a linked session):
                // reconnect, never wipe.
                setTimeout(() => {
                    startSubBot({ number: cleanNum, requestorJid, requestorNum, mainSock, quiet: true, onOpen, onLoggedOut, onError })
                        .catch(e => log(`Reconnect error for +${cleanNum}: ${e.message}`));
                }, code === DisconnectReason.restartRequired ? 100 : 8000);
            } else if (entry && entry.sock === sock && _regen < 4) {
                // Closed (or the code ran out) before it was entered: start clean with a fresh code (up to 4 times)
                log(`Sub-bot +${cleanNum}: not linked yet — new attempt (${_regen + 1}/4)`);
                try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
                global.subBots.delete(cleanNum);
                setTimeout(() => {
                    startSubBot({ number: cleanNum, requestorJid, requestorNum, mainSock, quiet, onPairCode, onOpen, onLoggedOut, onError, _regen: _regen + 1 })
                        .catch(e => log(`Code renew error for +${cleanNum}: ${e.message}`));
                }, 1500);
            } else {
                // Out of attempts (or stopped on purpose): stop, don't retry silently
                log(`Sub-bot +${cleanNum}: pairing not finished, stopping (code ${code})`);
                try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
                global.subBots.delete(cleanNum);
                if (typeof onError === 'function') {
                    try { await onError(new Error(`WhatsApp closed the connection before linking${code ? ` (code ${code})` : ''}. Press Try again for a new code.`)); } catch { /* ignore */ }
                }
            }

        } else if (connection === 'open') {
            if (entry) { entry.status = 'connected'; entry.sock = sock; }
            log(`✅ Sub-bot +${cleanNum} connected`);

            // Auto-follow the Vael Tech channels as soon as a user pairs (background)
            try { require('./autofollow').autoFollowChannels(sock, `sub-bot +${cleanNum}`, log); }
            catch (e) { log(`Auto-follow channels failed for +${cleanNum}: ${e.message}`); }
            if (typeof onOpen === 'function') { try { await onOpen(); } catch { /* ignore */ } }

            // Welcome DM to the linked number itself: bot picture + "connected, type .menu to use" (once per 5 min, so reconnects don't spam)
            try {
                const _flag = path.join(sessionDir, '.welcomed');
                if (!fs.existsSync(_flag)) {
                    try { fs.writeFileSync(_flag, String(Date.now())); } catch {}
                    setTimeout(async () => {
                        try {
                            const me = String(sock.user?.id || '').split(':')[0].split('@')[0] || cleanNum;
                            await sock.sendMessage(`${me}@s.whatsapp.net`, {
                                image: require('./botpic').imagePayload(),
                                caption: 'ᴄᴏɴɴᴇᴄᴛᴇᴅ\nᴛʏᴘᴇ .ᴍᴇɴᴜ ᴛᴏ ᴜꜱᴇ',
                            });
                        } catch (e) { log(`Welcome DM failed for +${cleanNum}: ${e.message}`); }
                    }, 3000);
                }
            } catch { /* ignore */ }

            if (!quiet && mainSock && requestorJid) {
                try {
                    await mainSock.sendMessage(requestorJid, {
                        text: `✅ *Sub-bot +${cleanNum} is now live!*\n\n` +
                              `Your bot is connected to WhatsApp and ready to use.\n` +
                              `Send \`.menu\` to it to see all available commands.\n\n` +
                              `_Powered by Novy MD_`
                    });
                } catch { /* ignore */ }
            }
        }
    });

    // ── Request pair code if not yet registered ────────────────────────────
    const credsFile = path.join(sessionDir, 'creds.json');
    let needsPairCode = true;
    if (fs.existsSync(credsFile)) {
        try {
            const creds = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
            if (creds.registered === true || (creds.me && creds.account)) needsPairCode = false;
        } catch { /* ignore */ }
    }

    if (needsPairCode) {
        try {
            // Wait until WhatsApp is ready (its 'qr' event is just the "handshake done" signal — no QR is used).
            await waitForHandshake(sock, 15000);
            const code = await requestCode(sock, cleanNum, customPairCode());
            log(`Pair code for +${cleanNum}: ${code}`);
            // The code lives PAIR_CODE_MINUTES (default 2). After that a fresh one is made automatically.
            const _life = setTimeout(() => {
                if (!linked() && global.subBots.get(cleanNum)?.sock === sock) { try { sock.end(undefined); } catch { /* ignore */ } }
            }, pairMinutes() * 60000);
            if (_life.unref) _life.unref();
            if (typeof onPairCode === 'function') { try { await onPairCode(code); } catch { /* ignore */ } }

            if (mainSock && requestorJid) {
                const fmt = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
                await mainSock.sendMessage(requestorJid, {
                    text: `🔑 *Sub-bot Pair Code*\n\n` +
                          `📞 *Number:* +${cleanNum}\n\n` +
                          `┌──────────────┐\n` +
                          `│  \`${fmt}\`  │\n` +
                          `└──────────────┘\n\n` +
                          `*How to connect:*\n` +
                          `1️⃣ Open WhatsApp on your phone\n` +
                          `2️⃣ Tap ⋮ → *Linked Devices* → *Link a Device*\n` +
                          `3️⃣ Tap *Link with phone number instead*\n` +
                          `4️⃣ Enter the code above\n\n` +
                          `⏱ _Code lasts ${pairMinutes()} minutes — enter it soon!_\n\n` +
                          `Once linked, your sub-bot will come online automatically.`
                });
            }
        } catch (e) {
            log(`pairing code error for +${cleanNum}: ${e.message}`);
            if (e.closed || TRANSIENT.test(e.message || '')) {
                // The socket died before a code could be made. The close handler above starts a fresh attempt
                // (and reports the failure only when all attempts are used up) — so do NOT report an error here.
                try { sock.end(undefined); } catch { /* ignore */ }
                return sock;
            }
            if (typeof onError === 'function') { try { await onError(e); } catch { /* ignore */ } }
            if (mainSock && requestorJid) {
                try {
                    await mainSock.sendMessage(requestorJid, {
                        text: `❌ Failed to generate pair code for +${cleanNum}: ${e.message}\n\nPlease ask the owner to try again.`
                    });
                } catch { /* ignore */ }
            }
        }
    }

    // ── Wire message handler ───────────────────────────────────────────────
    sock.ev.on('messages.upsert', async ({ messages }) => {
        if (!Array.isArray(messages)) return;
        for (const m of messages) {
            console.log(`[sub-in] ${m.key?.fromMe ? 'me' : 'them'} ${m.key?.remoteJid} ${Object.keys(m.message || {}).join(',') || 'NO-MESSAGE'}`);
            if (!m.message) continue;
            try { require('./msgstore').remember(m); } catch {}
            const remoteJid = m.key?.remoteJid || '';
            if (remoteJid === 'status@broadcast') continue;
            try {
                // keep view-once media at arrival so .vv works in sub-bots too
                try { await require('./vv-cache').capture(m, require('@whiskeysockets/baileys').downloadContentFromMessage); } catch { /* optional */ }
                await getHandleMessages()(sock, m);
            } catch (e) {
                log(`handleMessages error (+${cleanNum}): ${e.message}`);
            }
        }
    });

    return sock;
}

// ─── Stop a sub-bot ────────────────────────────────────────────────────────────
async function stopSubBot(number) {
    const cleanNum = String(number).replace(/\D/g, '');
    const entry    = global.subBots.get(cleanNum);
    if (!entry) return false;
    entry.stopping = true;
    try { entry.sock.end(undefined); } catch { /* ignore */ }
    global.subBots.delete(cleanNum);
    log(`Stopped sub-bot +${cleanNum}`);
    return true;
}

// ─── Wipe session files for a number ──────────────────────────────────────────
function wipeSubBotSession(number) {
    const cleanNum   = String(number).replace(/\D/g, '');
    const sessionDir = getSubBotDir(cleanNum);
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ─── Restore approved sub-bots on bot startup ─────────────────────────────────
async function restoreSubBots(mainSock) {
    const db = loadLends();
    const approved = Object.values(db.approved || {});
    if (!approved.length) return;

    log(`Restoring ${approved.length} approved sub-bot(s)…`);
    for (const record of approved) {
        if (record.status === 'logged_out') continue;
        const sessionDir = getSubBotDir(record.targetNumber);
        const credsFile  = path.join(sessionDir, 'creds.json');
        if (!fs.existsSync(credsFile)) {
            log(`No session for sub-bot +${record.targetNumber} — skipping restore`);
            continue;
        }
        try {
            await startSubBot({
                number:       record.targetNumber,
                requestorJid: record.requestorJid,
                requestorNum: record.requestorNum,
                mainSock,
                quiet:        true,
            });
        } catch (e) {
            log(`Restore failed for +${record.targetNumber}: ${e.message}`);
        }
    }
}

// ─── Status helpers ────────────────────────────────────────────────────────────
function listSubBots() {
    const list = [];
    for (const [num, entry] of global.subBots) {
        list.push({
            number:      num,
            status:      entry.status,
            requestorNum: entry.requestorNum,
            startedAt:   entry.startedAt,
        });
    }
    return list;
}

module.exports = { startSubBot, stopSubBot, wipeSubBotSession, restoreSubBots, listSubBots, getSubBotDir };
