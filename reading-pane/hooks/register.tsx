import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ReadingDoc } from '../types'
import { blockMargins, blockOutline, estimateBlockStarts, headingAt, layout, parseBlocks, sectionAt } from './layout'
import type { Block, Heading, Layout, Row, Span } from './layout'

const PANE = 'reading-pane'
const WORDS_PER_MINUTE = 230
// The desktop pane's side padding, in columns.
const PAGE_PADDING = 1.5
// The progress band's side padding, in columns.
const BAND_PADDING = 1.5
// The band's bar: as thick as the app's own Progress, and the space above it.
const BAR_HEIGHT = 0.3
const LABEL_GAP = 'xs'
// The desktop Contents list: the row you are under, and a row under the pointer.
const TOC_CURRENT = 'userMessageBackground'
const TOC_HOVER = 'userMessageBackground'

const doc = atom({ plugin: 'reading-pane', key: 'doc' } as const, null as ReadingDoc | null, { shape: 'doc-1' })
// The terminal: the document row at the top of the window. The desktop app:
// the pane's own scroll offset, in its rows.
const offset = atom({ plugin: 'reading-pane', key: 'offset' } as const, 0, { shape: 'offset-1' })
const tocOpen = atom({ plugin: 'reading-pane', key: 'tocOpen' } as const, false, { shape: 'toc-1' })
const isOpen = atom({ plugin: 'reading-pane', key: 'isOpen' } as const, false, { shape: 'open-1' })
// The terminal's Contents list: its first heading in view, paged by the wheel.
const tocOffset = atom({ plugin: 'reading-pane', key: 'tocOffset' } as const, 0, { shape: 'tocOffset-1' })
// Whether the reading pane is the tab on show: the band appears only then.
const isShown = atom({ plugin: 'reading-pane', key: 'isShown' } as const, false, { shape: 'shown-1' })

// Two ways to scroll. The terminal lets the mod move its own window under a
// header pinned in the pane. The desktop app scrolls a pane's body itself
// before the mod hears of it, so there the pane scrolls natively, wraps the
// text itself, and the progress bar lives in the band above the prompt.
// These are set while the pane draws or scrolls, and read by the others.
let isNative = false
let maxOffset = Number.MAX_SAFE_INTEGER
let contentRows = 0
let paneCols = 0
let paneBodyRows = 0
// How far the terminal's Contents list can page.
let tocMax = 0
// Whether the pane last drew minimized, as the desktop app's widget.
let isPaneWidget = false

let rowCache: { text: string; width: number; result: Layout } | undefined
function layoutFor(text: string, width: number): Layout {
  if (rowCache?.text !== text || rowCache.width !== width) rowCache = { text, width, result: layout(text, width) }
  return rowCache.result
}

