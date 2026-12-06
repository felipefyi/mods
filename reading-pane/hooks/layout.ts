// Markdown, parsed by marked's lexer, turned into what the pane draws: blocks
// (headings, paragraphs, list items, quotes, code) that a surface wraps itself
// (the desktop app), and rows that each fit `width` cells for the terminal,
// where the pane scrolls its own window under a pinned progress bar.

import { lexer } from '../vendor/marked.esm.js'
import type { Token, Tokens } from '../vendor/marked.esm.js'

export type Style = 'plain' | 'bold' | 'italic' | 'code' | 'link'
export type Span = { text: string; style: Style }
export type RowKind = 'h1' | 'h2' | 'h3' | 'body' | 'code' | 'quote' | 'rule' | 'blank'
export type Row = { kind: RowKind; spans: Span[]; prefix: string }
export type Heading = { row: number; text: string; level: number }
export type Layout = { rows: Row[]; headings: Heading[]; words: number }

export type BlockKind = 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'quote' | 'code' | 'rule'
export type Block = {
  kind: BlockKind
  text: string
  spans: Span[]
  /** A list item's marker: `•`, its number such as `2.`, or a task's box. */
  marker: string
  /** A list item's nesting depth, 0 at the margin. */
  depth: number
  /** True on a list's last item, which keeps the space below the list. */
  isListEnd: boolean
}

// ── Inline text ──────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** The lexer leaves HTML entities as written; the pane shows characters. */
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  })
}

function pushSpan(out: Span[], text: string, style: Style) {
  if (text === '') return
  const prev = out[out.length - 1]
  if (prev && prev.style === style) prev.text += text
  else out.push({ text, style })
}

/**
 * Flattens marked's inline tokens into styled runs. Styles don't nest in the
 * pane, so the outer one wins (a link's bold words stay a link); soft line
 * breaks fold into spaces, as a reader sees them.
 */
function inlineSpans(tokens: Token[] | undefined, style: Style = 'plain', out: Span[] = []): Span[] {
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'strong':
        inlineSpans((t as Tokens.Strong).tokens, style === 'plain' ? 'bold' : style, out)
        break
      case 'em':
        inlineSpans((t as Tokens.Em).tokens, style === 'plain' ? 'italic' : style, out)
        break
      case 'codespan':
        pushSpan(out, decodeEntities((t as Tokens.Codespan).text), 'code')
        break
      case 'link':
        inlineSpans((t as Tokens.Link).tokens, 'link', out)
        break
      case 'image':
        pushSpan(out, (t as Tokens.Image).text || 'image', 'italic')
        break
      case 'br':
        pushSpan(out, ' ', style)
        break
      case 'html':
      case 'tag':
      case 'checkbox':
        // Raw tags are left out; a task's box is drawn as its marker.
        break
      default: {
        const nested = (t as { tokens?: Token[] }).tokens
        if (nested && nested.length > 0) inlineSpans(nested, style, out)
        else if ('text' in t && typeof t.text === 'string') pushSpan(out, decodeEntities(t.text).replace(/\s*\n\s*/g, ' '), style)
      }
    }
  }
  return out
}

/** Inline Markdown as styled runs: `**bold**`, `*italic*`, `` `code` ``, links. */
export function parseInline(text: string): Span[] {
  const first = lexer(text)[0] as { tokens?: Token[] } | undefined
  return inlineSpans(first?.tokens)
}

const textOf = (spans: Span[]) => spans.map(s => s.text).join('')

// ── Blocks ───────────────────────────────────────────────────────────────────

/** A table as aligned rows of plain text, drawn as code. */
function tableText(t: Tokens.Table) {
  const cell = (c: Tokens.TableCell) => textOf(inlineSpans(c.tokens))
  const rows = [t.header.map(cell), ...t.rows.map(r => r.map(cell))]
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map(r => (r[i] ?? '').length))) ?? []
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' │ ').trimEnd()
  const [head, ...body] = rows
  return [line(head ?? []), widths.map(w => '─'.repeat(w)).join('─┼─'), ...body.map(line)].join('\n')
}

