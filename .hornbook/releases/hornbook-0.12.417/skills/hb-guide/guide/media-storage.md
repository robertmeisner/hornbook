# Hornbook guide: Storing media

Work such as video production, audio or image generation produces large files and many attempts at each one. This page says how to store and restore such media with what hb offers today, and how to keep each attempt citable as evidence.

## When to use Git LFS or plain Git

Plain Git keeps every version of every file in every clone. That suits text, scripts, settings and small media, such as icons or short samples of a few megabytes, that change rarely.

Large binary media belongs in Git LFS: video, audio masters, high-resolution images and model files, and any media that is regenerated often. Git then holds a short pointer text for each file, the content sits in the LFS store, and a checkout fetches only the versions it needs. Choose the file types for LFS in `.gitattributes` before the first large file is committed: files committed earlier stay in the plain Git history, and moving them out means rewriting that history, which every clone must then follow.

hb works with either. In a project whose files carry the `filter=lfs` attribute, `hb doctor` prints how many there are and whether workflow runs get their content or only their pointers.

## Restoring only the media a check needs

Every workflow run works in a worktree of its own, and by default each one checks out the content of every LFS file. With gigabytes of media that is slow, and it can take longer than a worktree is allowed to take to create. Instead, the release can give runs the pointer files, and the check setup can restore only the files the checks read, from a short list the project keeps in Git. Agents in a run are then told that LFS files are pointers and to restore just the ones they need to look at.

How to turn this on, the list and setup script to use, and the `hb doctor` line that shows what the setup cost are in [Git LFS content in run worktrees](checks.md#git-lfs-content-in-run-worktrees). hb fetches nothing itself: the media must already be in the LFS store of the person's own checkout (`git lfs pull` there), and the runs restore it from that store offline.

## Keeping evidence citable

A generated attempt, such as a rendered clip, a voice take or an image, is evidence that a reviewer or the owner judges. A file path alone does not say which bytes were judged, because the file can be replaced by the next attempt.

So for each attempt, commit a small receipt beside the media, in the same commit: a text file that names the media path and the SHA-256 of its content, with a line on what produced it. For example, `renders/intro/attempt-03.receipt.txt`:

```text
media: renders/intro/attempt-03.mp4
sha256: 3f5a9c0e7b2d41a8c6e9f0b1d2a3c4e5f60718293a4b5c6d7e8f90a1b2c3d4e5
made by: storyboard v2, voice take 1
```

`sha256sum` (Linux), `shasum -a 256` (macOS) or `Get-FileHash` (Windows) prints the hash. For a file in Git LFS it is the same value as the `oid sha256:` line of the file's pointer, so a reviewer can match a receipt to its media without downloading the content. Give each attempt a new file name rather than overwriting the last one, so earlier attempts stay citable, and cite an attempt in task notes and findings by its receipt and the commit that holds it.
