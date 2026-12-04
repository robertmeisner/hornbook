# The hb ui design system

This is the one design system for the `hb ui` page. It names the colours, type, spacing, icons, states and chart rules
every view follows, so the page looks like one product. The palette is the green specification: a white ground, ink
text and one deep green as the working colour. The tokens live in the base style of `src/ui-shell.mjs`, so every view
inherits them; `test/ui-design-tokens.test.mjs` checks that the token table below and the shell agree, and that the
colour pairs reach WCAG AA in light and dark.

A view's own style uses these tokens (`var(--accent)`, `var(--space-4)`) and never a raw colour, size or shadow. A view
rebuilt by a later task replaces its hard-coded colours with tokens as it goes; the stage dots keep their own colours
until a view task recolours them. The page fetches nothing: no web font, image or URL (DH-1017). Faces are font stacks
that use Inter Tight or Inter only where the computer already has them, and every glyph is inline SVG.

## Colour

Green leads and coral marks only trouble.

- **Deep green** (`--accent`, `#00463c` in light) is the one working colour: the sidebar band (`--band`), links,
  focus rings, primary actions, the selected item and the first chart series. No second hue competes with it.
- **Ink** (`--text`, `#0d1f1b`) is the text on a white ground (`--bg`, `--panel`), with a soft green-grey second panel
  (`--panel-2`) and hairlines (`--line`, `#dfe6e3`).
- **Done and running** use lime-white `--done-bg` (`#e6f5c8`) behind `--done` text (`#2f5d12`).
- **Trouble** (failed, blocked, refused) uses coral. `--trouble` (`#d9452f`) is the mark colour for dots, bars and
  borders; it reaches about 4.3:1 on white, enough for a mark (3:1) but not for text, so trouble text takes the darker
  coral `--trouble-text` on `--trouble-bg`. Coral is never used for anything that is not trouble.
- **Waiting** uses amber `--warn` (`#8a5a00`) on `--warn-bg` (`#fff3d6`); it is never green or coral, so a wait reads
  as neither done nor broken.
- **The sidebar** is the band: `--band` ground with `--band-text`, quieter lines in `--band-muted`, hover and the
  current item on `--band-soft`, rules in `--band-line`. The brand word takes `--brand`, the lime-white. Inside the
  sidebar the shell points `--text`, `--muted`, `--accent`, `--accent-soft`, `--panel`, `--panel-2` and `--line` at the
  band tokens, so anything placed there reads on the band without its own colours.
- **Dark** keeps the same roles on a deep green-black ground (`#0b1714`) with light text (`#e9f1ee`), a bright green
  (`#2bb39a`), lime `#c9ec9a` on `#1e3a2c` for done, coral `#ff8a76` for trouble and amber `#f0c36a` for waiting; the
  band is a deeper green.
- **Three modes.** The theme switch (DH-1381) offers Light, Dark and System; it sits in the sidebar footer, behind the
  Menu button on a narrow window (DH-1471). Light, and System on a light computer, use
  the light tokens (`:root`, `:root[data-theme=light]`); Dark, and System on a dark computer, use the dark tokens
  (`:root[data-theme=dark]` and the `prefers-color-scheme: dark` block, which hold the same values).

Shades were moved from the specification only as far as AA needs; only the trouble text needed a darker coral. Each
pair the test checks, with its contrast ratio:

| Pair | Light | Dark |
| --- | --- | --- |
| text on bg / panel / panel-2 | 17.09 / 17.09 / 15.68 | 15.94 / 14.52 / 12.97 |
| muted on bg / panel / panel-2 | 6.27 / 6.27 / 5.76 | 8.31 / 7.57 / 6.76 |
| accent on bg / panel / panel-2 | 10.82 / 10.82 / 9.92 | 6.99 / 6.37 / 5.69 |
| warn on bg / panel / panel-2 | 5.93 / 5.93 / 5.44 | 11.09 / 10.10 / 9.02 |
| done on bg / panel / panel-2 | 7.79 / 7.79 / 7.15 | 13.91 / 12.67 / 11.31 |
| trouble-text on bg / panel / panel-2 | 5.42 / 5.42 / 4.97 | 7.98 / 7.27 / 6.49 |
| accent on accent-soft | 9.18 | 5.09 |
| warn on warn-bg | 5.37 | 8.85 |
| done on done-bg | 6.77 | 9.40 |
| trouble-text on trouble-bg | 4.70 | 6.84 |
| band-text on band | 10.82 | 12.41 |
| brand on band | 9.41 | 10.82 |
| band-muted on band | 6.75 | 7.25 |
| band-text on band-soft | 7.89 | 9.52 |
| band-muted on band-soft | 4.93 | 5.57 |
| trouble (mark, 3:1) on bg | 4.34 | 7.98 |

A new colour token that carries text joins these pairs in the test.

## Type

- **Titles and figures** (`h1`, `h2`, the brand word, large numbers) use `--font-title`, a tight sans stack led by
  Inter Tight, then Inter, then the system sans.
- **Text** uses `--font-text`, a quiet sans stack led by Inter, then the system sans. **Code**, addresses and
  identifiers use `--font-mono`.
- No font is fetched: a computer without Inter Tight or Inter shows the system sans, and the layout must read well in
  it.
- **Scale**: `--text-xs` 12px (badges, counters), `--text-sm` 13px (secondary lines, side panels), `--text-md` 14px
  (text), `--text-lg` 17px (the brand, card titles), `--text-xl` 22px (the page title). Line height is 1.5 for text and
  about 1.25 for titles.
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
from the text around it and carries `aria-hidden="true"`; the text next to it names the action. No icon font, sprite or
image file is used.

## States

