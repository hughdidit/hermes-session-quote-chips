# Transcript Quote Chips — Hermes Desktop Plugin

A lightweight, standalone runtime plugin for **Hermes Desktop** that lets you highlight text anywhere in the session transcript (assistant replies, user messages, code blocks, or expanded tool output) and attach it to the chat composer as removable, previewable context chips — just like `@file` attachments.

Built as a working prototype / community workaround for [NousResearch/hermes-agent#160948](https://github.com/NousResearch/hermes-agent/issues/160948) by **Hugh Chapman** & **DAISy 🌼** (Hughdidit LLC Atelier, powered by Hermes Agent).

## Features

- **Floating Selection Pill:** Highlight text anywhere in the session log and click **Attach to chat**.
- **Keyboard Shortcuts:**
  - `Ctrl+Alt+Q` (`⌘⌥Q` on macOS) — registered via `KEYBINDS_AREA`, rebindable in **Settings → Keybinds**.
  - `Ctrl+L` (`⌘L` on macOS) — attaches active transcript selection (matching Hermes's Terminal/Preview `Ctrl+L` convention) and falls through to focus-composer when nothing is selected.
- **Command Palette & `+` Menu:** Also accessible via `Ctrl+K` / `⌘K` and the composer `+` attach menu.
- **Session-Scoped Context Chips:** Up to 8 removable chips above the composer (`COMPOSER_AREAS.top`), scoped per session via `useComposerSession()`.
- **Click-to-Preview, Per-Excerpt Notes & Context Toggle:** Click any chip to inspect the captured excerpt, source metadata (speaker role, message #, tool name if from tool output), toggle **Include surrounding context** on or off per chip, and type a dedicated **Note or question** tied to that excerpt (`Ctrl+Enter` / `⌘↵` or **Done** to return to the composer; chips with notes show a `+note` badge). You can send directly with an empty prompt box by pressing **Enter** or clicking the chip strip's **Send** pill — your chip note(s) become the message text automatically.
- **Clean Delivery on Send:** Uses `COMPOSER_AREAS.middleware` to save excerpts into Hermes's managed `composer-pastes/` store and attach them as clickable `@file:` chips (falling back cleanly to an inline `--- Attached Context ---` block if the Electron paste bridge is unavailable). Slash commands pass through untouched.
- **Settings Page:** Configure the floating pill, default surrounding context, `Ctrl+L` behavior, and delivery format under **Settings → Plugins → Transcript Quote Chips**.

## Install

### Option 1 — Install via Hermes Desktop (Git URL)
1. Open **Settings → Plugins → Install**.
2. Paste this repository URL (`https://github.com/hughdidit/hermes-session-quote-chips`).

### Option 2 — Manual Local Install
Copy `plugin.js` into your Hermes Desktop plugins folder:

- **macOS / Linux:** `~/.hermes/desktop-plugins/session-quote-context/plugin.js`
- **Windows:** `%LOCALAPPDATA%\hermes\desktop-plugins\session-quote-context\plugin.js`

Hermes Desktop watches `desktop-plugins/` and hot-loads it automatically (or run **Reload desktop plugins** from `Ctrl+K` / `⌘K`).

## Notes for Maintainers (#160948)

This prototype runs purely through the Desktop Plugin SDK (`COMPOSER_AREAS.top`, `COMPOSER_AREAS.middleware`, `COMPOSER_AREAS.attachments`, `KEYBINDS_AREA`, `PALETTE_AREA`, `useComposerSession`), with two small bridge points that a first-party core implementation could replace with native internals:
1. Reading message metadata (`data-role`, `data-message-id`, tool block headers) from the transcript DOM.
2. Persisting excerpts through `window.hermesDesktop.savePastedText` so they land as native clickable `@file:` chips in `composer-pastes/`.

## License

MIT
