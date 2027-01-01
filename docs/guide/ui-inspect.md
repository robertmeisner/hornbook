# Hornbook guide: inspecting an hb ui view

`hb ui inspect` draws a page of a running hb ui at desktop and phone width in every theme, saves a screenshot of each and lists what is cut off, scrolls sideways, overlaps, is covered or breaks a word.

A build checks every view by the same rules ([testing](../testing.md#the-drawn-page-check)). The command speeds up the look at a changed view before acceptance; how the view feels stays a person's judgement.

## The command

```
hb ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json]
```

- `<address>` is a path such as `/p/shop/tasks`, read against `http://127.0.0.1:<port>`, or a full address on this machine: its host must be `127.0.0.1`, `localhost` or `::1`. Any other host is refused before a browser starts.
- `--port <n>` is the port a path is read against, 3090 by default.
- `--out <dir>` is the folder the screenshots go to, made when missing. Without it each run makes a new `hb-ui-inspect-*` folder under the system temporary folder.
- `--tap <selector>` taps the first element the CSS selector matches before each shot: a touch at phone width and a mouse click at desktop width, so a bubble that opens on a tap is inspected open. A selector that matches nothing stops the run.
- `--json` prints the same report as JSON: the address, the folder, the number of findings and one row per shot.

The command serves no page itself: start `hb ui` first. It reads no project and writes nothing but the screenshots, so it runs in any folder.

Right after hb ui starts, a page can show only the notice that its project is still being read. The command never taps, pictures or judges that notice: it says once, on standard error, that it waits, opens the page again each second and goes on when the page is there. A page that reloads or moves on while it is being drawn, as the notice does on a busy computer, counts as not drawn yet and is waited for in the same way. If the page is still not there after 120 seconds, the command says it is not ready and what happened last, and exits 1 with no report.

## Shots and themes

Each run takes six shots: 1440 x 900 and 390 x 844 as a phone, each in Light, Dark and Green, saved as `1440-light.png`, `1440-dark.png`, `1440-green.png`, `390-light.png`, `390-dark.png` and `390-green.png`. A screenshot shows the window, not the whole page. Each theme is set the way hb ui's own theme switch reads it, as the stored choice before the page loads, with the light colour scheme for Light and Green and the dark one for Dark. Motion is not reduced, so the screenshots show the real look.

Each shot's row names its width, its theme, the `data-theme` the page set (so you can see the theme took), the number of animations running when it was drawn, its file and its findings. The animation count is a fact, not a finding.

## Rules

A finding names its shot, its rule, the element and a short detail. Only visible elements count: a box larger than 2 x 2 px that is not hidden, transparent or inside a closed fold. The picture shows the window, but the rules judge the whole page: a panel further down that rises into place only as you scroll to it is judged as it looks once you are there.

- `sideways-scroll`: the page is wider than the window.
- `cut-off`: text ends past the window's edge outside a box that scrolls sideways, or overflows its own box where that box hides the overflow without an ellipsis. hb ui shortens some text with an ellipsis on purpose, so that is not a finding, and a decoration the box clips, such as a glow, is not text. A table wider than the box it stands in counts too, with both widths, because its last columns are out of view: on a desktop window also when the box scrolls sideways, at phone width only when the box hides the rest, since a person can swipe a box that scrolls. A table inside a written document, such as a page of the Documents view, does not count: it is as wide as its author made it.
- `overlap`: the drawn text of two elements, neither inside the other, crosses by more than 2 px both ways. Text a box hides, such as the lines a line clamp cuts, is not drawn text, and neither is page text under a floating sheet, a box positioned absolutely or fixed with an opaque or frosted background, such as the Tasks pane on a wide window; the `covered` rule checks that nothing lies over the sheet itself.
- `broken-word`: a word of up to 20 letters, or a task id such as `DH-1737`, is drawn on two or more lines, as `IMPLEME` over `NTING`. The words of a hyphenated name, such as `implement-iteration-1`, are judged one by one, so a break inside `implement` is a finding and a break after a hyphen is not. A path or another long run with no spaces may break where it has to, so that is not a finding.
- `covered`: a floating element with text (an open popover or dialog, a tooltip, or anything positioned absolutely or fixed) has, at its centre or an inset corner, an element in front of it that is neither inside it nor one of its ancestors. An element that lets clicks through is tested as if it took them, so it is judged by the order it is drawn in.

Findings are advice for the person who looks at the view: a rule can name something that is fine on a real view.

## Exit codes

- 0: the run finished with no findings.
- 1: the run finished with one or more findings, or it could not run: the address was refused, no browser was found, the page did not load, or after the wait its project was still being read or the page still moved on before it was drawn. A refused run saves nothing.
- 2: a usage error, such as a missing address or a port that is not a number.

## The browser

The command needs a Chrome or Chromium already on the machine; it downloads and installs nothing. It looks one up in this order: the `HB_UI_BROWSER` setting, then `chrome-headless-shell`, `chromium`, `chromium-browser`, `google-chrome` and `google-chrome-stable` on `PATH`, then the newest Playwright headless shell (`chromium_headless_shell-*` under `.cache/ms-playwright` in your home folder). With none, or with an `HB_UI_BROWSER` that names no executable file, it exits 1 with the reason. It starts the browser with a fresh profile under the system temporary folder and ends it, by its own process id, when the run ends. On Linux a full Chrome cannot start under a temporary folder (`TMPDIR`) whose path is longer than 53 bytes, so there the command gives the browser a short one, `/tmp/hb-browser-…`, and removes it with the profile, also when the command ends early by itself with an error. A command you stop with Ctrl-C or a kill cannot do that: its folder stays until [`hb clean`](run-records.md#browser-folders-that-stopped-commands-left-behind) lists it a day later. Where the command cannot make a short folder, the browser starts with yours. A helper program of the browser that ends late does not change the result: the command gives it about five seconds and then finishes without it. The browser draws without the graphics card and without a 3D renderer, so its first picture does not wait for the computer's graphics drivers.
