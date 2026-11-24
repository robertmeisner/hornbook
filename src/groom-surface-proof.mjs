import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { builderRoot } from './identity.mjs';
import { hostPath, verifyHost } from './host.mjs';
import { readLedger, surfaceDrift } from './project.mjs';
import { git } from './util.mjs';
import { showState } from './names.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The rendered bootstrap has verified this entire pinned host before importing any of its code.
export function captureGroomSurfaceProof(outDir, run) {
  let caller;
  try { caller = JSON.parse(process.env.ARCHON_NODE_EXECUTION); } catch { throw new Error('groom surface proof: missing or invalid node identity'); }
  if (caller?.runId !== run || caller.path !== 'final-gate' || process.env.WORKFLOW_ID !== run) throw new Error('groom surface proof: wrong node or run');
  const provenanceBytes = fs.readFileSync(path.join(outDir, 'provenance.json'));
  const provenance = JSON.parse(provenanceBytes);
  if (provenance.run !== run || provenance.workflow !== 'hornbook-groom' ||
      !/^[0-9a-f]{40}$/.test(provenance.baseline ?? '')) throw new Error('groom surface proof: provenance mismatch');
  const project = process.cwd();
  const head = git(project, 'rev-parse', 'HEAD'), tree = git(project, 'rev-parse', 'HEAD^{tree}');
  const status = git(project, 'status', '--porcelain');
  if (!head.ok || !tree.ok || !status.ok || status.stdout.trim() || head.stdout.trim() !== provenance.baseline) {
    throw new Error('groom surface proof: checkout is not clean at the recorded baseline');
  }
  const show = (spec) => git(project, 'show', spec);
  const activeResult = showState(show, provenance.baseline, 'active.json');
  const ledgerResult = showState(show, provenance.baseline, 'ledger.json');
  if (!activeResult.ok || !ledgerResult.ok) throw new Error('groom surface proof: baseline activation evidence missing');
  const active = JSON.parse(activeResult.stdout), baselineLedger = JSON.parse(ledgerResult.stdout);
  const host = hostPath(active.builder);
  if (active.release !== provenance.release || fs.realpathSync(builderRoot) !== fs.realpathSync(host) ||
      fs.realpathSync(process.env.HB_CLI) !== fs.realpathSync(path.join(host, 'bin/hb.mjs'))) {
    throw new Error('groom surface proof: pinned host or release mismatch');
  }
  verifyHost(host, active.builder);
  const ledger = readLedger(project);
  if (JSON.stringify(ledger) !== JSON.stringify(baselineLedger)) throw new Error('groom surface proof: baseline ledger mismatch');
  const drift = surfaceDrift(project, ledger);
  if (drift.length) throw new Error('groom surface proof: harness surfaces drifted: ' + drift.map((p) => p.rel).join(', '));
  const proof = { schema: 1, run, workflow: 'hornbook-groom', release: active.release, baseline: provenance.baseline,
    head: head.stdout.trim(), tree: tree.stdout.trim(), ledgerSha256: sha256(JSON.stringify(ledger)),
    provenanceSha256: sha256(provenanceBytes) };
  const file = path.join(outDir, 'groom-surface-proof.json');
  const bytes = Buffer.from(JSON.stringify(proof, null, 2) + '\n');
  try { fs.writeFileSync(file, bytes, { flag: 'wx' }); }
  catch (e) {
    if (e.code !== 'EEXIST' || !fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(bytes)) throw e;
  }
  console.log('groom surface proof ' + sha256(bytes));
}
