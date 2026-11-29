/**
 * Transcript Quote Chips (`session-quote-context`)
 *
 * Homegrown native Hermes Desktop plugin for selecting text anywhere in the
 * session transcript and attaching it to the chat composer as first-class
 * context chips (inspired by NousResearch/hermes-agent#160948).
 *
 * How it works:
 * - Highlight any text in the session log (assistant replies, user messages,
 *   code cards, or expanded tool output).
 * - Click the floating "Attach to chat" pill, or press Ctrl+Alt+Q (rebindable
 *   in Settings -> Keybinds), or press Ctrl+L while transcript text is selected.
 * - Removable, previewable chips appear above the composer input, scoped per
 *   session, with a per-chip "Include surrounding context" toggle.
 * - On send, composer middleware saves each excerpt via Hermes's managed
 *   composer-pastes store and prepends `@file:<path>` (with automatic inline
 *   `--- Attached Context ---` fallback if the desktop bridge is absent).
 */

import {
  atom,
  Button,
  Codicon,
  COMPOSER_AREAS,
  haptic,
  host,
  icons,
  KEYBINDS_AREA,
  ListRow,
  PALETTE_AREA,
  Popover,
  PopoverContent,
  PopoverTrigger,
  randomUuid,
  SegmentedControl,
  Switch,
  Tip,
  ToggleRow,
  useComposerSession,
  useValue
} from '@hermes/plugin-sdk'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'session-quote-context'
const DRAFT_KEY = '__draft__'
const MAX_CHIPS_PER_SESSION = 8
const CONTEXT_WINDOW_CHARS = 240
const LAST_SELECTION_TTL_MS = 45_000

const MESSAGE_ROOT_SELECTOR = [
  '[data-slot="aui_assistant-message-root"]',
  '[data-slot="aui_user-message-root"]',
  '[data-role="assistant"]',
  '[data-role="user"]'
].join(', ')

const EXCLUDED_SELECTOR = [
  '[data-slot="composer-root"]',
  '[data-slot="composer-surface"]',
  '[data-slot="composer-rich-input"]',
  '[data-slot="sqc-floating"]',
  '[contenteditable="true"]',
  'input',
  'textarea',
  '[role="dialog"]',
  '[data-slot="aui_msg-actions"]',
  '[data-slot="aui_msg-reactions"]'
].join(', ')

const DEFAULT_PREFS = {
  showFloatingButton: true,
  includeContextByDefault: true,
  captureCtrlL: true,
  deliveryMode: 'file' // 'file' (@file via composer-pastes) | 'inline' (--- Attached Context ---)
}

// Disk plugins are not scanned by Tailwind. All layout/chrome styles live here
// and exclusively reference Hermes theme CSS variables (no hardcoded colors).
const CSS = `
.sqc-floating {
  position: fixed;
  z-index: 9999;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: var(--popover, var(--background));
  color: var(--popover-foreground, var(--foreground));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24), 0 1px 3px rgba(0, 0, 0, 0.16);
  backdrop-filter: blur(10px);
  user-select: none;
  opacity: 0;
  transform: translateY(3px) scale(0.98);
  pointer-events: none;
  transition: opacity 110ms ease-out, transform 110ms ease-out;
}
.sqc-floating[data-open="true"] {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
}
.sqc-floating-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--popover-foreground, var(--foreground));
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 100ms ease, color 100ms ease;
}
.sqc-floating-btn:hover {
  background: var(--accent, var(--ui-control-active-background));
  color: var(--accent-foreground, var(--foreground));
}
.sqc-floating-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-accent, var(--primary));
}
.sqc-floating-kbd {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  color: var(--ui-text-tertiary, var(--muted-foreground));
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  line-height: 1.3;
}

.sqc-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 4px;
  max-width: 100%;
  overflow: hidden;
}
.sqc-chip-wrap {
  position: relative;
  min-width: 0;
  flex-shrink: 0;
  max-width: 240px;
}
.sqc-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 240px;
  padding: 5px 9px 5px 6px;
  border-radius: 14px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: color-mix(in srgb, var(--background) 65%, transparent);
  color: var(--foreground);
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.sqc-chip:hover {
  border-color: var(--ui-accent, var(--primary));
  background: color-mix(in srgb, var(--accent, var(--muted)) 45%, transparent);
}
.sqc-chip-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 8px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: color-mix(in srgb, var(--muted) 45%, transparent);
  color: var(--ui-accent, var(--muted-foreground));
}
.sqc-chip-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.sqc-chip-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 15px;
  color: var(--foreground);
}
.sqc-chip-meta {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  line-height: 13px;
  color: var(--ui-text-tertiary, var(--muted-foreground));
}
.sqc-chip-remove {
  position: absolute;
  top: -4px;
  right: -4px;
  display: grid;
  place-items: center;
  width: 15px;
  height: 15px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: var(--background);
  color: var(--ui-text-secondary, var(--muted-foreground));
  cursor: pointer;
  opacity: 0;
  transition: opacity 110ms ease, background-color 110ms ease, color 110ms ease;
}
.sqc-chip-wrap:hover .sqc-chip-remove,
.sqc-chip-wrap:focus-within .sqc-chip-remove {
  opacity: 1;
}
.sqc-chip-remove:hover {
  background: var(--accent, var(--muted));
  color: var(--foreground);
}
.sqc-clear-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ui-text-tertiary, var(--muted-foreground));
  font-size: 11px;
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}
.sqc-clear-btn:hover {
  background: color-mix(in srgb, var(--accent, var(--muted)) 50%, transparent);
  color: var(--foreground);
}
.sqc-send-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--ui-accent, var(--primary)) 45%, transparent);
  background: color-mix(in srgb, var(--ui-accent, var(--primary)) 16%, transparent);
  color: var(--foreground);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}
.sqc-send-btn:hover {
  background: color-mix(in srgb, var(--ui-accent, var(--primary)) 26%, transparent);
  border-color: var(--ui-accent, var(--primary));
}

.sqc-popover {
  width: 380px;
  max-width: calc(100vw - 32px);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sqc-pop-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sqc-pop-source {
  font-size: 12px;
  font-weight: 600;
  color: var(--foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sqc-pop-stats {
  font-size: 11px;
  color: var(--ui-text-tertiary, var(--muted-foreground));
  flex-shrink: 0;
}
.sqc-pop-quote {
  max-height: 180px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: color-mix(in srgb, var(--muted) 35%, transparent);
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--foreground);
}
.sqc-pop-context-block {
  max-height: 110px;
  overflow-y: auto;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px dashed var(--border, var(--ui-stroke-secondary));
  font-size: 11px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--ui-text-secondary, var(--muted-foreground));
}
.sqc-pop-context-mark {
  display: inline-block;
  margin: 2px 0;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ui-accent, var(--primary)) 18%, transparent);
  color: var(--foreground);
  font-size: 10px;
  font-weight: 600;
}
.sqc-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 2px;
}
.sqc-pop-label {
  font-size: 12px;
  color: var(--ui-text-secondary, var(--muted-foreground));
}
.sqc-pop-note-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sqc-pop-note-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sqc-pop-note {
  width: 100%;
  box-sizing: border-box;
  min-height: 54px;
  max-height: 150px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, var(--ui-stroke-secondary));
  background: color-mix(in srgb, var(--muted) 35%, transparent);
  color: var(--foreground);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.sqc-pop-note::placeholder {
  color: var(--ui-text-tertiary, var(--muted-foreground));
}
.sqc-pop-note:focus {
  border-color: var(--ui-accent, var(--primary));
  background: color-mix(in srgb, var(--muted) 48%, transparent);
}
.sqc-pop-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border, var(--ui-stroke-secondary));
}
.sqc-pop-footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
`

