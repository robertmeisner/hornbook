# The hb ui design system

This is the one design system for the `hb ui` page. It names the colours, type, spacing, icons, states and chart rules
every view follows, so the page looks like one product. There are three themes: the neutral Light and Dark (a grey
ground with blue links) and Green (a white ground, ink text and one deep green as the working colour). The tokens live in
the base style of `src/ui-shell.mjs`, so every view inherits them; `test/ui-design-tokens.test.mjs` checks that the
token table below and the shell agree, and that the colour pairs reach WCAG AA in every palette.

A view's own style uses these tokens (`var(--accent)`, `var(--space-4)`) and never a raw colour, size or shadow. A view
rebuilt by a later task replaces its hard-coded colours with tokens as it goes; the stage dots keep their own colours
until a view task recolours them. The page fetches nothing from outside (DH-1017): no web font, and the frame's only images are the embedded logo and
hb ui's own bundled photos, served from `src/ui-assets/` (DH-1858); a project's own document pictures still come from the
project. Faces are font stacks
that use Inter Tight or Inter only where the computer already has them, and every glyph is inline SVG.

## Colour

Each palette has one working colour, and a status colour marks only its status.

- **Three themes.** The theme switch (DH-1381, DH-1569, DH-1737) offers Auto, Light, Dark and Green; it sits in the sidebar footer,
  behind the Menu button on a narrow window (DH-1471). The choice is kept in this browser under `hb-theme` and applied
  before the page first draws. With no choice (nothing stored, the old System value, an unknown value or blocked
  storage) Auto is marked and the page takes Light or Dark by the computer's light or dark setting; a click on Auto
  removes the stored choice, so exactly one choice is always marked. In Green, links in the page content are underlined,
  as the green links differ little from the ink text. Light uses the `:root` and
  `:root[data-theme=light]` tokens; Dark uses `:root[data-theme=dark]`, and with no choice a dark computer gets the same
  values from the `prefers-color-scheme: dark` block. Green uses `:root[data-theme=green]`, and its dark variant on a
  dark computer.
- **Light** is the neutral palette of Hornbook 0.12.327: a grey ground (`--bg`, `#f5f6f8`) with white panels, ink
  text (`#111827`), blue links and actions (`--accent`, `#2563eb`) and the ink-navy brand word (`#1b2a41`). Muted text
  is `#6a707f`, one step darker than the historic `#6b7280`, which fell just short of 4.5:1 on `--panel-2`. Done is
  green (`#15803d` on `#dcfce7`), waiting amber (`#b45309` on `#fef3c7`) and trouble red (`#b91c1c` on `#fee2e2`).
- **Dark** is the neutral dark palette: a near-black ground (`#0d1117`), light text (`#eef1f5`), light blue
  (`#82b1ff`), the brass brand word (`#b08d57`), done `#86efac`, waiting `#fbbf6a` and trouble `#fca5a5`.
- **The neutral sidebar** is a panel: `--panel` ground with a `--line` rule; the current item is `--accent` on
  `--accent-soft`.
- **Green** is the green specification. Deep green (`--accent`, `#00463c`) is the one working colour: the sidebar band
  (`--band`), links, focus rings, primary actions, the selected item and the first chart series. Ink (`#0d1f1b`) is the
  text on a white ground, with a soft green-grey second panel and hairlines (`#dfe6e3`). Done and running use
  lime-white `#e6f5c8` behind `#2f5d12`. Trouble uses coral: `--trouble` (`#d9452f`) is the mark colour for dots, bars
  and borders; it reaches about 4.3:1 on white, enough for a mark (3:1) but not for text, so trouble text takes the
  darker coral `--trouble-text` on `--trouble-bg`. Waiting uses amber `#8a5a00` on `#fff3d6`.
- **Green's sidebar** is the band: `--band` ground with `--band-text`, quieter lines in `--band-muted`, hover and the
  current item on `--band-soft`, rules in `--band-line`, and the brand word in lime-white. Under Green the shell points
  `--text`, `--muted`, `--accent`, `--accent-soft`, `--panel`, `--panel-2` and `--line` inside the sidebar at the band
  tokens, so anything placed there reads on the band without its own colours. The band tokens belong to Green alone.