let blockCache: { text: string; blocks: Block[]; outline: Layout } | undefined
function blocksFor(text: string) {
  if (blockCache?.text !== text) {
    const blocks = parseBlocks(text)
    blockCache = { text, blocks, outline: blockOutline(blocks) }
  }
  return blockCache
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const cut = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`)
const blockKey = (index: number) => `b-${index}`
const isKnown = (max: number) => max !== Number.MAX_SAFE_INTEGER

type RunKind = 'fill' | 'track' | 'tickFill' | 'tickTrack'

/** The bar's cells: filled, track, and a mark where each `##` section starts. */
export function barRuns(l: Layout, fraction: number, width: number, max: number) {
  const filled = Math.round(fraction * width)
  const ticks = new Set(
    l.headings
      .filter(h => h.level === 2 && h.row > 0)
      .map(h => Math.round(clamp(max === 0 ? 1 : h.row / max, 0, 1) * width))
      .filter(i => i > 0 && i < width),
  )
  const runs: { kind: RunKind; text: string }[] = []
  for (let i = 0; i < width; i++) {
    const isFill = i < filled
    const kind: RunKind = ticks.has(i) ? (isFill ? 'tickFill' : 'tickTrack') : isFill ? 'fill' : 'track'
    const char = kind === 'fill' ? '█' : kind === 'track' ? '░' : '┃'
    const last = runs[runs.length - 1]
    if (last?.kind === kind) last.text += char
    else runs.push({ kind, text: char })
  }
  return runs
}

/** The percent read and the time left, from how far the window has gone. */
function progressOf(words: number, at: number, max: number) {
  const fraction = !isKnown(max) ? 0 : max === 0 ? 1 : clamp(at / max, 0, 1)
  const percent = Math.round(fraction * 100)
  const minutesLeft = Math.max(1, Math.ceil((words * (1 - fraction)) / WORDS_PER_MINUTE))
  return { fraction, percent, left: percent >= 100 ? 'done' : `~${minutesLeft} min left` }
}

/** The index, among the outline's headings, of the one the reader is under. */
function hereIndexOf(outline: Layout, probe: number) {
  const here = headingAt(outline, probe)
  return Math.max(0, outline.headings.findIndex(item => item === here))
}

/** The first heading to show in a Contents list `rows` tall, centred on yours. */
function tocStartFor(outline: Layout, probe: number, rows: number) {
  return clamp(hereIndexOf(outline, probe) - Math.floor(rows / 2), 0, Math.max(0, outline.headings.length - rows))
}

/**
 * The block at the top of the desktop pane's window. The app wraps the text
 * itself, so this scales an estimate of each block's height to the real
 * height the app reports; at the very end it is the last block.
 */
function topBlockAt(blocks: Block[], at: number, max: number) {
  if (blocks.length === 0) return 0
  if (isKnown(max) && max > 0 && at >= max) return blocks.length - 1
  const est = estimateBlockStarts(blocks, Math.max(16, paneCols - PAGE_PADDING * 2))
  const scale = contentRows > 0 && est.total > 0 ? contentRows / est.total : 1
  const target = at / scale + 1
  let found = 0
  est.starts.forEach((start, i) => {
    if (start <= target) found = i
  })
  return found
}

/**
 * How far the desktop pane can scroll. Known once the app reports a scroll;
 * before that, a document whose estimated height fits the pane counts as one
 * that never scrolls, so it reads as done rather than stuck at 0%.
 */
function desktopMax(blocks: Block[]) {
  if (isKnown(maxOffset)) return maxOffset
  if (paneBodyRows === 0 || paneCols === 0) return maxOffset
  const est = estimateBlockStarts(blocks, Math.max(16, paneCols - PAGE_PADDING * 2))
  // The page's own padding: one row above, two below.
  return est.total + 3 <= paneBodyRows ? 0 : maxOffset
}

/** Forgets what the desktop pane reported, for a document that changed. */
function resetMetrics() {
  maxOffset = Number.MAX_SAFE_INTEGER
  contentRows = 0
}

/**
 * Scrolls the desktop pane so block `index` is at the top. The block's key is
 * drawn only once the pane redraws (after Contents closes, say), so it tries
 * again for a short while; a jump that never lands is dropped, not thrown.
 */
async function revealBlock($: EngineInterface, index: number) {
  for (let attempt = 0; attempt < 8; attempt++) {
    await $.clock.sleep(60)
    try {
      const result = await $.ui.scroll({ in: PANE, to: index <= 0 ? 'start' : { key: blockKey(index) }, block: 'start' })
      if (!result.deny) return true
    } catch {
      // Not drawn yet: try again.
    }
  }
  return false
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'read',
      description: 'Open a Markdown file in the reading pane, with a progress bar',
      argumentHint: '<file.md>',
    })
    // No event says the person switched tabs, so look once a second whether
    // the reading pane is the one on show (and not minimized), and write it
    // only when it changes: that redraws the band alone, not the document.
    $.clock.every(1000, () => {
      void (async () => {
        const pane = (await $.ui.panes()).find(p => p.id === PANE)
        const shown = !!pane && pane.isShown && pane.isPlaced && !isPaneWidget
        if (shown !== (await read($, isShown))) await update($, isShown, () => shown)
      })().catch(() => {})
    })
    return next(e)
  })

  on('command.run', { command: 'read' }, async ($, e) => {
    let path = e.args.trim().replace(/^(['"])(.*)\1$/, '$2')
    if (path === '~' || path.startsWith('~/')) {
      const home = await $.env.get('HOME')
      if (home) path = home + path.slice(1)
    }
    const previous = await read($, doc)
    let isSameFile = true
    let current = previous
    if (path !== '') {
      let text: string
      try {
        text = await $.fs.read(path)
      } catch (err) {
        return { text: `Could not read ${path}: ${err instanceof Error ? err.message : String(err)}` }
      }
      const name = path.split('/').pop() || path
      isSameFile = previous?.path === path
      // The pane's reported height belongs to the text it last drew.
      if (previous?.text !== text) resetMetrics()
      current = { path, name, text }
      await update($, doc, () => ({ path, name, text }))
    }
    if (!current) return { text: 'Usage: /read <file.md>' }
    await update($, tocOpen, () => false)
    await update($, isOpen, () => true)
    await update($, isShown, () => true)
    // Re-reading the same file keeps your place; a new file starts at the top.
    const keptOffset = isSameFile ? await read($, offset) : 0
    if (!isSameFile) await update($, offset, () => 0)
    await $.ui.open({ id: PANE, title: current.name })
    if (isNative) {
      // The desktop pane keeps its own scroll position across documents, so
      // move it: back to your place, or to the top of a new file.
      const { blocks } = blocksFor(current.text)
      // Awaited: a wait left running after the command returns can be dropped.
      await revealBlock($, isSameFile ? topBlockAt(blocks, keptOffset, maxOffset) : 0).catch(() => false)
    }
    return { text: path === '' ? `Reading pane opened on ${current.name}.` : `Opened ${current.name} in the reading pane.` }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      await update($, isOpen, () => false)
      await update($, isShown, () => false)
    }
    return next(e)
  })

  // The pane's tab names the file, however the pane is opened: by /read, or
  // by the app bringing it back (after a reload, say) with no title of its own.
  on('ui.open', async ($, e, next) => {
    if (e.id !== PANE) return next(e)
    const current = await read($, doc)
    return next(current ? { ...e, title: current.name } : e)
  })

  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (isNative) {
      // The desktop app has already moved; follow it.
      const moved = await next(e)
      if (!(await read($, tocOpen))) {
        // A height no taller than the pane can come from a tree not drawn yet
        // (the scroll to the top as a file opens), which would read as done.
        // Trust it only once there is something to scroll; until then the
        // estimate in desktopMax decides.
        if (e.contentRows > e.bodyRows) {
          contentRows = e.contentRows
          maxOffset = e.contentRows - e.bodyRows
        }
        await update($, offset, () => clamp(e.offset, 0, isKnown(maxOffset) ? maxOffset : e.offset))
      }
      return moved
    }
    // The terminal: the pane draws its own window, so it moves itself, or
    // pages the Contents list while that is open.
    if (await read($, tocOpen)) await update($, tocOffset, o => clamp(o + e.by, 0, tocMax))
    else await update($, offset, o => clamp(o + e.by, 0, maxOffset))
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const current = await read($, doc)
    if (!current) {
      return <Text dimColor>Run /read &lt;file.md&gt; to open a document.</Text>
    }

    const isTerminal = e.surface === 'terminal'
    const isWidget = e.props.placement === 'widget'
    const cols = Math.max(16, e.props.bodyColumns)
    const title = current.name.replace(/\.md$/i, '')
    const isTocOpen = await read($, tocOpen)
    isPaneWidget = isWidget
    if (!isWidget) {
      if (isNative !== !isTerminal) {
        maxOffset = Number.MAX_SAFE_INTEGER
        contentRows = 0
      }
      isNative = !isTerminal
      paneCols = cols
      paneBodyRows = e.props.scroll.bodyRows
    }

    const drawSpan = (s: Span) => {
      switch (s.style) {
        case 'bold': return <Text weight="bold">{s.text}</Text>
        case 'italic': return <Text italic>{s.text}</Text>
        case 'code': return <Text mono color="permission">{s.text}</Text>
        case 'link': return <Text underline color="claude">{s.text}</Text>
        default: return s.text
      }
    }

    // The contents list, over any outline: every heading, yours marked.
    const drawToc = (outline: Layout, probe: number, start: number, rows: number, jumpTo: (row: number) => unknown) => {
      const list = outline.headings
      const hereIndex = hereIndexOf(outline, probe)
      // Not `h`: that name is the JSX factory.
      return list.slice(start, start + rows).map((entry: Heading, i) => {
        const index = start + i
        const isHere = index === hereIndex
        const indent = '  '.repeat(Math.max(0, entry.level - 2))
        const label = cut(`${isHere ? '▸ ' : '  '}${indent}${entry.text}`, cols - 4)
        return (
          <Button
            key={`toc-${index}`}
            plain
            {...(isHere ? {} : { dimColor: true })}
            label={label}
            onPress={() => jumpTo(entry.row)}
          />
        )
      })
    }

    // ── Desktop app and the other surfaces that wrap text themselves ──────────
    if (!isTerminal) {
      const { blocks, outline } = blocksFor(current.text)
      const max = desktopMax(blocks)
      const at = clamp(await read($, offset), 0, max)
      const progress = progressOf(outline.words, at, max)

      if (isWidget) {
        return (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1}>
              <Box flexGrow={1} flexShrink={1}>
                <Text wrap="truncate" weight="semibold">{title}</Text>
              </Box>
              <Text tabular weight="semibold">{progress.percent}%</Text>
            </Box>
            <Text wrap="truncate">
              <Text color="claude">{'█'.repeat(Math.round(progress.fraction * (cols - 2)))}</Text>
              <Text dimColor>{'░'.repeat(Math.max(0, cols - 2 - Math.round(progress.fraction * (cols - 2))))}</Text>
            </Text>
          </Box>
        )
      }

      if (isTocOpen) {
        const jumpTo = async (index: number) => {
          await update($, tocOpen, () => false)
          await revealBlock($, index).catch(() => false)
        }
        // Every heading, as the design's list: sections semibold, subsections
        // indented, yours tinted, a row lit under the pointer. The desktop pane
        // scrolls a long list natively.
        const hereIndex = hereIndexOf(outline, topBlockAt(blocks, at, max))
        return (
          <Box flexDirection="column" paddingX={PAGE_PADDING} paddingY={1}>
            {outline.headings.map((entry, index) => {
              const isHere = index === hereIndex
              const isSub = entry.level >= 3
              return (
                <Box
                  key={`toc-row-${index}`}
                  paddingX={1}
                  paddingLeft={isSub ? 3 : 1}
                  {...(isHere ? { backgroundColor: TOC_CURRENT } : {})}
                  hover={{ backgroundColor: TOC_HOVER }}
                >
                  <Button key={`toc-${index}`} plain label={entry.text} onPress={() => jumpTo(entry.row)}>
                    <Text weight={isSub ? 'regular' : 'semibold'}>{entry.text}</Text>
                  </Button>
                </Box>
              )
            })}
          </Box>
        )
      }

      const drawBlock = (b: Block, i: number) => {
        const m = blockMargins(b)
        const space = { key: blockKey(i), marginTop: m.top, marginBottom: m.bottom }
        switch (b.kind) {
          case 'h1':
            // Title is the largest size there is, so `##` shares it; the
            // document's title keeps a heavier weight to stand above them.
            return <Box {...space}><Text size="title" weight="bold">{b.spans.map(drawSpan)}</Text></Box>
          case 'h2':
            return <Box {...space}><Text size="title" weight="semibold">{b.spans.map(drawSpan)}</Text></Box>
          case 'h3':
            return <Box {...space}><Text weight="semibold">{b.spans.map(drawSpan)}</Text></Box>
          case 'li':
            return (
              // Marker and text share their first line: top-aligned, not centred
              // against an item that wraps.
              <Box {...space} flexDirection="row" alignItems="flex-start" paddingLeft={b.depth * 2}>
                <Box width={b.marker.length + 2} flexShrink={0}><Text dimColor={b.marker === '•'}>{b.marker}</Text></Box>
                <Box flexGrow={1} flexShrink={1}><Text>{b.spans.map(drawSpan)}</Text></Box>
              </Box>
            )
          case 'quote':
            return <Box {...space} borderStyle="quote" borderDimColor paddingLeft={1}><Text italic dimColor>{b.spans.map(drawSpan)}</Text></Box>
          case 'code':
            return <Box {...space} paddingLeft={2}><Text mono dimColor>{b.text}</Text></Box>
          case 'rule':
            return <Box {...space}><Text dimColor wrap="clip">{'─'.repeat(Math.max(4, cols - PAGE_PADDING * 2))}</Text></Box>
          default:
            return <Box {...space}><Text>{b.spans.map(drawSpan)}</Text></Box>
        }
      }

      return (
        <Box flexDirection="column" paddingX={PAGE_PADDING} paddingTop={1} paddingBottom={2}>
          {blocks.map(drawBlock)}
        </Box>
      )
    }

    // ── Terminal: a pinned header over a window the pane moves itself ────────
    const l = layoutFor(current.text, cols - 1)
    // Header: the bar, the caption with its contents button, a rule.
    const room = Math.max(1, e.props.scroll.bodyRows - 3)
    if (!isWidget) maxOffset = Math.max(0, l.rows.length - room)
    const at = clamp(await read($, offset), 0, maxOffset)
    const progress = progressOf(l.words, at, maxOffset)
    // At the bottom the reader is on the last rows, not the window's top row.
    const probe = at >= maxOffset ? at + room - 1 : at + 1
    const where = sectionAt(l, probe) ?? title
    const pctText = `${progress.percent}%`

    const bar = (width: number, withPct: boolean) => (
      <Text wrap="truncate">
        {barRuns(l, progress.fraction, width, maxOffset).map(run =>
          run.kind === 'fill' ? <Text color="claude">{run.text}</Text>
          : run.kind === 'tickFill' ? <Text color="claude" weight="bold">{run.text}</Text>
          : run.kind === 'tickTrack' ? <Text color="subtle" weight="bold">{run.text}</Text>
          : <Text dimColor>{run.text}</Text>,
        )}
        {withPct ? <Text tabular weight="bold"> {pctText.padStart(4)}</Text> : ''}
      </Text>
    )

    if (isWidget) {
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="truncate" weight="semibold">{title}</Text>
            </Box>
            <Text tabular weight="semibold">{pctText}</Text>
          </Box>
          {bar(Math.max(8, cols - 2), false)}
        </Box>
      )
    }

    const drawRow = (row: Row) => {
      if (row.kind === 'blank') return <Text> </Text>
      if (row.kind === 'rule') return <Text dimColor wrap="truncate">{row.spans[0]?.text ?? ''}</Text>
      const isHeading = row.kind === 'h1' || row.kind === 'h2' || row.kind === 'h3'
      const isMuted = row.kind === 'code' || row.kind === 'quote'
      return (
        <Text
          wrap="truncate"
          {...(isHeading ? { weight: 'bold' as const } : {})}
          {...(row.kind === 'h1' || row.kind === 'h2' ? { color: 'claude' } : {})}
          {...(row.kind === 'h1' ? { underline: true } : {})}
          {...(row.kind === 'quote' ? { italic: true } : {})}
          {...(row.kind === 'code' ? { mono: true } : {})}
          {...(isMuted ? { dimColor: true } : {})}
        >
          {row.prefix}
          {row.spans.map(drawSpan)}
        </Text>
      )
    }

    const jumpTo = async (row: number) => {
      await update($, tocOpen, () => false)
      await update($, offset, () => clamp(row, 0, maxOffset))
    }
    tocMax = Math.max(0, l.headings.length - room)
    const tocStart = clamp(await read($, tocOffset), 0, tocMax)
    const toggleToc = async () => {
      // Opening centres the list on your heading; the wheel pages it from there.
      if (!isTocOpen) await update($, tocOffset, () => tocStartFor(l, probe, room))
      await update($, tocOpen, o => !o)
    }
    return (
      <Box flexDirection="column">
        {bar(Math.max(8, cols - 6), true)}
        <Box flexDirection="row" gap={2}>
          <Box flexGrow={1} flexShrink={1}>
            <Text dimColor wrap="truncate">{where} · {progress.left}</Text>
          </Box>
          <Button key="contents" plain dimColor onPress={toggleToc}>{isTocOpen ? 'close' : 'contents'}</Button>
        </Box>
        <Text dimColor wrap="truncate">{'─'.repeat(cols - 1)}</Text>
        {isTocOpen ? drawToc(l, probe, tocStart, room, jumpTo) : l.rows.slice(at, at + room).map(drawRow)}
        {/* One row past the body, so the terminal has something to scroll and
            reports the wheel; the scroll hook keeps the window where it is. */}
        <Text> </Text>
      </Box>
    )
  })

  // Desktop surfaces: the progress bar sits above the prompt, where it stays put
  // while the pane scrolls natively.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface === 'terminal' || e.props.hasSurvey || paneCols === 0 || !isNative) return next(e)
    const current = await read($, doc)
    // Only while the reading pane is the tab on show, not minimized.
    if (!current || !(await read($, isOpen)) || !(await read($, isShown))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const { blocks, outline } = blocksFor(current.text)
    const max = desktopMax(blocks)
    const at = clamp(await read($, offset), 0, max)
    const progress = progressOf(outline.words, at, max)
    const top = topBlockAt(blocks, at, max)
    const where = sectionAt(outline, top) ?? current.name.replace(/\.md$/i, '')
    const isTocOpen = await read($, tocOpen)

    return (
      <Box flexDirection="row" gap={2} alignItems="center" paddingX={BAND_PADDING}>
        {/* Drawn as the app draws a Progress, label over a thin bar, with a gap
            between the two that a Progress has no prop for. */}
        <Box flexGrow={1} flexShrink={1} flexDirection="column">
          <Box marginBottom={LABEL_GAP}>
            <Text wrap="truncate">
              {cut(where, Math.max(12, e.props.bodyColumns - 36 - BAND_PADDING * 2))}{' '}
              <Text dimColor tabular>{`${progress.percent}% · ${progress.left}`}</Text>
            </Text>
          </Box>
          <Box width="100%" height={BAR_HEIGHT} backgroundColor={TOC_CURRENT}>
            <Box width={`${progress.percent}%`} height={BAR_HEIGHT} backgroundColor="claude" />
          </Box>
        </Box>
        <Button key="contents" variant={isTocOpen ? 'primary' : 'secondary'} onPress={() => update($, tocOpen, o => !o)}>Contents</Button>
      </Box>
    )
  })
}
