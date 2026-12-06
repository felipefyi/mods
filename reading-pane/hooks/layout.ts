// Pure Markdown-to-rows layout: every row it returns fits `width` cells, so
// the pane can scroll its own window one row at a time and keep the progress
// bar pinned above it.

export type Style = 'plain' | 'bold' | 'italic' | 'code' | 'link'
export type Span = { text: string; style: Style }
export type RowKind = 'h1' | 'h2' | 'h3' | 'body' | 'code' | 'quote' | 'rule' | 'blank'
export type Row = { kind: RowKind; spans: Span[]; prefix: string }
export type Heading = { row: number; text: string; level: number }
export type Layout = { rows: Row[]; headings: Heading[]; words: number }

// A link's address may hold one level of balanced parentheses, as Wikipedia's do.
const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\[[^\]]+\]\((?:[^()]|\([^()]*\))*\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g

export function parseInline(text: string): Span[] {
  const spans: Span[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    if (at > last) spans.push({ text: text.slice(last, at), style: 'plain' })
    const t = m[0]
    if (t.startsWith('**') || t.startsWith('__')) spans.push({ text: t.slice(2, -2), style: 'bold' })
    else if (t.startsWith('`')) spans.push({ text: t.slice(1, -1), style: 'code' })
    else if (t.startsWith('[')) spans.push({ text: t.slice(1, t.indexOf('](')), style: 'link' })
    else spans.push({ text: t.slice(1, -1), style: 'italic' })
    last = at + t.length
  }
  if (last < text.length) spans.push({ text: text.slice(last), style: 'plain' })
  return spans
}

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

export function layout(markdown: string, width: number): Layout {
  const rows: Row[] = []
  const headings: Heading[] = []
  let words = 0
  let inCode = false
  const src = markdown.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n')

  const blank = () => {
    if (rows.length > 0 && rows[rows.length - 1]?.kind !== 'blank') rows.push({ kind: 'blank', spans: [], prefix: '' })
  }
  const block = (kind: RowKind, text: string, first: string, rest: string) => {
    words += text.split(/\s+/).filter(Boolean).length
    wrapSpans(parseInline(text), width - first.length).forEach((spans, i) =>
      rows.push({ kind, spans, prefix: i === 0 ? first : rest }),
    )
  }

  for (const raw of src) {
    if (/^\s*(```|~~~)/.test(raw)) {
      inCode = !inCode
      if (inCode) blank()
      continue
    }
    if (inCode) {
      words += raw.split(/\s+/).filter(Boolean).length
      for (const part of hardWrap(raw, width - 2)) rows.push({ kind: 'code', spans: [{ text: part, style: 'code' }], prefix: '  ' })
      continue
    }
    const line = raw.trimEnd()
    if (line.trim() === '') { blank(); continue }

    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (h) {
      blank()
      const level = (h[1] ?? '#').length
      const title = h[2] ?? ''
      headings.push({ row: rows.length, text: title.replace(/[*_`]/g, ''), level })
      block(level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3', title, '', '')
      blank()
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blank()
      rows.push({ kind: 'rule', spans: [{ text: '─'.repeat(Math.max(4, width)), style: 'plain' }], prefix: '' })
      blank()
      continue
    }
    const q = /^\s*>\s?(.*)$/.exec(line)
    if (q) { block('quote', q[1] ?? '', '│ ', '│ '); continue }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      const indent = ' '.repeat(Math.min((li[1] ?? '').length, 8))
      const mark = li[2] ?? '-'
      const marker = /\d/.test(mark) ? `${mark} ` : '• '
      block('body', li[3] ?? '', indent + marker, indent + ' '.repeat(marker.length))
      continue
    }
    block('body', line.trim(), '', '')
  }
  while (rows.length > 0 && rows[rows.length - 1]?.kind === 'blank') rows.pop()
  return { rows, headings, words }
}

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

// ── Blocks, for surfaces that wrap text themselves (the desktop app) ──────────

export type BlockKind = 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'quote' | 'code' | 'rule'
export type Block = {
  kind: BlockKind
  text: string
  spans: Span[]
  /** A list item's marker: `•` or its number, such as `2.`. */
  marker: string
  /** A list item's nesting depth, 0 at the margin. */
  depth: number
  /** True on a list's last item, which keeps the space below the list. */
  isListEnd: boolean
}

/** Splits Markdown into paragraphs, headings, list items, quotes and code. */
export function parseBlocks(markdown: string): Block[] {
  const out: Block[] = []
  const src = markdown.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n')
  let para: string[] = []
  let quote: string[] = []
  let code: string[] | null = null
  let isInItem = false

  const push = (kind: BlockKind, text: string, marker = '', depth = 0) =>
    out.push({ kind, text, spans: kind === 'code' ? [{ text, style: 'code' }] : parseInline(text), marker, depth, isListEnd: false })
  const flush = () => {
    if (para.length > 0) push('p', para.join(' '))
    if (quote.length > 0) push('quote', quote.join(' '))
    para = []
    quote = []
  }

  for (const raw of src) {
    if (/^\s*(```|~~~)/.test(raw)) {
      if (code === null) {
        flush()
        isInItem = false
        code = []
      } else {
        push('code', code.join('\n'))
        code = null
      }
      continue
    }
    if (code !== null) {
      code.push(raw)
      continue
    }
    const line = raw.trimEnd()
    if (line.trim() === '') {
      flush()
      isInItem = false
      continue
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (h) {
      flush()
      isInItem = false
      const level = (h[1] ?? '#').length
      push(level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3', h[2] ?? '')
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      isInItem = false
      push('rule', '')
      continue
    }
    const q = /^\s*>\s?(.*)$/.exec(line)
    if (q) {
      if (para.length > 0) flush()
      quote.push(q[1] ?? '')
      continue
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (li) {
      flush()
      const mark = li[2] ?? '-'
      push('li', li[3] ?? '', /\d/.test(mark) ? mark.replace(')', '.') : '•', Math.min(4, Math.floor((li[1] ?? '').length / 2)))
      isInItem = true
      continue
    }
    // A line after a quote ends the quote first, so the two keep their order.
    if (quote.length > 0) flush()
    const last = out[out.length - 1]
    if (isInItem && last?.kind === 'li' && para.length === 0) {
      // A wrapped list item's next line belongs to the item.
      last.text = `${last.text} ${line.trim()}`
      last.spans = parseInline(last.text)
      continue
    }
    para.push(line.trim())
  }
  if (code !== null) push('code', code.join('\n'))
  flush()
  out.forEach((b, i) => {
    const after = out[i + 1]
    // A list ends before anything else, or where bullets turn to numbers or back.
    if (b.kind === 'li' && (after?.kind !== 'li' || (after.marker === '•') !== (b.marker === '•'))) b.isListEnd = true
  })
  return out
}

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
    Math.max(8, columns * (b.kind === 'h1' ? 0.6 : b.kind === 'h2' ? 0.8 : 1.1) - (b.kind === 'li' ? 3 + b.depth * 2 : 0))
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
  let words = 0
  blocks.forEach((b, i) => {
    words += b.text.split(/\s+/).filter(Boolean).length
    if (b.kind === 'h1' || b.kind === 'h2' || b.kind === 'h3') {
      headings.push({ row: i, text: b.text.replace(/[*_`]/g, ''), level: b.kind === 'h1' ? 1 : b.kind === 'h2' ? 2 : 3 })
    }
  })
  return { rows: [], headings, words }
}
