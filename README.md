# Novy MD

WhatsApp multi-device bot — Silva-based core with Mystic, Raganork and Knightbot command sets merged in.

## Run
1. `npm install`
2. Edit `config.env` (`OWNER_NUMBER` is already set; add `SESSION_ID` or pair via Telegram/pairing code).
3. `npm start` — the log prints `[Novy MD] N distinct commands ready`.

## How it works
- `plugins/` — core commands (run first).
- `core-plugins/`, `vendor/nova/`, `vendor/apex/` — merged command sets, loaded by `lib/compat/`.
- If a command fails, the next bot's implementation of the same command runs automatically (fallback).
- Any file that cannot load is skipped and logged as `[Compat:<bot>] skipped ...`.
- Baileys: `baileys@7.0.0-rc14` (official), aliased as `@whiskeysockets/baileys`.

Owner: +234 808 039 6292
