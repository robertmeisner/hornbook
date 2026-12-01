// One read-only local page with a shared shell, project selection, stable project-local links and the Backlog (DH-1226).
// It reads each named project's ledger through that project's verified task script, pinned to one ledger revision, and
// serves the shell, the Backlog, the Board (DH-1261), task detail, Documents (committed Markdown at the start commit, DH-1227), Metrics (DH-1233), Decisions (DH-1228), Workflows (DH-1229), Setup (DH-1231), Help and the
// selected project's ui.menu links. Each view is a descriptor; src/ui-views.mjs lists the registered ones (DH-1256). The shell
// follows the owner's mockups (DH-1259): Hornbook brand, project switcher, nav in a fixed order, a footer with the page
// address, Help and the console link, and a top bar with the breadcrumb and live counters. The page records its own
// start in each named project's state folder (ui-page.json) and removes it when it stops; Archon's console is a link,
// not a frame. Every URL stays on 127.0.0.1 (DH-1012, DH-1037).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { activeFacts, archonEnv, consoleChild, gone, observeUi, readUiHealth, runRoute, uiLine } from './archon.mjs';
import { LEGACY_ENGINE, archonBase, engineHome, isLegacyEngine } from './archon-home.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { MANIFEST_NAMES, STATE_DIRS, assertStoreSeparate, manifestPath, statePath } from './names.mjs';
import { readActive, verify } from './project.mjs';
import { buildViews } from './ui-views.mjs';
import { BOARD_STYLE, boardView, readCreated } from './ui-board.mjs';
import { readMetrics } from './ui-metrics.mjs';
import { improvementsView, RUN_ID, runView } from './ui-improvements.mjs';
import { decisionView, decisionsView, readDecisionData } from './ui-decisions.mjs';
import { pageRecordPath } from './ui-state.mjs';
import { SETUP_READERS, SETUP_STYLE, setupView } from './ui-setup.mjs';
import { ACTIVE, LIMITS, NO_CODEBASE, WORKFLOW_STYLE, escapeHtml, liveRuns, readJournal, runView as workflowRunView, taskRuns, workflowsView } from './ui-workflows.mjs';
import { readJson, userHome, writeJson } from './util.mjs';

// Every value the page takes from a ledger, a manifest or a project is HTML-escaped.
const escape = escapeHtml;

// DH-1017: the page's glyphs are drawn inline in code, so it fetches no asset and names no URL of its own.
const ICONS = {
  console: '<svg class="icon glyph-console" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="m4.7 6.2 1.9 1.9-1.9 1.9M8.9 10h2.4"/></svg>',
  board: '<svg class="icon board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.25" width="3.5" height="11.5" rx="1"/><rect x="6.25" y="2.25" width="3.5" height="7.5" rx="1"/><rect x="10.75" y="2.25" width="3.5" height="9.5" rx="1"/></svg>',
  backlog: '<svg class="icon backlog" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M5.9 2.75v10.5M10.1 2.75v10.5"/></svg>',
  improvements: '<svg class="icon improvements" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5 6 8.5l2.4 2.4 5.1-6"/><path d="M10 4.9h3.5v3.5"/></svg>',
  decisions: '<svg class="icon decisions" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.2"/><path d="m5.5 7.6 1.7 1.7 3.3-3.4M5.5 11.5h5"/></svg>',
  workflows: '<svg class="icon workflows" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2" width="4.5" height="4" rx="1"/><rect x="9.75" y="2" width="4.5" height="4" rx="1"/><rect x="5.75" y="10" width="4.5" height="4" rx="1"/><path d="M4 6v1.5c0 .8.6 1.5 1.5 1.5H8m4-3v1.5c0 .8-.6 1.5-1.5 1.5H8m0 0v1"/></svg>',
  overview: '<svg class="icon overview" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="1.75" y="9" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="9" width="5.25" height="5.25" rx="1.2"/></svg>',
  tasks: '<svg class="icon tasks" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2 4 1.2 1.2L5.5 3M2 10.5l1.2 1.2 2.3-2.2M7.75 4.25h6.25M7.75 10.75h6.25"/></svg>',
  setup: '<svg class="icon setup" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
  help: '<svg class="icon help" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M6.2 6.2a1.8 1.8 0 1 1 2.7 1.6c-.6.35-.9.7-.9 1.35"/><path d="M8 11.9v.01"/></svg>',
};
const BRAND = '<span class="brand"><svg class="brand-mark" viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4.1C6.9 3.1 5.3 2.8 3.1 3v9c2.2-.2 3.8.1 4.9 1 1.1-.9 2.7-1.2 4.9-1V3c-2.2-.2-3.8.1-4.9 1.1Z"/><path d="M8 4.1V13"/></svg>Hornbook</span>';

// DH-1018: what a person can do from a project checkout, each with one plain line.
const HELP_COMMANDS = [
  ['hb report', "the project's current state as one status panel"],
  ['hb task list', 'the tasks on the ledger, with their stage and owner'],
  ['hb task show &lt;id&gt;', 'one task in full: its text, notes, decisions and history'],
  ['hb task decision list', 'the decisions recorded on the ledger'],
  ['hb task decision show &lt;id&gt;', 'one recorded decision in full'],
  ['hb doctor', 'checks this harness and project setup, and names what to fix'],
];

const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// The MIT notice for the visual design this page reuses. It stays in the page source, as the Scope requires.
const NOTICE = `<!--
Design adapted from Backlog.md (https://github.com/MrLesk/Backlog.md), MIT License.
Copyright (c) 2025 Backlog.md.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
-->`;

