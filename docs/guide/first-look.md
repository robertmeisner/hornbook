# Hornbook guide: a first look at a finished result

When a task makes a page, a picture, a video, a text or a program people read or use, one agent that knows nothing about your project can see the finished result and say how it understands it. The review reads that answer beside the task and reports where the two differ.

Whoever built or reviews a result knows what it is meant to say, and so no longer sees where it fails to say it. The first look costs one short call of a model and at most a few minutes, which mostly run beside the review.

## Ask for one

Put one line of its own into the Scope of the task:

```
First look: open: site/tickets.html | who: a visitor on a phone | goal: buy two tickets
First look: run: node bin/report.mjs --week 12 | who: a shop owner who reads the weekly report
First look: run: npm run film | open: out/film.mp4 | who: a parent who has never heard of the club
```

| Part | What it says |
|---|---|
| `open:` | the finished file, relative to the project's folder |
| `run:` | a command to run in the project's folder; the agent sees what it prints. With `open:` as well, the command makes that file |
| `who:` | one sentence about the person who sees it; always needed |
| `goal:` | what that person wants to do; only for something people operate |

An editor may wrap the line. It goes on up to the next blank line, list item or heading when what follows is indented, begins with one of the parts above or holds a `|` before one. For anything else the review says that the line cannot be read, so that no part is lost in silence.

A groom proposes the line when a task's main result is something people look at or operate, and you approve it with the task. Without the line nobody looks and no model starts. It is not meant for a guide page that only comes along with a change, for text of a task or for code.

## What the agent sees

