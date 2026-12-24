# Hornbook guide: hb ui sidebar cues

In a project's menu, a pulsing dot beside a number shows how much work is in progress. Amber numbers show how many tasks need your attention. Hover over a cue to see what it counts. Screen readers announce the same description.

- **Tasks** counts tasks waiting for your READY approval or acceptance. For example, `2 tasks wait for your approval or acceptance`.
- **Decisions** counts tasks waiting for your decision. For example, `1 task waits for your decision`.
- **Workflows** pulses while runs go or a landing is open. Its number counts runs in progress, such as `1 run in progress` or `5 runs in progress`. While a landing is open the description also says how many distinct tasks are landing, such as `2 runs in progress · 3 tasks are landing`; with no run the dot shows no number and says only `2 tasks are landing`, or `A landing is open` when the landing has no task IDs yet. The cue disappears when nothing runs and no landing is open; only paused runs, or a run list that cannot be read, count as nothing running.

Tasks and Decisions count each task once per view. Both pages also list work waiting only for agents, which the amber counts exclude. With reduced motion enabled, the [live dots](ui-signs.md) stay still.

The cues come from what the page already reads: the project's waiting items, its running count and the open landing's state, the one the landing page reads; they start no process and add no ledger read. They update with the page's live update, as the top bar counters do, without a reload and without moving the keyboard focus. They show in the phone menu too, and in Light, Dark and Green.

Among the sidebar's bottom links is **Star on GitHub**, a star icon that opens Hornbook's GitHub repository in a new tab, where you can star the project; its address is the `repository` field of Hornbook's `package.json`.

The last link, beside the choice of theme, is **Fun mode**: a page of its own that shows [what every agent is doing now](ui-fun-mode.md).

The All projects Overview (`/overview`) shows no cues: its menu entries open one project, while its top bar counts every project. With [reports of your other systems](ui-run-sources.md) connected, Workflows there opens Runs on all systems instead and is the marked entry on that page. Overview, Documents, Metrics, Setup, Improvements and the sidebar footer carry no cue.

## Fold the menu

On a window wider than a phone, the button beside the logo folds the menu into a narrow strip of the logo and each link's icon, and the page uses the width it frees. Point at an icon to see its view's name; screen readers still read the name. The Workflows number stays as a small mark on its icon. The project picker, theme switch, computer load and address row are hidden until you press the same button to open the menu again. The menu folds and opens with a short animation: it narrows or widens while the page follows, the link names fade, and the button glides to its new place. A page that opens already folded does not animate, and with reduced motion enabled the change is instant. Your browser remembers the choice across pages and reloads. On a phone the Menu button works as before.

## Project name and logo

When you select a project, its name and logo can appear above the Project dropdown, including in the phone menu. All projects keeps the Hornbook name and logo. The dropdown labels, project addresses, browser tab titles and Hornbook page icon stay the same.

Add this section to the project's `hornbook.json`. If you already have a `ui` section, add `brand` alongside `menu`. Restart `hb ui` to see the change.

```json
{
  "ui": {
    "brand": {
      "name": "Shop",
      "logo": "images/shop.png"
    }
  }
}
```

You can set either field alone. The name wraps as plain text, with surrounding spaces removed. A blank or missing name defaults to Hornbook. Use a local PNG up to 64 KiB and 512 pixels per side. Give its path from the project folder. Absolute paths, URLs, `..` segments and links outside the project are refused. The logo keeps its proportions within a 24 × 24 pixel square. If the file is missing, invalid or fails to display, the Hornbook logo appears.

To restore both defaults, remove `brand` and restart `hb ui`. To restore just one, remove that field and restart.