// The page style: the base rules, then each view's own `style`.
const BASE_STYLE = `
:root{color-scheme:light dark;--bg:#f5f6f8;--panel:#fff;--panel-2:#f3f4f6;--line:#e5e7eb;--text:#111827;--muted:#6b7280;--accent:#2563eb;--accent-soft:#eff6ff;--warn:#b45309;--warn-bg:#fef3c7;--radius:10px;--shadow:0 1px 2px rgba(16,24,40,.05);--lift:0 4px 12px rgba(16,24,40,.08);--dot:#64748b}
@media (prefers-color-scheme: dark){:root{--bg:#0d1117;--panel:#161b22;--panel-2:#1e252e;--line:#2b333e;--text:#eef1f5;--muted:#a3adba;--accent:#82b1ff;--accent-soft:#1c2b4a;--warn:#fbbf6a;--warn-bg:#33270f;--shadow:0 1px 2px rgba(0,0,0,.5);--lift:0 6px 18px rgba(0,0,0,.45);--dot:#8b97a7}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.app{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;background:var(--panel);border-right:1px solid var(--line);padding:18px 12px 14px;display:flex;flex-direction:column;gap:18px}
.brand{display:flex;align-items:center;gap:9px;padding:0 8px;font-size:17px;font-weight:700;letter-spacing:-.01em}
.brand-mark{flex:none;width:24px;height:24px;color:var(--accent)}
.project-switcher{display:flex;flex-direction:column;gap:5px;padding:0 4px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.project-switcher select{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:inherit;font-size:13px;font-weight:500;text-transform:none;letter-spacing:0}
.project-note{font-size:13px;color:var(--muted);margin:0 4px;padding:7px 9px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px}
.sections{display:flex;flex-direction:column;gap:2px}
.section-link{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;color:var(--muted);text-decoration:none;font-weight:500}
.section-link .icon{flex:none;width:16px;height:16px}
a.section-link:hover{background:var(--panel-2);color:var(--text)}
.section-link.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.section-link.off{opacity:.5;cursor:default}
.side-heading{margin:0 0 6px;padding:0 10px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.menu{display:flex;flex-direction:column;gap:2px}
.menu-link{padding:6px 10px;border-radius:8px;color:var(--accent);text-decoration:none;word-break:break-word}
.menu-link:hover{background:var(--panel-2)}
.side-foot{margin-top:auto;padding-top:12px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:2px;font-size:13px}
.address{padding:4px 10px;color:var(--muted);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.foot-link,.console-link,.console-unavailable{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;color:var(--muted);text-decoration:none;font-weight:500}
.foot-link:hover,.console-link:hover{background:var(--panel-2);color:var(--text)}
.foot-link.on{background:var(--accent-soft);color:var(--accent)}
.content{display:flex;flex-direction:column;min-width:0}
.topbar{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px clamp(20px,3vw,32px);background:var(--panel);border-bottom:1px solid var(--line)}
.breadcrumb{margin:0;color:var(--muted);overflow-wrap:anywhere}
.breadcrumb a{color:var(--muted);text-decoration:none}
.breadcrumb [aria-current]{color:var(--text);font-weight:600}
.counters{display:flex;flex-wrap:wrap;gap:8px}
.counter{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border:1px solid var(--line);border-radius:999px;background:var(--panel);font-size:12px;font-weight:600;color:var(--muted);white-space:nowrap}
.counter::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.counter.running{color:var(--accent)}
.counter.amber{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.main{padding:clamp(20px,3vw,32px);width:100%;min-width:0;overflow-wrap:anywhere}
h1{font-size:22px;line-height:1.25;letter-spacing:-.015em;font-weight:650;margin:0 0 4px}
h2{font-size:15px;font-weight:600;letter-spacing:-.005em;margin:0 0 10px}
.badge{display:inline-block;margin-left:8px;padding:2px 10px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:650;letter-spacing:0;vertical-align:middle}
.lead{color:var(--muted);margin:0 0 22px}
.crumb{font-size:13px;color:var(--muted);margin:0 0 14px}
.crumb a{text-decoration:none;font-weight:550}
.needs-you{margin:0 0 28px;padding:18px 20px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.needs-you h2{font-size:22px;color:var(--text);margin-bottom:14px}
.needs-list{list-style:none;margin:0;padding:0;column-width:340px;column-gap:14px}
.needs-list li{display:flex;flex-direction:column;gap:3px;margin:0 0 14px;break-inside:avoid;padding:14px 16px;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--warn);border-radius:12px;box-shadow:var(--shadow)}
.needs-task{font-weight:700;text-decoration:none}
.needs-outcome{font-weight:650}
.needs-why{color:var(--muted);font-size:14px}
.chat-note{margin:14px 0 0;font-size:13px;color:var(--muted)}
.empty{color:var(--muted)}
.board{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:16px;align-items:start}
.stage{margin:0;padding:12px;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius)}
.stage h2{display:flex;align-items:center;gap:8px;margin:0 0 12px;padding:0 2px;font-size:13px;text-transform:uppercase;letter-spacing:.07em}
.stage h2::before{content:"";flex:none;width:10px;height:10px;border-radius:50%;background:var(--dot)}
.stage h2 .badge{margin-left:auto;background:var(--panel);color:var(--muted);border:1px solid var(--line)}
.stage[data-stage=REFINING]{--dot:#d97706}.stage[data-stage=READY]{--dot:#0d9488}.stage[data-stage=IMPLEMENTING]{--dot:#2563eb}.stage[data-stage=REVIEW]{--dot:#7c3aed}.stage[data-stage=VERIFY]{--dot:#0891b2}.stage[data-stage=ACCEPTANCE]{--dot:#c2410c}.stage[data-stage=DONE]{--dot:#16a34a}
.card-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.card{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:12px 14px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);transition:box-shadow .15s,border-color .15s}
.card:hover{box-shadow:var(--lift);border-color:var(--accent)}
.card .task-link{order:1;font-size:13px;font-weight:650;text-decoration:none}
.card .claimant{order:2;margin-left:auto;min-width:0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.card .task-title{order:3;flex:1 1 100%;font-weight:500;line-height:1.4}
.card .stage-tag{order:4;padding:1px 8px;border-radius:999px;background:var(--panel-2);font-size:12px;color:var(--muted)}
.detail{max-width:960px;display:flex;flex-direction:column;gap:16px}
.detail section{margin:0;padding:16px 20px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.detail h2{margin-bottom:10px}
.detail p{margin:0;white-space:pre-line}
.criteria,.findings,.advice,.history{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.criteria li,.history li{padding:9px 12px;background:var(--panel-2);border-radius:10px}
.criteria .done{color:var(--muted);text-decoration:line-through}
.finding,.advice-item{padding:10px 12px;background:var(--panel-2);border-radius:10px}
.finding .severity,.advice-item .severity{display:inline-block;padding:0 8px;margin-right:8px;border-radius:999px;background:var(--warn-bg);font-size:12px;font-weight:650;color:var(--warn)}
.history .type{font-weight:650;margin-right:8px}
.history .who,.history .outcome{color:var(--muted);font-size:13px}
.detail.wide{max-width:1100px}
.stage-tag{display:inline-block;padding:1px 8px;border-radius:999px;background:var(--panel-2);font-size:12px;color:var(--muted)}
.entries .card-list{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.entries .card-list:has(.entry){grid-template-columns:repeat(auto-fill,minmax(440px,1fr));align-items:start}
.entries h2 .badge{margin-left:8px}
.entry{padding:14px 16px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}
.entry-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:15px}
.entry-option{margin:10px 0 12px;font-size:16px;font-weight:650;white-space:normal}
.facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 14px;margin:0 0 10px;font-size:14px}
.facts dt{color:var(--muted)}.facts dd{margin:0}
.evidence{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;font-size:14px}
.evidence li{padding:8px 12px;background:var(--panel-2);border-radius:10px}
.evidence .when,.evidence .who{color:var(--muted);font-size:12px}
.stage-tag.flag{background:var(--warn-bg);color:var(--warn)}
.source-problems{list-style:none;margin:0 0 12px;padding:0;display:flex;flex-direction:column;gap:6px}
.source-problem{padding:10px 12px;background:var(--warn-bg);color:var(--warn);border-radius:10px}
.records{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.record{padding:12px 14px;background:var(--panel-2);border-radius:10px}
.record .type{font-weight:650;margin-right:8px}
.record p{margin:6px 0 0;white-space:pre-line}
.record .who,.decision-card .relation{color:var(--muted);font-size:13px}
.decision-card .relation{order:5}
.stable{margin:0 0 20px;font-size:13px;color:var(--muted)}
.help-inner{max-width:78ch}
.help-inner{padding:22px 26px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}

.help h2{margin:22px 0 6px;font-size:16px}
.help p{margin:0 0 10px;color:var(--muted)}
.help ul,.help ol{padding-left:20px;color:var(--muted)}
.help dt{margin:12px 0 2px}
.help dd{margin:0;color:var(--muted)}
.help code{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:1px 6px;color:var(--text);font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
@media (max-width:760px){.app{grid-template-columns:1fr}.sidebar{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line);flex-direction:row;flex-wrap:wrap;align-items:center;gap:12px}.project-switcher{flex-direction:row;align-items:center;gap:8px}.sections{flex-direction:row;flex-wrap:wrap}.menu{flex-direction:row;flex-wrap:wrap}.side-foot{margin:0;border:0;padding:0;flex-direction:row;flex-wrap:wrap;align-items:center}.topbar{position:static;flex-wrap:wrap}.main{padding:18px}.board{grid-template-columns:1fr}.help-inner{padding:16px}.doc{padding:16px}}
`;

