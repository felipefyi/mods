import { expect, mock, test } from 'claude-code/testing'

import { layout, parseBlocks, sectionAt } from './layout'
import { barRuns } from './register'

const PANE = {
  plugin: 'read-with-progress',
  component: 'Pane',
  requestId: 'read-with-progress',
  props: {
    title: 'guide.md',
    isFocused: true,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const DOC = [
  '# Guide',
  '',
  'Intro with **bold** and `code` and a [link](https://example.com).',
  '',
  ...Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of filler text that wraps.`),
  '',
  '## Ending',
  '',
  '- last item',
].join('\n')

test('layout keeps every row within the width', () => {
  const l = layout(DOC, 20)
  for (const row of l.rows) {
    const len = row.prefix.length + row.spans.reduce((n, s) => n + s.text.length, 0)
    expect(len <= 20).toBe(true)
  }
  expect(l.headings.map(h => h.text)).toEqual(['Guide', 'Ending'])
})

test('a word longer than the line is cut, not looped on', () => {
  const url = 'https://example.com/' + 'x'.repeat(150)
  const l = layout(`See [the post](${url}) and ${url} here.`, 30)
  for (const row of l.rows) {
    const len = row.prefix.length + row.spans.reduce((n, s) => n + s.text.length, 0)
    expect(len <= 30).toBe(true)
  }
  expect(l.rows.length >= 6).toBe(true)
})

test('/read-with-progress opens the pane at 0% and scrolling moves the pinned bar', async ($, on) => {
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: DOC }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ command: 'read-with-progress', args: 'docs/guide.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  expect(ran.text).toBe('Opened guide.md in the reading pane.')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Guide$/ }))?.text).toBe('Guide')
    // The terminal pins the bar in the pane; the others put it in the band.
    if (surface === 'terminal') expect((await ui.find({ type: 'Text', text: /%$/ }))?.text).toMatch(/ 0%$/)
    else expect(await ui.find({ type: 'Text', text: /%$/ })).toBeFalsy()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The person's wheel, far past the end: the pane moves its own window there.
  await $.ui.scroll({ component: 'Pane', requestId: 'read-with-progress', offset: 1, by: 500, bodyRows: 10, contentRows: 10, origin: { kind: 'person' } } as never)
  expect((await ui.find({ type: 'Text', text: /%$/ }))?.text).toMatch(/100%$/)
  expect((await ui.find({ type: 'Text', text: /done$/ }))?.text).toBe('Ending · done')
  await ui.unmount()
})

const FILL = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the section body.`).join('\n\n')
const NESTED = ['# Report', '', FILL(6), '', '## Details', '', FILL(6), '', '### One', '', FILL(6), '', '### Two', '', FILL(6), '', '## Sources', '', FILL(6)].join('\n')

test('the caption names a subsection under its section', () => {
  const l = layout(NESTED, 40)
  const two = l.headings.find(h => h.text === 'Two')
  expect(two?.level).toBe(3)
  expect(sectionAt(l, (two?.row ?? 0) + 1)).toBe('Details › Two')
  expect(sectionAt(l, 0)).toBe('Report')
})

test('the bar marks where each section starts', () => {
  const l = layout(NESTED, 40)
  const runs = barRuns(l, 0, 30, l.rows.length - 5)
  const ticks = runs.filter(r => r.kind === 'tickTrack').reduce((n, r) => n + r.text.length, 0)
  expect(ticks).toBe(2)
  expect(runs.map(r => r.text).join('').length).toBe(30)
})

async function openNested($: any, on: any) {
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: NESTED }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'report.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
}

test('contents opens, and a heading in it jumps there and closes it', async ($, on) => {
  await openNested($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'contents' })
  const entry = await ui.find({ type: 'Button', text: /Two$/ })
  expect(entry).toBeTruthy()
  await ui.press({ key: entry?.key ?? '' })
  expect(await ui.find({ type: 'Button', text: /Two$/ })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /min left$/ }))?.text).toMatch(/^Details › Two · /)
  await ui.unmount()
})

