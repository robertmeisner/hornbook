# Security Policy

## What counts as a security vulnerability

A security vulnerability is a way to break a guarantee this harness makes to the people who run it, for example:

- prompt injection that carries an agent past the workflow boundaries this project states;
- exposure of credentials, tokens or other secrets;
- a supply-chain compromise of a release, such as a tampered artifact or an unreviewed dependency.

Ordinary bugs, feature requests and usage questions are not security reports; use the issue tracker for those.

## Reporting a vulnerability

Reports go through GitHub private vulnerability reporting on this repository: the **Report a vulnerability** button under the repository's **Security** tab. The channel opens once that feature is enabled and the repository is public; until then it is not yet open, so please do not disclose a vulnerability publicly.

## Supported versions

The latest release is supported. Older releases are fixed only at maintainer discretion.

## Dependencies

- We check what Hornbook depends on, optional components included, for known vulnerabilities every week.
- When we find one, we work out the fix privately with the maintainers of that project.
- When a project is abandoned, we remove the dependency and replace the parts we still need with code we maintain and test ourselves.

## Response expectations

- We acknowledge a report within a few days.
- For an accepted report we aim to ship a fix or a mitigation in the next release.