// DH-1018: Help answers the person already using the page and describes the native page: its views, project selection,
// stable links, reading the backlog, who decides, what to do when something looks stale, and the checkout commands.
function helpPane({ named, views }) {
  const command = ['hb ui', ...named.map((dir) => `--project ${dir}`)].join(' ');
  const commands = HELP_COMMANDS.map(([name, line]) => `<dt><code>${name}</code></dt><dd>${line}</dd>`).join('');
  return `<div class="help help-inner">
<h1>Help</h1>
<h2>What each view shows</h2>
<p>${views.map((view) => view.help).join(' ')} The <strong>Archon console</strong> link opens the harness console; it is never embedded.</p>
<h2>Project selection and links</h2>
<p>With one named project the page opens on that project's Backlog and shows no switcher. With several, one switcher moves every view to the chosen project. Each record has a stable address, <code>/p/&lt;project&gt;/task/&lt;id&gt;</code>, so a link opens that task at once. The project key is the manifest name made URL-safe.</p>
<h2>How to read the backlog</h2>
<p>Each stage group is a step; a task moves from left to right as it is prepared, built and checked:</p>
<ul>
<li><strong>IDEA</strong> — a wish, not yet shaped or agreed.</li>
<li><strong>REFINING</strong> — being turned into a clear, testable task.</li>
<li><strong>READY</strong> — approved; a builder can claim it.</li>
<li><strong>IMPLEMENTING</strong> — the change is being built on its own branch.</li>
<li><strong>REVIEW</strong> — a reviewer checks the change against the task.</li>
<li><strong>VERIFY</strong> — the integrated result is checked and verified.</li>
<li><strong>ACCEPTANCE</strong> — waiting for the owner's decision.</li>
<li><strong>DONE</strong> — accepted and finished.</li>
</ul>
<h2>Who decides what</h2>
<p>The <strong>owner</strong> sets scope, spend and publication. The <strong>product owner</strong> approves a task as READY and accepts the result where the owner delegates it. The <strong>coordinator</strong> runs the workflow. The <strong>implementer</strong> builds the change, and the <strong>reviewer</strong> checks it. Decisions happen in chat, not on this page.</p>
<h2>When something looks wrong or stale</h2>
<p>The page is read-only: it reads each project's ledger when it starts and pins that revision, so nothing on it changes a task, claim or the ledger. To refresh, stop the command with Ctrl+C and run it again:</p>
<p><code>${escape(command)}</code></p>
<p>If a project cannot be read, its views name the reason while healthy projects stay served. If the console does not answer, its link reads unavailable. <code>hb doctor</code> checks the harness and project setup, <code>hb report</code> sums up the current state, and <code>hb task show &lt;id&gt;</code> shows one task in full.</p>
<h2>Commands for a project checkout</h2>
<dl>${commands}</dl>
</div>`;
}

function errorView(project, message) {
  return `<h1>${escape(project.name)}</h1>
<p class="lead">This project cannot be read right now.</p>
<div class="needs-you"><h2>Unreadable project</h2><p>${escape(project.name)} cannot be read: ${escape(message)}</p><p class="chat-note">Healthy projects stay served; switch to one in the sidebar.</p></div>`;
}

function needsYouView(project) {
  const items = project.needsYou ?? [];
  if (!items.length) return `<section class="needs-you"><h2>Needs you</h2><p class="empty">Nothing needs a decision.</p></section>`;
  const lines = items.map((item) => `<li><a class="needs-task" href="/p/${encodeURIComponent(project.key)}/task/${encodeURIComponent(item.id)}">${escape(item.id)}</a><span class="needs-outcome">${escape(item.outcome)}</span><span class="needs-why">${escape(item.result)}</span></li>`).join('');
  return `<section class="needs-you"><h2>Needs you</h2><ul class="needs-list">${lines}</ul>
<p class="chat-note">Each item waits for a person. Decisions are made in chat, not on this page.</p></section>`;
}

