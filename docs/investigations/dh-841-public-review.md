# DH-841: independent review of the DH-797 public candidate

**Scope of this record.** Its result applies only to the verified candidate named in section 1 (source commit `3c47563e6f4e04bcb3e52c5fa86511acb2de9582`, manifest digest `919b3662650a0d4a8f1cafe83da7182548fc514af8d96b6733d900e481442b55`). It is evidence for a later decision. It does not authorize publication, a public push, a visibility change or an upstream submission, and a clean result in any category would not have done so either.

## Result

The candidate is **not clean**. Nothing was fixed or edited: the review only reads the candidate, so every finding below is open.

| Severity | Findings | Meaning |
|---|---|---|
| Blocker | none | A live secret or credential. |
| High | F-01, F-02, F-03, F-04 | Should stop publication until resolved or explicitly accepted by the owner. |
| Medium | F-05 to F-11 | Needs an owner decision or an edit before publication. |
| Low | F-12 to F-15 | Tidy-up, stale wording or history. |
| Info | F-16 | Observation only. |

No secret was found (F-16). Unresolved items are listed in section 7 and marked **U** in the findings table. The excluded cost report was neither read nor compared (section 4).

## 1. Candidate identity and verification (criterion 1)

| Item | Value |
|---|---|
| Source commit | `3c47563e6f4e04bcb3e52c5fa86511acb2de9582` (the commit DH-797 recorded; it is an ancestor of the commit this record was written on) |
| Manifest SHA-256 | `919b3662650a0d4a8f1cafe83da7182548fc514af8d96b6733d900e481442b55` (equals the digest recorded by DH-797) |
| Entries | 6154: 5957 mode `100644`, 197 mode `100755`, no symbolic links, 986 distinct contents by SHA-256 |
| Declared exclusion | exactly `docs/costs.md` ("protected development cost report", `present: true`) |
| Size | 79.5 MB of content (about 105 MB on disk) in `tree/` |
| Obtained by | the DH-797 helper (`scripts/export-public-candidate.mjs`, git blob `76117f62370ad4fe9d740a56988fda9cf1c63c2f`, identical at the source commit and on the commit this record was written on), from the source commit, into a new folder under the system temporary folder; the candidate was never written to during review (reviewer scripts and results lived in a separate folder) |

Commands and results (paths shortened to `<tmp>`):

```sh
node scripts/export-public-candidate.mjs export 3c47563e6f4e04bcb3e52c5fa86511acb2de9582 <tmp>/candidate
#  manifestSha256 919b3662650a0d4a8f1cafe83da7182548fc514af8d96b6733d900e481442b55, entries 6154, exit 0
node scripts/export-public-candidate.mjs verify <tmp>/candidate 919b3662650a0d4a8f1cafe83da7182548fc514af8d96b6733d900e481442b55
#  BEFORE review: verified true, entries 6154, exit 0
sha256sum <tmp>/candidate/manifest.json          # equals the digest above
# determinism: a second export of the same commit
node scripts/export-public-candidate.mjs export 3c47563e6f4e04bcb3e52c5fa86511acb2de9582 <tmp>/candidate2
cmp <tmp>/candidate/manifest.json <tmp>/candidate2/manifest.json   # byte-identical
diff -rq <tmp>/candidate/tree <tmp>/candidate2/tree                # no differences (second copy then removed)
node scripts/export-public-candidate.mjs verify <tmp>/candidate 919b3662650a0d4a8f1cafe83da7182548fc514af8d96b6733d900e481442b55
#  AFTER review: verified true, entries 6154, exit 0 (manifest file hash unchanged; no candidate file was newer than the first reviewer script)
```

**How far this candidate is from the current tip.** `git diff --name-only 3c47563e6f4e04bcb3e52c5fa86511acb2de9582 HEAD -- . ':(exclude)docs/costs.md'` lists 1300 changed paths (names only; the excluded path was kept out by the pathspec). Any later publication needs a new export, a new manifest digest and a new review; this record does not carry over.

## 2. Reviewer and independence (criterion 3)

- Preparer of the candidate: the DH-797 implementer, a Codex session (recorded on DH-797 as `codex:task797_prepare_sol`).
- Reviewer: a Claude session (Sonnet 5.5) running the implement step of the `harness-task` run `04a2bdef-4757-42fa-aec7-808211cb3729` for DH-841. It is a different agent, host and model from the preparer, and it did not take part in DH-797.
- The reviewer only read the candidate. It edited no candidate file, ran no code from the candidate, made no network request and used no paid service.