function pushBlocks(tokens: Token[], out: Block[], depth: number, inQuote: boolean) {
  const push = (kind: BlockKind, spans: Span[], marker = '', d = depth) =>
    out.push({ kind, text: textOf(spans), spans, marker, depth: d, isListEnd: false })

  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        const h = t as Tokens.Heading
        push(h.depth === 1 ? 'h1' : h.depth === 2 ? 'h2' : 'h3', inlineSpans(h.tokens))
        break
      }
      case 'paragraph':
      case 'text': {
        const spans = inlineSpans((t as Tokens.Paragraph).tokens ?? [{ type: 'text', raw: t.raw, text: (t as Tokens.Text).text } as Token])
        push(inQuote ? 'quote' : 'p', spans)
        break
      }
      case 'blockquote':
        pushBlocks((t as Tokens.Blockquote).tokens, out, depth, true)
        break
      case 'list': {
        const list = t as Tokens.List
        const start = typeof list.start === 'number' ? list.start : 1
        list.items.forEach((item, i) => {
          const marker = item.task ? (item.checked ? '☑' : '☐') : list.ordered ? `${start + i}.` : '•'
          // An item's own text, then any list nested in it, one level deeper.
          const own = item.tokens.filter(x => x.type !== 'list')
          const spans = own.flatMap(x => (x.type === 'text' || x.type === 'paragraph' ? inlineSpans((x as Tokens.Text).tokens ?? []) : []))
          push('li', spans, marker)
          for (const nested of item.tokens.filter(x => x.type === 'list')) pushBlocks([nested], out, depth + 1, inQuote)
        })
        const last = out[out.length - 1]
        if (last?.kind === 'li') last.isListEnd = true
        break
      }
      case 'code':
        out.push({ kind: 'code', text: (t as Tokens.Code).text, spans: [{ text: (t as Tokens.Code).text, style: 'code' }], marker: '', depth, isListEnd: false })
        break
      case 'table': {
        const text = tableText(t as Tokens.Table)
        out.push({ kind: 'code', text, spans: [{ text, style: 'code' }], marker: '', depth, isListEnd: false })
        break
      }
      case 'hr':
        push('rule', [])
        break
      default:
        // space, def, raw html: nothing to draw.
        break
    }
  }
}

/** Markdown as headings, paragraphs, list items, quotes and code, in order. */
export function parseBlocks(markdown: string): Block[] {
  const out: Block[] = []
  pushBlocks(lexer(markdown.replace(/\r\n?/g, '\n')), out, 0, false)
  return out
}

// ── Terminal rows ────────────────────────────────────────────────────────────

// Greedy word wrap across styled spans; a word longer than the line is cut.
function wrapSpans(spans: Span[], width: number): Span[][] {
  const w = Math.max(4, width)
  const lines: Span[][] = []
  let line: Span[] = []
  let used = 0
  const push = (text: string, style: Style) => {
    const prev = line[line.length - 1]
    if (prev && prev.style === style) prev.text += text
    else line.push({ text, style })
    used += text.length
  }
  const breakLine = () => {
    const end = line[line.length - 1]
    if (end) end.text = end.text.replace(/\s+$/, '')
    lines.push(line)
    line = []
    used = 0
  }
  for (const span of spans) {
    for (const piece of span.text.split(/(\s+)/)) {
      if (piece === '') continue
      if (/^\s+$/.test(piece)) {
        if (used > 0 && used < w) push(' ', span.style)
        continue
      }
      let word = piece
      if (used > 0 && used + word.length > w) breakLine()
      while (word.length > w - used) {
        const cut = w - used
        if (cut > 0) push(word.slice(0, cut), span.style)
        word = word.slice(Math.max(0, cut))
        breakLine()
      }
      push(word, span.style)
    }
  }
  if (line.length > 0 || lines.length === 0) breakLine()
  return lines
}

function hardWrap(text: string, width: number): string[] {
  const w = Math.max(4, width)
  if (text.length <= w) return [text]
  const out: string[] = []
  for (let i = 0; i < text.length; i += w) out.push(text.slice(i, i + w))
  return out
}