function taskCard(project, task) {
  const key = encodeURIComponent(project.key);
  const id = encodeURIComponent(task.id);
  return `<li class="card"><a class="task-link" href="/p/${key}/task/${id}">${escape(task.id)}</a><span class="task-title">${escape(task.title)}</span>${task.condition ? `<span class="stage-tag">${escape(task.condition)}</span>` : ''}${task.claimant ? `<span class="claimant">claimed by ${escape(task.claimant)}</span>` : ''}</li>`;
}

function stageGroups(project, tasks) {
  const groups = new Map(STAGES.map((s) => [s, []]));
  for (const task of tasks) {
    if (!groups.has(task.stage)) groups.set(task.stage, []);
    groups.get(task.stage).push(task);
  }
  return [...groups.entries()].filter(([, list]) => list.length).map(([stage, list]) =>
    `<section class="stage" data-stage="${escape(stage)}"><h2>${escape(stage)} <span class="badge">${list.length}</span></h2><ul class="card-list">${list.map((t) => taskCard(project, t)).join('')}</ul></section>`).join('');
}

function backlogView(project) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  const list = taskJson(project, ['list', '--ref', project.ledger, '--no-fetch']);
  const groups = stageGroups(project, list.tasks ?? []);
  return `<h1>${escape(project.name)} <span class="badge">${escape(project.release)}</span></h1>
<p class="lead">Backlog at ledger ${escape(String(project.ledger).slice(0, 12))}, read when this page started.</p>
${needsYouView(project)}
${groups ? `<div class="board">${groups}</div>` : '<p class="empty">No tasks on the ledger.</p>'}`;
}

function boardPane(project, ctx) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  return boardView(project, { read: (args) => taskJson(project, args), esc: escape, now: ctx.now, dates: () => readCreated(project) });
}

function improvementsPane(project) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  return improvementsView(project, { read: (args) => taskJson(project, args), esc: escape });
}

function criterionLine(item) {
  return `<li class="${item.checked ? 'done' : ''}">${item.checked ? '&#9745;' : '&#9744;'} ${escape(item.text)}</li>`;
}

// A task detail reads one pinned ledger revision with three reads: show (description, criteria, open findings, task
// advice), the code-subject findings (code-review advice) and the receipt history.
function taskView(project, id, ctx) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  const show = taskJson(project, ['show', id, '--ref', project.ledger, '--no-fetch']);
  const code = taskJson(project, ['findings', id, '--subject', 'code', '--ref', project.ledger, '--no-fetch']);
  const history = taskJson(project, ['history', id, '--ref', project.ledger, '--no-fetch']);
  const open = [...(show.derived?.open?.task ?? []), ...(show.derived?.open?.code ?? []), ...(show.derived?.open?.owed ?? [])];
  const advice = show.derived?.advice ?? [];
  const findings = open.length ? open.map((f) => `<li class="finding"><span class="severity">${escape(f.severity ?? 'finding')}</span>${escape(f.receipt ?? '')}#${escape(f.finding ?? '')} ${escape(f.text ?? '')}</li>`).join('')
    : '<li class="empty">No open findings.</li>';
  const adviceList = advice.length ? advice.map((f) => `<li class="advice-item"><span class="severity">advice</span>${escape(f.receipt ?? '')}#${escape(f.id ?? '')} ${escape(f.text ?? '')}</li>`).join('') : '<li class="empty">No review advice.</li>';
  const codeAdvice = (code.advice ?? []).length ? code.advice.map((f) => `<li class="advice-item"><span class="severity">code</span>${escape(f.receipt ?? '')}#${escape(f.id ?? '')} ${escape(f.text ?? '')}</li>`).join('') : '<li class="empty">No code-review advice.</li>';
  const rows = (history.history ?? []).length ? history.history.map((r) => `<li class="history-row"><span class="type">${escape(r.type)}</span><span class="who">${escape(r.actor?.id ?? '')}</span> <span class="outcome">${escape(r.outcome ?? '')}</span> <span class="who">${escape(r.at ?? '')}</span></li>`).join('') : '<li class="empty">No receipts.</li>';
  const criteria = (show.sections?.acceptance ?? []).map(criterionLine).join('');
  const key = encodeURIComponent(project.key);
  const taskId = encodeURIComponent(show.id);
  return `<p class="crumb"><a href="/p/${key}/backlog">Backlog</a> / ${escape(show.id)}</p>
<h1>${escape(show.id)} ${escape(show.meta?.title ?? '')}</h1>
<p class="lead">${escape(show.derived?.stage ?? '')}${show.derived?.condition ? ` (${escape(show.derived.condition)})` : ''}</p>
<p class="stable">Stable link: <a class="stable-link" href="/p/${key}/task/${taskId}">/p/${key}/task/${taskId}</a></p>
<div class="detail">
<section><h2>Description</h2><p>${escape(show.sections?.description ?? '')}</p></section>
<section><h2>Implementation notes</h2><p>${escape(show.sections?.notes || 'No notes.')}</p></section>
<section><h2>Acceptance criteria</h2><ul class="criteria">${criteria || '<li class="empty">No criteria.</li>'}</ul></section>
<section><h2>Open findings</h2><ul class="findings">${findings}</ul></section>
<section><h2>Review advice</h2><ul class="advice">${adviceList}</ul></section>
<section><h2>Code-review advice</h2><ul class="advice">${codeAdvice}</ul></section>
<section><h2>History</h2><ul class="history">${rows}</ul></section>
${taskRuns(project, show.id, ctx)}
</div>`;
}

function decisionsPage(project) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  return decisionsView(project, readDecisionData(project, taskJson), escape);
}

function decisionPage(project, id) {
  if (project.error) return errorView(project, project.error);
  verifyScript(project);
  const found = decisionView(project, readDecisionData(project, taskJson), id, escape);
  if (!found) throw new Error(`no decision ${id}`);
  return found;
}

