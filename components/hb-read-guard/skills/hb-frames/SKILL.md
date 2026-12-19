---
name: hb-frames
description: Turn a video or animated GIF into a few still JPEG frames that Read can show. Use when you need to see a video or animated GIF, such as when the read guard refuses a Read of one.
---

# Look at a video

Read shows text, images and PDFs, but not videos. The read guard answers a Read of an `.mp4`, `.webm` or `.mov` file with this command. Run it from the project root with ffmpeg on PATH:

```sh
node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs <video> [--every <seconds>] [--max <n>]
```

It prints the paths of up to 12 JPEG frames (`--max` sets another count), spread evenly over the video unless `--every` sets the seconds between frames. Each frame is at most 1000 px on each side. Read the frames you need. The frames are written to `hb-frames/<content hash>/` in the system temporary folder, and a new run on the same file replaces them. An animated GIF works as input too; a Read of a GIF shows only its first frame.

Without ffmpeg the command stops with a message and exit code 1; installing ffmpeg is up to the person who owns the machine. Audio is ignored.
