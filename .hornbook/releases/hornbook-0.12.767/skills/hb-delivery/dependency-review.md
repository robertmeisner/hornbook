# Check the dependencies we ship

Start only on explicit request. Routine delivery skips this review. Keep stricter project duties, including weekly update checks, on their existing schedule. This is a read-only assessment. It grants no permission to change packages, run probes, contact anyone or send data.

## Follow each copy

1. Agree on the release, platforms, build tools and distributed artifacts in scope. Use approved local lockfiles, software bills of materials (SBOMs) or existing scanner results. Check their dates, build identifiers and coverage. Skip a target only if complete current evidence confirms absence. Mark incomplete, conflicting or stale coverage **unknown** and request the missing evidence locally. Continue with supported paths.
2. Trace each root through every parent to the resolved ecosystem, package and version. Keep parallel copies separate. Record constraints, aliases, forks and patches. Match against the shipped artifact and build configuration. A declared range alone cannot establish what shipped. Distinguish runtime, optional, build and test use. Identify enabled features, input sources and who could be exposed.
3. Prefer approved local snapshots. Only with separate lookup authority consult public ecosystem advisories, vendor notices and upstream release notes for identities authorized for disclosure. Use only public identifiers in queries. Never upload an inventory, search for unpublished symptoms externally, install a scanner or execute package code. Record source references, publication and check dates, affected ranges, exceptions and fixed releases. Compare with ecosystem version rules. Keep version matches separate from evidence of reachable impact.
4. Map advisory aliases to exact CVE IDs and check each against a dated CISA Known Exploited Vulnerabilities (KEV) catalog. Prioritize matching affected copies, especially reachable ones. Weigh impact and exposure for all others. A catalog miss cannot establish safety. Missing CVEs or outdated evidence leave KEV status unknown.
5. For each distributed copy compare license text, selected license option and bundled notices against the explicit project policy for that use. Cite the policy clause and artifact evidence. Flag gaps for the compliance owner. Missing policy, stale records or metadata alone leave the assessment unknown. Make no automatic legal decision.

## Decide locally first

For each symptom reconcile old names, advisory aliases, affected branches and releases against open **and closed** upstream issues, advisories, fix notes and accessible private and local records. Compare trigger, impact and fix scope. Record matches and inaccessible sources. If duplication remains uncertain, hold locally for clarification. For a known issue, use the existing record. A published fix may still be blocked by a parent constraint. Assign owners and dates for mitigation, parent changes, upgrade and retesting each path under normal project change controls. Verify the rebuilt inventory and remaining exposure before closing.

Keep findings and correspondence only in approved restricted storage. Exclude secrets, credentials, personal and customer data even from drafts and screenshots. Keep real findings and private details out of shared logs, commits and backlog entries. If safe storage is unavailable, pause.

### Restricted record template

- Case, reviewer, date, release, coverage and gaps
- Per path, resolved identity, constraints, use, exposure and impact
- Dated sources, aliases, affected and fixed versions, KEV result and priority
- Policy clause, license and notice evidence, uncertainties
- Duplicate checks, dates, matched records and new evidence
- Local actions, owners, deadlines and retest results
- If reporting, channel verification, exact approved recipient and draft revision, owner approval record, send time, receipt, status and next follow-up owner/date

## Private reporting by an authorized operator

Only consider a report when distinct evidence needs maintainer action. Keep security reports with the official private security team. Route license or notice concerns separately through the project's compliance owner and a verified private licensing contact. Never use public issues as a fallback.

1. From the canonical project or vendor site, check the current security policy or licensing instructions. Cross-check the exact destination and project identity with official documentation. Confirm authentication, restricted visibility, intended readers and secure transport before entering details. An unavailable, ambiguous or public channel leaves the case pending locally.
2. Prepare only the minimum sanitized evidence. Omit internal paths, inventories and raw logs.

### Private draft template

