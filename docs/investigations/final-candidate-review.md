# DH-1958 independent review of the final public candidate

The export matched the pinned commit and manifest digest before and after the review. The review found identifying references outside the owner's allowed set and a conflict in how the documents describe the scope of the MIT licence. No live credential was identified in the material that could be assessed. Three images contain embedded provenance metadata that remains unresolved.

## 1. Candidate identity and verification

| Item | Evidence |
|---|---|
| Source commit | `a31e9263348bce7f339b9380139c76d579d1f597`, recorded from `origin/main` for the activation of Hornbook 0.12.471 |
| Manifest SHA-256 | `15d065bd6769842b78d14c13c4336b8b34b3f2c395a31e47c1a4928e1dc6f978` |
| Independent export | Local Git objects, 2,128 entries and one declared exclusion. Exit 0 and the recorded digest returned. |
| Verification before review | Exit 0, `verified: true`, same source commit, digest and 2,128 entries |
| Verification after review | Exit 0, `verified: true`, same source commit, digest and 2,128 entries |

Used the checkout's `node scripts/export-public-candidate.mjs export <commit> <dir>` and `node scripts/export-public-candidate.mjs verify <dir> <digest>`. The export went to a new child of a fresh system temporary directory.

## 2. Reviewer and independence

| Role | Run or evidence | Host | Model |
|---|---|---|---|
| Independent reviewer | DH-1958 run `281b273b-f555-4b86-be21-e6bf038c04b1`, implement step, profile `codex` | Codex | `gpt-6.2-sol` |
| Exporter and preparer | DH-1958 coordinator notes dated 2026-12-13 | Claude Code desktop | `claude-opus-5-5` |
| DH-1955 builder | `0877acfb-c104-4f15-a2c2-8f7de977f5a3` | Claude | `claude-opus-5-5` |
| DH-1956 builder | `3533f21f-9364-4549-a9cc-fc3054fa491e` | Claude | `claude-opus-5-5` |
| DH-1957 builder | `3ce3aa64-7fff-4b32-a7b8-2acbccddbcec` | Claude | `claude-opus-5-5` |

The reviewer compared its own run provenance with the coordinator's attribution and took part in neither preparation of the original export nor any of the three builds.

## 3. Method

The review enumerated the verified manifest, read each entry's path and bytes, and scanned UTF-8 text and readable binary metadata. It examined the images as a contact sheet. It read the main public-facing claims and notices and followed selected claims into the exported source, guide and configuration. It treated generated copies as candidate entries, including when their text repeats a finding elsewhere. The checks were local and used the checkout's tooling without executing code from the export.

## 4. Coverage

The rows are mutually exclusive. Counts reflect manifest entries, with repeated content counted at each location where it would ship. The 2,128 entries hold 1,569 distinct content hashes, 40,102,455 bytes, 2,093 ordinary files and 35 executable files.

| Manifest group | Text | Binary | Links | Total | Entries with unresolved metadata |
|---|---:|---:|---:|---:|---:|
| Root files | 16 | 0 | 0 | 16 | 0 |
| Application source (`src/`) | 199 | 12 | 0 | 211 | 0 |
| Shipped component sources (`components/`) | 104 | 0 | 0 | 104 | 0 |
| Documentation (`docs/`) | 126 | 3 | 0 | 129 | 3 |
| Tests and their fixtures (`test/`) | 919 | 1 | 0 | 920 | 0 |
| Installed skills, workflows and state (`.agents/`, `.archon/`, `.claude/`, `.hornbook/`) | 694 | 0 | 0 | 694 | 0 |
| Other directories (`.github/`, `benchmarks/`, `bin/`, `fixtures/`, `model-sets/`, `profiles/`, `scripts/`, `tasks/`) | 54 | 0 | 0 | 54 | 0 |
| **Total** | **2,112** | **16** | **0** | **2,128** | **3** |

All 16 images decoded and were inspected visually. The contact sheet showed branding artwork, the UI background photographs and a gradient fixture. The three branding PNGs carry provenance chunks (U-01). The 12 WebP photos each contained only a VP8 image chunk. The fixture PNG contained image and framing chunks. All manifest entries were readable.

The manifest declares exactly one exclusion, `docs/costs.md`, present at the source commit and absent from the export. The excluded report was unread and is outside the entry counts. Resolving Markdown link targets against the export found six broken links to it. The two documents with those links still carry figures attributed to the excluded report (F-08).

## 5. Methods and results by subject

### 5.1 Identifying names