The [`first-look` step](../workflows.md#hornbook-task-implement-and-review-a-task) starts together with the review. A script takes the reviewed commit, in a folder of its own outside your project, and prepares the result:

- **A page** is drawn by the Chrome or Chromium on your machine, at the width of a phone and of a desktop; the next section says how.
- **A video** (also a `.gif` that moves) becomes up to eight single pictures from its start to its end, with its subtitles when it has them. This needs `ffmpeg`.
- **A picture**, also an `.svg`, is shown in its own shape. A very large, long or wide one is made smaller, and the answer then says that fine detail was not judged. One that is transparent in places is shown twice, on a white and on a dark ground, and the answer says so: words that are lost on one ground can be read on the other. Without a Chrome or Chromium hb cannot check this, and the answer says so. A moving `.webp` or `.png` is shown as one still picture, and the answer says that its movement was not judged.
- **A text or what a command printed** is shown as it is; the middle of a very long one is left out.

### How a page is shown

hb looks at a page as a visitor does. It only scrolls: the size, the place and the order of everything on the page stay as they are. At each width the agent gets up to six pictures:

1. **The first window**, as a visitor meets it, with banners and bars.
2. **The rest of the page** in pieces that overlap a little, down to its lower end. Where the page itself does not scroll, as in many applications, hb goes down the large box that holds its content instead.
3. **A box that scrolls by itself**, such as a list, a table, a chat or a frame, once a picture has shown it as it stands. Such a picture is cut to the box, and boxes beside each other go on in the same picture. A box that opens at its end, as a chat does, is shown like that first and then from its beginning. These pictures are only taken when the way down the page does not need them.

Dialogs, banners and bars are taken away after the first window when they cover something that scrolls; a low header, a contents list beside the text or a map stays. A page that a consent window had locked can be scrolled once that window is gone. Of a very long page or box the agent sees the beginning and the lower end.

hb goes down the page once before, so that what loads or fades in late is there, and waits up to three seconds for each picture until nothing moves. A page wider than the phone is shown in its whole width. 3D is drawn too. A page that sends its visitors on to another one is followed, and the answer names where it led.

What a visitor could reach but no picture shows is named in the answer under "Left out": the middle of a very long page, the rest of a box that scrolls, what lies below a window that the page does not let anybody scroll, what a frame that hb cannot look into may hold beyond its edge, or a text by its first words. Several boxes of one kind share a line with their number. hb compares the two for this, and the agent is told the same, so that it takes none of it for a fault. A picture is called "the whole page" only when nothing on the page goes on.

Some things hb does not do:

- It does not move a box sideways, and it does not turn the mouse wheel where a page moves only by it. Both are named under "Left out".
- It does not click. What only a click would show is not named, and neither is the next picture of a slider with arrows.
- Only missing words are named, not a missing picture or photo. What a page puts in place of its first words later than about two seconds is not noticed.
- On a page with many lists the pictures go to the first ones, and a very long list is shown in part.

The answer also counts the files the page asked for that were not found or did not load, such as a style sheet, and says when something never stood still.

### What the command and the agent can reach

The copy holds only committed files, so a command that needs installed packages does not find them there. What the command writes into its folder or the temporary folder is deleted with the copy. It gets no variable of the run and no login of an agent from the environment. It runs under your account like any other command, though, so what it writes elsewhere stays: npm, for example, keeps logs and downloads in `.npm` in your home folder.

The agent gets this, your sentence about who it is and the goal, and nothing else: no title, no criteria, no code, no name of a folder of your project (in what a command printed, such a name becomes `…`). It says what this is and for whom, what it would do next, where it hesitated, what stays in its mind, and how it would reach the goal. The answer names what was left out or not judged.

The agent's program is the one the review uses, with the review's account. Where you switched off its updates or its reports to the maker through the environment, they stay off.

Claude Code starts without any tool. Codex has no switch for that: hb turns off each tool that the installed version lists, and what remains can neither run a command nor open a file of your project. A personal `AGENTS.md` in your Codex folder is still read by Codex, so keep notes on a project out of it.

## What becomes of the answer

The review first judges the change by itself, then reads the answer. A misunderstanding is a blocker only when the review's usual rule makes it one, for example because a criterion is not met; everything else is advice. After a repair a new agent looks again only when the repair answered a blocker that came from the look.

You find the answer in the run's artifacts as `first-look/<round>.md`. It is advice to the review and nothing is recorded on the task.

## When there is no answer

A look never fails a run and never holds the review longer than its limit: three minutes in all, five when `open:` names a video. The review then names the reason in its advice, for example:

- no Chrome, Chromium or `ffmpeg` on this machine;
- a format it cannot show, such as a PDF;
- a command that failed and so made no file; the reason names its exit code and says that nobody could type anything into it;
- a line in the Scope that cannot be read;
- an account of the review whose folder lies inside the project, for example through `CLAUDE_CONFIG_DIR`: hb names the variable and starts no agent, because the agent would learn the folder's name or quietly take another account;
- no free place in the [agent pool](agent-pool.md), where the look counts under the role `other`;
- a review that runs through Pi, which has no program of its own that hb could start.

At the end, also at the limit, hb ends the agent, the browser and the command with what they started. On Windows a program the command started through another one that has already ended can stay; let such a command end what it starts. On Linux and macOS a program can stay when it removed its environment and, on Linux, also left the folder it was started in.

## What it costs

The look uses the provider, the model and the account of the review, at low effort. The answer names the tokens and, where the program reports it, the price. The [spend limit](models.md#spend-limits) of the engine does not count this one call, and `hb metrics` does not either.

## What it cannot replace

- **A test with real people.** The agent is no visitor, reader or customer. It shows where a text or a page can be misunderstood, not how many people do so.
- **Trying it out.** Nobody clicks or types. The agent says which control it would use and what it expects, and the answer says that this was not tried. A [tryout](tryout.md) uses a reviewed change.
- **Listening and watching.** The sound and the timing of a video are not judged, and the answer says so.

## Keeping the step

The step stays in the workflow only while it earns its time. After the first twenty looks the coordinator compares the misunderstandings that were repaired with the minutes the looks took, and takes the step out when fewer than two looks led to a repair.
