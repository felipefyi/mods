# read-with-progress

Read a Markdown file in a pane beside the chat, with a reading progress bar that stays pinned at the top while the text scrolls under it. It works in the terminal and the desktop app.

## Installing

At a Claude Code prompt, answer `y` to add the marketplace, then pick a scope:

```
/plugin install read-with-progress --marketplace felipefyi/mods
```

## Using it

```
/read-with-progress ~/notes/report.md
```

The file opens in the pane. Paths can be absolute, relative to the session's folder, or start with `~`. Quotes around a path are fine. Run `/read-with-progress` with no path to reopen the last file, and run it again on the same file to reload it after the file changes. You keep your place either way.

## What you see

- **Progress** with the percentage read.
- **Where you are and time left**, such as `Details › 2. Are engineers still doing… · ~16 min left`, or `done` at the end. Time left assumes 230 words a minute.
- **Contents**: a list of the headings. Pick one to jump to it. In the desktop app, sections are semibold, subsections indented, yours sits on a tinted row and the row under the pointer lights up; in the terminal, yours is marked `▸`.
- **The document**: parsed by [marked](https://github.com/markedjs/marked), so it reads Markdown as GitHub does. Headings, bold, italics, inline code, links, quotes, code blocks and divider lines are each styled their own way; lists keep their numbering, nesting and task boxes (☐ ☑); tables show as aligned rows; images show their alt text; HTML tags are left out.
- **Minimized** (the desktop app's widget): the title, the percentage and the bar.

Where the progress sits depends on the app:

- **Desktop app**: the pane holds only the document and scrolls smoothly like any other pane. The app wraps the text itself, so the title is drawn at title size in bold, `##` sections at title size in semibold, `###` subsections in semibold, with space above sections, a line between paragraphs, list items with their markers aligned to the first line and a little space between them, a rule beside quotes and margins at the sides. The progress bar, the section and time left, and a Contents button sit in a slim, padded band above the message box, which stays put while you scroll. The band shows only while the reading pane is the tab on show: switch to another tab or minimize the pane and it goes away within a second.
- **Terminal**: the pane pins a text bar at its top, with a mark where each `##` section starts, and the section and time left under it. The pane moves the text under it itself, so the bar never scrolls away.

## Moving around

The mouse wheel and trackpad scroll the document. In the desktop app, click Contents in the band to open the list. In the terminal, click `contents` at the end of the caption line; the wheel then scrolls the list instead of the document. In the list, click a heading to jump to it. The mod binds no keyboard shortcuts.

## Limits

- A mod can't choose fonts, so the document uses the app's own text style.
- In the desktop app a pane scrolls its content before a mod hears of it, so a bar inside the pane can't stay pinned there without flickering. That is why the desktop bar lives in the band.
- The terminal's section marks can't be clicked: the bar is drawn as text, and only buttons take clicks. Use the contents list to jump.
- In the terminal the arrow keys don't scroll the pane; use the mouse wheel or trackpad.
- The pane doesn't watch the file. Run `/read-with-progress` on it again after it changes.
- A tree draws its first 100,000 characters of text, so a very long document is cut off near the end in the desktop app.

## Files

| File | Holds |
| --- | --- |
| `hooks/register.tsx` | The `/read-with-progress` command, the pane and its scrolling |
| `hooks/layout.ts` | Turns marked's tokens into blocks for the desktop app and rows that fit the terminal pane's width |
| `hooks/reading.test.tsx` | Tests, run with `claude plugin test .` |
| `types/index.d.ts` | The values the mod keeps for the session: the document, your place, whether contents is open |
| `vendor/marked.esm.js` | [marked](https://github.com/markedjs/marked) 18.2.1, copied as published (a mod can only import files inside its own folder), with its type declarations and `marked.LICENSE` (MIT) |

To update marked, replace the three `vendor/` files with the same files from a newer release (`lib/marked.esm.js`, `lib/marked.d.ts` renamed to `marked.esm.d.ts`, and `LICENSE`), then run the tests.