- **Green dark** keeps the same roles on a deep green-black ground (`#0b1714`) with light text (`#e9f1ee`), a bright
  green (`#2bb39a`), lime `#c9ec9a` on `#1e3a2c` for done, coral `#ff8a76` for trouble and amber `#f0c36a` for waiting;
  the band is a deeper green.

Shades were moved only as far as AA needs: Green's trouble text took a darker coral, and Light's muted text one step
darker grey. Each pair the test checks, with its contrast ratio (a dash: the palette has no such pair):

| Pair | Light | Dark | Green | Green dark |
| --- | --- | --- | --- | --- |
| text on bg / panel / panel-2 | 16.41 / 17.74 / 16.12 | 16.70 / 15.27 / 13.64 | 17.09 / 17.09 / 15.68 | 15.94 / 14.52 / 12.97 |
| muted on bg / panel / panel-2 | 4.58 / 4.96 / 4.50 | 8.33 / 7.61 / 6.80 | 6.27 / 6.27 / 5.76 | 8.31 / 7.57 / 6.76 |
| accent on bg / panel / panel-2 | 4.78 / 5.17 / 4.70 | 8.73 / 7.98 / 7.12 | 10.82 / 10.82 / 9.92 | 6.99 / 6.37 / 5.69 |
| warn on bg / panel / panel-2 | 4.64 / 5.02 / 4.56 | 11.50 / 10.51 / 9.39 | 5.93 / 5.93 / 5.44 | 11.09 / 10.10 / 9.02 |
| done on bg / panel / panel-2 | 4.64 / 5.02 / 4.56 | 13.48 / 12.32 / 11.00 | 7.79 / 7.79 / 7.15 | 13.91 / 12.67 / 11.31 |
| trouble-text on bg / panel / panel-2 | 5.98 / 6.47 / 5.88 | 9.97 / 9.11 / 8.14 | 5.42 / 5.42 / 4.97 | 7.98 / 7.27 / 6.49 |
| accent on accent-soft | 4.75 | 6.48 | 9.18 | 5.09 |
| warn on warn-bg | 4.51 | 8.88 | 5.37 | 8.85 |
| done on done-bg | 4.57 | 10.19 | 6.77 | 9.40 |
| trouble-text on trouble-bg | 5.30 | 8.47 | 4.70 | 6.84 |
| brand on panel (the neutral sidebar) | 14.44 | 5.60 | — | — |
| band-text on band | — | — | 10.82 | 12.41 |
| brand on band | — | — | 9.41 | 10.82 |
| band-muted on band | — | — | 6.75 | 7.25 |
| band-text on band-soft | — | — | 7.89 | 9.52 |
| band-muted on band-soft | — | — | 4.93 | 5.57 |
| trouble (mark, 3:1) on bg | 5.98 | 9.97 | 4.34 | 7.98 |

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
- **Hover**: a link's underline thickens; nav rows and list rows take the `--panel-2` background (`--band-soft` in
  Green's sidebar); cards rise to `--elev-2` with an accent border; buttons and selects take an accent border.
- **Focus**: every focusable element shows a 2px `--accent` outline with a 2px offset (`:focus-visible`); in Green's
  sidebar the outline is the band text colour. Focus is never hidden.
- **Loading**: an element waiting for data takes the shared `.is-loading` class. It dims, shows the progress cursor,
  ignores clicks and pulses gently unless the person asked for reduced motion.
- **Empty**: a view with nothing to show uses the shared `.empty-state` block: one muted sentence, centred in a dashed
  panel, that says what would appear and how to get it.
- **Selected or current** items use `--accent-soft` behind `--accent` text.
- **Done and running** use `--done` on `--done-bg`; **waiting** uses `--warn` on `--warn-bg`; **trouble** uses
  `--trouble-text` on `--trouble-bg`, or a `--trouble` mark. A state that blocks work also says so in words.
