# The hb ui design system

This is the one design system for the `hb ui` page. It names the colours, type, spacing, icons, states and chart rules
every view follows, so the page looks like one product and fits the Hornbook brand. The tokens live in the base style of
`src/ui-shell.mjs`, so every view inherits them; `test/ui-design-tokens.test.mjs` checks that the token table below and
the shell agree, and that the colour pairs reach WCAG AA (4.5:1) in light and dark.

A view's own style uses these tokens (`var(--accent)`, `var(--space-4)`) and never a raw colour, size or shadow. A view
rebuilt by a later task replaces its hard-coded colours with tokens as it goes; the stage dots keep their own colours
until a view task recolours them. The page fetches nothing: no web font, image or URL (DH-1017). Faces are system font
stacks and every glyph is inline SVG.

## Colour

The colours come from the Hornbook brand palette (DH-117, `docs/assets/prompts.md`): ink navy `#1b2a41`, ivory
`#f8f1e1`, paper `#efe3c6`, antique brass `#b08d57` and bronze `#7a4e22`. They are tokens of their own (`--ink`,
`--ivory`, `--paper`, `--brass`, `--bronze`) and stay the same in both schemes.

- **Light** is a warm neutral base: an ivory-tinted background, near-white panels and a paper-toned second panel, with
  deep ink text. Links, focus rings and the selected state use bronze.
- **Dark** is a deep ink base: the background and panels are darker shades of ink, the text is ivory, and links and
  focus use brass.
- **Warning** is a rust red in light and a soft orange in dark, on its own tinted background; it is never bronze or
  brass, so a warning never reads as a link.
- The page follows the system setting (`color-scheme: light dark` and `prefers-color-scheme: dark`).

Shades were moved from the brand values only as far as AA needs. Each pair the test checks, with its contrast ratio:

| Pair | Light | Dark |
| --- | --- | --- |
| text on bg / panel / panel-2 | 12.94 / 14.21 / 11.97 | 15.17 / 13.60 / 11.96 |
| muted on bg / panel / panel-2 | 6.15 / 6.75 / 5.69 | 7.65 / 6.86 / 6.03 |
| accent on bg / panel / panel-2 | 6.40 / 7.03 / 5.92 | 5.77 / 5.17 / 4.54 |
| warn on bg / panel / panel-2 | 6.46 / 7.09 / 5.97 | 8.63 / 7.73 / 6.80 |
| accent on accent-soft | 5.86 | 4.65 |
| warn on warn-bg | 5.89 | 7.16 |

A new colour token that carries text joins these pairs in the test.

## Type

- **Headings** (`h1`, `h2`, the brand name) use `--font-head`, a serif stack led by Iowan Old Style and Palatino with
  Georgia as the common fallback. It gives the page a book-like voice that fits the hornbook name.
- **Body text** uses `--font-body`, the quiet system sans stack. **Code**, addresses and identifiers use `--font-mono`.
- **Scale**: `--text-xs` 12px (badges, counters), `--text-sm` 13px (secondary lines, side panels), `--text-md` 14px
  (body), `--text-lg` 17px (the brand, card titles), `--text-xl` 22px (the page heading). Line height is 1.5 for body
  text and about 1.25 for headings.
- Uppercase is kept for short labels (stage names, side headings) with added letter spacing.

## Spacing, radius and elevation

- **Spacing** is a 4px grid: `--space-1` 4px, `--space-2` 8px, `--space-3` 12px, `--space-4` 16px, `--space-5` 24px,
  `--space-6` 32px. Gaps inside a card use 1 to 3; padding of panels uses 3 to 5; gaps between sections use 5 or 6.
- **Radius**: `--radius-sm` 6px (chips, code, focus rings), `--radius` 10px (panels, sections), `--radius-lg` 14px
  (large cards, dialogs), `--radius-pill` 999px (badges, counters).
- **Elevation** has three steps: `--elev-1` for resting panels and cards, `--elev-2` for a hovered card or a raised
  menu, `--elev-3` for an overlay. `--shadow` and `--lift` are the older names of steps 1 and 2 and keep working.

## Icons

There is one icon set: inline SVG glyphs drawn in code, in a 16-unit box (`viewBox="0 0 16 16"`) shown at 15 to 17px,
with `fill="none"`, `stroke="currentColor"`, `stroke-width="1.4"` and round caps and joins. A glyph takes its colour
from the text around it and carries `aria-hidden="true"`; the text next to it names the action. No icon font, sprite
or image file is used.

## States

