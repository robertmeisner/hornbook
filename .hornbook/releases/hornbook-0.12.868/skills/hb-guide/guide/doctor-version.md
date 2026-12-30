# Hornbook guide: The version check of the hb on PATH

`hb doctor` and `hb --version` compare the `hb` your terminal finds first on
`PATH` with the one that is running. On Linux, macOS and Windows, an `hb` that
`npm install -g` linked to the running hb is recognised by its real path, without
starting it, so a busy computer cannot delay the answer.

Any other `hb`, such as a second copy or a wrapper script of your own, is
asked with `hb version`. It has five seconds to answer, including startup and
shutdown. If it stalls, hb stops the command it started for this check. Other
sessions keep running.

What doctor's warning about the `hb` on `PATH` means:

- `did not answer in time, so its version is not known`: the five seconds ran
  out. The computer may be busy or that `hb` may hang. Nothing says it is wrong,
  so doctor asks nobody to install anything. Run `hb --version` in the same
  terminal to see which installation answers.
- `version unknown revision unknown`: the command failed or returned unreadable
  output. Check the path in the warning and run `hb --version` in the same
  terminal.

When that `hb` does not answer in time, the line that says where the running hb
comes from (`hb --version`, `hb start` and `hb doctor --all`) reads `run by path; the
hb on the PATH did not answer in time`.