- **Run and step states** (DH-1765) are one shared sign, its icon followed by the run's own word (`✕ Blocked`), drawn
  the same in every view: done ✓ (passed, completed), running ◌ (its icon pulses), paused ⏸ (paused, or a step waiting for an answer), failed ✕ (failed, blocked), stopped ■ (interrupted, retired, stopped, cancelled), skipped ⊘ and not yet ○ (pending, queued, or any other name). Done and running sit on the done colours, paused on the waiting colours,
  failed on the trouble colours, and stopped, skipped and not yet are muted; the icon and word tell done from running.
  A step's mark and bar take the same class and icon, so a waiting step never looks like a running one.

## Data

- Each series in a chart takes one accent colour, and the same series keeps it across views. The first series uses
  `--accent`; done uses `--done`, waiting `--warn` and trouble `--trouble`, so a bar takes the trouble colour only
  when it shows trouble. Never put two shades of one hue side by side.
- Every axis carries a label with its unit, and every chart a title that says what it measures.
- Numbers line up on the right in tables and use the same unit and precision down a column.
- A value that is missing is shown as a dash with a word for why, never as zero.
- Colour is never the only signal: a status also carries its word or icon.

## Token table

Each palette column is what applies under that theme: Light is the shell's `:root` block (and
`:root[data-theme=light]`); Dark adds `:root[data-theme=dark]`, whose values the `prefers-color-scheme: dark` block
repeats for a dark computer with no choice; Green adds `:root[data-theme=green]`; Green dark adds the
`prefers-color-scheme: dark` block for `:root[data-theme=green]`. A token a block does not set keeps its earlier value,
and a dash marks a token the palette does not have. A token whose value is `var(...)` is an older name kept so view
styles that use it follow the palette without edits.