/** The document as rows that each fit `width` cells, with its headings' rows. */
export function layout(markdown: string, width: number): Layout {
  const rows: Row[] = []
  const headings: Heading[] = []
  const blank = () => {
    if (rows.length > 0 && rows[rows.length - 1]?.kind !== 'blank') rows.push({ kind: 'blank', spans: [], prefix: '' })
  }
  const wrapped = (kind: RowKind, spans: Span[], first: string, rest: string) =>
    wrapSpans(spans, width - first.length).forEach((line, i) => rows.push({ kind, spans: line, prefix: i === 0 ? first : rest }))

  const blocks = parseBlocks(markdown)
  for (const b of blocks) {
    switch (b.kind) {
      case 'h1':
      case 'h2':
      case 'h3':
        blank()
        headings.push({ row: rows.length, text: b.text, level: b.kind === 'h1' ? 1 : b.kind === 'h2' ? 2 : 3 })
        wrapped(b.kind, b.spans, '', '')
        blank()
        break
      case 'li': {
        const indent = '  '.repeat(Math.min(b.depth, 4))
        const marker = `${b.marker} `
        wrapped('body', b.spans, indent + marker, indent + ' '.repeat(marker.length))
        if (b.isListEnd) blank()
        break
      }
      case 'quote':
        wrapped('quote', b.spans, '│ ', '│ ')
        blank()
        break
      case 'code':
        blank()
        for (const line of b.text.split('\n')) {
          for (const part of hardWrap(line, width - 2)) rows.push({ kind: 'code', spans: [{ text: part, style: 'code' }], prefix: '  ' })
        }
        blank()
        break
      case 'rule':
        blank()
        rows.push({ kind: 'rule', spans: [{ text: '─'.repeat(Math.max(4, width)), style: 'plain' }], prefix: '' })
        blank()
        break
      default:
        wrapped('body', b.spans, '', '')
        blank()
    }
  }
  while (rows.length > 0 && rows[rows.length - 1]?.kind === 'blank') rows.pop()
  return { rows, headings, words: countWords(blocks) }
}

const countWords = (blocks: Block[]) => blocks.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0)

/** The heading the reader is under at `row`, if any. */
export function headingAt(l: Layout, row: number): Heading | undefined {
  let found: Heading | undefined
  for (const h of l.headings) {
    if (h.row > row) break
    found = h
  }
  return found
}

/** The heading's text, under its `##` parent when it is a `###` or deeper. */
export function sectionAt(l: Layout, row: number): string | undefined {
  const h = headingAt(l, row)
  if (!h) return undefined
  if (h.level <= 2) return h.text
  let parent: Heading | undefined
  for (const p of l.headings) {
    if (p.row >= h.row) break
    if (p.level === 2) parent = p
  }
  return parent ? `${parent.text} › ${h.text}` : h.text
}

// ── Desktop spacing and estimates ────────────────────────────────────────────

/** Space a block keeps above and below it, in rows, as the desktop pane draws it. */
export function blockMargins(b: Block): { top: number; bottom: number } {
  switch (b.kind) {
    case 'h1': return { top: 0, bottom: 1 }
    case 'h2': return { top: 2, bottom: 1 }
    case 'h3': return { top: 1, bottom: 0 }
    // Half a row between a list's items, a full row after the list.
    case 'li': return { top: 0, bottom: b.isListEnd ? 1 : 0.5 }
    default: return { top: 0, bottom: 1 }
  }
}

/**
 * A guess at each block's first row when `columns` wide, for telling which
 * block a scroll offset lands in. Callers scale it to the surface's real height.
 */
export function estimateBlockStarts(blocks: Block[], columns: number): { starts: number[]; total: number } {
  const perRow = (b: Block) =>
    Math.max(8, columns * (b.kind === 'h1' || b.kind === 'h2' ? 0.6 : 1.1) - (b.kind === 'li' ? 3 + b.depth * 2 : 0))
  const starts: number[] = []
  let row = 0
  for (const b of blocks) {
    const m = blockMargins(b)
    row += m.top
    starts.push(row)
    const lines = b.kind === 'code'
      ? b.text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / (columns * 0.95))), 0)
      : b.kind === 'rule' ? 1 : Math.max(1, Math.ceil(b.text.length / perRow(b)))
    row += lines + m.bottom
  }
  return { starts, total: row }
}

/** Headings indexed by block, so `headingAt` and `sectionAt` work on blocks. */
export function blockOutline(blocks: Block[]): Layout {
  const headings: Heading[] = []
  blocks.forEach((b, i) => {
    if (b.kind === 'h1' || b.kind === 'h2' || b.kind === 'h3') {
      headings.push({ row: i, text: b.text, level: b.kind === 'h1' ? 1 : b.kind === 'h2' ? 2 : 3 })
    }
  })
  return { rows: [], headings, words: countWords(blocks) }
}