function isMacLike() {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')
}

function formatRefValue(value) {
  if (!/[\s()[\]{}<>"'`]/.test(value)) {
    return value
  }
  if (!value.includes('`')) {
    return `\`${value}\``
  }
  if (!value.includes('"')) {
    return `"${value}"`
  }
  return `'${value.replace(/'/g, "\\'")}'`
}

function elementFromNode(node) {
  if (!node) return null
  return node.nodeType === 1 ? node : node.parentElement
}

function cleanText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim()
}

function collapseSpaces(text) {
  return cleanText(text).replace(/\s+/g, ' ')
}

function wordCount(text) {
  const trimmed = cleanText(text)
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function shortSnippet(text, maxLen = 42) {
  const line = collapseSpaces(text)
  if (line.length <= maxLen) return line
  return `${line.slice(0, maxLen - 1).trimEnd()}…`
}

function sessionKeyFrom(sessionId, storedSessionId) {
  return storedSessionId || sessionId || DRAFT_KEY
}

function activeSessionKey() {
  const stored = host.state.focusedStoredSessionId?.get?.()
  const focused = host.state.focusedSessionId?.get?.()
  const active = host.state.activeSessionId?.get?.()
  return sessionKeyFrom(focused || active || null, stored || null)
}

function isExcludedElement(el) {
  return Boolean(el && el.closest(EXCLUDED_SELECTOR))
}

function findMessageRoot(el) {
  return el ? el.closest(MESSAGE_ROOT_SELECTOR) : null
}

function detectRole(messageRoot) {
  if (!messageRoot) return 'transcript'
  const roleAttr = messageRoot.getAttribute('data-role')
  if (roleAttr === 'assistant' || roleAttr === 'user') return roleAttr
  const slot = messageRoot.getAttribute('data-slot') || ''
  if (slot.includes('assistant')) return 'assistant'
  if (slot.includes('user')) return 'user'
  return 'transcript'
}

function detectTurnOrdinal(messageRoot) {
  if (!messageRoot) return null
  const scroller =
    messageRoot.closest('[data-slot="thread-viewport"], [role="log"], main') ||
    messageRoot.parentElement?.parentElement ||
    document
  const roots = Array.from(scroller.querySelectorAll(MESSAGE_ROOT_SELECTOR))
  const idx = roots.indexOf(messageRoot)
  return idx >= 0 ? idx + 1 : null
}

function detectToolLabel(el) {
  if (!el) return null
  const toolBlock = el.closest('[data-slot="tool-block"], [data-tool-row], [data-tool-group]')
  if (!toolBlock) return null
  const summaryBtn = toolBlock.querySelector('button[aria-expanded], [data-tool-summary], summary, header')
  const raw = collapseSpaces(summaryBtn?.textContent || '')
  if (!raw) return 'Tool output'
  return raw.length > 56 ? `${raw.slice(0, 55).trimEnd()}…` : raw
}

function detectTimestamp(messageRoot) {
  if (!messageRoot) return null
  const timeEl = messageRoot.querySelector('time')
  if (timeEl) {
    return collapseSpaces(timeEl.getAttribute('title') || timeEl.getAttribute('datetime') || timeEl.textContent)
  }
  return null
}

function snapContextStart(text) {
  const trimmed = text.trimStart()
  if (trimmed.length < CONTEXT_WINDOW_CHARS - 20) return trimmed
  const firstSpace = trimmed.search(/[\s\n]/)
  if (firstSpace > 0 && firstSpace < 24) {
    return `…${trimmed.slice(firstSpace + 1).trimStart()}`
  }
  return `…${trimmed}`
}

function snapContextEnd(text) {
  const trimmed = text.trimEnd()
  if (trimmed.length < CONTEXT_WINDOW_CHARS - 20) return trimmed
  const lastSpace = trimmed.lastIndexOf(' ')
  if (lastSpace > trimmed.length - 24 && lastSpace > 0) {
    return `${trimmed.slice(0, lastSpace).trimEnd()}…`
  }
  return `${trimmed}…`
}

function readCleanContainerText(container) {
  if (!container) return ''
  // Prefer innerText so hidden chrome/aria nodes don't pollute context.
  const raw = typeof container.innerText === 'string' ? container.innerText : container.textContent || ''
  return cleanText(raw)
}

function extractSurroundingContext(container, selectedText) {
  const full = readCleanContainerText(container)
  const quote = cleanText(selectedText)
  if (!full || !quote) return { before: '', after: '' }
  // Skip surrounding context when the selection already covers almost the whole block.
  if (quote.length >= full.length * 0.85) return { before: '', after: '' }

  let idx = full.indexOf(quote)
  let matchLen = quote.length

  if (idx < 0) {
    const firstLine = quote.split('\n')[0]?.trim()
    if (firstLine && firstLine.length >= 12) {
      idx = full.indexOf(firstLine)
      if (idx >= 0) {
        const lastLine = quote.split('\n').at(-1)?.trim()
        const endIdx = lastLine ? full.indexOf(lastLine, idx) : -1
        matchLen = endIdx >= idx ? endIdx + lastLine.length - idx : firstLine.length
      }
    }
  }

  if (idx < 0) return { before: '', after: '' }

  const rawBefore = full.slice(Math.max(0, idx - CONTEXT_WINDOW_CHARS), idx).trim()
  const rawAfter = full.slice(idx + matchLen, idx + matchLen + CONTEXT_WINDOW_CHARS).trim()

  return {
    before: rawBefore ? (idx > CONTEXT_WINDOW_CHARS ? snapContextStart(rawBefore) : rawBefore) : '',
    after: rawAfter ? (idx + matchLen + CONTEXT_WINDOW_CHARS < full.length ? snapContextEnd(rawAfter) : rawAfter) : ''
  }
}

function inspectTranscriptSelection() {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null

  const text = cleanText(sel.toString())
  if (text.length < 2) return null

  const range = sel.getRangeAt(0)
  const startEl = elementFromNode(range.startContainer)
  const endEl = elementFromNode(range.endContainer)
  const commonEl = elementFromNode(range.commonAncestorContainer)

  if (isExcludedElement(startEl) || isExcludedElement(endEl) || isExcludedElement(commonEl)) {
    return null
  }

  const startRoot = findMessageRoot(startEl)
  const endRoot = findMessageRoot(endEl)
  const messageRoot = startRoot || endRoot || findMessageRoot(commonEl)
  if (!messageRoot) return null

  const multiMessage = Boolean(startRoot && endRoot && startRoot !== endRoot)
  const role = multiMessage ? 'transcript' : detectRole(messageRoot)
  const turnStart = detectTurnOrdinal(startRoot || messageRoot)
  const turnEnd = multiMessage ? detectTurnOrdinal(endRoot) : turnStart
  const toolLabel = !multiMessage ? detectToolLabel(startEl) || detectToolLabel(endEl) : null
  const messageId = !multiMessage ? messageRoot.getAttribute('data-message-id') || null : null
  const timestamp = !multiMessage ? detectTimestamp(messageRoot) : null

  const contextContainer = multiMessage
    ? null
    : startEl?.closest('[data-slot="tool-block"], [data-tool-row]') ||
      messageRoot.querySelector('[data-slot="aui_assistant-message-content"]') ||
      messageRoot

  const context = contextContainer ? extractSurroundingContext(contextContainer, text) : { before: '', after: '' }

  // Anchor rect for floating pill placement
  const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0)
  const anchorRect = rects[0] || range.getBoundingClientRect()
  const boundingRect = range.getBoundingClientRect()

  return {
    text,
    role,
    toolLabel,
    messageId,
    turnStart,
    turnEnd,
    timestamp,
    contextBefore: context.before,
    contextAfter: context.after,
    rect: {
      top: anchorRect.top || boundingRect.top,
      bottom: boundingRect.bottom || anchorRect.bottom,
      left: anchorRect.left || boundingRect.left,
      right: anchorRect.right || boundingRect.right,
      width: anchorRect.width || boundingRect.width
    },
    capturedAt: Date.now()
  }
}

