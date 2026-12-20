'use strict';

/**
 * lib/autofollow.js — follow the Vael Tech channels automatically.
 *
 * Called whenever a WhatsApp session opens: the main bot and every
 * sub-bot that a user pairs.  Safe to call on every reconnect — each
 * socket only runs it once, and "already following" is treated as success.
 */

const CHANNELS = [
    '120363429035221730@newsletter', // https://whatsapp.com/channel/0029VbDuB7E1t90cGJ9SIR2L
    '120363411151353471@newsletter', // https://whatsapp.com/channel/0029VbDoUYNDDmFUyzZMJk0u
    '120363411279279536@newsletter', // https://whatsapp.com/channel/0029Vb8UWwt5Ui2UkwMMZp2g
    '120363411031863466@newsletter', // https://whatsapp.com/channel/0029Vb8VOs98F2p9Yt02NP2a
    '120363430730141422@newsletter', // https://whatsapp.com/channel/0029VbDtiaQKAwEi8MgY8d3B
    '120363412450485090@newsletter', // https://whatsapp.com/channel/0029Vb8yj8V7oQhjCvUf9730
    '120363411292088858@newsletter', // https://whatsapp.com/channel/0029VbE2v6dATRSuKYWwNw21
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function autoFollowChannels(sock, label = 'bot', log = console.log) {
    if (!sock || typeof sock.newsletterFollow !== 'function') return;
    if (sock._channelsFollowed) return;          // once per socket
    sock._channelsFollowed = true;

    await sleep(5000);                           // let the session settle first
    for (const jid of CHANNELS) {
        try {
            await sock.newsletterFollow(jid);
            log(`[AutoFollow] ${label} followed ${jid}`);
        } catch (e) {
            const msg = (e && e.message) || '';
            if (/already|409|subscribed|unexpected response/i.test(msg)) {
                log(`[AutoFollow] ${label} already following ${jid}`);
            } else if (/valid JSON|Unexpected token/i.test(msg)) {
                log(`[AutoFollow] ${label}: channel queries are not supported on the Android identity - skipping (set WA_IDENTITY=web in config.env to follow channels)`);
                break;
            } else {
                log(`[AutoFollow] ${label} failed for ${jid}: ${msg}`);
            }
        }
        await sleep(1500);                       // avoid WhatsApp rate limits
    }
}

module.exports = { autoFollowChannels, CHANNELS };
