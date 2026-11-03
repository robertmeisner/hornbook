---
id: DH-6
title: hb doctor reports the backlog
status: REFINING
assignee: []
created_date: 2026-11-03 11:07
updated_date: '2026-11-03T11:12:00Z'
labels:
  - compat-check
dependencies: []
ordinal: 6
po: 'human:robert'
owner: 'human:robert'
coordinator: 'claude:dh-coordinator'
implementer: 'pool:agents'
baseline: 'hb/task/DH-2'
integration: 'hb/task/DH-2'
environment: 'Windows 11, Node 24, this repository'
paths:
  - src/doctor.mjs
  - test/doctor-backlog.test.mjs
permissions: 'local remote push only'
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
hb doctor shows the backlog's state: the ledger tip, task counts by derived stage, active claims with their lease state, and verify problems, instead of n/a for the backlog component.
<!-- SECTION:DESCRIPTION:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Edited by Backlog.md 1.55.3.
<!-- SECTION:NOTES:END -->
