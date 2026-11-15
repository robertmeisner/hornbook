# Security policy

## Reporting a vulnerability

Please report a vulnerability privately with GitHub private vulnerability reporting: open the repository's **Security** tab, choose **Report a vulnerability**, and fill in the form. Only the maintainers can read your report. Please do not open a public issue or pull request for a vulnerability.

Include the Hornbook version (`hb --version`), the command you ran, what you expected and what happened. Describe the problem without pasting secrets, tokens or personal data: if a log holds one, remove it first.

## What to expect

A maintainer acknowledges the report, works out the impact with you, and publishes a fix and an advisory when the fix is released. Fixes are made for the latest release only.

## Scope

Reports about Hornbook's own code and the files it generates are in scope. A problem in a component Hornbook installs (such as Archon) belongs to that component's project; tell us as well if Hornbook's use of it makes the problem worse.