// DH-1259: All projects stays inactive until an All projects view exists (DH-1260).
function switcher(projects, current, view, views) {
  if (projects.length < 2) return '';
  const target = (p) => `/p/${encodeURIComponent(p.key)}/${views.some((v) => v.keepOnSwitch && v.id === view) ? view : 'backlog'}`;
  const options = projects.map((p) => `<option value="${escape(target(p))}"${p === current ? ' selected' : ''}>${escape(p.name)} (${escape(p.release)})</option>`).join('');
  return `<label class="project-switcher"><span>Project</span><select id="project-switcher" aria-label="Project" onchange="if(this.value)location.assign(this.value)"><option disabled>All projects</option>${options}</select></label>`;
}

// DH-1259: the nav reads in the mockup order. An entry whose view is not registered yet is shown inactive, not as a link,
// until its task registers it (Overview DH-1260, Tasks DH-1262); any other labelled view follows. Help sits in the footer.
// DH-1261: Board is its own view; the Backlog follows it under its own name until DH-1262 turns it into Tasks.
const NAV_ORDER = ['overview', 'board', 'backlog', 'tasks', 'docs', 'decisions', 'workflows', 'metrics', 'setup', 'improvements'];
const PENDING_NAV = { overview: { label: 'Overview', icon: ICONS.overview }, tasks: { label: 'Tasks', icon: ICONS.tasks } };
const isOn = (v, view) => (v.on ?? [v.id]).includes(view);

function nav(views, view, key) {
  const listed = views.filter((v) => v.label && v.id !== 'help');
  const byId = new Map(listed.map((v) => [v.id, v]));
  const entries = [...NAV_ORDER.map((id) => byId.get(id) ?? PENDING_NAV[id]).filter(Boolean), ...listed.filter((v) => !NAV_ORDER.includes(v.id))];
  return entries.map((v) => (v.route
    ? `<a class="section-link${isOn(v, view) ? ' on' : ''}" href="/p/${key}/${encodeURIComponent(v.id)}">${v.icon} ${escape(v.label)}</a>`
    : `<span class="section-link off" aria-disabled="true">${v.icon} ${escape(v.label)}</span>`)).join('\n');
}

function shell(projects, current, view, content, { consoleUrl, views, pagePort, running }) {
  const key = encodeURIComponent(current.key);
  const menu = (current.menu ?? []).map((entry) => `<a class="menu-link" href="${escape(entry.url)}">${escape(entry.title)}</a>`).join('');
  const consoleLink = consoleUrl
    ? `<a class="console-link" href="${escape(consoleUrl)}">${ICONS.console} Archon console</a>`
    : `<span class="console-unavailable">${ICONS.console} Archon console unavailable</span>`;
  const projectLine = projects.length < 2 ? `<p class="project-note">${escape(current.name)} (${escape(current.release)})</p>` : '';
  const here = views.find((v) => v.label && isOn(v, view))?.label ?? view;
  const needYou = projects.reduce((n, p) => n + (p.needsYou?.length ?? 0), 0);
  const counters = `${running === null ? '' : `<span class="counter running">${running} running</span>`}<span class="counter amber">${needYou} need you</span>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Hornbook — ${escape(current.name)}</title>
${NOTICE}
<style>${BASE_STYLE}${views.map((v) => v.style).filter(Boolean).join('\n')}</style></head>
<body>
<div class="app">
<aside class="sidebar">
${BRAND}
${switcher(projects, current, view, views)}
${projectLine}
<nav class="sections" aria-label="Views">
${nav(views, view, key)}
</nav>
${menu ? `<div class="menu"><h2 class="side-heading">Links</h2>${menu}</div>` : ''}
<footer class="side-foot">
<span class="address">127.0.0.1:${pagePort}</span>
<a class="foot-link${view === 'help' ? ' on' : ''}" href="/p/${key}/help">${ICONS.help} Help</a>
${consoleLink}
</footer>
</aside>
<div class="content">
<header class="topbar"><p class="breadcrumb"><a href="/p/${key}/backlog">${escape(current.name)}</a> / <span aria-current="page">${escape(here)}</span></p><div class="counters">${counters}</div></header>
<main class="main">${content}</main>
</div>
</div>
</body></html>`;
}

// DH-1024: a project's manifest may add entries to the page menu, each validated here before any server starts, so
// every URL the page names keeps the loopback root shape.
function menuEntries(dir, manifest, ui) {
  const at = `${dir}: its ${manifest}`;
  if (ui === undefined) return [];
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || (ui.menu !== undefined && !Array.isArray(ui.menu))) {
    throw new Error(`${at} ui must be an object holding a menu array`);
  }
  return (ui.menu ?? []).map((entry, i) => {
    const named = `${at} ui.menu entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${named} must be an object with title and url`);
    if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error(`${named} needs a nonempty title`);
    let url;
    try { url = new URL(entry.url); } catch { throw new Error(`${named} url must be http://127.0.0.1:<port>/`); }
    const reason = url.protocol !== 'http:' ? `the scheme is ${url.protocol.slice(0, -1)}`
      : url.username || url.password ? 'credentials are not allowed'
        : url.hostname !== '127.0.0.1' ? `the host is ${url.hostname}`
          : !url.port ? 'the port is missing'
            : url.pathname !== '/' || url.search || url.hash ? 'only the root path is allowed'
              : null;
    if (reason) throw new Error(`${named} url must be http://127.0.0.1:<port>/ (${reason})`);
    return { title: entry.title, url: `${url.origin}/` };
  });
}

// Every named path is resolved and refused by name before any server starts: not a harness project, an unreadable or
// nameless manifest, an invalid ui.menu entry, no active release, or the same project named twice.
function resolveProjects(named, cwd) {
  const seen = new Set();
  return (named.length ? named : ['.']).map((given) => {
    const dir = path.resolve(cwd, given);
    let real = dir;
    try { real = fs.realpathSync(dir); } catch { /* a missing folder has no manifest and is refused below */ }
    if (seen.has(real)) throw new Error(`${dir} is named twice; name each project once`);
    seen.add(real);
    assertStoreSeparate(dir, userHome());
    const manifest = manifestPath(dir);
    if (!fs.existsSync(manifest)) throw new Error(`${dir} is not a harness project: it has no ${MANIFEST_NAMES.join(' or ')}`);
    let parsed;
    try { parsed = readJson(manifest); } catch (e) { throw new Error(`${dir}: its ${path.basename(manifest)} cannot be read (${e.message})`); }
    if (typeof parsed?.name !== 'string' || !parsed.name.trim()) throw new Error(`${dir}: its ${path.basename(manifest)} names no project (name is missing)`);
    const menu = menuEntries(dir, path.basename(manifest), parsed.ui);
    let release;
    try { release = readActive(dir).release; } catch (e) { throw new Error(`${dir}: its active release cannot be read (${e.message})`); }
    if (!release) throw new Error(`${dir} has no active release; run hb apply there first`);
    return { dir, name: parsed.name, release, menu };
  });
}