| Token | Light | Dark | Green | Green dark | Role |
| --- | --- | --- | --- | --- | --- |
| `--font-title` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | titles and figures |
| `--font-text` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | `Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif` | text |
| `--font-mono` | `ui-monospace,SFMono-Regular,Menlo,monospace` | `ui-monospace,SFMono-Regular,Menlo,monospace` | `ui-monospace,SFMono-Regular,Menlo,monospace` | `ui-monospace,SFMono-Regular,Menlo,monospace` | code and addresses |
| `--text-xs` | `12px` | `12px` | `12px` | `12px` | badges, counters |
| `--text-sm` | `13px` | `13px` | `13px` | `13px` | secondary lines |
| `--text-md` | `14px` | `14px` | `14px` | `14px` | text |
| `--text-lg` | `17px` | `17px` | `17px` | `17px` | brand, card titles |
| `--text-xl` | `22px` | `22px` | `22px` | `22px` | page title |
| `--space-1` | `4px` | `4px` | `4px` | `4px` | spacing step 1 |
| `--space-2` | `8px` | `8px` | `8px` | `8px` | spacing step 2 |
| `--space-3` | `12px` | `12px` | `12px` | `12px` | spacing step 3 |
| `--space-4` | `16px` | `16px` | `16px` | `16px` | spacing step 4 |
| `--space-5` | `24px` | `24px` | `24px` | `24px` | spacing step 5 |
| `--space-6` | `32px` | `32px` | `32px` | `32px` | spacing step 6 |
| `--radius-sm` | `6px` | `6px` | `6px` | `6px` | chips, code, focus |
| `--radius` | `10px` | `10px` | `10px` | `10px` | panels |
| `--radius-lg` | `14px` | `14px` | `14px` | `14px` | large cards |
| `--radius-pill` | `999px` | `999px` | `999px` | `999px` | badges, counters |
| `--shadow` | `var(--elev-1)` | `var(--elev-1)` | `var(--elev-1)` | `var(--elev-1)` | older name of elevation step 1 |
| `--lift` | `var(--elev-2)` | `var(--elev-2)` | `var(--elev-2)` | `var(--elev-2)` | older name of elevation step 2 |
| `--ok` | `var(--done)` | `var(--done)` | `var(--done)` | `var(--done)` | older name of done text |
| `--ok-bg` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bad` | `var(--trouble-text)` | `var(--trouble-text)` | `var(--trouble-text)` | `var(--trouble-text)` | older name of trouble text |
| `--bad-bg` | `var(--trouble-bg)` | `var(--trouble-bg)` | `var(--trouble-bg)` | `var(--trouble-bg)` | older name of trouble background |
| `--state-ok` | `var(--done)` | `var(--done)` | `var(--done)` | `var(--done)` | older name of done text |
| `--state-ok-bg` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bg` | `#f5f6f8` | `#0d1117` | `#ffffff` | `#0b1714` | page ground |
| `--panel` | `#fff` | `#161b22` | `#ffffff` | `#11211d` | panels and cards |
| `--panel-2` | `#f3f4f6` | `#1e252e` | `#f2f6f4` | `#172b26` | soft panel, rows, hover |
| `--line` | `#e5e7eb` | `#2b333e` | `#dfe6e3` | `#24403a` | hairlines and borders |
| `--text` | `#111827` | `#eef1f5` | `#0d1f1b` | `#e9f1ee` | ink text |
| `--muted` | `#6a707f` | `#a3adba` | `#52645f` | `#9fb3ad` | secondary text |
| `--accent` | `#2563eb` | `#82b1ff` | `#00463c` | `#2bb39a` | the working colour: links, focus, primary actions, bars |
| `--accent-soft` | `#eff6ff` | `#1c2b4a` | `#e3efeb` | `#12352e` | selected background |
| `--brand` | `#1b2a41` | `#b08d57` | `#e6f5c8` | `#c9ec9a` | the brand word |
| `--done` | `#15803d` | `#86efac` | `#2f5d12` | `#c9ec9a` | done and running text |
| `--done-bg` | `#dcfce7` | `#12301e` | `#e6f5c8` | `#1e3a2c` | done and running background |
| `--trouble` | `#b91c1c` | `#fca5a5` | `#d9452f` | `#ff8a76` | trouble mark: dots, bars, borders |
| `--trouble-text` | `#b91c1c` | `#fca5a5` | `#c03a25` | `#ff8a76` | trouble text |
| `--trouble-bg` | `#fee2e2` | `#3a1616` | `#fdebe7` | `#3a1a15` | trouble background |
| `--warn` | `#b45309` | `#fbbf6a` | `#8a5a00` | `#f0c36a` | waiting text |
| `--warn-bg` | `#fef3c7` | `#33270f` | `#fff3d6` | `#33270f` | waiting background |
| `--elev-1` | `0 1px 2px rgba(16,24,40,.05)` | `0 1px 2px rgba(0,0,0,.5)` | `0 1px 2px rgba(13,31,27,.06)` | `0 1px 2px rgba(0,0,0,.5)` | resting panel |
| `--elev-2` | `0 4px 12px rgba(16,24,40,.08)` | `0 6px 18px rgba(0,0,0,.45)` | `0 4px 12px rgba(13,31,27,.1)` | `0 6px 18px rgba(0,0,0,.45)` | hover, raised menu |
| `--elev-3` | `0 12px 32px rgba(16,24,40,.14)` | `0 16px 40px rgba(0,0,0,.55)` | `0 12px 32px rgba(13,31,27,.16)` | `0 16px 40px rgba(0,0,0,.55)` | overlay |
| `--dot` | `#64748b` | `#8b97a7` | `#5f716c` | `#8fa39d` | default stage dot |
| `--ok-step` | `#f0fdf4` | `#11251a` | `#f3faea` | `#14271f` | passed step background |
| `--ok-step-line` | `#bbf7d0` | `#1f5133` | `#cfe8ad` | `#2c5a3a` | passed step border |
| `--bad-step` | `#fef2f2` | `#2a1414` | `#fdf1ee` | `#2a1512` | failed step background |
| `--band` | — | — | `#00463c` | `#0e3029` | sidebar ground |
| `--band-soft` | — | — | `#0d5c4f` | `#174438` | sidebar hover and current item |
| `--band-line` | — | — | `#1f6a5d` | `#215548` | sidebar rules and borders |
| `--band-text` | — | — | `#ffffff` | `#e9f1ee` | sidebar text |
| `--band-muted` | — | — | `#b4d3ca` | `#9fc0b6` | sidebar secondary text |
