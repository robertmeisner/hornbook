# Hornbook guide: hb ui sidebar cues

A project [opened by its address](ui-remote.md) has the same menu. It leaves out the links to the console and the Backlog board, which need the project's folder.

In a local project's menu, a pulsing dot beside a number shows how much work is in progress. Amber numbers show how many tasks need your attention. Hover over a cue to see what it counts. Screen readers announce the same description.

- **Tasks** counts tasks waiting for your approval as Ready or your acceptance. For example, `2 tasks wait for your approval or acceptance`.
- **Decisions** counts tasks waiting for your decision. For example, `1 task waits for your decision`.
- **Workflows** pulses while runs go or a landing is open. Its number counts the runs in progress on this computer, such as `1 run in progress` or `5 runs in progress`. While a landing is open the description also says how many distinct tasks are landing, such as `2 runs in progress · 3 tasks are landing`; with no run the dot shows no number and says only `2 tasks are landing`, or `A landing is open` when the landing has no task IDs yet. The cue disappears when nothing runs and no landing is open; only paused runs, a run list older than two minutes, or one that cannot be read, count as nothing running.

Tasks and Decisions count each task once per view. Both pages also list work waiting only for agents, which the amber counts exclude. With reduced motion enabled, the [live dots](ui-signs.md) stay still.

The cues come from what the page already reads: the project's waiting items, its running count and the open landing's state, the one the landing page reads; they start no process and add no ledger read. They update with the page's live update, as the top bar counters do, without a reload and without moving the keyboard focus. They show in the phone menu too, and in Light, Dark and Green.

**Live** stands first and shows [all work as it happens](ui-fun-mode.md). Choose another project there, or All projects, and you stay on Live.

Among the sidebar's bottom links is **Star on GitHub**, a star icon that opens Hornbook's GitHub repository in a new tab, where you can star the project; its address is the `repository` field of Hornbook's `package.json`.

On All projects (`/live`), Live shows every project. The menu shows no cues there: its other entries open one project, while the top bar counts across all of them, with the tasks that [other computers build](ui-fun-mode.md#what-another-computer-builds). Of a project in [remote mode](ui-fun-mode.md#what-it-shows) only those are known; when it has none, the count names it as left out. A line in the menu says which project that is, as `The views below open acme`, and hovering an entry, Help, the Manual or a console link names it too. With [reports of your other systems](ui-run-sources.md) connected, Workflows there opens Runs on all systems instead and is the marked entry on that page. Live, Documents, Metrics, Setup, Improvements and the sidebar footer carry no cue.

## Fold the menu

On a window wider than a phone, the button beside the logo folds the menu into a narrow strip of the logo and each link's icon, and the page uses the width it frees. Point at an icon to see its view's name; screen readers still read the name. The Workflows number stays as a small mark on its icon. The project picker, theme switch, computer load and address row are hidden until you press the same button to open the menu again. The menu folds and opens with a short animation: it narrows or widens while the page follows, the link names fade, and the button glides to its new place. A page that opens already folded does not animate, and with reduced motion enabled the change is instant. Your browser remembers the choice across pages and reloads. The folded menu has no room for the line that names the project under All projects, so there an icon's hover names it.

## On a phone

The Menu button opens the menu over the page. Right under the header row every page names its project, or All projects; tap the name to open the menu at the project list. A name too long for the row is shortened with `…`, and the list shows it whole.

## With the keyboard

The first press of Tab on any page shows **Skip to content**. Press Enter to pass the menu and go on in the page itself.

## Project name and logo

When you select a local project, its name and logo can appear above the Project dropdown, including in the phone menu. All projects keeps the Hornbook name and logo. The dropdown labels, project addresses, browser tab titles and Hornbook page icon stay the same.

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
