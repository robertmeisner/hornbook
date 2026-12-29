# Hornbook guide: Project shape

Several agents work on a project at once only when their tasks change different files. The shipped `hb-project-shape` skill gives the rules for that; `hb shape` shows which of this project's own files break them, from evidence hb already keeps. It only reads: it changes no file and files no task.

## Finding the files that keep agents apart

```bash
hb shape
```

`hb shape` reads the last 30 days of the project's local records and prints three groups, in this order, each worst first:

- **Conflict hotspots:** each file named in a conflict of a lane record (the closed lanes that landed or were dropped with no task, and the open lane), with its conflict count and the date of its last conflict, so a file that stopped conflicting after a fix shows it. One task's conflict in one lane counts once.
- **Long shared files:** each file of more than 1,500 lines that three or more distinct tasks changed, with its line and task counts. Tasks are counted from the task IDs in the commit subjects of the checkout's first-parent history, so an `Integrate <ID>` merge counts with its own files and a `Merge ...` commit is skipped.
- **Slow checks:** the three slowest test files with their median times and the whole suite's median time, from the figures `hb metrics` computes: the full tier where it has figures, a file's gate-reporter time before its durations-sidecar subtotal (marked partial). When no test-file times are recorded, one line says so and names `testBudget.fileSeconds` in `hornbook.json` as the way to record them.

Each problem names the `hb-project-shape` rule it breaks and one action, such as splitting the file by unit of work. A group with nothing to report is one line. The coordinator runs it weekly and after each landing batch that left a task out with a conflict, and files its top actions as project tasks after looking for an open task with the same purpose ([files that keep conflicting](parallel.md#working-in-parallel)).
