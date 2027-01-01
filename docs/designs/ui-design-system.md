# The hb ui design system

This is the one design system for the `hb ui` page. It names the colours, type, spacing, icons, states and chart rules
every view follows, so the page looks like one product. There are three themes: Chromatic Motion's Light and Dark (a lilac daylight and an ink night
under drifting colour, DH-1859) and Green (white panels on an off-white ground, ink text and one deep green as the working colour). The tokens live in
the base style of `src/ui-shell.mjs`, so every view inherits them; `test/ui-design-tokens.test.mjs` checks that the
token table below and the shell agree, and that the colour pairs reach WCAG AA in every palette (in Light and Dark also
on the glass composited over every colour the backdrop shows).

A view's own style uses these tokens (`var(--accent)`, `var(--space-4)`) and never a raw colour, size or shadow. A view
rebuilt by a later task replaces its hard-coded colours with tokens as it goes; the stage dots take their colours from
the palette's stage tokens (DH-1845). The page fetches nothing from outside (DH-1017): no web font, and the frame's only images are the embedded logo and
hb ui's own bundled photos, served from `src/ui-assets/` (DH-1858); a project's own document pictures still come from the
project. Faces are font stacks
that use Inter Tight or Inter only where the computer already has them, and every glyph is inline SVG.

## Colour

Each palette has one working colour, and a status colour marks only its status.

- **Three themes.** The theme switch (DH-1381, DH-1569, DH-1737) offers Auto, Light, Dark and Green; it sits on its own
  row of the sidebar footer, inside the sidebar's width, and in the menu on a narrow window (DH-1471, DH-1844). The
  choice is kept in this browser under `hb-theme` and applied before the page first draws. With no choice (nothing stored, the old System value, an unknown value or blocked
  storage) Auto is marked and the page takes Light or Dark by the computer's light or dark setting; a click on Auto
  removes the stored choice, so exactly one choice is always marked. Text links in the page content keep their underline
  in every theme, task ids in lists and tables included, as link colours differ little from the ink text; nav items,
  tabs, chips, whole rows and the task id heading a card drop it, as their shape marks them (DH-1845). Light uses the `:root` and
  `:root[data-theme=light]` tokens; Dark uses `:root[data-theme=dark]`, and with no choice a dark computer gets the same
  values from the `prefers-color-scheme: dark` block. Green uses `:root[data-theme=green]`, and its dark variant on a
  dark computer.
- **Chromatic Motion** (DH-1859, the owner's look: colour, motion blur and surreal photography, soft gradients,
  dreamlike textures, a cinematic atmosphere) is Light and Dark. The page sits on a fixed backdrop: the `--ground`
  gradient, three colour fields in the chroma (`--chroma-1` magenta, `--chroma-2` violet, `--chroma-3` cyan) drifting
  over `--drift`, thin light streaks and a film grain (fine repeating gradients, with no image address). Surfaces are glass: `--glass` with a
  `--glass-line` hairline and the `--glass-hi` highlight, inner rows on `--glass-2`; only the sidebar and top bar blur
  what lies behind them, and the sidebar's sticky footer lays its glass tint on the opaque `--bg` without a blur, so no
  menu entry shows through it (DH-1999). At up to 760 px wide, the open menu and sticky run filter labels use the same opaque ground. `--chroma` draws lines, bars and progress, `--chroma-strong` fills primary buttons under white
  text, `--chroma-soft` marks the selected item, `--glow` lifts what is hovered, and the title carries a faint
  chromatic fringe (`--ca-1`, `--ca-2`). Each family of views has a scene (`src/ui-photos.mjs`, by the families
  credits.json names): a free Unsplash photo graded in the chroma, a dark and a light version, behind its title, and a
  hue its colour fields start from; a palette turns that hue, and the scroll's 80deg travel, by its `--hue-turn`
  share (Dark in full, Light by .15, so its daylight ground stays lilac to blue). Dark shows the `-dark` file. Light
  shows the `-light` file for figure and horizon, and for trails, tunnel, dancer and prism the `-dark` file turned to
  daylight by a filter (DH-1999): class `turned` is `invert(1) hue-rotate(180deg) saturate(1.05)`, and the tunnel's
  `turned tinted` is `invert(1) grayscale(1) sepia(.35) hue-rotate(215deg) saturate(2.2)`, so Light and Dark show the
  same scene. All come from `/hb-ui/photo/`; the palette's `--photo-veil` fades the photo out toward the title and the
  page, so the title stays readable. The view-family photo map:

  | Scene | Photos (Light, Dark) | Views | Hue |
  | --- | --- | --- | --- |
  | figure | `figure-light.webp`, `figure-dark.webp` | Live | 0deg |
  | trails | `trails-dark.webp` turned, `trails-dark.webp` | Tasks and task pages, Decisions | 30deg |
  | tunnel | `tunnel-dark.webp` turned and tinted, `tunnel-dark.webp` | Workflows and run pages | -50deg |
  | dancer | `dancer-dark.webp` turned, `dancer-dark.webp` | Documents, the Manual, Help | -25deg |
  | prism | `prism-dark.webp` turned, `prism-dark.webp` | Metrics, Improvements | 150deg |
  | horizon | `horizon-light.webp`, `horizon-dark.webp` | Setup, All projects | 60deg |