## 3. Method in brief

1. Export and verify the candidate; classify every manifest entry (section 4).
2. Read every entry's bytes through a content-hash index: each of the 986 distinct contents was scanned once and the result applies to every entry that shares it (releases repeat the same files 28 times, so 5405 entries have only 499 distinct contents).
3. Run the category scans in section 5, triage every hit by reading its line, and keep locators only (path and line), never matched values.
4. Read in full the high-exposure public documents: `README.md`, `LICENSE`, `THIRD-PARTY-NOTICES.md`, `TRADEMARKS.md`, `package.json`, `harness.json`, `harness.lock.json`, `.github/workflows/ci.yml`, `docs/capabilities.md`, `docs/goals.md`, `docs/evidence.md`, `docs/findings.md`, `docs/assets/prompts.md`; read the opening sections of `docs/guide.md` and spot-read the cited lines of the other documents.
5. Look at the four binary entries (the PNG files) as images and as chunk structures.
6. Reverify the candidate and check this record for private material (section 9).

## 4. Coverage: every manifest entry and the excluded report (criterion 2)

Every one of the 6154 entries is accounted for in exactly one class. "Flagged" means the entry is named by at least one finding in section 6. Distinct contents are shared between classes, so the column does not sum to 986.

| Class | Entries | Distinct contents | Size (MB) | Flagged |
|---|---:|---:|---:|---:|
| `.harness/releases/*` (28 previous release payloads, generated) | 5405 | 499 | 66.27 | 755 |
| `test/` | 298 | 298 | 3.91 | 126 |
| `.claude/` (host skills, generated) | 119 | 119 | 0.89 | 8 |
| `components/` | 62 | 59 | 1.03 | 8 |
| `test/fixtures/` | 62 | 60 | 0.42 | 20 |
| `src/` | 50 | 50 | 1.05 | 14 |
| `docs/` (text) | 32 | 32 | 1.09 | 23 |
| `.archon/` (workflow copies, generated) | 31 | 31 | 0.75 | 6 |
| `.agents/` (host skills, generated) | 30 | 30 | 0.57 | 6 |
| `.harness/` outside releases (active pointer, ledger, bin, licences, generated) | 26 | 26 | 0.66 | 3 |
| repository root files | 12 | 12 | 0.03 | 3 |
| `docs/assets/` (3 PNG, 2 SVG, prompts, generation ledger) | 7 | 7 | 2.69 | 4 |
| `fixtures/` | 7 | 7 | 0.03 | 0 |
| `profiles/` and `model-sets/` | 7 | 7 | 0.01 | 0 |
| `scripts/` | 3 | 3 | 0.01 | 1 |
| `bin/` | 1 | 1 | 0.08 | 0 |
| `.github/` | 1 | 1 | 0.00 | 1 |
| `tasks/` (one tracked task record) | 1 | 1 | 0.00 | 1 |
| **Total** | **6154** | **986** | **79.5** | **979** |

- **Text entries** (6150): every one was read by the content scans of section 5.
- **Binary entries** (4: `docs/assets/hero.png`, `docs/assets/logo.png`, `docs/assets/social-preview.png`, `test/fixtures/jev/image.png`): viewed as images and parsed chunk by chunk. They show only the "hb" monogram, the word "Hornbook", the six stage labels and a colour gradient; no personal text. The three documentation images carry embedded provenance metadata (F-08, F-15).
- **Generated copies** (the `.harness/`, `.claude/`, `.agents/` and `.archon/` classes, 5611 entries) repeat content that also lives in `components/`, `docs/`, `src/` and the active release. A finding in a copy is named once with its source locator and counted in the findings table.
- **The excluded cost report.** `docs/costs.md` is not in the candidate, which is what the manifest's exclusion says; the reviewer did not open, read, stage, modify or reproduce it, so it was not reviewed and is outside this result. Whether the content that other candidate entries derive from it may be published is F-07 (unresolved).
- **Unreviewable entries:** none could not be read. Three review limits are recorded as unresolved in section 7 (U-1 to U-4).

## 5. Methods and results by category (criterion 3)

### 5.1 Identifying names

Method: surveyed every e-mail address, URL host, hosting-account owner and home-directory user name that occurs anywhere (distinct values reviewed one by one); searched for the owner's given name, family name, account login, numeric account id, no-reply address, personal domains and machine names (the terms are kept in the private handoff, not here); listed every `human:` actor id; searched for the former private project name; looked for named people next to "by", "author", "reviewer", "thanks to" and similar.