const BAND = {
  plugin: 'read-with-progress',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

test('on the desktop the band holds the progress and opens contents in the pane', async ($, on) => {
  await openNested($, on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // The desktop draws Progress as its own label, figure and thin bar.
  expect((await band.find({ type: 'Text', text: /^0% · ~\d+ min left$/ }))?.text).toMatch(/^0%/)
  expect((await band.find({ type: 'Text', text: /^Report / }))?.text).toMatch(/^Report/)
  await band.press({ key: 'contents' })
  expect(await pane.find({ type: 'Button', text: /Two$/ })).toBeTruthy()
  await band.unmount()
  await pane.unmount()

  const terminalBand = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await terminalBand.find({ type: 'Text', text: /min left/ })).toBeFalsy()
  await terminalBand.unmount()
})

test('no button binds a keyboard shortcut', async ($, on) => {
  await openNested($, on)
  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await terminal.press({ key: 'contents' })
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const buttons = [...(await terminal.findAll({ type: 'Button' })), ...(await band.findAll({ type: 'Button' })), ...(await desktop.findAll({ type: 'Button' }))]
  expect(buttons.length > 3).toBe(true)
  for (const button of buttons) expect((button.props as { hotkey?: string } | undefined)?.hotkey).toBeUndefined()
  await terminal.unmount()
  await desktop.unmount()
  await band.unmount()
})

test('the minimized widget shows the title, percent and bar', async ($, on) => {
  await openNested($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect((await ui.find({ type: 'Text', text: /^report$/ }))?.text).toBe('report')
  expect((await ui.find({ type: 'Text', text: /^0%$/ }))?.text).toBe('0%')
  await ui.unmount()
})

test('blocks join wrapped lines into paragraphs and list items', () => {
  const blocks = parseBlocks(['# Title', '', 'One line', 'and its next line.', '', '- item one', '  wraps here', '- item two', '', '1. first', '', '> quoted', '> more', '', '```', 'code();', '```', '', '---'].join('\n'))
  expect(blocks.map(b => b.kind)).toEqual(['h1', 'p', 'li', 'li', 'li', 'quote', 'code', 'rule'])
  expect(blocks[1]?.text).toBe('One line and its next line.')
  expect(blocks[2]?.text).toBe('item one wraps here')
  expect(blocks[3]?.isListEnd).toBe(true)
  expect(blocks[4]?.marker).toBe('1.')
  expect(blocks[5]?.text).toBe('quoted more')
})

test('the desktop pane sizes and spaces headings and paragraphs', async ($, on) => {
  await openNested($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const title = await ui.find({ type: 'Text', text: /^Report$/ })
  expect(title?.props).toMatchObject({ size: 'title', weight: 'bold' })
  const section = await ui.find({ type: 'Text', text: /^Details$/ })
  expect(section?.props).toMatchObject({ size: 'title', weight: 'semibold' })
  const sub = await ui.find({ type: 'Text', text: /^One$/ })
  expect(sub?.props).toMatchObject({ weight: 'semibold' })
  const details = parseBlocks(NESTED).findIndex(b => b.text === 'Details')
  const block = await ui.find({ type: 'Box', key: `b-${details}` })
  expect(block?.props).toMatchObject({ marginTop: 2, marginBottom: 1 })
  await ui.unmount()
})

test('a quote followed by a line keeps its place, and links may hold parentheses', () => {
  // Markdown's rule: a line right after a quote continues it; a blank line ends it.
  expect(parseBlocks('> Note: tested on 2.1\nSee below.').map(b => [b.kind, b.text])).toEqual([['quote', 'Note: tested on 2.1 See below.']])
  expect(parseBlocks('> Note: tested on 2.1\n\nSee below.').map(b => b.kind)).toEqual(['quote', 'p'])
  const spans = parseBlocks('[Spec](https://en.wikipedia.org/wiki/Markdown_(language)) done')[0]?.spans ?? []
  expect(spans.map(s => [s.style, s.text])).toEqual([['link', 'Spec'], ['plain', ' done']])
})

test('the terminal wheel pages the open Contents list, not the document behind it', async ($, on) => {
  const many = ['# Long', '', ...Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nText of part ${i + 1}.`)].join('\n\n')
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: many }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'long.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'contents' })
  expect(await ui.find({ type: 'Button', text: /Part 30$/ })).toBeFalsy()
  await $.ui.scroll({ component: 'Pane', requestId: 'read-with-progress', offset: 1, by: 100, bodyRows: 10, contentRows: 11, origin: { kind: 'person' } } as never)
  expect(await ui.find({ type: 'Button', text: /Part 30$/ })).toBeTruthy()
  await ui.press({ key: 'contents' })
  expect((await ui.find({ type: 'Text', text: /%$/ }))?.text).toMatch(/ 0%$/)
  await ui.unmount()
})

test('a desktop document that fits the pane reads as done', async ($, on) => {
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: '# Short\n\nOne paragraph.' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'short.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, scroll: { offset: 0, bodyRows: 30 } } })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Text', text: /^100% · done$/ }))?.text).toBe('100% · done')
  await band.unmount()
  await pane.unmount()
})

test('the desktop Contents list shows every heading', async ($, on) => {
  const many = ['# Long', '', ...Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nText of part ${i + 1}.`)].join('\n\n')
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: many }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'long.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'contents' })
  expect(await pane.findAll({ type: 'Button' })).toHaveLength(31)
  await band.unmount()
  await pane.unmount()
})

test('the terminal pane draws one row past its body so the wheel is reported', async ($, on) => {
  await openNested($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text' })).filter(t => t.text !== undefined)
  const root = await ui.find({ type: 'Box' })
  expect(((root as { children?: unknown[] } | undefined)?.children ?? []).length).toBe(PANE.props.scroll.bodyRows + 1)
  expect(rows.length > 0).toBe(true)
  await ui.unmount()
})

test('the desktop band is padded, has no section arrows, and Contents follows the design', async ($, on) => {
  await openNested($, on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const buttons = await band.findAll({ type: 'Button' })
  expect(buttons.map(b => b.key)).toEqual(['contents'])
  expect((await band.find({ type: 'Box' }))?.props).toMatchObject({ paddingX: 1.5 })

  await band.press({ key: 'contents' })
  expect(await pane.find({ type: 'Text', text: /^Contents$/ })).toBeFalsy()
  const section = await pane.find({ type: 'Text', text: /^Details$/ })
  expect(section?.props).toMatchObject({ weight: 'semibold' })
  const sub = await pane.find({ type: 'Text', text: /^One$/ })
  expect(sub?.props).toMatchObject({ weight: 'regular' })
  // At the top, the first heading is yours: its row is tinted, the rest are not.
  expect((await pane.find({ type: 'Box', key: 'toc-row-0' }))?.props).toMatchObject({ backgroundColor: 'userMessageBackground' })
  expect(((await pane.find({ type: 'Box', key: 'toc-row-1' }))?.props as { backgroundColor?: string } | undefined)?.backgroundColor).toBeUndefined()
  expect((await pane.find({ type: 'Box', key: 'toc-row-2' }))?.props).toMatchObject({ paddingLeft: 3 })
  await band.unmount()
  await pane.unmount()
})

test('the band spaces the label above a thin bar filled to the percent', async ($, on) => {
  await openNested($, on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const boxes = await band.findAll({ type: 'Box' })
  expect(boxes.some(b => (b.props as { marginBottom?: unknown } | undefined)?.marginBottom === 'xs')).toBe(true)
  const fill = boxes.find(b => (b.props as { backgroundColor?: string } | undefined)?.backgroundColor === 'claude')
  expect(fill?.props).toMatchObject({ width: '0%', height: 0.3 })
  await band.unmount()
  await pane.unmount()
})

test('the pane tab names the file on /read-with-progress and on a bare /read-with-progress', async ($, on) => {
  const opened: unknown[] = []
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', (_: unknown, e: unknown) => (opened.push(e), { value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: NESTED }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'docs/report.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  await $.command.run({ command: 'read-with-progress', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  expect(opened.map(e => (e as { title?: string }).title)).toEqual(['report.md', 'report.md'])
})

test('an early scroll report from a pane not drawn yet does not read as done', async ($, on) => {
  // The app beneath: the desktop pane has already moved when it reports.
  on('ui.scroll', () => ({}))
  await openNested($, on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // As the file opens, the scroll to the top reports a tree no taller than the pane.
  await $.ui.scroll({ component: 'Pane', requestId: 'read-with-progress', offset: 0, by: 0, bodyRows: 10, contentRows: 4, origin: { kind: 'plugin', name: 'read-with-progress' } } as never)
  expect((await band.find({ type: 'Text', text: /^\d+% · / }))?.text).toMatch(/^0% · ~\d+ min left$/)
  // Once the real height arrives, progress follows it.
  await $.ui.scroll({ component: 'Pane', requestId: 'read-with-progress', offset: 45, by: 45, bodyRows: 10, contentRows: 100, origin: { kind: 'person' } } as never)
  expect((await band.find({ type: 'Text', text: /^\d+% · / }))?.text).toMatch(/^50% · /)
  await band.unmount()
  await pane.unmount()
})

test('the band shows only while the reading pane is the tab on show', async ($, on) => {
  let isPaneShown = true
  const clock = mock.clock(on)
  on('ui.panes', () => ({ value: [{ id: 'read-with-progress', title: 'report.md', isShown: isPaneShown, isFocused: false, isPlaced: true }] }))
  await openNested($, on)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ type: 'Button', key: 'contents' })).toBeTruthy()

  isPaneShown = false
  await clock.advance(1000)
  expect(await band.find({ type: 'Button', key: 'contents' })).toBeFalsy()

  isPaneShown = true
  await clock.advance(1000)
  expect(await band.find({ type: 'Button', key: 'contents' })).toBeTruthy()
  await band.unmount()
  await pane.unmount()
})

test('desktop list items are top-aligned with a little space between them', async ($, on) => {
  on('command.register', () => ({ value: { command: 'read-with-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('fs.read', () => ({ value: '# List\n\n1. First item that is long enough to wrap onto a second line in a narrow pane.\n2. Second\n\nAfter.' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'read-with-progress', args: 'l.md', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Box', key: 'b-1' }))?.props).toMatchObject({ alignItems: 'flex-start', marginBottom: 0.5 })
  expect((await ui.find({ type: 'Box', key: 'b-2' }))?.props).toMatchObject({ alignItems: 'flex-start', marginBottom: 1 })
  await ui.unmount()
})

test('the library covers nested lists, tasks, numbering, tables, entities and escapes', () => {
  const md = ['3. three', '4. four', '   - nested *em*', '', '- [ ] todo', '- [x] done', '', '| h | value |', '|---|---|', '| a | 1 |', '', 'Tom &amp; Jerry \\*not italic\\* <b>bold?</b>'].join('\n')
  const blocks = parseBlocks(md)
  expect(blocks.map(b => [b.kind, b.marker, b.depth])).toEqual([
    ['li', '3.', 0], ['li', '4.', 0], ['li', '•', 1], ['li', '☐', 0], ['li', '☑', 0], ['code', '', 0], ['p', '', 0],
  ])
  expect(blocks[2]?.spans).toEqual([{ text: 'nested ', style: 'plain' }, { text: 'em', style: 'italic' }])
  expect(blocks[5]?.text.split('\n')[0]).toBe('h │ value')
  expect(blocks[6]?.text).toBe('Tom & Jerry *not italic* bold?')
})
