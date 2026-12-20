# Novy MD: fix update (API fallbacks + small caps replies + sticker + handler fixes)

Unzip over your Novy folder (replace files), then `npm install`, then restart.

## 1. Small caps replies with fitting emojis (like Vynx MD)
New `lib/restyle.js`, hooked into `handler.js`. Every text reply and media caption becomes small caps, with an
emoji that fits the topic (🔨 ban, 🎵 music, 🎬 video, 🤖 AI, 💰 money, ❌ errors, ✅ done ...).
- Never changed: links, @mentions, .commands, `code`, numbers, emojis, code blocks.
- Commands whose output must stay exact (base64, hash, password, eval, pair codes, qr ...) are skipped.
- Technical errors (ECONNRESET, stack traces ...) are no longer shown in chat: one friendly line is sent, the
  real error goes to the console.
- Sub-bots get the same style. Turn off with `REPLY_SMALLCAPS=off` in config.env.

## 2. Handler bug fixes (handler.js)
- `groupId` was missing from the plugin context, so ~25 plugins (antibot, antispam, antiscam, grouprules,
  listadmins, listmembers, purge, schedule ...) used `undefined` as the chat id. Now `groupId` is the group
  JID in groups and null in private chats.
- `pushName` was missing too (used by textsticker and anime reactions). Added.

## 3. Sticker fixes
- `.sticker` rewritten: command stays `.sticker` only; works with images, GIFs, videos (max 15 s), documents
  with images and re-packing an existing sticker; unwraps view-once / disappearing-chat messages;
  custom names with `.sticker pack | author`; retries cropped if the full-size build fails; clear error message.
- `.textsticker`: the SVG is converted to PNG first (SVG failed on some setups).

## 4. API fallbacks from Veyra and Vynx (from the previous update)
See `lib/apis.js`. Wired into AI, TikTok, Instagram, Facebook, quotes, memes, trivia, reactions, YouTube.

## Notes
- Duplicate commands (about 50, e.g. 8ball, hangman, roast) are not an error: Novy already runs the first
  one and falls back to the next if it fails.
- Not tested on a live WhatsApp connection (build sandbox has no internet and no node_modules). All changed files
  pass a syntax check and the style function was tested on sample replies.

## 5. All remaining Veyra/Vynx APIs wired into the plugins that need them
Your existing source stays first; the new ones are tried after it fails.
- translate (google, mymemory, dreaded), currency (exchangerate-api), imagine (shizo flux), joke (official-joke-api)
- twitter (princetechn, eliteprotech), pinterest (nexray), weather (siputzx, wttr.in), screenshot (eliteprotech ssweb),
  apk (davidcyril)
- New commands: `.quran [surah:ayah]` (alquran.cloud), `.wallpaper <word>` (wallhaven), `.removebg` (remove.bg,
  needs REMOVEBG_API_KEY in config.env)
- Already on the same APIs before: bible (bible-api.com), ip, whois, stock, color, country, news, soundcloud, shazam.
- Lyrics were left on their existing sources (no extra lyrics-text APIs added).

## 6. Merge of novamd-updates + new `.stickerpack <name>` (latest)
- **`.stickerpack itachi`** / **`.stickerpack goku 20`** → sends a pack of stickers of that name (default 15, max 30).
  `plugins/stickerpack.js`. Sources in order: Tenor stickers → Giphy stickers (only if `GIPHY_API_KEY` set) →
  Tenor "name anime" → Tenor GIFs → local `src/JSON/anime-<name>.json` pictures. Everything becomes a real WhatsApp
  sticker (pack name = the character, author = bot name). Bad links are skipped, one pack at a time per chat.
  Optional env: `TENOR_API_KEY`, `GIPHY_API_KEY`.
- Your save-your-own-pack commands (create/add/send/list...) moved to **`.mypack`** (`plugins/mypack.js`).
- Merged files: lib/omega.js, lib/apis.js, plugins broadcast, capcut, channelpost, menu, newsletter, soundcloud, threads, tiktok.
- Bugs fixed: newsletter commands (`followchannel`, `mutechannel` ...) did nothing when the prefix was not the first one
  in PREFIX (now uses the resolved command); `.mypack delete` with a name made only of symbols could wipe ALL your packs;
  pack order broke after about 27 hours (timestamp was cut to 8 digits).
- Bug fixed (2nd pass): the handler stops any plugin after 60 s, so a big `.stickerpack` or a `.broadcast` to many groups
  would have been cut off with an error. Both now run in the background and finish on their own.

