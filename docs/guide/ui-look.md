# Hornbook guide: the look of hb ui

hb ui's Light and Dark themes have the Chromatic Motion look: soft drifting colour, glass panels and a graded photo behind each view's title. This page says how it looks and moves, where its photos come from, and what stays still.

## The look

- **Light** is the dark look in daylight: a lilac to blue page, tinted glass panels with white cards on them and violet links, and **Dark** a deep ink night with lavender links. The theme switch in the sidebar footer picks them, as [Seeing what is going on](runs.md#seeing-what-is-going-on) says.
- **The backdrop**: behind the page, soft colour fields in magenta, violet and cyan drift slowly, with thin light streaks and a film grain.
- **Glass panels**: sections, cards and tables sit on translucent glass with a hairline edge. The sidebar and the top bar also blur what lies behind them; the sidebar's footer has a solid ground, so no menu entry shows through it. On phones the open menu and the labels beside the run filters share that solid tint.
- **Scroll bars** are thin and take the theme's colours, in the sidebar as on the page.
- **A low window**: in a window up to 760 px high (and wider than 760 px), the menu draws its entries closer together, so the whole menu fits a window as low as 674 px, in every theme.
- **Colour with a meaning keeps it**: done, waiting and trouble keep their colours, and every text colour reaches WCAG AA contrast.
- **A scene per family of views**: each family has a colour-graded photo behind its title, the same scene in Light and in Dark (in Light most scenes show the dark photo turned to daylight), under a veil of the page colour that keeps the title readable, and a hue its colour fields start from (in Light the colour fields keep close to lilac and blue).

| Views | Scene |
| --- | --- |
| Overview, Pipeline | a figure in motion |
| Tasks and task pages, Decisions | light trails |
| Workflows and run pages | a tunnel of light |
| Documents, the Manual, Help | a dancer |
| Metrics, Improvements | a prism of colour |
| Setup, All projects | a horizon |

## How busy the computer is

The top bar has one quiet line, for example `CPU 58% · GPU 65% · Disk 10% · 364 GB free`. CPU is the share of the processor in use across all cores, GPU is the busiest engine of the graphics card, Disk is the share of time the disks were busy, and the last number is the space left on the project's disk. On Windows, and when hb runs in its Linux subsystem (WSL), these are Windows' own numbers, the ones Task Manager shows; in WSL the free space is the smaller of the project's disk and the Windows system drive, because the Linux disk grows inside that drive. On Linux they come from the system's own counters and, for the graphics card, `nvidia-smi` where it is installed. hb ui reads them about once a minute, and only while a page is open: a page never waits for a reading, so it shows the last one, or nothing before the first. A number the computer cannot give is left out, never shown as zero. Click or tap the line, or focus it and press Enter or Space. The explanation covers the whole computer, names missing numbers and shows when the reading was taken and how old it is, independently of page updates. The line says **Old** after three minutes. On Windows a processor running above its rated speed can report more than 100%, which hb displays as 100%. The explanation stays open across updates. A page that updates itself, such as Overview or Tasks, shows each new reading as it comes, and the first one on a page opened before it; Documents, Decisions and Help show the reading of the moment they were opened. The line sits in the top bar from 1200 px wide; in a narrower window it sits in the left menu above Help, in at most two lines, so the top bar keeps the project's name and the counters on one row. Below 760 px that menu opens behind its button.

## How it moves

- The colour fields drift by the clock, so a reload keeps their place unless the page rested.
- While you work in the page, the colour fields and the streaks move in small steps once a second, too small to notice, instead of every frame, so the graphics card is not kept busy redrawing the backdrop under the glass.
- The pulsing dots, the loading and waiting bars and the light that runs along a running step move in small steps four to eight times a second, not every frame. Each change redraws the frosted panels under them, and drawn 60 times a second these small signs kept the graphics card busy for as long as the window was in front.
- The page rests after a minute without use, or at once when its window is not in front: the drift, the streaks, the pulses, the waiting bars and the scroll motion stand still where they are, so the graphics card goes quiet. The next mouse move, key, touch or wheel turn, or the window coming back in front, wakes the page and everything goes on from where it stopped. The counting clocks and the live updates keep going while it rests.
- In a browser with scroll timelines, scrolling moves the page. A chroma line under the top bar fills, and the title photo sinks and blurs away. The title splits into colour fringes as it leaves, the colours travel the spectrum, and cards, every view's panels and the sections of a task's detail pane come into focus as they enter, finished 200 px in or once fully in.
- A browser without scroll timelines shows the same look without the scroll motion.
- A system set to reduced motion (`prefers-reduced-motion: reduce`) stops every animation: the drift, the streaks and the scroll motion stand still, as the [signs of work happening now](ui-signs.md) do.

## The photos

- hb carries six scenes, each in a dark and a light grade, in `src/ui-assets/`. hb ui serves them itself at `/hb-ui/photo/<name>`, so the page still fetches nothing from the internet, and any other name answers as a missing page.
- They are free photos from Unsplash under the Unsplash License, cropped to a wide band and colour-graded for hb ui. `src/ui-assets/credits.json` names each file's photographer and photo page and holds the ffmpeg recipe, so a photo can be graded again the same way.
- Help's Photos fold credits every photographer, and THIRD-PARTY-NOTICES.md lists the photos with their licence, which is not hb's MIT licence.

## Green

Green keeps its flat look: opaque panels, and no backdrop, photos or scroll motion. Its white panels sit on an off-white page, so the panels stand out from it.

## Readable colours in every theme

- **Stage colours**: each stage (Idea, Refining, Ready, Implementing, Review, Verify, Acceptance, Done, Closed) has its own colour in every theme, dark enough or bright enough to read as small text on the page and on panels.
- **Links**: task ids in the Tasks list and the Overview table are underlined in every theme, as are other text links in the page content. Nav items, tabs, chips, whole rows and the task id heading a card are not underlined: their shape marks them.
- **Count badges**: the small number bubbles next to a heading have a fill that shows on the page and on panels.