// A project key is the manifest name made URL-safe and made unique when two projects share a name.
function assignKeys(projects) {
  const used = new Set();
  for (const project of projects) {
    const base = project.name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    let key = base;
    let n = 2;
    while (used.has(key.toLowerCase())) key = `${base}-${n++}`;
    used.add(key.toLowerCase());
    project.key = key;
  }
}

const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';

// The page runs each project's installed task script after verifying it against the active release, as bin/hb.mjs does.
const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

function verifyScript(project) {
  const drift = verify(project.dir).filter(inStateScripts);
  if (drift.length) throw new Error(`its task script differs from the active release: ${drift.join('; ')}`);
}

// One read-only task command, pinned to the project: it runs the project's verified script with HB_PROJECT set to the
// selected checkout (never inherited) and returns its JSON answer.
function taskJson(project, args) {
  const script = statePath(project.dir, 'bin/task.mjs');
  const res = spawnSync(process.execPath, [script, ...args, '--json'], {
    cwd: project.dir, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28,
    env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
  });
  if (res.status !== 0) throw new Error(lastLine(res.stderr || res.stdout) || `${args[0]} exited ${res.status}`);
  return JSON.parse(res.stdout);
}

// Refreshes the project's ledger and takes one pinned revision from `hb task report --json`; the views read that
// revision through the same verified script. The first project's engine and home still choose the console.
function loadProject(project) {
  verifyScript(project);
  fetchLedger(project.dir, runRoute(project.dir));
  const report = taskJson(project, ['report']);
  if (!report?.ledger) throw new Error('its report named no ledger revision');
  project.ledger = report.ledger;
  project.needsYou = report.needsYou ?? [];
}

// The native selected-project read: the same verified script, refresh and pinned revision the page uses.
export function readProject(project) {
  const one = { dir: project };
  loadProject(one);
  return { ledger: one.ledger, needsYou: one.needsYou };
}

// Archon binds all interfaces, so its free port is found by listening on all interfaces.
function freeAnyPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function bindPage(server, port) {
  return new Promise((resolve, reject) => {
    const fail = (e) => reject(e.code === 'EADDRINUSE' ? new Error(`page port ${port} is busy; stop what uses it or pass another --port`) : e);
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => { server.off('error', fail); resolve(); });
  });
}

// The first named project's recorded console for the requested engine home, else the one Archon's own server.json
// names: a live pid that answers /api/health on 127.0.0.1. A reused console is never started and never stopped.
async function liveConsole(project, { health, archonHome, legacyHome }) {
  const seen = await observeUi(project, { health });
  if (seen.owned && seen.observed && path.resolve(seen.home ?? legacyHome) === path.resolve(archonHome)) return { port: seen.configured.port, observation: seen };
  let server = null;
  try { server = readJson(path.join(archonHome, 'server.json'), null); } catch { server = null; }
  const pid = Number(server?.pid), port = Number(server?.port);
  if (!(Number.isInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0 && !gone(pid))) return null;
  const answer = await health(port);
  if (!answer?.version) return null;
  const { pin } = activeFacts(project);
  const state = !pin ? 'unknown' : answer.version === pin ? 'current' : 'restart-required';
  const detail = !pin ? `running Archon ${answer.version}, but the first named project pins no Archon version`
    : state === 'restart-required' ? `running Archon ${answer.version}, pinned ${pin}; restart required`
      : `running Archon ${answer.version} matches pinned ${pin}`;
  return { port, observation: { state, configured: { pid, port }, observed: { version: answer.version }, pin, advisory: state !== 'restart-required', restartRequired: state === 'restart-required', detail } };
}

// A console's own close handler removes its start record; after endTree the command waits for that, bounded.
const closed = (child) => new Promise((resolve) => {
  if (!child || !Number.isInteger(child.pid) || child.exitCode != null || child.signalCode != null) return resolve();
  const timer = setTimeout(resolve, 3000);
  child.once('close', () => { clearTimeout(timer); resolve(); });
});

