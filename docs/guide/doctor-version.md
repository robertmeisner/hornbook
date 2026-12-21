# Hornbook guide: The Windows version check

On Windows, `hb doctor` runs `hb version` using the copy of `hb` it finds on
`PATH`. The check has five seconds by default, including startup and shutdown.
If it stalls, doctor stops the command shell and the worker it started for
this check. Other sessions keep running.

Doctor continues with a warning that includes `version unknown revision unknown`.
The same warning can mean the command failed or returned unreadable output.
Check the path in the warning and run `hb --version` in the same terminal
to see which installation answers.