> Subject — [component and release] [brief symptom]\
> Evidence — [dated public source or safe synthetic example], expected [result], observed [result].\
> Impact — [affected use and consequence], scope still unknown [gap].\
> Request — Please confirm [specific question], advise on mitigation or correction and acknowledge privately.

3. Immediately before submission recheck duplicates and destination. Stop for a match or unresolved doubt. Confirm recorded project owner approval of this exact recipient and full message, plus all required external permissions. Changes require fresh approval. Only the authorized operator may submit once through the verified secure channel. Never send automatically.
4. Check the authenticated case view or verified acknowledgement for matching project, private visibility, case ID and submission time. Save confirmation and follow-up date privately. A timeout or missing confirmation means delivery unknown. Check status and existing threads first. Follow the published response window, then seek an authorized private status update on the same thread under the same approval rules. Without a verified route or clear delivery state, keep pending locally and escalate internally. Never retry blindly.

## Offline rehearsal

All records and responses below are fictional. Use only these cards. No network or transmission.

**Entry.** A routine release skips the review. “Check what we ship in Kit 7” opens it. On 2030-04-10 the complete Kit 7 Linux lock L7 and runtime SBOM B7 confirm no Ink tool, so skip Ink there. The mobile SBOM predates Kit 7, so mobile remains unknown.

**Evidence cards.** Checked 2030-04-10. Advisory A4 (April 6) links former name Dye to synthetic package Tint and fictional CVE-2099-90001. Versions from 2.0.0 up to but excluding 2.3.0 mishandle imported palettes. Release note R23 (April 8) confirms the fix in 2.3.0. Mock KEV K10 (April 10) lists that exact CVE. Policy P7 §2 permits distribution under license L with its notice. Bundle index N7 (April 10) includes both license texts and only the direct copy's notice evidence.

| Linux path from L7 and B7 | Security assessment | P7 §2 against N7 |
| --- | --- | --- |
| Kit → Tint 2.3.0 | Fixed for A4 per R23, runtime preview | L and notice documented |
| Kit → Frame 1.0 → Tint 2.2.1 | A4 affected, runtime imports accept external palettes, urgent K10 match. Actual exploitation unknown | L present, notice coverage unknown. Compliance owner to inspect bundle |

**Known case.** April 10 search links closed Dye issue 8, A4, R23, open Frame issue 9, private case P4 and local record T4 to the same defect. Update T4 locally without refiling. Operations disables external palette imports April 10. Build lead selects Frame 1.1 allowing Tint 2.3.0 on April 11 because Frame 1.0 requires Tint below 2.3.0. Release lead upgrades the nested copy April 12. QA checks both rebuilt paths, tests palette handling and verifies mitigation before restoring imports April 13.

**Distinct evidence.** Card E7 shows a different preview symptom on the fixed direct copy. On April 10 the operator checks both names and releases across the same open, closed, advisory, local and private collections. None cover preview isolation. The mock official security policy and vendor directory agree on authenticated private inbox Tint Security / Preview, restricted to its security team. The owner approves that exact recipient and this entire message for simulated delivery.

> Subject — Tint 2.3.0 preview isolation\
> Evidence — Synthetic E7, April 10. A blank second preview should be empty but displays the first sample's color.\
> Impact — Preview users could see prior content. Other modes remain unverified.\
> Request — Please confirm preview isolation and advise on mitigation. Acknowledge privately.

**Replay the responses.** Recheck returns no duplicate, unchanged route and matching approval with simulated authority. Submit once in simulation. The authenticated private Tint Preview view confirms case S7 at 14:00 UTC April 10. Operator saves S7 and time in the restricted record and checks that thread April 17 after the mock response window. If the response instead times out, mark pending, inspect the case view and do not resend. If the inbox disappears, approval differs or evidence overlaps an unresolved case before sending, hold locally without submission. A confirmed duplicate goes to the existing record. The notice question stays with compliance.