- **Motion.** The colour fields drift by the clock from `--drift-at`, which the head script sets, so a reload keeps
  their place unless the page rested. A view with `stillGround: true` (Live) gets `data-still` on its backdrop: no drift, only
  the scroll motion. Where the browser has scroll timelines, scrolling moves the page: a chroma line under the top bar fills,
  the photo sinks and blurs away, the title splits into colour fringes as it leaves, the hue travels the spectrum, the
  colour fields rise at their own speeds, the streaks stretch, and cards, `.reveal` blocks, every view's panels
  (`.panel`) and a task's detail sections (`.task-pane .detail>section`) rise into place as they enter, finished 200 px
  in or once fully in, through one shared rule. That rule (`hb-reveal`) only moves them: they are never faded or
  blurred, so text can be read as soon as it is in the window. The Step graph panel (`.graph-section`) is left out because it holds a
  window-pinned card, which a transform on the panel would pin to the panel instead. All scroll motion sits inside `prefers-reduced-motion: no-preference` and `@supports (animation-timeline:
  scroll())`, and reduced motion stops the drift, streaks, pulse and loading bars. The page rests (DH-1941,
  `src/ui-rest.mjs`): the head script `page-rest` sets the rest mark `data-rest` on the root after 60 seconds without a
  pointer move or press, key, wheel or touch, or at once when the window itself loses focus or the tab is hidden, and
  removes it at the next such input, the window's own focus or the tab shown again; scroll does not count. While the mark
  is set, one rule, `:root[data-rest] *,:root[data-rest] *::before,:root[data-rest] *::after{animation-play-state:paused!important}`,
  pauses every animation, scroll-driven ones and the live highlight included, so the browser draws no new frames and
  does not re-blur the glass; a paused animation goes on from where it stood.
- **Scroll bars** are thin and take the theme's colours: every box sets `scrollbar-width:thin` and a thumb mixed from its own `--muted` on a transparent track (DH-1936).
- **Light** is the dark look in daylight (DH-1999): a tinted lilac ground (`--bg`, `#e2ddf1`) over a lilac to blue
  backdrop (`--ground`), tinted lilac glass with white cards (`--panel`, `#ffffff`) and tinted inner rows (`--panel-2`,
  `#ece8f8`), ink-violet text (`#150f29`), violet links and actions (`--accent`, `#5a1fc8`), the plum brand word
  (`#32125f`, drawn in the chroma gradient), muted `#4d4569`, done `#075c3d` on `#cdf0df`, waiting `#7a3c00` on
  `#ffe6c2` and trouble `#970c42` on `#fdd9e6`. Its colour fields are quieter (`--aura-opacity` .20) than Dark's.
- **Dark** is the ink night: a near-black violet ground (`#07060e`), light text (`#f4f1ff`), lavender links
  (`#c6aaff`), the rose brand word (`#ffc2e6`, drawn in the chroma gradient), done `#7cf0c4`, waiting `#ffc36e` and
  trouble `#ff9db5`.
