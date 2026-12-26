#!/usr/bin/env node
// hornbook-maintain's report (DH-1677). It writes only into the run's artifacts folder and runs no command.
//
//   node maintain-report.mjs save <artifacts>     reads the report step's output on stdin, writes draft-proposals.json
//   node maintain-report.mjs render <artifacts>   reads evidence.json, proposals.json and draft-proposals.json, writes
//                                                 maintenance-report.md
//
// The report is rendered after maintain-guard.mjs, from kept proposals only, so its bytes never count a dropped one. Its
// first three lines are free disk, hours until full and the bytes the kept proposals would free; then one section per
// kind in tier order, a kind with more than FOLD rows folded into one line, the signs that Git's packing has stopped (from
// evidence.json alone, whatever the model proposed), the source-fix task proposals and the dropped proposals with their reasons.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KIND_TIER, TIERS, tierOf } from './maintain-guard.mjs';

export const FOLD = 5;
const KIND_ORDER = Object.keys(KIND_TIER);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// Decimal units, as evidence.json's disk thresholds use (1 GB = 1e9 bytes).
export function bytes(n) {
  if (!Number.isFinite(n)) return 'unknown';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (Math.abs(v) >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return i ? `${v.toFixed(1)} ${units[i]}` : `${v} B`;
}
const sum = (rows) => rows.reduce((a, r) => a + (Number.isFinite(r.bytes) ? r.bytes : 0), 0);

function hoursLine(disk) {
  if (!disk || disk.unavailable) return `Hours until full: unknown (${disk?.unavailable ?? 'no disk reading'})`;
  if (disk.bytesPerHour === null || disk.bytesPerHour === undefined) return 'Hours until full: unknown (no earlier maintenance run to compare with)';
  if (!(disk.bytesPerHour > 0)) return `Hours until full: not filling (free space did not shrink since ${disk.since})`;
  return `Hours until full: ${Math.round(disk.hoursUntilFull)} (losing ${bytes(disk.bytesPerHour)} an hour since ${disk.since})`;
}

function row(e) {
  const size = Number.isFinite(e.bytes) ? ` (${bytes(e.bytes)})` : '';
  return `- \`${e.target}\`${size}: ${e.reason}. Apply: \`${e.apply}\``;
}

// evidence: evidence.json; proposals: proposals.json { kept, dropped }; sourceFixes: the report step's list.
export function render(evidence, proposals, sourceFixes = []) {
  const kept = proposals?.kept ?? [];
  const dropped = proposals?.dropped ?? [];
  const disk = evidence?.disk;
  const batch = kept.filter((e) => e.batch);
  const lines = [
    `Free disk: ${disk && !disk.unavailable ? bytes(disk.freeBytes) : `unknown (${disk?.unavailable ?? 'no disk reading'})`}${disk?.crisis ? ' (crisis: under 20 GB or under 12 hours to full)' : ''}`,
    hoursLine(disk),
    `Kept proposals would free: ${bytes(sum(kept))} (${bytes(sum(batch))} of it in the ${TIERS.slice(0, -1).join(', ')} tiers, which need no judgment)`,
    '',
    '# Maintenance report',
    '',
    'This run changed nothing. Every kept proposal passed maintain-guard\'s proofs; the coordinator applies the ones it accepts. proposals.json holds each one with its proofs.',
  ];
  const kinds = [...new Set(kept.map((e) => e.kind))]
    .sort((a, b) => TIERS.indexOf(tierOf(a)) - TIERS.indexOf(tierOf(b))
      || (KIND_ORDER.indexOf(a) + 1 || Infinity) - (KIND_ORDER.indexOf(b) + 1 || Infinity) || a.localeCompare(b));
  for (const kind of kinds) {
    const rows = kept.filter((e) => e.kind === kind);
    lines.push('', `## ${kind} (${tierOf(kind)})`, '');
    if (rows.length > FOLD) lines.push(`- ${rows.length} proposals, ${bytes(sum(rows))} in total; proposals.json lists each target and its apply command`);
    else lines.push(...rows.map(row));
  }
  if (!kinds.length) lines.push('', 'No proposal was kept.');
  const signs = evidence?.gitPacking?.signs ?? [];
  if (signs.length) lines.push('', '## Git packing', '', 'These lines and their commands come from the readings of the evidence step and were not proved by maintain-guard.', '', ...signs.map((s) => `- ${s.text}`));
  lines.push('', '## Source fixes', '');
  lines.push(...(sourceFixes.length
    ? sourceFixes.map((f) => `- ${f.title}${f.writer ? ` (writes into \`${f.writer}\`)` : ''}: ${f.description}`)
    : ['- none']));
  lines.push('', '## Dropped', '');
  lines.push(...(dropped.length ? dropped.map((d) => `- ${d.kind ?? 'unknown'} \`${d.target}\`: ${d.reason}${d.detail ? ` (${d.detail})` : ''}`) : ['- none']));
  const unread = Object.entries(evidence ?? {}).filter(([, v]) => v?.unavailable).map(([k, v]) => `- ${k}: ${v.unavailable}`);
  if (unread.length) lines.push('', '## Evidence not read', '', ...unread);
  return `${lines.join('\n')}\n`;
}

// The report step's output, JSON text { proposals, sourceFixes }; maintain-guard.mjs reads its proposals.
export function save(artifacts, text) {
  const out = JSON.parse(text);
  if (!Array.isArray(out?.proposals)) throw new Error('the report step returned no proposals list');
  if (!Array.isArray(out?.sourceFixes)) throw new Error('the report step returned no sourceFixes list');
  fs.writeFileSync(path.join(artifacts, 'draft-proposals.json'), `${JSON.stringify({ proposals: out.proposals, sourceFixes: out.sourceFixes }, null, 2)}\n`);
  return out;
}

export function write(artifacts) {
  const evidence = readJson(path.join(artifacts, 'evidence.json'));
  const proposals = readJson(path.join(artifacts, 'proposals.json'));
  let fixes = [];
  try { fixes = readJson(path.join(artifacts, 'draft-proposals.json')).sourceFixes ?? []; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const text = render(evidence, proposals, fixes);
  fs.writeFileSync(path.join(artifacts, 'maintenance-report.md'), text);
  return text;
}

// Node gives import.meta.url with symlinks resolved, so the script path is compared resolved too.
const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (isMain()) {
  const [cmd, artifacts] = process.argv.slice(2);
  try {
    if (!artifacts || !['save', 'render'].includes(cmd)) throw new Error('usage: maintain-report.mjs save|render <artifacts dir>');
    if (cmd === 'save') {
      const out = save(artifacts, fs.readFileSync(0, 'utf8'));
      console.log(`saved draft-proposals.json: ${out.proposals.length} proposals, ${out.sourceFixes.length} source fixes`);
    } else {
      write(artifacts);
      console.log('wrote maintenance-report.md');
    }
  } catch (e) {
    console.error(`maintain-report: ${e.message}`);
    process.exit(1);
  }
}