Surveyed distinct email-address, URL-host, hosting-account, home-user and actor-ID strings across files and paths. Checked creator, author, copyright and photographer cues and compared photo credits across their notice and asset records. The sweep located 37 distinct address-shaped strings in text and readable metadata, 57 URL hosts, 33 hosting-account strings and 150 actor-shaped strings. Context distinguished fixtures, role examples, transport syntax, third-party services and actual attribution. The owner's name, actor ID and repository account name were treated as allowed. The retained account-linked identifiers, historical operator identifiers, named photographers and third-party attributions are F-01 through F-04. Several email-shaped byte sequences in the binary provenance payload could not be attributed (U-01).

### 5.2 Private paths

Searched for Unix and Windows home paths, WSL and network path forms, home-user syntax, machine-user fields and private network addresses. The 16 distinct home-segment candidates were placeholders, examples or matches on path-pattern code. Alternate path and user-field matches were examples, test identities or program syntax. No literal private home path or machine login was confirmed. Network-address candidates occurred in test data.

The review ran `node scripts/scan-private-material.mjs <dir>/tree` without a list or exclusions. It returned exit 0 with 2,112 files scanned, 16 binary files skipped and zero matches.

| Scanner category | Matches |
|---|---:|
| Home paths | 0 |
| Email | 0 |
| Listed terms | 0, list disabled |

The coordinator separately recorded the preparer's scan with the private list as exit 0 with zero matches, including zero licence-line matches. The reviewer did not access the list. The scanner omits binary content and permits some address forms, so the broader observations in section 5.1 remain relevant.

### 5.3 Secrets

Searched for provider token formats, private-key blocks, JWTs, secret-like assignments and JSON fields, authorization headers, credentials in URLs and sensitive filenames. Swept long mixed-class strings and base64-like runs for entropy, surveyed nonstandard hex lengths and inspected image and SVG metadata. The provider-format sweep found seven distinct test values. The one authorization-header value and eight credential-shaped URL values were in test contexts. Key-block, JWT and sensitive-filename checks returned zero. A structural check of 91 JSON files found no populated credential fields under the checked key names. Assignment, entropy and hex candidates included fixtures, source symbols, content hashes, asset references and run identifiers. No live credential was identified. U-01 records the limits of interpreting the PNG provenance bytes.

### 5.4 Misleading claims

Searched text across the manifest for claim cues, including security assurances, publication status, performance, affiliation and absolute promises. Read the README and checked its workflow, platform and UI statements against the corresponding code, configuration and guide sections. The Node 22 minimum agrees with `package.json`. The three platform entries match lockfile assets for Archon, RTK and Pi. The new-project limits of $10 per run, $5 per step and $25 per day agree with `src/edit.mjs:161`.

CHANGELOG's first version entry, 0.12.471, matches `package.json`. Its batch language agrees with the normal lane path in `docs/guide/parallel.md:65` and `src/lane.mjs:514`: a lane checks the combined head and lands eligible tasks together. The wording omits the single-task path and retries (F-05). README's person-approval wording is broader than the configured role authority (F-06). The dated adoption count remains unresolved (U-03). The source guide, three installed guide copies and a CI comment contain publication-status wording that would be stale in a published copy (F-09 and F-10).

### 5.5 Licence notices

Indexed licence, notice and attribution files and compared `LICENSE`, `TRADEMARKS.md`, `THIRD-PARTY-NOTICES.md`, `package.json`, `hornbook.lock.json` and the installed copies. The root MIT text matches the package licence and the own-licence text bundled with the one exported release. All five third-party notice rows match the lock on version, commit and licence. The bundled EGM and Ponytail licence texts agree with their installed skill copies. The 12 photos all have source and photographer credit records and appear in the photo notices under the separate Unsplash licence. The blanket wording in `TRADEMARKS.md` does not accommodate those and other third-party terms (F-07). Upstream notice completeness and branding asset provenance remain open (U-02 and U-04).

## 6. Findings

Sensitive locations are in the private handoff under the indicated IDs. The handoff contains only one-based manifest entry numbers and line or byte positions.