- **The Chromatic sidebar** is glass: `--glass` with a `--glass-line` rule and a backdrop blur; the current item is
  `--text` on `--chroma-soft` with a violet edge and an accent icon.
- **Green** is the green specification, flat, and stays as it was before Chromatic Motion: its glass is opaque, the
  backdrop, photos, scroll motion and focus halo are off, and a block at the end of the base style gives every shared
  rule the Chromatic look restyled its earlier Green values back (`:where()` keeps their specificity). Deep green (`--accent`, `#00463c`) is the one working colour: the sidebar band
  (`--band`), links, focus rings, primary actions, the selected item and the first chart series. Ink (`#0d1f1b`) is the
  text on white panels over an off-white ground (`#f3f6f5`, DH-1845), with a soft green-grey second panel and hairlines (`#dfe6e3`). Done and running use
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
- **Stage colours** (DH-1845): each palette sets one `--stage-…` token per stage (IDEA, REFINING, READY, IMPLEMENTING,
  REVIEW, VERIFY, ACCEPTANCE, DONE, CLOSED), and the shell's `[data-stage=…]` rules point `--dot` at them. The task
  history writes stage names in these colours as 12px text, so each reaches 4.5:1 on its palette's ground and panels.
- **Count badges** (DH-1845) fill with `--badge-bg`, which shows against the ground and the panels (at least 1.2:1) and
  carries the `--accent` number at 4.5:1 or more.

Shades were moved only as far as AA needs: Green's trouble text took a darker coral. Light and Dark were chosen for AA
with room to spare on glass. Each pair the test checks, with its contrast ratio (a dash: the palette has no such pair):

| Pair | Light | Dark | Green | Green dark |
| --- | --- | --- | --- | --- |
| text on bg / panel / panel-2 | 14.00 / 18.55 / 15.42 | 18.12 / 16.74 / 15.33 | 15.71 / 17.09 / 15.68 | 15.94 / 14.52 / 12.97 |
| muted on bg / panel / panel-2 | 6.68 / 8.86 / 7.37 | 9.10 / 8.41 / 7.70 | 5.77 / 6.27 / 5.76 | 8.31 / 7.57 / 6.76 |
| accent on bg / panel / panel-2 | 6.43 / 8.52 / 7.09 | 10.17 / 9.40 / 8.61 | 9.95 / 10.82 / 9.92 | 6.99 / 6.37 / 5.69 |
| warn on bg / panel / panel-2 | 6.41 / 8.49 / 7.06 | 12.75 / 11.78 / 10.79 | 5.45 / 5.93 / 5.44 | 11.09 / 10.10 / 9.02 |
| done on bg / panel / panel-2 | 6.08 / 8.05 / 6.70 | 14.52 / 13.41 / 12.28 | 7.16 / 7.79 / 7.15 | 13.91 / 12.67 / 11.31 |
| trouble-text on bg / panel / panel-2 | 6.48 / 8.58 / 7.14 | 10.31 / 9.53 / 8.73 | 4.99 / 5.42 / 4.97 | 7.98 / 7.27 / 6.49 |
| accent on accent-soft | 6.24 | 7.59 | 9.18 | 5.09 |
| warn on warn-bg | 7.01 | 9.58 | 5.37 | 8.85 |
| done on done-bg | 6.57 | 11.01 | 6.77 | 9.40 |
| trouble-text on trouble-bg | 6.64 | 8.31 | 4.70 | 6.84 |
| brand on panel (the glass sidebar) | 15.14 | 12.51 | — | — |
| band-text on band | — | — | 10.82 | 12.41 |
| brand on band | — | — | 9.41 | 10.82 |
| band-muted on band | — | — | 6.75 | 7.25 |
| band-text on band-soft | — | — | 7.89 | 9.52 |
| band-muted on band-soft | — | — | 4.93 | 5.57 |
| trouble (mark, 3:1) on bg | 5.09 | 9.38 | 3.99 | 7.98 |
| lowest stage colour on bg / panel | 5.13 / 6.79 | 4.99 / 4.61 | 4.61 / 5.01 | 5.06 / 4.61 |
| accent on badge-bg | 5.26 | 7.59 | 7.89 | 5.09 |
| badge-bg on bg / panel (1.2:1) | 1.22 / 1.62 | 1.34 / 1.24 | 1.26 / 1.37 | 1.37 / 1.25 |
| bg on panel (1.05:1) | 1.33 | 1.08 | 1.09 | 1.10 |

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
- **Weights**: three, as tokens: `--weight-text` 400 (text), `--weight-strong` 600 (labels, badges, task ids, tabs,
  panel headings) and `--weight-title` 700 (page titles, the brand, large figures). A view uses no other weight.