- **Controls**: a form's text inputs, selects and buttons carry the shared `.control` class from the shell's base style
  (DH-1471): 32px tall, `--line` border, `--radius-sm` corners and `--panel` ground; a `button.control` is filled with
  `--accent`. No view leaves a browser-default control.
- **Hover**: a link's underline thickens; nav rows and list rows take the `--panel-2` background (`--band-soft` in the
  sidebar); cards rise to `--elev-2` with an accent border; buttons and selects take an accent border.
- **Focus**: every focusable element shows a 2px `--accent` outline with a 2px offset (`:focus-visible`); in the sidebar
  the outline is the band text colour. Focus is never hidden.
- **Loading**: an element waiting for data takes the shared `.is-loading` class. It dims, shows the progress cursor,
  ignores clicks and pulses gently unless the person asked for reduced motion.
- **Empty**: a view with nothing to show uses the shared `.empty-state` block: one muted sentence, centred in a dashed
  panel, that says what would appear and how to get it.
- **Selected or current** items use `--accent-soft` behind `--accent` text.
- **Done and running** use `--done` on `--done-bg`; **waiting** uses `--warn` on `--warn-bg`; **trouble** uses
  `--trouble-text` on `--trouble-bg`, or a `--trouble` mark. A state that blocks work also says so in words.

## Data

- Each series in a chart takes one accent colour, and the same series keeps it across views. The first series uses
  `--accent`; done uses `--done`, waiting `--warn` and trouble `--trouble`, so a bar is coral only when it shows
  trouble. Never put two shades of one hue side by side.
- Every axis carries a label with its unit, and every chart a title that says what it measures.
- Numbers line up on the right in tables and use the same unit and precision down a column.
- A value that is missing is shown as a dash with a word for why, never as zero.
- Colour is never the only signal: a status also carries its word or icon.

## Token table

The light column is the shell's `:root` block; the dark column is what applies under `:root[data-theme=dark]` and the
`prefers-color-scheme: dark` block, where a token the dark block does not set keeps its light value. A token whose
value is `var(...)` is an older name kept so view styles that use it follow the new palette without edits.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--font-title` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | titles and figures |
| `--font-text` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | text |
| `--font-mono` | `ui-monospace,SFMono-Regular,Menlo,monospace` | `ui-monospace,SFMono-Regular,Menlo,monospace` | code and addresses |
| `--text-xs` | `12px` | `12px` | badges, counters |
| `--text-sm` | `13px` | `13px` | secondary lines |
| `--text-md` | `14px` | `14px` | text |
| `--text-lg` | `17px` | `17px` | brand, card titles |
| `--text-xl` | `22px` | `22px` | page title |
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
| `--shadow` | `var(--elev-1)` | `var(--elev-1)` | older name of elevation step 1 |
| `--lift` | `var(--elev-2)` | `var(--elev-2)` | older name of elevation step 2 |
| `--ok` | `var(--done)` | `var(--done)` | older name of done text |
| `--ok-bg` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bad` | `var(--trouble-text)` | `var(--trouble-text)` | older name of trouble text |
| `--bad-bg` | `var(--trouble-bg)` | `var(--trouble-bg)` | older name of trouble background |
| `--state-ok` | `var(--done)` | `var(--done)` | older name of done text |
| `--state-ok-bg` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bg` | `#ffffff` | `#0b1714` | page ground |
| `--panel` | `#ffffff` | `#11211d` | panels and cards |
| `--panel-2` | `#f2f6f4` | `#172b26` | soft panel, rows, hover |
| `--line` | `#dfe6e3` | `#24403a` | hairlines and borders |
| `--text` | `#0d1f1b` | `#e9f1ee` | ink text |
| `--muted` | `#52645f` | `#9fb3ad` | secondary text |
| `--accent` | `#00463c` | `#2bb39a` | the working green: links, focus, primary actions, bars |
| `--accent-soft` | `#e3efeb` | `#12352e` | selected background |
| `--brand` | `#e6f5c8` | `#c9ec9a` | the brand word on the band |
| `--band` | `#00463c` | `#0e3029` | sidebar ground |
| `--band-soft` | `#0d5c4f` | `#174438` | sidebar hover and current item |
| `--band-line` | `#1f6a5d` | `#215548` | sidebar rules and borders |
| `--band-text` | `#ffffff` | `#e9f1ee` | sidebar text |
| `--band-muted` | `#b4d3ca` | `#9fc0b6` | sidebar secondary text |
| `--done` | `#2f5d12` | `#c9ec9a` | done and running text |
| `--done-bg` | `#e6f5c8` | `#1e3a2c` | done and running background |
| `--trouble` | `#d9452f` | `#ff8a76` | trouble mark: dots, bars, borders |
| `--trouble-text` | `#c03a25` | `#ff8a76` | trouble text |
| `--trouble-bg` | `#fdebe7` | `#3a1a15` | trouble background |
| `--warn` | `#8a5a00` | `#f0c36a` | waiting text |
| `--warn-bg` | `#fff3d6` | `#33270f` | waiting background |
| `--elev-1` | `0 1px 2px rgba(13,31,27,.06)` | `0 1px 2px rgba(0,0,0,.5)` | resting panel |
| `--elev-2` | `0 4px 12px rgba(13,31,27,.1)` | `0 6px 18px rgba(0,0,0,.45)` | hover, raised menu |
| `--elev-3` | `0 12px 32px rgba(13,31,27,.16)` | `0 16px 40px rgba(0,0,0,.55)` | overlay |
| `--dot` | `#5f716c` | `#8fa39d` | default stage dot |
| `--ok-step` | `#f3faea` | `#14271f` | passed step background |
| `--ok-step-line` | `#cfe8ad` | `#2c5a3a` | passed step border |
| `--bad-step` | `#fdf1ee` | `#2a1512` | failed step background |