// A bounded startup probe: the page serves whether or not the console answers, so a failure here only marks the
// console link unavailable.
async function answersSoon(probe, { timeoutMs, pollMs, stopping }) {
  const start = Date.now();
  for (;;) {
    if (stopping()) return false;
    if (await probe()) return true;
    if (Date.now() - start >= timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// The headers every response carries: a framing restriction, no caching and no content sniffing.
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const send = (res, status, body, method) => {
  res.writeHead(status, { ...HEADERS, 'content-length': Buffer.byteLength(body) });
  res.end(method === 'HEAD' ? undefined : body);
};

// DH-1256: Backlog, task detail and Help stay here, described by the same descriptor shape as the registered views
// (see src/ui-views.mjs). A task page keeps the Backlog on; Board is its own view since DH-1261.
const BACKLOG_VIEW = {
  id: 'backlog', label: 'Backlog', icon: ICONS.backlog, on: ['backlog', 'task'],
  help: "<strong>Backlog</strong> lists the selected project's tasks in native stage groups, with a <strong>Needs you</strong> section at the top.",
  route: ({ project, parts }) => (parts[2] === 'backlog' && parts.length === 3 ? backlogView(project) : null),
};
// DH-1261: the stage-column Board; it reads the ledger through this page, so it is defined here.
const BOARD_VIEW = {
  id: 'board', label: 'Board', icon: ICONS.board, keepOnSwitch: true, style: BOARD_STYLE,
  help: '<strong>Board</strong> shows every task as a compact card in a column for its stage, after a <strong>Needs you</strong> column; Done shows the 10 newest-created tasks and how many more.',
  route: ({ project, parts, ctx }) => (parts[2] === 'board' && parts.length === 3 ? boardPane(project, ctx) : null),
};
const TASK_VIEW = {
  id: 'task',
  help: "A <strong>task</strong> page shows one task's description, criteria, open findings, review advice and receipt history.",
  // A task id is one plain path segment, never an option or a path: it is looked up in the ledger only.
  route: ({ project, parts, ctx }) => (parts[2] === 'task' && parts.length === 4 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[3]) ? taskView(project, parts[3], ctx) : null),
};
const helpView = (state) => ({
  id: 'help', label: 'Help', icon: ICONS.help, keepOnSwitch: true,
  help: '<strong>Help</strong> is this view.',
  route: ({ parts }) => (parts[2] === 'help' && parts.length === 3 ? helpPane(state) : null),
});
// DH-1232's Improvements view as a descriptor (DH-1256): it reads the ledger through this page, so it is defined here.
const IMPROVEMENTS_VIEW = {
  id: 'improvements', label: 'Improvements', icon: ICONS.improvements, keepOnSwitch: true,
  help: '<strong>Improvements</strong> shows the optimisation log, open improvement tasks and run suggestions, read-only.',
  route: ({ project, parts }) => {
    if (parts[2] !== 'improvements') return null;
    if (parts.length === 3) return improvementsPane(project);
    if (parts.length === 5 && parts[3] === 'run' && RUN_ID.test(parts[4])) return project.error ? errorView(project, project.error) : runView(project, parts[4], { read: (args) => taskJson(project, args), esc: escape });
    return null;
  },
};
// DH-1228's Decisions view as a descriptor (DH-1256): it reads receipts through this page, so it is defined here. A missing
// decision throws `no decision <id>`, which the request handler answers with 404.
const DECISIONS_VIEW = {
  id: 'decisions', label: 'Decisions', icon: ICONS.decisions, on: ['decisions', 'decision'], keepOnSwitch: true,
  help: '<strong>Decisions</strong> reads recorded project decisions and recorded approvals, acceptances, rejections and answers.',
  route: ({ project, parts }) => {
    if (parts[2] === 'decisions' && parts.length === 3) return decisionsPage(project);
    if (parts[2] === 'decision' && parts.length === 4 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[3])) return decisionPage(project, parts[3]);
    return null;
  },
};
// DH-1229's Workflows view as a descriptor (DH-1256): it reads the console and the journal through this page. A run the
// listing does not hold throws `No such run.`, which the request handler answers with 404.
const WORKFLOWS_VIEW = {
  id: 'workflows', label: 'Workflows', icon: ICONS.workflows, keepOnSwitch: true, style: WORKFLOW_STYLE,
  help: '<strong>Workflows</strong> shows runs and step graphs.',
  route: async ({ project, parts, ctx }) => {
    if (parts[2] !== 'workflows' || !(parts.length === 3 || (parts.length === 5 && parts[3] === 'run'))) return null;
    if (project.error) return errorView(project, project.error);
    const body = parts.length === 3 ? await workflowsView(project, ctx) : await workflowRunView(project, ctx, parts[4]);
    if (body === null) throw new Error('No such run.');
    return body;
  },
};
// DH-1231's Setup view: it reads the ledger through this page's verified task script, so it is defined here. Its readers
// are the page's `setup` option over SETUP_READERS, so a test supplies fixtures.
const setupDescriptor = (state) => ({
  id: 'setup', label: 'Setup', icon: ICONS.setup, keepOnSwitch: true, style: SETUP_STYLE,
  help: "<strong>Setup</strong> shows the release, components, accounts, models, settings and roles, read-only; keys show only as present or missing.",
  route: ({ project, parts }) => {
    if (parts[2] !== 'setup' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    return setupView(project, state.setup);
  },
});
const PAGE_IDS = ['backlog', 'board', 'task', 'workflows', 'improvements', 'decisions', 'decision', 'setup', 'help'];

// DH-1259: the top bar's running counter: the active runs of every named project from one console read, bounded by
// `countMs` and reused for 15 seconds so a page load stays fast. It is null, and the counter absent, when the console
// cannot be read; a project with no registered codebase counts none.
const COUNT_REUSE_MS = 15000;
function runningCount(state) {
  const now = state.now().getTime();
  if (state.running && now - state.running.at < COUNT_REUSE_MS) return state.running.value;
  const ctx = { consoleUrl: state.consoleUrl, legacy: state.consoleLegacy, fetchImpl: state.fetchImpl, limits: { ...(state.limits ?? LIMITS), timeoutMs: state.countMs } };
  const unread = (live) => live.legacy || live.unavailable.some((u) => u.reason !== NO_CODEBASE);
  const count = Promise.all(state.projects.map((p) => liveRuns(p, ctx, readJournal(p.dir))))
    .then((lives) => (lives.some(unread) ? null : lives.reduce((n, live) => n + live.runs.filter((x) => ACTIVE.has(x.status)).length, 0)))
    .catch(() => null);
  const late = new Promise((resolve) => { setTimeout(resolve, state.countMs, null).unref(); });
  const value = Promise.race([count, late]);
  state.running = { at: now, value };
  return value;
}

// The page's routes: `/` and `/p/<key>` open the first or named project's Backlog; `/p/<key>/<view>...` is answered by
// the first view whose route returns a body. No path is read from disk.
function handler(state) {
  const { projects, byKey } = state;
  return async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, '<!doctype html><p>Method not allowed.</p>', method);
      const port = state.pagePort;
      const host = String(req.headers.host ?? '').toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, '<!doctype html><p>Unrecognized Host.</p>', method);
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
      const redirect = (to) => { res.writeHead(302, { ...HEADERS, location: to, 'content-length': 0 }); res.end(); };
      if (!parts.length) return redirect(`/p/${encodeURIComponent(projects[0].key)}/backlog`);
      if (parts[0] !== 'p' || parts.length < 2) return send(res, 404, '<!doctype html><p>Not found.</p>', method);
      const project = byKey.get(parts[1]);
      if (!project) return send(res, 404, '<!doctype html><p>No such project.</p>', method);
      if (parts.length === 2) return redirect(`/p/${encodeURIComponent(project.key)}/backlog`);
      const ctx = { consoleUrl: state.consoleUrl, legacy: state.consoleLegacy, now: state.now().getTime(), fetchImpl: state.fetchImpl, limits: state.limits };
      const running = runningCount(state);
      for (const view of state.views) {
        const body = await view.route({ project, parts, query: url.searchParams, ctx, metrics: state.metrics });
        if (typeof body === 'string') return send(res, 200, shell(projects, project, view.id, body, { consoleUrl: state.consoleUrl, views: state.views, pagePort: port, running: await running }), method);
      }
      return send(res, 404, '<!doctype html><p>Not found.</p>', method);
    } catch (e) {
      const status = /task: no task|no task |no decision |^No such run\.$/.test(String(e.message)) ? 404 : 500;
      try { send(res, status, `<!doctype html><p>${escape(e.message)}</p>`, 'GET'); } catch { /* the connection is already gone */ }
    }
  };
}