- Uppercase is kept for short labels (side headings) with added letter spacing. A stage's name is written as the
  table in `src/ui-assets/fun/stage-names.mjs` gives it, so it reads the same in every view (DH-3182).
- A view's style sets no raw px font size: it takes a `--text-*` token. `test/ui-shared-parts.test.mjs` counts the raw
  sizes in each `src/ui-*.mjs` file and fails when a file holds more than its allowance: the larger of its entry in the
  ceiling map and its count at the merge base of HEAD with `origin/<integration branch>`, so only sizes the change itself
  adds fail (DH-2269). When git cannot read that merge base, the ceiling map applies alone. The entries fall as views move
  onto the scale (DH-1881 to DH-1884).

## Parts

Each part below is one helper in `src/ui-components.mjs` and one class in the shell's base style, whose size, weight,
spacing and corners come from the tokens alone (DH-1880). A view uses the part rather than drawing its own; its own
style may place a part, never resize or reweight it. Every page gets every view's style, so a view scopes each rule with
a class or id of its own: `test/ui-view-styles.test.mjs` fails, naming the view and the selector, on a rule whose
selector names only classes and ids the shell or another view also styles, unless that view's entry in its `KNOWN` list,
which may only shrink, holds it (DH-1904).

| Part | Helper | Class | Use it for |
| --- | --- | --- | --- |
| Panel with its heading | `panel(title, html, cls, attrs)` | `.panel`, its `h2` | a block of a page under a heading, on the glass; `cls` adds a view's own hook class for its layout, `attrs` its own attributes (an id, a `data-` mark) |
| Label | `label(text)` | `.label` | a short uppercase eyebrow over a figure or a group |
| Fold | `details(summary, html)`, `fold(items, render, limit)` | `details.more`, `.fold` | text or items kept closed until asked for |
| Tab row | `tabs(name, items, current)` | `.tabs`, `.tab` | sibling pages of one view; the current tab carries `aria-current="page"` |
| Count badge | `badge(text)` | `.badge` | a count beside a heading or a group |
| Task link | `taskLink(key, id)` | `.task-link` | a task id that opens its task page |

## Spacing, radius and elevation

- **Spacing** is a 4px grid: `--space-1` 4px, `--space-2` 8px, `--space-3` 12px, `--space-4` 16px, `--space-5` 24px,
  `--space-6` 32px. Gaps inside a card use 1 to 3; padding of panels uses 3 to 5; gaps between sections use 5 or 6.