function sourceDisplayLabel(item) {
  const parts = []
  if (item.toolLabel) {
    parts.push(`Tool: ${item.toolLabel}`)
  } else if (item.role === 'assistant') {
    parts.push('Assistant')
  } else if (item.role === 'user') {
    parts.push('User')
  } else {
    parts.push('Transcript')
  }
  if (item.turnStart && item.turnEnd && item.turnStart !== item.turnEnd) {
    parts.push(`#${item.turnStart}–#${item.turnEnd}`)
  } else if (item.turnStart) {
    parts.push(`#${item.turnStart}`)
  }
  return parts.join(' · ')
}

function formatExcerptMarkdown(item, index, total) {
  const header =
    total > 1
      ? `# Session Transcript Excerpt (${index + 1}/${total})`
      : '# Session Transcript Excerpt'
  const metaLines = [`- **Source:** ${sourceDisplayLabel(item)}`]
  if (item.messageId) metaLines.push(`- **Message ID:** ${item.messageId}`)
  if (item.timestamp) metaLines.push(`- **Timestamp:** ${item.timestamp}`)
  if (item.sessionKey && item.sessionKey !== DRAFT_KEY) {
    metaLines.push(`- **Session:** ${item.sessionKey}`)
  }

  const sections = [header, metaLines.join('\n'), '## Selected Text\n\n' + item.text]

  const trimmedNote = cleanText(item.note)
  if (trimmedNote) {
    sections.push('## User Note / Question\n\n' + trimmedNote)
  }

  const hasCtx = Boolean(item.includeContext && (item.contextBefore || item.contextAfter))
  if (hasCtx) {
    const ctxParts = []
    if (item.contextBefore) ctxParts.push(item.contextBefore)
    ctxParts.push('[... SELECTED EXCERPT ABOVE ...]')
    if (item.contextAfter) ctxParts.push(item.contextAfter)
    sections.push('## Surrounding Context (for reference)\n\n' + ctxParts.join('\n\n'))
  }

  return sections.join('\n\n')
}