Result: 22 distinct e-mail addresses, of which 19 are synthetic (reserved example domains or test names), one is a git transport user and **two are not synthetic** (F-01, F-05). 23 distinct hosts and 24 distinct hosting owners are third-party upstream services or synthetic. The owner's name appears as a copyright holder, as an actor id and in prose (F-06); a personal e-mail address in one test (F-01), account identifiers in four documents (F-05), and private search terms in two review records (F-03). The remaining named people are upstream authors in third-party notices.

### 5.2 Private paths

Method: searched for `/home/`, `/Users/`, `C:\Users`, `C:/Users`, `/mnt/<drive>/`, `~/`, `AppData`, Archon workspace and database paths, private network ranges and operating-system user placeholders; triaged each hit as private or generic.

Result: seven entries contain real local paths with an operating-system user name and the owner's account login (F-02). Generic uses (`~/.archon/...`, `LOCALAPPDATA`, `AppData` in product code and `/home/u`, `/home/alice` in tests) are not findings. No private network address and no WSL mount path occurs. `3090` and `127.0.0.1` are ports and loopback addresses.

### 5.3 Secrets

Method: provider-token patterns (AWS, GitHub, OpenAI and Anthropic style, Slack, Google, private-key blocks, JWT), assigned `key/secret/token/password` values, credentials in URLs, authorization headers, environment-variable assignments, a high-entropy sweep (mixed-class tokens of at least 28 characters with entropy above 4.3, and base64-like runs of at least 40 characters), a length survey of hex tokens other than 40 and 64 characters, sensitive file names (`.env`, keys, `.npmrc`, credentials), key-like JSON fields, and the PNG and SVG metadata.

Result: 17 pattern hits in 10 test and fixture files; all were read and are placeholders (made-up words, sentinel names, `example.invalid` hosts, a charset string, a tiny image literal, redaction-test inputs). No credential, token, key block or secret-looking file exists (F-16). Secret values are not reproduced here.

### 5.4 Misleading claims

Method: read the documents listed in section 3; scanned all text for assurance, security, adoption, performance, affiliation and "private/unpublished" phrases; checked concrete claims against code and configuration: new-project limits of $10 per run, $5 per step and $25 per day (`src/edit.mjs:85`) and this repository's `$50` run limit and `4,000,000,000` day tokens (`harness.json`) match the README; Node 22 or newer matches `package.json`; the three supported platforms match the pinned tool assets in the lock; the third-party version, commit and licence lines match the lock (section 5.5).

Result: the documents are mostly calibrated (for example "tamper-evident, not tamper-proof" and "not a guarantee"). Findings: F-03 (a false "nothing recorded" statement), F-08 (image model statement), F-09, F-10, F-11, F-14.

### 5.5 Licence notices

Method: located every licence, notice and attribution file; compared `THIRD-PARTY-NOTICES.md` with `harness.lock.json` for all six third-party components; compared the licence texts with the declared licences; checked `package.json`, `.harness/LICENSES.md` and the per-release `licenses/` folders; searched for copyright, SPDX and "adapted from" text; checked each of the 28 release payloads for the notice files of the components copied into it.

Result: `LICENSE` is MIT, matches `package.json` (`"license": "MIT"`) and is guarded by a test. The notice file matches the lock for Archon, RTK, Ponytail, EGM, ds and Shunt (versions, commits, licences; Shunt is not enabled). The active release carries `licenses/` and `LICENSES.md`; the Ponytail and EGM notices are present in all 28 payloads. Gaps: F-04 (third-party skills without a notice in 11 payloads) and F-08 (rights and provenance of AI-generated images).

## 6. Findings (criterion 4)

Severity scale: **Blocker** (live secret), **High** (should stop publication until resolved or explicitly accepted), **Medium** (owner decision or edit), **Low** (tidy-up), **Info**. A locator is `path:line`. **Private handoff** means the exact lines are in `private-handoff-dh841.md` in this run's artifacts folder, delivered only to the existing coordinator (no new recipient); the file holds locators only and no secret values. Every disposition is **Open**: the review edits nothing. **U** marks an unresolved finding.