| ID | Severity | Locator | Reason | Disposition |
|---|---|---|---|---|
| F-01 | Medium | Private handoff F-01 | Historical notes retain an account-linked no-reply address and numeric account identifier beyond the allowed account name. | Open. Review the extra identifiers in a separate task. |
| F-02 | Medium | Private handoff F-02 | Project records and an earlier audit retain named operator or agent identifiers beyond generic role examples. | Open. Review which operational identifiers the public copy needs. |
| F-03 | Info | Private handoff F-03 | Nine photographers are named in the photo credits. The credit and notice records agree. | Open for owner awareness. Preserve required attribution in any change. |
| F-04 | Info | Private handoff F-04 | Third-party copyright and upstream contributor references identify people outside the allowed owner identifiers. | Open for owner awareness. Preserve required notices and assess historical references separately. |
| F-05 | Low | `CHANGELOG.md:17`, `docs/guide/parallel.md:65`, `src/lane.mjs:514` | The summary describes the common lane path as universal. The direct integration path handles one task, and lane checks can rerun failed files. | Open. Qualify the summary in a separate documentation task. |
| F-06 | Low | `README.md:20`, `components/backlog/lib/state.mjs:427`, `docs/guide/tasks.md:19` | The short description promises that a person approves each task. Role resolution also recognizes delegated actors. | Open. Clarify who can act under the recorded authority. |
| F-07 | Medium | `TRADEMARKS.md:3`, `THIRD-PARTY-NOTICES.md:15`, `THIRD-PARTY-NOTICES.md:28` | The trademark page attributes installed or generated files to the MIT grant in blanket terms. The notices identify copied third-party components and photos that have separate licence terms. | Open. Reconcile the scope of the documents in a separate task. |
| F-08 | Medium | `docs/optimisation-review.md:13`, `docs/optimisation-review.md:53`, `docs/workflows.md:456`, `docs/workflows.md:560`, `docs/workflows.md:1051`, `docs/workflows.md:1226` | All six links point to the excluded report. The optimisation review gives run time and token counts at line 13, where it marks USD unreported, and timings, Git process counts and test counts at line 53. The workflows guide gives dollar amounts alongside timings and token counts at lines 456, 560 and 1051. Line 1226 gives self-test timing and records zero model tokens. The underlying cost report was unread. | Open. Repair the links and have the owner decide which aggregates can appear in the public copy in a separate task. |
| F-09 | Medium | `docs/agent-guide.md:51`, `.agents/skills/hb-guide/SKILL.md:51`, `.claude/skills/hb-guide/SKILL.md:51`, `.hornbook/releases/hornbook-0.12.471/skills/hb-guide/SKILL.md:51` | The guide directs agents to stop at a report because the repository is unpublished. That premise would be stale on publication, and the instruction could stop upstream work that the owner has authorized. | Open. Update the source guidance and regenerate the copies in a separate task. Preserve the owner authorization requirement. |
| F-10 | Low | `.github/workflows/ci.yml:1` | The CI comment describes the repository as private. It would be stale if this candidate were published. | Open. Update the comment in a separate task if the publication status changes. |

## 7. Unresolved items and limits

| ID | Severity | Locator | Reason | Disposition |
|---|---|---|---|---|
| U-01 | Medium | Private handoff U-01 | The three branding PNGs contain C2PA provenance chunks. Readable strings and image pixels were examined. Embedded certificate, signature and opaque fields were not fully decoded or attributed, including several address-shaped byte sequences. | Open. Decode the provenance or decide how to handle the metadata before relying on a clean result. |
| U-02 | Medium | `THIRD-PARTY-NOTICES.md:13` | The local bundle has matching licence texts. Upstream contents, additional notices and pinned-tree equivalence cannot be confirmed from this export alone. | Open. Verify upstream notice requirements separately. |
| U-03 | Low | `README.md:22` | The dated accepted-task count cites a ledger query. The separate ledger was outside the review scope. | Open. Confirm the figure against its dated source before relying on it. |
| U-04 | Low | `docs/assets/prompts.md:3` | The generation record identifies the tool and states that the underlying model was unreported. This copy does not establish additional rights or provenance for the branding images. | Open. Confirm any needed rights and attribution with the owner. |

The claim review combined breadth from text scans with targeted source comparisons. It did not independently verify historical measurements, run the product, compare the separate ledger, review Git history or make an external legal determination.

## 8. Applicability

The findings apply only to the source commit and manifest digest in section 1. This report grants no publication authority. Publication, public pushes, visibility changes and upstream submissions remain the owner's decision.

## 9. Disclosure check

The report was reviewed for private values and scanned with `node scripts/scan-private-material.mjs docs/investigations/final-candidate-review.md`. The scanner went from exit 2 when the report was absent to exit 0 with one text file scanned and zero matches. Sensitive findings use IDs whose private handoff contains numeric locators only.