## 5. Silent .vv (plugins/viewonce.js)
`.vv` (also .viewonce .vo .reveal .vu) now sends the media only to your own DM. The chat only sees
reactions on your command (⏳ → ✅ / ❌), then the command is deleted. Set `VV_DELETE=false` in config.env to keep it.
`.antivv` unchanged.

## 6. [Compat] skipped plugins fix
- cheerio default import fixed in downloader-tiktok_img + random-wallprandoms (`import * as cheerio`).
- package.json pins cheerio 1.0.0-rc.12 (has the default export) so downloader-wallpaper, search-google,
  search-stickersearch2 (via @bochilteam/scraper) load. Run `npm install` after unzipping.
- `global.__dirname(url)` defined in lib/compat/core.js so rpg-levelup loads.

## 7. Pairing + owner number logs
- `config.js`: the "[config] ... loaded" line prints once and no longer shows OWNER_NUMBER.
- Main bot (first start, no session): the pairing code is printed in the console automatically as
  `[Pair] 🔑 Code: XXXX-XXXX` (number masked). Works with or without the Telegram bot; `/pair` shows the
  same code. Once linked, nothing is printed. Sub-bots / multi-session pairing are untouched.

## 8. Chatbot replies + fast pairing
- plugins/chatbot.js: AI sources (.ai chain, ch.at, pollinations POST) now run in parallel, first good answer wins; shorter prompt;
  replies bypass small-caps styling; offline messages (up to 12 h) are answered. novy.js/handler.js hand stale messages to the chatbot only.
- Pairing: 515 (restart after linking) reconnects immediately for the main bot and sub-bots (was 3 s+ backoff / 8 s); sub-bot code is requested as soon as the socket is ready.

## 9. `.play` sends the real audio
`.play <song>` now downloads the audio file itself, checks the format, converts non-playable formats (webm/opus) to mp3 with ffmpeg,
and sends it as an audio message (then the same file as a document). Before, it only handed WhatsApp a link, which often failed silently.

## 10. Pairing guard
While the main bot is waiting to be linked, pairing that same number from the Telegram menu now shows the main code instead of starting a second
sub-bot pairing (two codes for one number cancel each other). Sub-bot code timing fixed (waits for the QR event, retries on "Connection Closed").

## 11. Pairing codes that expire
- Main bot: when the pairing window runs out before linking, a new code is requested after 1 s (was a growing backoff wait) and printed again;
  pairing window is 2 min (qrTimeout).
- Telegram sub-bots: an expired code is replaced automatically (up to 4 times) and the Telegram card is edited with the new code.

## 12. Pairing code lifetime
`PAIR_CODE_MINUTES` in config.env (default 4, 1-10): the pairing window stays open that long; when it ends a new code is made automatically
(console for the main bot, edited Telegram card for sub-bots). WhatsApp itself can still reject a code earlier than this.

## 7. Pairing code fix (latest)
- New `lib/pair-utils.js`: shared WhatsApp-version fetch (same upstream source novy.js uses), handshake wait, code request with retries + fallback to a WhatsApp-made code if the custom PAIR_CODE is refused.
- `lib/subbot.js`: sub-bots now use the up-to-date WA version and the same browser as the main bot (a stale version made WhatsApp drop the socket = "Connection Closed"); fixed double retry (an error card AND a new code at the same time); 515 after linking never wipes the session; stopped sub-bots no longer reconnect by themselves and ask for a ghost code; the real WhatsApp close code is shown in the error.
- `lib/telegram-pair.js`: MAIN BOT CODE card now has the same buttons as YOUR CODE (Open WhatsApp / New code / Cancel).
- `novy.js`: main bot backs off after 5 failed pairing attempts instead of hammering WhatsApp.
- If the number you pair is the same as the main bot's number, you get the main code (by design).
- Delete the `session/` folder if an old half-linked session is there, then restart.
- `novy.js`: the cache-clean and lend-expiry timers were created again on every reconnect (they piled up over time); now only one of each runs.
- Pairing codes now last 2 minutes (PAIR_CODE_MINUTES=2 in config.env, also the new default; range 1-10). After that a fresh code is made automatically; "Could not pair" only appears when all attempts are used up. The code card says how long it is valid.
- View-once: no Baileys update needed (7.0.0-rc14 is the newest npm release). `.vv` and Anti-ViewOnce now log why a view-once could not be saved (media never delivered to the linked device) instead of failing silently; `.vv` also reads replies wrapped in viewOnceMessageV2 / V2Extension / edited messages.
