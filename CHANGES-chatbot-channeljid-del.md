# Update — chatbot, .channeljid, public .del

- **plugins/chatbot.js** (new): `.chatbot on|off|status|mention|all|human|smart`. Per-chat, saved in data/chatbot.json (no env changes).
  Once ON it replies to everything, including messages that piled up while the bot was disconnected (up to 12h old).
  Quick double-texts are answered once. Memory saved to data/chatbot-memory.json (90 days, 400 chats).
  Human-style replies (short, matches language/pidgin, typing delay, split into bubbles).
  Uses the shared `.ai` chain (lib/apis.js -> apis.ai) + ch.at; if all AI sources fail it answers from an
  offline reply bank (never silent, never shows an error). Groups: replies only when mentioned or replied to.
  Old `.setchatbot` stub in owner3.js now points to `.chatbot`.
- **plugins/channeljid.js** (new): `.channeljid <link>` (aliases .cjid .newsletterjid .channelid) — public;
  also works when replying to a message forwarded from a channel.
- **plugins/del.js** (new, replaces core-plugins/group-delete.js): `.del` works in groups and private chats,
  for everyone on the bot's own messages; group admins/owner can delete others' messages (bot must be admin).
- Opened to private chats: `.poll`, `.vote`, `.multipoll`, poll results, `.hunt`.
- Note: view-once media cannot be revealed by a linked-device bot (WhatsApp does not send it).
- **handler.js**: fixed the "RUNNING .0 / An error occurred" reply when someone sends ".." (symbol-only
  text was fuzzy-matched to a one-character command). Symbol-only commands are now ignored and the
  command guesser never guesses from a single character.
- **plugins/00-textmaker.js** (new): the 18 Vynx MD text effects (1917, arena, blackpink, devil, fire,
  glitch, hacker, ice, impressive, leaves, light, matrix, metallic, neon, purple, sand, snow, thunder)
  via ephoto360/mumaker, listed in `.textmakermenu` (menu.js updated).
- **Removed the old text/logo maker**: `.logo` (core-plugins/maker-logos.js) and `.advancedglow` (plugins/logo2.js).
  `.textmakermenu` now lists only the 18 new effects. The image tools (.blur .pixel .simpcard .ytcomment
  .itssostupid) were kept and moved to the media & stickers menu.