- **Hover**: a link's underline turns brass; nav rows and list rows take the `--panel-2` background; cards rise to
  `--elev-2` with an accent border; buttons and selects take an accent border.
- **Focus**: every focusable element shows a 2px `--accent` outline with a 2px offset (`:focus-visible`). Focus is never
  hidden.
- **Loading**: an element waiting for data takes the shared `.is-loading` class. It dims, shows the progress cursor,
  ignores clicks and pulses gently unless the person asked for reduced motion.
- **Empty**: a view with nothing to show uses the shared `.empty-state` block: one muted sentence, centred in a dashed
  panel, that says what would appear and how to get it.
- **Selected or current** items use `--accent-soft` behind `--accent` text.
- **Warnings** use `--warn` on `--warn-bg`; errors that block work also say so in words.

## Data

- Each series in a chart takes one accent colour, and the same series keeps it across views. The first series uses
  `--accent`; further series use the stage or brand colours, never two shades of one hue side by side.
- Every axis carries a label with its unit, and every chart a title that says what it measures.
- Numbers line up on the right in tables and use the same unit and precision down a column.
- A value that is missing is shown as a dash with a word for why, never as zero.
- Colour is never the only signal: a status also carries its word or icon.

## Token table

The light column is the shell's `:root` block; the dark column is what applies under `prefers-color-scheme: dark`,
where a token the dark block does not override keeps its light value.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--ink` | `#1b2a41` | `#1b2a41` | brand ink navy |
| `--ivory` | `#f8f1e1` | `#f8f1e1` | brand ivory |
| `--paper` | `#efe3c6` | `#efe3c6` | brand paper |
| `--brass` | `#b08d57` | `#b08d57` | brand antique brass |
| `--bronze` | `#7a4e22` | `#7a4e22` | brand bronze |
| `--bg` | `#f7f2e8` | `#101824` | page background |
| `--panel` | `#fffdf8` | `#172234` | panels and cards |
| `--panel-2` | `#f1e9da` | `#1f2c41` | second panel, rows, hover |
| `--line` | `#e3d9c6` | `#2d3b52` | borders and rules |
| `--text` | `#1b2a41` | `#f4ecdc` | body text |
| `--muted` | `#5e5a52` | `#b3a993` | secondary text |
| `--accent` | `#7a4e22` | `#b08d57` | links, focus, selection |
| `--accent-soft` | `#f4e7d3` | `#2b2a25` | selected background |
| `--warn` | `#9c3412` | `#f2a26e` | warning text |
| `--warn-bg` | `#fbe4d5` | `#3a2217` | warning background |
| `--font-head` | `"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif` | `"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif` | headings |
| `--font-body` | `system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | body text |
| `--font-mono` | `ui-monospace,SFMono-Regular,Menlo,monospace` | `ui-monospace,SFMono-Regular,Menlo,monospace` | code and addresses |
| `--text-xs` | `12px` | `12px` | badges, counters |
| `--text-sm` | `13px` | `13px` | secondary lines |
| `--text-md` | `14px` | `14px` | body |
| `--text-lg` | `17px` | `17px` | brand, card titles |
| `--text-xl` | `22px` | `22px` | page heading |
| `--space-1` | `4px` | `4px` | spacing step 1 |
| `--space-2` | `8px` | `8px` | spacing step 2 |
| `--space-3` | `12px` | `12px` | spacing step 3 |
| `--space-4` | `16px` | `16px` | spacing step 4 |
| `--space-5` | `24px` | `24px` | spacing step 5 |
| `--space-6` | `32px` | `32px` | spacing step 6 |
| `--radius-sm` | `6px` | `6px` | chips, code, focus |
| `--radius` | `10px` | `10px` | panels |
| `--radius-lg` | `14px` | `14px` | large cards |
| `--radius-pill` | `999px` | `999px` | badges, counters |
| `--elev-1` | `0 1px 2px rgba(27,42,65,.06)` | `0 1px 2px rgba(0,0,0,.5)` | resting panel |
| `--elev-2` | `0 4px 12px rgba(27,42,65,.1)` | `0 6px 18px rgba(0,0,0,.45)` | hover, raised menu |
| `--elev-3` | `0 12px 32px rgba(27,42,65,.16)` | `0 16px 40px rgba(0,0,0,.55)` | overlay |
| `--shadow` | `var(--elev-1)` | `var(--elev-1)` | older name of step 1 |
| `--lift` | `var(--elev-2)` | `var(--elev-2)` | older name of step 2 |
| `--dot` | `#64748b` | `#8b97a7` | default stage dot |