// Opens the page and serves it until SIGINT or SIGTERM (resolving 0) or a failure (throwing). `named` holds the
// --project values in command order; none means the current folder.
export async function openUi(named = [], options = {}) {
  const {
    port = 3090, cwd = process.cwd(), health = readUiHealth,
    consoleSpawn, consoleEnv = archonEnv(), endImpl = endTree,
    signals = process, say = (line) => console.log(line), note = (line) => console.error(line),
    archonHome = process.env.ARCHON_HOME || path.join(os.homedir(), '.archon'), legacyConsole = false,
    consoleWaitMs = 5000, pollMs = 50, countMs = 500,
    consolePort = () => freeAnyPort(), views: extraViews = [], metrics = readMetrics, setup = {},
  } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('usage: hb ui [--project <dir>]... [--port <n>]');
  // A bad or repeated view is refused before anything else starts.
  const registered = buildViews(extraViews, PAGE_IDS);
  const projects = resolveProjects(named, cwd);
  assignKeys(projects);
  // Read each project before any server starts. One unreadable project is reported in its views; the launch fails
  // only when no project can be read.
  let healthy = 0;
  for (const project of projects) {
    try { loadProject(project); healthy += 1; } catch (e) { project.error = e.message; }
    for (const view of registered) view.load?.(project);
  }
  if (!healthy) throw new Error(projects.map((project) => `${project.dir}: its ledger cannot be read (${project.error})`).join('\n'));
  const byKey = new Map(projects.map((project) => [project.key, project]));
  const state = { projects, byKey, named, pagePort: 0, consoleUrl: null, consoleLegacy: false, now: options.now ?? (() => new Date()), fetchImpl: options.fetchImpl, limits: options.limits, metrics, countMs, running: null,
    setup: { ...SETUP_READERS, task: (project, args) => { verifyScript(project); return taskJson(project, args); }, ...setup } };
  state.views = [BACKLOG_VIEW, BOARD_VIEW, TASK_VIEW, WORKFLOWS_VIEW, ...registered, DECISIONS_VIEW, IMPROVEMENTS_VIEW, setupDescriptor(state), helpView(state)];
  const started = [];
  const pageRecords = [];
  let page = null;
  let stopping = false;
  let stopped;
  const stoppedPromise = new Promise((resolve) => { stopped = resolve; });
  const handlers = {};
  for (const signal of ['SIGINT', 'SIGTERM']) signals.on(signal, (handlers[signal] = () => { if (!stopping) { stopping = true; stopped(signal); } }));
  const off = () => { for (const [signal, handler] of Object.entries(handlers)) signals.off(signal, handler); };
  let ended = false;
  const finish = async () => {
    if (ended) return;
    ended = true;
    off();
    // Only a record this process wrote is removed: a later page for the same project has replaced it with its own pid.
    for (const file of pageRecords.splice(0)) {
      try { if (readJson(file, null)?.pid === process.pid) fs.rmSync(file, { force: true }); } catch { /* leave an unreadable record */ }
    }
    if (page) {
      const pageClosed = new Promise((resolve) => page.close(() => resolve()));
      page.closeAllConnections?.();
      await pageClosed;
    }
    const channels = started.splice(0);
    const closes = channels.map((child) => closed(child));
    for (const child of channels) await endImpl(child);
    await Promise.all(closes);
  };
  try {
    page = http.createServer(handler(state));
    await bindPage(page, port);
    state.pagePort = page.address().port;
    // One record per named project, written before the URL is announced so a session that reads the line right after
    // this start sees the page; a project whose state folder cannot be written stops the start.
    for (const project of projects) {
      const file = pageRecordPath(project.dir);
      writeJson(file, { pid: process.pid, port: state.pagePort, project: project.dir, host: os.hostname(), startedAt: new Date().toISOString() });
      pageRecords.push(file);
    }
    // The console follows the first named project's selected engine and home (DH-1152). It is a link, and the page serves
    // whether or not it answers at startup.
    const base = archonBase({ ...process.env, ARCHON_HOME: archonHome });
    const pin = activeFacts(projects[0].dir).pin;
    const consoleHome = legacyConsole ? base : engineHome(pin, { ...process.env, ARCHON_HOME: archonHome });
    const reused = await liveConsole(projects[0].dir, { health, archonHome: consoleHome, legacyHome: base });
    if (consoleHome !== base) note(`hb: the legacy console for ${base} is opened with: hb ui --legacy-console`);
    const consolePortUsed = reused ? reused.port : await consolePort();
    const consoleUrl = `http://127.0.0.1:${consolePortUsed}/`;
    // A 0.14.0 console, however it was selected, is never read for live data; its health version is checked again per read.
    state.consoleLegacy = legacyConsole || isLegacyEngine(pin);
    if (reused?.observation.restartRequired) note(uiLine(reused.observation));
    let startedConsole = false;
    if (!reused) {
      try {
        const child = consoleChild(projects[0].dir, consolePortUsed, {
          spawnImpl: consoleSpawn, env: { ...consoleEnv, ARCHON_HOME: consoleHome }, detached: DETACHED,
          engine: legacyConsole ? LEGACY_ENGINE : pin,
        });
        child.once('error', () => { /* the unavailable link reports it */ });
        started.push(child);
        startedConsole = true;
      } catch (e) {
        note(`hb: the Archon console cannot start (${e.message})`);
      }
    }
    const available = reused ? true : startedConsole && await answersSoon(() => health(consolePortUsed), { timeoutMs: consoleWaitMs, pollMs, stopping: () => stopping });
    if (available) state.consoleUrl = consoleUrl;
    if (stopping) { await finish(); return 0; }
    say(`hb: ui: http://127.0.0.1:${state.pagePort}/`);
    await stoppedPromise;
    await finish();
    return 0;
  } catch (e) {
    await finish();
    throw e;
  }
}