| ID | Sev | Category | Locator | Reason | Recommended disposition |
|---|---|---|---|---|---|
| F-01 | High | names | `test/retrospect.test.mjs` (2 lines; private handoff F-01) | A redaction test uses the owner's real-looking personal e-mail address and a real-looking local user name as its "sensitive" sample. | Replace with reserved example values in a follow-up task; owner confirms the address is not otherwise exposed. |
| F-02 | High | private paths | `docs/investigations/DH-176-final-gates.md`, `docs/investigations/dh-198-jev-fallback.md`, `docs/optimisation-review.md`, `test/fixtures/jev/dh-98/task.md`, `test/fixtures/probe/jev-acceptance.json`, `test/backlog-improvement.test.mjs`, `test/retrospect.test.mjs` (7 entries; private handoff F-02) | Absolute paths show the operating-system user name, the home-directory layout, the Archon workspace folder named after the owner's account, and a Windows user profile path. | Rewrite as `<home>/...` or `~/...` placeholders; the fixture files hold a recorded task text, so change them and their consumers together. |
| F-03 | High | names, claims | `docs/upstream/DH-156/review.md`, `docs/upstream/DH-9/review.md` (private handoff F-03) | Two review records list their privacy-search terms: a machine name, a user-name fragment and a personal-domain fragment. `DH-9/review.md` also states that no local path, user name or host name is recorded, which the same file contradicts. | Remove or generalise the term lists; correct the statement. Treat the terms as exposed if they were ever public. |
| F-04 | High | licence | `.harness/releases/hornbook-0.12.126` to `0.12.136` (11 payloads, 132 `skills/ds-*` entries) | These payloads copy 12 third-party MIT skills (ds) each, with no `licenses/ds/LICENSE` and no `LICENSES.md` in the same payload; the MIT condition requires the notice with copies. The 17 payloads from `0.12.137` on carry both. | Drop the historical payloads from the public tree (5405 of 6154 entries) or add the notices to them. |
| F-05 | Medium | names | `docs/upstream/DH-9/README.md:7`, `docs/upstream/DH-9/publication.md:7`, `docs/upstream/DH-9/review.md:90`, `docs/archon-node-facts-proposal.md:12,97` | The owner's hosting-account login, numeric account id and no-reply commit address are recorded. The login may be public on purpose; the id and address add nothing the documents need. | Owner decides; remove the id and the address at least. |
| F-06 | Medium | names | 98 source-owned entries: `AGENTS.md`, `LICENSE:3`, the tracked task record, 10 documents (`docs/backlog.md`, `docs/designs/DH-2-backlog.md`, `docs/evidence.md`, `docs/workflows.md`, `docs/cold-start.md`, `docs/decision-record.md`, `docs/incidents/2026-11-08-builds-stopped-finishing.md`, `docs/guide.md:579`, `docs/archon-node-facts-proposal.md`, `docs/upstream/DH-9/publication.md`), 72 test files and 13 fixture files; 22 generated copies | The owner's given name is used as the actor id of the owner role and in prose ("approved in chat", "at the owner's request"); `LICENSE:3` and `.harness/LICENSES.md:3` carry the owner's full name as copyright holder. | The copyright line is intended attribution: owner confirms. Replace the actor id in tests and fixtures with a neutral one (as `human:pat` already is); rewrite prose to the role. |
| F-07 **U** | Medium | private data, claims | 22 source-owned entries cite `docs/costs.md` (`README.md:61`, `AGENTS.md:7,49,53`, `docs/guide.md:689,953`, `docs/workflows.md:195,714`, `docs/optimisation-review.md:9,26`, `docs/readme-reference.md:186,404,465,476`, `src/archon.mjs`, `src/brief.mjs`, `src/build.mjs`, `src/costs.mjs`, `src/identity.mjs`) and every release's `release.json` carries an `estimate` block with source `docs/costs.md` (for example `0.12.155/release.json:470-472`) | The report is excluded, so the links dangle in the candidate; the estimate blocks, `docs/workflows.md:714` (run-cost ranges) and tables in `docs/optimisation-review.md` (per-workflow token and cost totals) and `src/limits.mjs:6,7` (spend figures) restate its subject. The reviewer could not compare them with the report. | Owner decides whether such aggregates may be public; fix or remove the links. **Unresolved** until that decision. |
| F-08 | Medium | licence, claims | `docs/assets/prompts.md:3`, `docs/assets/hero.png`, `docs/assets/logo.png`, `docs/assets/social-preview.png` | The three raster images were made with an AI image tool. `LICENSE`, `README.md` and `TRADEMARKS.md` say nothing about their rights or the provider's terms, and `prompts.md` says the model "is not reported" while the images' own embedded metadata names the generator. | State provenance and the licence you grant for the images, correct the sentence, or replace the images with ones you can license. |
| F-09 | Medium | claims | `README.md:11`, `docs/capabilities.md:11`, `.github/workflows/ci.yml:2` | Windows is described as "Tested and supported", while the CI file says known Windows failures are not fixed and Windows does not gate. | Align the wording (for example "tested, with known failures") or fix the failures. |
| F-10 | Medium | claims | `docs/guide.md:74,75,77` (and 30 generated copies) | "A step cannot be skipped by accident", "no agent reviews its own work", "two agents can never take the same task" and "only the people you name approve" are absolute; `docs/capabilities.md:45,75` says actor identity is self-declared and the checks are tamper-evident only. | Qualify the guide text to match the capability table. |
| F-11 | Medium | claims | `docs/guide.md:1515`; also mentioned in `README.md:32`, `docs/readme-reference.md`, `docs/findings.md`, `harness.json` and `components/backlog/lib/jev.mjs` | "Jev is a typed decision service already installed on this machine" describes the owner's private service as if readers have it; it is not in the notices, and no source, licence or availability is given. `harness.json` turns it on. | Say it is optional and not distributed, or document where it comes from; keep it off in public defaults. |
| F-12 | Low | names, history | 103 source-owned entries (for example `docs/findings.md:50,66` for `~/.dev-harness/...`, `src/limits.mjs:6`) and 547 generated entries; `.harness/active.json` (178 activation records since 2026-11-02, first under the old name) | The former private project name and its activation timeline show the development history. | Rename in documentation; drop or reset the activation history in a public tree. |
| F-13 | Low | private records | `tasks/dh-261 - Suggestion-...(48072615).md` | A backlog task record (run id, role actor ids) sits in the source tree although the ledger is separate; its name contains a non-ASCII ellipsis that older tools handle badly. | Remove from the public tree. |
| F-14 | Low | claims | `.github/workflows/ci.yml:1`, `docs/capabilities.md:3`, `docs/evidence.md:3`, `docs/findings.md:30-33`, `src/probe.mjs:20` | The CI comment says the repository is private; the evidence and probes name Archon 0.13.2 while the lock pins 0.14.0. | Update both statements before publication. |
| F-15 **U** | Low | metadata | `docs/assets/hero.png`, `docs/assets/logo.png`, `docs/assets/social-preview.png` (chunk `caBX`) | Each image embeds a C2PA content-credentials manifest: creation time (2026-11-10), generator name and an issuing-certificate chain naming the provider. The readable strings hold no personal data, but the signature and certificate bytes were not decoded, and the logo's certificate holds an opaque identifier the reviewer cannot attribute. | Strip the metadata or accept it; unresolved because the opaque identifier was not decoded. |
| F-16 | Info | secrets | none | No secret found (section 5.3). | None. |