- **Radius**: `--radius-sm` 6px (chips, code, focus rings), `--radius` 12px (panels, sections), `--radius-lg` 18px
  (large cards, dialogs), 10px and 14px under Green, `--radius-pill` 999px (badges, counters).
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
| `--weight-text` | `400` | `400` | `400` | `400` | text |
| `--weight-strong` | `600` | `600` | `600` | `600` | labels, badges, task ids, tabs |
| `--weight-title` | `700` | `700` | `700` | `700` | titles, large figures |
| `--space-1` | `4px` | `4px` | `4px` | `4px` | spacing step 1 |
| `--space-2` | `8px` | `8px` | `8px` | `8px` | spacing step 2 |
| `--space-3` | `12px` | `12px` | `12px` | `12px` | spacing step 3 |
| `--space-4` | `16px` | `16px` | `16px` | `16px` | spacing step 4 |
| `--space-5` | `24px` | `24px` | `24px` | `24px` | spacing step 5 |
| `--space-6` | `32px` | `32px` | `32px` | `32px` | spacing step 6 |
| `--radius-sm` | `6px` | `6px` | `6px` | `6px` | chips, code, focus |
| `--radius` | `12px` | `12px` | `10px` | `10px` | panels |
| `--radius-lg` | `18px` | `18px` | `14px` | `14px` | large cards |
| `--radius-pill` | `999px` | `999px` | `999px` | `999px` | badges, counters |
| `--shadow` | `var(--elev-1)` | `var(--elev-1)` | `var(--elev-1)` | `var(--elev-1)` | older name of elevation step 1 |
| `--lift` | `var(--elev-2)` | `var(--elev-2)` | `var(--elev-2)` | `var(--elev-2)` | older name of elevation step 2 |
| `--ok` | `var(--done)` | `var(--done)` | `var(--done)` | `var(--done)` | older name of done text |
| `--ok-bg` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bad` | `var(--trouble-text)` | `var(--trouble-text)` | `var(--trouble-text)` | `var(--trouble-text)` | older name of trouble text |
| `--bad-bg` | `var(--trouble-bg)` | `var(--trouble-bg)` | `var(--trouble-bg)` | `var(--trouble-bg)` | older name of trouble background |
| `--state-ok` | `var(--done)` | `var(--done)` | `var(--done)` | `var(--done)` | older name of done text |
| `--state-ok-bg` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | `var(--done-bg)` | older name of done background |
| `--bg` | `#e2ddf1` | `#07060e` | `#f3f6f5` | `#0b1714` | page ground |
| `--panel` | `#ffffff` | `#13111f` | `#ffffff` | `#11211d` | panels and cards |
| `--panel-2` | `#ece8f8` | `#1c1930` | `#f2f6f4` | `#172b26` | soft panel, rows, hover |
| `--line` | `#cdc4e3` | `#2c2846` | `#dfe6e3` | `#24403a` | hairlines and borders |
| `--text` | `#150f29` | `#f4f1ff` | `#0d1f1b` | `#e9f1ee` | ink text |
| `--muted` | `#4d4569` | `#b1aacb` | `#52645f` | `#9fb3ad` | secondary text |
| `--accent` | `#5a1fc8` | `#c6aaff` | `#00463c` | `#2bb39a` | the working colour: links, focus, primary actions, bars |
| `--accent-soft` | `#e3d7fc` | `#2a1d52` | `#e3efeb` | `#12352e` | selected background |
| `--badge-bg` | `#d4c3f8` | `#2a1d52` | `#cbe1da` | `#12352e` | count badge fill |
| `--brand` | `#32125f` | `#ffc2e6` | `#e6f5c8` | `#c9ec9a` | the brand word |
| `--done` | `#075c3d` | `#7cf0c4` | `#2f5d12` | `#c9ec9a` | done and running text |
| `--done-bg` | `#cdf0df` | `#0e2a22` | `#e6f5c8` | `#1e3a2c` | done and running background |
| `--trouble` | `#b3124f` | `#ff8fab` | `#d9452f` | `#ff8a76` | trouble mark: dots, bars, borders |
| `--trouble-text` | `#970c42` | `#ff9db5` | `#c03a25` | `#ff8a76` | trouble text |
| `--trouble-bg` | `#fdd9e6` | `#3a1224` | `#fdebe7` | `#3a1a15` | trouble background |
| `--warn` | `#7a3c00` | `#ffc36e` | `#8a5a00` | `#f0c36a` | waiting text |
| `--warn-bg` | `#ffe6c2` | `#33230b` | `#fff3d6` | `#33270f` | waiting background |
| `--elev-1` | `0 1px 2px rgba(38,16,84,.10),0 2px 6px rgba(38,16,84,.06)` | `0 1px 2px rgba(0,0,0,.5)` | `0 1px 2px rgba(13,31,27,.06)` | `0 1px 2px rgba(0,0,0,.5)` | resting panel |
| `--elev-2` | `0 10px 26px rgba(52,24,120,.16)` | `0 10px 28px rgba(0,0,0,.5)` | `0 4px 12px rgba(13,31,27,.1)` | `0 6px 18px rgba(0,0,0,.45)` | hover, raised menu |
| `--elev-3` | `0 22px 50px rgba(52,24,120,.22)` | `0 22px 52px rgba(0,0,0,.6)` | `0 12px 32px rgba(13,31,27,.16)` | `0 16px 40px rgba(0,0,0,.55)` | overlay |
| `--dot` | `#5a5177` | `#9a92b8` | `#5f716c` | `#8fa39d` | default stage dot |
| `--stage-idea` | `#5d5580` | `#8b84a8` | `#617087` | `#79899f` | IDEA stage colour |
| `--stage-refining` | `#7d4e00` | `#f59e0b` | `#a75c05` | `#d97706` | REFINING stage colour |
| `--stage-ready` | `#085f55` | `#14b8a6` | `#0b7d72` | `#0d998c` | READY stage colour |
| `--stage-implementing` | `#3f42d6` | `#6c6ff2` | `#2563eb` | `#5183ef` | IMPLEMENTING stage colour |
| `--stage-review` | `#7d1fdb` | `#a855f7` | `#7c3aed` | `#9d6bf1` | REVIEW stage colour |
| `--stage-verify` | `#035e6e` | `#06b6d4` | `#077995` | `#0893b4` | VERIFY stage colour |
| `--stage-acceptance` | `#ad0d5c` | `#ec4899` | `#c2410c` | `#f0500f` | ACCEPTANCE stage colour |
| `--stage-done` | `#08603f` | `#10b981` | `#117f3a` | `#16a34a` | DONE stage colour |
| `--stage-closed` | `#525b6a` | `#9ca3af` | `#666f7f` | `#9ca3af` | CLOSED stage colour |
| `--ok-step` | `#e6f7ee` | `#0f2620` | `#f3faea` | `#14271f` | passed step background |
| `--ok-step-line` | `#9fdcc0` | `#1f5a45` | `#cfe8ad` | `#2c5a3a` | passed step border |
| `--bad-step` | `#ffe9f1` | `#2b1220` | `#fdf1ee` | `#2a1512` | failed step background |
| `--band` | — | — | `#00463c` | `#0e3029` | sidebar ground |
| `--band-soft` | — | — | `#0d5c4f` | `#174438` | sidebar hover and current item |
| `--band-line` | — | — | `#1f6a5d` | `#215548` | sidebar rules and borders |
| `--band-text` | — | — | `#ffffff` | `#e9f1ee` | sidebar text |
| `--band-muted` | — | — | `#b4d3ca` | `#9fc0b6` | sidebar secondary text |
| `--ease` | `cubic-bezier(.2,.8,.2,1)` | `cubic-bezier(.2,.8,.2,1)` | `cubic-bezier(.2,.8,.2,1)` | `cubic-bezier(.2,.8,.2,1)` | the ease of hover and reveal motion |
| `--drift` | `64s` | `64s` | `64s` | `64s` | one drift of the colour fields |
| `--blur-glass` | `18px` | `18px` | `18px` | `18px` | the blur behind the sidebar and top bar |
| `--glass` | `rgba(243,239,252,.84)` | `rgba(19,17,31,.74)` | `#ffffff` | `#11211d` | translucent surface of panels, sections and cards |
| `--glass-2` | `rgba(255,255,255,.94)` | `rgba(30,27,52,.72)` | `#f2f6f4` | `#172b26` | inner rows and sub-items on glass |
| `--glass-line` | `rgba(74,36,156,.20)` | `rgba(255,255,255,.09)` | `#dfe6e3` | `#24403a` | hairline border of glass |
| `--glass-hi` | `inset 0 1px 0 rgba(255,255,255,.9)` | `inset 0 1px 0 rgba(255,255,255,.06)` | `0 0 0 transparent` | `0 0 0 transparent` | inset top highlight of glass |
| `--sheen` | `rgba(167,139,250,.14)` | `rgba(255,255,255,.07)` | `transparent` | `transparent` | the light that sweeps a card on hover |
| `--chroma-1` | `#ff4d97` | `#ff2e88` | `#00463c` | `#2bb39a` | chroma: magenta |
| `--chroma-2` | `#8b66ff` | `#7c5cff` | `#2f8f6f` | `#2f8f6f` | chroma: violet |
| `--chroma-3` | `#22b8f0` | `#22d3ee` | `#7cc9a8` | `#7cc9a8` | chroma: cyan |
| `--chroma-4` | `#ffb38a` | `#ffb347` | `#c9ec9a` | `#c9ec9a` | chroma: amber |
| `--chroma` | `linear-gradient(100deg,#ff5fa2,#a78bfa 48%,#5ec8ff)` | `linear-gradient(100deg,#ff2e88,#7c5cff 48%,#22d3ee)` | `linear-gradient(100deg,#00463c,#2f8f6f)` | `linear-gradient(100deg,#2bb39a,#7cc9a8)` | bright chroma gradient for lines, bars and progress |
| `--chroma-strong` | `linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490)` | `linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490)` | `linear-gradient(100deg,#00463c,#00463c)` | `linear-gradient(100deg,#0e5f52,#0e5f52)` | dark chroma fill under white text |
| `--chroma-soft` | `linear-gradient(100deg,rgba(255,77,151,.20),rgba(139,102,255,.22) 50%,rgba(34,184,240,.20))` | `linear-gradient(100deg,rgba(255,46,136,.18),rgba(124,92,255,.18) 50%,rgba(34,211,238,.18))` | `linear-gradient(100deg,#e3efeb,#e3efeb)` | `linear-gradient(100deg,#12352e,#12352e)` | selected and active background |
| `--brand-text` | `linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490)` | `linear-gradient(100deg,#ff7ac0,#c6aaff 50%,#67e8f9)` | `linear-gradient(100deg,#e6f5c8,#e6f5c8)` | `linear-gradient(100deg,#c9ec9a,#c9ec9a)` | the gradient of the brand word |
| `--glow` | `0 8px 28px rgba(124,58,237,.18)` | `0 10px 34px rgba(124,92,255,.28)` | `0 4px 12px rgba(13,31,27,.1)` | `0 6px 18px rgba(0,0,0,.45)` | hover and active glow |
| `--ca-1` | `rgba(255,46,136,.30)` | `rgba(255,46,136,.45)` | `transparent` | `transparent` | the title's magenta fringe |
| `--ca-2` | `rgba(14,140,220,.30)` | `rgba(34,211,238,.45)` | `transparent` | `transparent` | the title's cyan fringe |
| `--ground` | `linear-gradient(160deg,#dcd2f3,#d8d7f2 45%,#c9dff4)` | `linear-gradient(160deg,#0c0a18,#07060e 55%,#050a12)` | `#f3f6f5` | `#0b1714` | the backdrop's ground |
| `--aura-opacity` | `.20` | `.4` | `0` | `0` | strength of the drifting colour fields |
| `--streak-opacity` | `.35` | `.55` | `0` | `0` | strength of the light streaks |
| `--grain-opacity` | `.04` | `.09` | `0` | `0` | strength of the film grain |
| `--photo-opacity` | `.85` | `.82` | `0` | `0` | strength of the photo behind the title |
| `--hue-turn` | `.15` | `1` | `0` | `0` | share of each scene's hue, and of the scroll's hue travel, the backdrop turns |
| `--photo-veil` | `linear-gradient(100deg,color-mix(in srgb,var(--bg) 88%,transparent) 20%,color-mix(in srgb,var(--bg) 55%,transparent) 62%,transparent 88%)` | `linear-gradient(100deg,color-mix(in srgb,var(--bg) 72%,transparent),transparent 58%)` | `none` | `none` | the veil of the ground colour over the photo where the title sits |
| `--photo-veil-phone` | `color-mix(in srgb,var(--bg) 64%,transparent)` | `color-mix(in srgb,var(--bg) 50%,transparent)` | `none` | `none` | uniform veil over the title photo at widths up to 760 px |