function formatInlineAttachedContext(items) {
  return items
    .map((item, i) => {
      const tag = sourceDisplayLabel(item)
      const label = items.length > 1 ? `Excerpt ${i + 1}/${items.length}` : 'Excerpt'
      const lines = [`📌 [${label} · ${tag}]`, '```text', item.text, '```']
      const trimmedNote = cleanText(item.note)
      if (trimmedNote) {
        lines.push(`Note / Question: ${trimmedNote}`)
      }
      if (item.includeContext && (item.contextBefore || item.contextAfter)) {
        const ctx = [
          item.contextBefore ? `Before: ${item.contextBefore}` : '',
          item.contextAfter ? `After: ${item.contextAfter}` : ''
        ]
          .filter(Boolean)
          .join('\n')
        lines.push(`Surrounding context:\n${ctx}`)
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

function ExcerptChip({ item, onToggleContext, onChangeNote, onRemove }) {
  const [open, setOpen] = useState(false)
  const words = wordCount(item.text)
  const hasContext = Boolean(item.contextBefore || item.contextAfter)
  const trimmedNote = cleanText(item.note)
  const sourceLabel = sourceDisplayLabel(item)
  const IconComp = item.toolLabel
    ? icons.Terminal
    : item.role === 'user'
      ? icons.MessageCode
      : icons.MessageSquareText

  const metaParts = [sourceLabel, `${words}w`]
  if (hasContext && item.includeContext) {
    metaParts.push('+ctx')
  }
  if (trimmedNote) {
    metaParts.push('+note')
  }

  const tooltipLines = [sourceLabel, '', item.text.slice(0, 260)]
  if (trimmedNote) {
    tooltipLines.push('', `Note: ${trimmedNote.slice(0, 180)}`)
  }

  const closeAndFocusComposer = () => {
    setOpen(false)
    host.composer.focus(null)
  }

  return jsxs('div', {
    className: 'sqc-chip-wrap',
    children: [
      jsxs(Popover, {
        open,
        onOpenChange: setOpen,
        children: [
          jsx(PopoverTrigger, {
            asChild: true,
            children: jsxs('button', {
              type: 'button',
              className: 'sqc-chip',
              title: tooltipLines.join('\n'),
              children: [
                jsx('span', {
                  className: 'sqc-chip-icon',
                  children: jsx(IconComp, { size: 14 })
                }),
                jsxs('span', {
                  className: 'sqc-chip-body',
                  children: [
                    jsx('span', {
                      className: 'sqc-chip-title',
                      children: `“${shortSnippet(item.text, 38)}”`
                    }),
                    jsx('span', {
                      className: 'sqc-chip-meta',
                      children: metaParts.join(' · ')
                    })
                  ]
                })
              ]
            })
          }),
          jsx(PopoverContent, {
            side: 'top',
            align: 'start',
            className: 'sqc-popover',
            children: jsxs('div', {
              style: { display: 'flex', flexDirection: 'column', gap: '10px' },
              children: [
                jsxs('div', {
                  className: 'sqc-pop-header',
                  children: [
                    jsx('span', { className: 'sqc-pop-source', children: sourceLabel }),
                    jsx('span', {
                      className: 'sqc-pop-stats',
                      children: `${words} words · ${item.text.length} chars`
                    })
                  ]
                }),
                jsx('div', {
                  className: 'sqc-pop-quote',
                  children: item.text
                }),
                hasContext
                  ? jsxs('div', {
                      style: { display: 'flex', flexDirection: 'column', gap: '6px' },
                      children: [
                        jsxs('div', {
                          className: 'sqc-pop-row',
                          children: [
                            jsx('span', {
                              className: 'sqc-pop-label',
                              children: 'Include surrounding context'
                            }),
                            jsx(Switch, {
                              checked: Boolean(item.includeContext),
                              onCheckedChange: checked => onToggleContext(item.id, Boolean(checked))
                            })
                          ]
                        }),
                        item.includeContext
                          ? jsxs('div', {
                              className: 'sqc-pop-context-block',
                              children: [
                                item.contextBefore ? jsx('div', { children: item.contextBefore }) : null,
                                jsx('span', {
                                  className: 'sqc-pop-context-mark',
                                  children: 'SELECTED EXCERPT'
                                }),
                                item.contextAfter ? jsx('div', { children: item.contextAfter }) : null
                              ]
                            })
                          : null
                      ]
                    })
                  : null,
                jsxs('div', {
                  className: 'sqc-pop-note-wrap',
                  children: [
                    jsxs('div', {
                      className: 'sqc-pop-note-header',
                      children: [
                        jsx('label', {
                          className: 'sqc-pop-label',
                          htmlFor: `sqc-note-${item.id}`,
                          children: 'Note or question'
                        }),
                        jsx('span', {
                          className: 'sqc-pop-stats',
                          children: isMacLike() ? '⌘↵ done' : 'Ctrl+Enter done'
                        })
                      ]
                    }),
                    jsx('textarea', {
                      id: `sqc-note-${item.id}`,
                      className: 'sqc-pop-note',
                      rows: 2,
                      value: item.note || '',
                      placeholder: 'Add context or ask a question about this quote…',
                      onChange: event => onChangeNote(item.id, event.target.value),
                      onKeyDown: event => {
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                          event.preventDefault()
                          closeAndFocusComposer()
                        }
                      }
                    })
                  ]
                }),
                jsxs('div', {
                  className: 'sqc-pop-footer',
                  children: [
                    jsx('span', {
                      className: 'sqc-pop-stats',
                      children: 'Attaches automatically on Send'
                    }),
                    jsxs('div', {
                      className: 'sqc-pop-footer-actions',
                      children: [
                        jsx(Button, {
                          type: 'button',
                          variant: 'ghost',
                          size: 'sm',
                          onClick: () => {
                            setOpen(false)
                            onRemove(item.id)
                          },
                          children: 'Remove'
                        }),
                        jsx(Button, {
                          type: 'button',
                          variant: 'secondary',
                          size: 'sm',
                          onClick: closeAndFocusComposer,
                          children: 'Done'
                        })
                      ]
                    })
                  ]
                })
              ]
            })
          })
        ]
      }),
      jsx('button', {
        type: 'button',
        className: 'sqc-chip-remove',
        'aria-label': `Remove excerpt: ${shortSnippet(item.text, 24)}`,
        onClick: event => {
          event.stopPropagation()
          onRemove(item.id)
        },
        children: jsx(Codicon, { name: 'close', size: '0.625rem' })
      })
    ]
  })
}

function derivePromptFromExcerpts(items) {
  const noted = items
    .map(item => cleanText(item.note))
    .filter(Boolean)

  if (noted.length === 1) {
    return noted[0]
  }
  if (noted.length > 1) {
    const joined = noted.map((note, idx) => `${idx + 1}. ${note}`).join('\n')
    if (joined.length <= 360) {
      return joined
    }
    return 'Please address the notes on the attached transcript excerpts.'
  }
  return items.length === 1
    ? 'Please review the attached transcript excerpt.'
    : 'Please review the attached transcript excerpts.'
}

function ComposerExcerptStrip({ store, onSendExcerpts }) {
  const { sessionId, storedSessionId } = useComposerSession()
  const key = sessionKeyFrom(sessionId, storedSessionId)
  const bySession = useValue(store.bySession)
  const items = bySession[key] || []

  if (items.length === 0) {
    return null
  }

  const hasNotes = items.some(item => Boolean(cleanText(item.note)))

  return jsxs('div', {
    className: 'sqc-strip',
    'data-slot': 'sqc-excerpt-strip',
    children: [
      ...items.map(item =>
        jsx(
          ExcerptChip,
          {
            item,
            onToggleContext: (id, checked) => store.setIncludeContext(key, id, checked),
            onChangeNote: (id, note) => store.setNote(key, id, note),
            onRemove: id => store.remove(key, id)
          },
          item.id
        )
      ),
      jsx(Tip, {
        label: hasNotes
          ? 'Send attached excerpt(s) and note(s) now (or press Enter in the composer)'
          : 'Send attached excerpt(s) now (or type a prompt and press Enter)',
        children: jsxs('button', {
          type: 'button',
          className: 'sqc-send-btn',
          onClick: event =>
            void onSendExcerpts({
              key,
              sessionId: storedSessionId || sessionId || null,
              composerRoot: event.currentTarget.closest('[data-slot="composer-root"]')
            }),
          children: [
            jsx(icons.ArrowUp, { size: 12 }),
            jsx('span', { children: 'Send' })
          ]
        })
      }),
      items.length > 1
        ? jsx(Tip, {
            label: 'Remove all attached excerpts from this draft',
            children: jsx('button', {
              type: 'button',
              className: 'sqc-clear-btn',
              onClick: () => store.clear(key),
              children: `Clear (${items.length})`
            })
          })
        : null
    ]
  })
}

function createExcerptStore(prefsAtom) {
  const bySession = atom({})

  const add = (key, candidate) => {
    const current = bySession.get()[key] || []

    // Dedupe identical quote from the same message
    const duplicate = current.find(
      existing =>
        existing.text === candidate.text &&
        (existing.messageId || existing.turnStart) === (candidate.messageId || candidate.turnStart)
    )
    if (duplicate) {
      return { added: false, reason: 'duplicate', count: current.length }
    }

    if (current.length >= MAX_CHIPS_PER_SESSION) {
      return { added: false, reason: 'limit', count: current.length }
    }

    const prefs = prefsAtom.get()
    const entry = {
      id: randomUuid(),
      sessionKey: key,
      text: candidate.text,
      role: candidate.role,
      toolLabel: candidate.toolLabel,
      messageId: candidate.messageId,
      turnStart: candidate.turnStart,
      turnEnd: candidate.turnEnd,
      timestamp: candidate.timestamp,
      contextBefore: candidate.contextBefore,
      contextAfter: candidate.contextAfter,
      includeContext: Boolean(prefs.includeContextByDefault),
      note: '',
      createdAt: Date.now()
    }

    bySession.set({
      ...bySession.get(),
      [key]: [...current, entry]
    })

    return { added: true, entry, count: current.length + 1 }
  }

  const remove = (key, id) => {
    const map = bySession.get()
    const next = (map[key] || []).filter(item => item.id !== id)
    if (next.length === 0) {
      const copy = { ...map }
      delete copy[key]
      bySession.set(copy)
    } else {
      bySession.set({ ...map, [key]: next })
    }
  }

  const setIncludeContext = (key, id, includeContext) => {
    const map = bySession.get()
    const current = map[key] || []
    bySession.set({
      ...map,
      [key]: current.map(item => (item.id === id ? { ...item, includeContext } : item))
    })
  }

  const setNote = (key, id, note) => {
    const map = bySession.get()
    const current = map[key] || []
    bySession.set({
      ...map,
      [key]: current.map(item => (item.id === id ? { ...item, note } : item))
    })
  }

  const clear = key => {
    const map = bySession.get()
    if (!map[key]) return
    const copy = { ...map }
    delete copy[key]
    bySession.set(copy)
  }

  const getForSession = key => bySession.get()[key] || []

  return { bySession, add, remove, setIncludeContext, setNote, clear, getForSession }
}

function createFloatingPill(onAttach) {
  const root = document.createElement('div')
  root.className = 'sqc-floating'
  root.setAttribute('data-slot', 'sqc-floating')
  root.setAttribute('data-open', 'false')

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'sqc-floating-btn'

  const iconSpan = document.createElement('span')
  iconSpan.className = 'sqc-floating-icon'
  iconSpan.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9 10h6"/><path d="M12 7v6"/></svg>'

  const labelSpan = document.createElement('span')
  labelSpan.textContent = 'Attach to chat'

  const kbdSpan = document.createElement('span')
  kbdSpan.className = 'sqc-floating-kbd'
  kbdSpan.textContent = isMacLike() ? '⌘⌥Q' : 'Ctrl+Alt+Q'

  btn.append(iconSpan, labelSpan, kbdSpan)
  root.append(btn)

  // Keep the DOM selection intact when clicking the floating button.
  root.addEventListener('mousedown', event => {
    event.preventDefault()
    event.stopPropagation()
  })

  btn.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    onAttach()
  })

  document.body.append(root)

  const hide = () => {
    root.setAttribute('data-open', 'false')
  }

  const showAt = rect => {
    // Make measurable off-screen first if needed
    const width = root.offsetWidth || 184
    const height = root.offsetHeight || 34
    const margin = 10

    const centerX = rect.left + rect.width / 2
    const left = Math.max(margin, Math.min(window.innerWidth - width - margin, Math.round(centerX - width / 2)))
    let top = Math.round(rect.top - height - 8)
    if (top < 46) {
      top = Math.min(window.innerHeight - height - margin, Math.round(rect.bottom + 8))
    }

    root.style.left = `${left}px`
    root.style.top = `${top}px`
    root.setAttribute('data-open', 'true')
  }

  const destroy = () => {
    root.remove()
  }

  return { root, showAt, hide, destroy }
}

export default {
  id: ID,
  name: 'Transcript Quote Chips',
  description: 'Select text in the session transcript and attach it to the composer as context chips.',
  defaultEnabled: true,

  register(ctx) {
    const prefs = atom({ ...DEFAULT_PREFS, ...ctx.storage.get('prefs', {}) })
    const updatePrefs = patch => {
      const next = { ...prefs.get(), ...patch }
      prefs.set(next)
      ctx.storage.set('prefs', next)
    }

    const style = document.createElement('style')
    style.textContent = CSS
    document.head.append(style)
    ctx.onDispose(() => style.remove())

    const store = createExcerptStore(prefs)
    let lastSelection = null
    let pointerDown = false
    let syncTimer = null
    let submittingExcerpts = false

    const clearSyncTimer = () => {
      if (syncTimer !== null) {
        clearTimeout(syncTimer)
        syncTimer = null
      }
    }
    ctx.onDispose(clearSyncTimer)

    const sendExcerptsNow = async ({ key, sessionId = null, composerRoot = null } = {}) => {
      if (submittingExcerpts) return false
      const targetKey = key || activeSessionKey()
      const items = store.getForSession(targetKey)
      if (items.length === 0) return false

      const composerTarget = sessionId || (targetKey !== DRAFT_KEY ? targetKey : null)

      // Never bypass native composer submit when native file/image attachments are staged;
      // external submit intentionally omits native attachments.
      if (composerRoot?.querySelector('[data-slot="composer-attachments"]')) {
        host.composer.focus(composerTarget)
        host.notify({
          kind: 'info',
          message: 'Press Enter or click the main Send button to include your other attachments.'
        })
        return false
      }

      submittingExcerpts = true
      try {
        const liveDraft = cleanText((await host.composer.getDraft(composerTarget)) || '')
        const promptText = liveDraft || derivePromptFromExcerpts(items)
        const accepted = host.composer.submit(composerTarget, promptText)
        if (accepted && liveDraft) {
          // External submit leaves any pre-typed draft text in place; clear it once accepted.
          await host.composer.setDraft(composerTarget, '')
        }
        if (accepted) {
          haptic('tap')
        }
        return Boolean(accepted)
      } finally {
        setTimeout(() => {
          submittingExcerpts = false
        }, 250)
      }
    }

    const attachSelection = ({ allowFallback = false, silentEmpty = false } = {}) => {
      let info = inspectTranscriptSelection()
      if (!info && allowFallback && lastSelection && Date.now() - lastSelection.capturedAt <= LAST_SELECTION_TTL_MS) {
        info = lastSelection
      }

      if (!info) {
        if (!silentEmpty) {
          host.notify({
            kind: 'info',
            message: 'Highlight text in the session transcript first, then click Attach or press Ctrl+Alt+Q.'
          })
        }
        return false
      }

      const key = activeSessionKey()
      const result = store.add(key, info)

      if (!result.added) {
        if (result.reason === 'duplicate') {
          host.notify({ kind: 'info', message: 'That transcript excerpt is already attached.' })
        } else if (result.reason === 'limit') {
          host.notify({
            kind: 'warning',
            message: `Up to ${MAX_CHIPS_PER_SESSION} transcript excerpts can be attached per message.`
          })
        }
        floatingPill.hide()
        host.composer.focus(null)
        return false
      }

      haptic('tap')
      floatingPill.hide()
      lastSelection = null

      try {
        window.getSelection()?.removeAllRanges()
      } catch {
        // Ignore selection-clear errors
      }

      host.composer.focus(null)
      return true
    }

    const floatingPill = createFloatingPill(() => {
      attachSelection({ allowFallback: true })
    })
    ctx.onDispose(() => floatingPill.destroy())

    const syncFloatingPill = () => {
      if (pointerDown || !prefs.get().showFloatingButton) {
        floatingPill.hide()
        return
      }
      const info = inspectTranscriptSelection()
      if (!info) {
        floatingPill.hide()
        return
      }
      lastSelection = info
      floatingPill.showAt(info.rect)
    }

    const scheduleSync = delayMs => {
      clearSyncTimer()
      syncTimer = setTimeout(() => {
        syncTimer = null
        syncFloatingPill()
      }, delayMs)
    }

    ctx.addEventListener(document, 'mousedown', event => {
      if (floatingPill.root.contains(event.target)) return
      pointerDown = true
      floatingPill.hide()
    })

    ctx.addEventListener(document, 'mouseup', event => {
      if (floatingPill.root.contains(event.target)) return
      pointerDown = false
      scheduleSync(20)
    })

    ctx.addEventListener(document, 'selectionchange', () => {
      if (pointerDown) return
      const info = inspectTranscriptSelection()
      if (info) {
        lastSelection = info
        if (prefs.get().showFloatingButton) {
          scheduleSync(60)
        }
      } else {
        floatingPill.hide()
      }
    })

    ctx.addEventListener(
      document,
      'scroll',
      () => {
        floatingPill.hide()
      },
      true
    )

    ctx.addEventListener(window, 'resize', () => {
      floatingPill.hide()
    })

    // Capture-phase Esc hides the floating pill; Ctrl/Cmd+L attaches an active
    // transcript selection (matching Hermes's Terminal/Preview Ctrl+L pattern)
    // and passes straight through when nothing in the transcript is selected.
    // Bare Enter inside a completely empty composer submits attached excerpt
    // chips (using their Note/Question text) so users don't have to type
    // filler text just to unlock Send.
    ctx.addEventListener(
      window,
      'keydown',
      event => {
        if (event.key === 'Escape') {
          floatingPill.hide()
          return
        }
        if (
          event.key === 'Enter' &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.isComposing &&
          event.keyCode !== 229 &&
          !submittingExcerpts
        ) {
          const targetEl = elementFromNode(event.target)
          const editor = targetEl?.closest?.('[data-slot="composer-rich-input"]')
          if (editor) {
            const composerRoot = editor.closest('[data-slot="composer-root"]')
            const hasEditorText = Boolean((editor.innerText || '').trim()) || Boolean(editor.querySelector('[data-ref-text]'))
            const hasNativeAttachments = Boolean(composerRoot?.querySelector('[data-slot="composer-attachments"]'))
            const hasOpenMenu = Boolean(document.querySelector('[role="listbox"]'))
            const isBusy = Boolean(host.state.busy?.get?.())
            const key = activeSessionKey()
            const items = store.getForSession(key)

            if (!hasEditorText && !hasNativeAttachments && !hasOpenMenu && !isBusy && items.length > 0) {
              event.preventDefault()
              event.stopImmediatePropagation()
              void sendExcerptsNow({ key, sessionId: null, composerRoot })
              return
            }
          }
        }
        if (
          prefs.get().captureCtrlL &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'l'
        ) {
          const info = inspectTranscriptSelection()
          if (info) {
            event.preventDefault()
            event.stopImmediatePropagation()
            attachSelection({ allowFallback: false, silentEmpty: true })
          }
        }
      },
      true
    )

    // 1. Composer top strip: removable, previewable excerpt chips scoped per session
    ctx.register({
      id: 'chips',
      area: COMPOSER_AREAS.top,
      order: 40,
      render: () => jsx(ComposerExcerptStrip, { store, onSendExcerpts: sendExcerptsNow })
    })

    // 2. Composer middleware: save excerpts to Hermes's composer-pastes as `@file:`
    //    chips on submit (or inline `--- Attached Context ---` fallback)
    ctx.register({
      id: 'middleware',
      area: COMPOSER_AREAS.middleware,
      order: 20,
      data: {
        handler: async draft => {
          const key = activeSessionKey()
          let items = store.getForSession(key)
          let targetKey = key
          if (items.length === 0 && key !== DRAFT_KEY) {
            const draftItems = store.getForSession(DRAFT_KEY)
            if (draftItems.length > 0) {
              items = draftItems
              targetKey = DRAFT_KEY
            }
          }

          if (items.length === 0) {
            return draft
          }

          const trimmed = (draft.text || '').trim()
          // Never attach transcript excerpts to slash commands (/status, /clear, etc.).
          if (trimmed.startsWith('/')) {
            return draft
          }

          const mode = prefs.get().deliveryMode
          const savePasted = typeof window !== 'undefined' ? window.hermesDesktop?.savePastedText : null

          if (mode === 'file' && typeof savePasted === 'function') {
            try {
              const refs = []
              for (let i = 0; i < items.length; i += 1) {
                const doc = formatExcerptMarkdown(items[i], i, items.length)
                const savedPath = await savePasted(doc)
                if (savedPath) {
                  refs.push(`@file:${formatRefValue(savedPath)}`)
                }
              }

              if (refs.length > 0) {
                store.clear(targetKey)
                const nextText = [refs.join('\n'), draft.text || ''].filter(Boolean).join('\n\n')
                return { ...draft, text: nextText }
              }
            } catch {
              // Fall through cleanly to inline Attached Context delivery.
            }
          }

          const inlineBlock = formatInlineAttachedContext(items)
          store.clear(targetKey)
          const base = draft.text || ''
          const nextText = base
            ? `${base}\n\n--- Attached Context ---\n\n${inlineBlock}`
            : `Please reference the attached transcript excerpt.\n\n--- Attached Context ---\n\n${inlineBlock}`
          return { ...draft, text: nextText }
        }
      }
    })

    // 3. Composer "+" attach menu row
    ctx.register({
      id: 'attach-menu',
      area: COMPOSER_AREAS.attachments,
      order: 60,
      data: {
        label: 'Attach transcript selection',
        icon: 'quote',
        run: () => {
          attachSelection({ allowFallback: true })
        }
      }
    })

    // 4. Rebindable keyboard shortcut (Settings -> Keybinds)
    ctx.register({
      id: 'attach-keybind',
      area: KEYBINDS_AREA,
      data: {
        id: 'session-quote-context.attach',
        label: 'Attach selected transcript text to chat',
        category: 'composer',
        defaults: ['mod+alt+q'],
        run: () => {
          attachSelection({ allowFallback: false })
        }
      }
    })

    // 5. Command Palette (Ctrl+K / Cmd+K)
    ctx.registerMany([
      {
        id: 'palette-attach',
        area: PALETTE_AREA,
        data: {
          id: 'session-quote-context.attach',
          label: 'Attach selected transcript text to chat',
          keywords: ['quote', 'excerpt', 'transcript', 'selection', 'context', 'attach'],
          run: () => {
            attachSelection({ allowFallback: true })
          }
        }
      },
      {
        id: 'palette-clear',
        area: PALETTE_AREA,
        data: {
          id: 'session-quote-context.clear',
          label: 'Clear attached transcript excerpts',
          keywords: ['quote', 'excerpt', 'clear', 'remove', 'context'],
          run: () => {
            const key = activeSessionKey()
            const count = store.getForSession(key).length
            store.clear(key)
            if (count > 0) {
              haptic('tap')
              host.notify({ kind: 'info', message: `Cleared ${count} attached excerpt${count === 1 ? '' : 's'}.` })
            }
          }
        }
      }
    ])

    // 6. Settings -> Plugins -> Transcript Quote Chips
    ctx.registerSettingsPage?.({
      id: 'settings',
      title: 'Transcript Quote Chips',
      icon: 'quote',
      render: function QuoteChipsSettings() {
        const current = useValue(prefs)
        return jsxs('div', {
          children: [
            jsx(ToggleRow, {
              checked: current.showFloatingButton,
              label: 'Floating "Attach to chat" button',
              description: 'Show a compact pill above highlighted transcript text.',
              onChange: on => updatePrefs({ showFloatingButton: on })
            }),
            jsx(ToggleRow, {
              checked: current.includeContextByDefault,
              label: 'Include surrounding context by default',
              description: 'Attach brief before/after context alongside each highlighted quote (can also be toggled per chip).',
              onChange: on => updatePrefs({ includeContextByDefault: on })
            }),
            jsx(ToggleRow, {
              checked: current.captureCtrlL,
              label: 'Ctrl+L attaches active transcript selection',
              description: 'Matches Terminal/Preview selection shortcut; falls back to focusing the composer when nothing is selected.',
              onChange: on => updatePrefs({ captureCtrlL: on })
            }),
            jsx(ListRow, {
              title: 'Delivery format',
              description: 'Save excerpts as clickable @file chips via composer-pastes, or append inline under Attached Context.',
              action: jsx(SegmentedControl, {
                value: current.deliveryMode,
                onChange: value => updatePrefs({ deliveryMode: value }),
                options: [
                  { id: 'file', label: '@file chip' },
                  { id: 'inline', label: 'Inline context' }
                ]
              })
            })
          ]
        })
      }
    })
  }
}