## 7. Unresolved items and limits

- **U-1 (F-07).** The excluded report was not read, so the aggregates derived from it were not compared with it.
- **U-2 (F-15).** The signature and certificate bytes in the image metadata were not decoded.
- **U-3 (licences).** The check was offline: whether the upstream EGM project ships a `NOTICE` file, whether any copied third-party file was changed from upstream, and whether the lock's content hashes still match upstream could not be verified. The Backlog.md-compatible task format and its fixtures were not compared with upstream either; no copied upstream text was seen.
- **U-4 (claims).** `docs/guide.md` (about 399 KB), `docs/readme-reference.md` (175 KB), `docs/workflows.md` (166 KB), `docs/optimisation-review.md` (116 KB), `docs/designs/DH-2-backlog.md`, `docs/testing.md` and the other long documents were scanned for claim phrases and spot-read, not read line by line. A misleading claim outside the findings above is not ruled out. Generated copies were reviewed through their source content.

The review also did not cover Git history, the separate ledger, or anything outside the 6154 entries.

## 8. Applicability

This result applies only to the candidate verified in section 1. A different commit, a re-export after the fixes, or the current tip (1300 paths away) needs its own export, digest and review. This record does not clear the project for publication; that decision, and every public action, remains with the owner.

## 9. Disclosure check of this record (definition of done 2)

Before commit this record was searched with the same private-term, path, e-mail, account-id, machine-name and secret patterns as the candidate; the result was no match (the terms themselves live only in the private handoff). Findings give file and line locators; where a line would point at a personal value the record points to the private handoff and does not reproduce the value. Candidate verification ran again after the record was checked, and the result is the AFTER line in section 1.
