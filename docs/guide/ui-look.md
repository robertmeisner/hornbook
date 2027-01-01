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
| Live | a figure in motion |
| Tasks and task pages, Decisions | light trails |
| Workflows and run pages | a tunnel of light |
| Documents, the Manual, Help | a dancer |
| Metrics, Improvements | a prism of colour |
| Setup, All projects | a horizon |

## How busy the computer is

On local views, **Computer load** shows activity across the computer running the dashboard, for example `CPU 58% · GPU 65% · Disk 10% · 364 GB free`. Click or tap the numbers, or focus them and press Enter or Space. From 1200 px wide, the explanation opens below the numbers without making the top bar taller. In narrower windows it opens in the left menu above Help. On a phone, open **Menu** first and close it to return to the page.

- **CPU** shows how much of the processor is in use across all cores. Windows can report more than 100% when the processor exceeds its rated speed. Hornbook shows at most 100%.
- **GPU** shows the busiest graphics engine on Windows and Windows Subsystem for Linux (WSL). On Linux it shows the highest GPU use reported across devices by `nvidia-smi`, where installed.
- **Disk** shows the share of time the disks were busy.
- **Free** shows available space on the first project’s drive in every view. In WSL the Linux disk grows inside the Windows system drive, so the smaller of the two free-space readings applies.

The explanation shows the sample time and age and stays open across updates. The age keeps ticking even on a static page. After three minutes the line says **Old**. Missing values are named in the explanation and omitted from the line. Without any readings the line stays hidden. When only the free space can be read, the line says **load unavailable** beside it, and the explanation names the cause (under WSL, usually Windows not answering) and the remedy: close the terminal, run `wsl --shutdown` in Windows PowerShell, open WSL again and restart `hb ui`.

In WSL, `hb ui` reads these numbers from Windows through the connection to Windows it inherited from the terminal that started it. When that connection stops answering, for example after that terminal closes, `hb ui` falls back to WSL's own connection to Windows and keeps using it. If Windows still gives no processor, graphics or disk number, the line shows Linux's own readings of the WSL machine instead, and the explanation says they were **read inside WSL**.

`hb ui` samples about once a minute while a page of a local project is open. The load belongs to this computer, so a project in [remote mode](ui-fun-mode.md#what-it-shows) shows none. Pages show the last reading without waiting for a new one. Live, Workflows and Tasks pick up new readings as they refresh. Documents, Decisions and Help keep the reading from when the page opened.

## How it moves

- The colour fields drift by the clock, so a reload keeps their place unless the page rested. On Live they and the streaks stand still and answer only your scrolling, so that what moves there is work.
- A figure in the top bar that changes, such as the seconds since the last update, moves no word beside it: its digits are equally wide and it has room for its usual longest value. Only a window narrower than 360 px has no such room for the counters.
- While you work in the page, the colour fields and the streaks move in small steps once a second, too small to notice, instead of every frame, so the graphics card is not kept busy redrawing the backdrop under the glass.
- The pulsing dots, the loading and waiting bars and the light that runs along a running step move in small steps four to eight times a second, not every frame. Each change redraws the frosted panels under them, and drawn 60 times a second these small signs kept the graphics card busy for as long as the window was in front.
- The page rests after a minute without use, or at once when its window is not in front: the drift, the streaks, the pulses, the waiting bars and the scroll motion stand still where they are, so the graphics card goes quiet. The next mouse move, key, touch or wheel turn, or the window coming back in front, wakes the page and everything goes on from where it stopped. The counting clocks and the live updates keep going while it rests.
- Links to sections leave room for the top bar so the heading stays visible as the section comes into focus, including on phones.
- In a browser with scroll timelines, scrolling moves the page. A chroma line under the top bar fills, and the title photo sinks and blurs away. The title splits into colour fringes as it leaves, the colours travel the spectrum, and cards, every view's panels and the sections of a task's detail pane rise into place as they enter, finished 200 px in or once fully in. They are sharp and in full colour from their first line, so you can read them while they move.
- A browser without scroll timelines shows the same look without the scroll motion.
- A system set to reduced motion (`prefers-reduced-motion: reduce`) stops every animation: the drift, the streaks and the scroll motion stand still, as the [signs of work happening now](ui-signs.md) do.

## The photos

- hb carries six scenes, each in a dark and a light grade, in `src/ui-assets/`. hb ui serves them itself at `/hb-ui/photo/<name>`, so the page still fetches nothing from the internet, and any other name answers as a missing page.
- They are free photos from Unsplash under the Unsplash License, cropped to a wide band and colour-graded for hb ui. `src/ui-assets/credits.json` names each file's photographer and photo page and holds the ffmpeg recipe, so a photo can be graded again the same way.
- Help's Photos fold credits every photographer, and THIRD-PARTY-NOTICES.md lists the photos with their licence, which is not hb's MIT licence.

## Green

Green keeps its flat look: opaque panels, and no backdrop, photos or scroll motion. Its white panels sit on an off-white page, so the panels stand out from it.

## Readable colours in every theme

- **Stage colours**: each stage (Idea, Refinement, Ready, Build, Review, Waiting to land, To accept, Done, Closed) has its own colour in every theme, dark enough or bright enough to read as small text on the page and on panels.
- **Links**: task ids in the Tasks list and the run lists are underlined in every theme, as are other text links in the page content. Nav items, tabs, chips, whole rows and the task id heading a card are not underlined: their shape marks them.
- **Count badges**: the small number bubbles next to a heading have a fill that shows on the page and on panels.
