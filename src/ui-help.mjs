// The hb ui Help view (DH-1018, DH-1278): it answers the person already using the page and describes the native page:
// its views, project selection, stable links, reading the backlog, who decides, what to do when something looks stale,
// and the checkout commands.
import { escapeHtml as escape, howLink } from './ui-components.mjs';

// DH-1018: what a person can do from a project checkout, each with one plain line.
const HELP_COMMANDS = [
  ['hb report', "the project's current state as one status panel"],
  ['hb task list', 'the tasks on the ledger, with their stage and owner'],
  ['hb task show &lt;id&gt;', 'one task in full: its text, notes, decisions and history'],
  ['hb task decision list', 'the decisions recorded on the ledger'],
  ['hb task decision show &lt;id&gt;', 'one recorded decision in full'],
  ['hb doctor', 'checks this harness and project setup, and names what to fix'],
];

function helpPane({ project, named, views }) {
  const command = ['hb ui', ...named.map((dir) => `--project ${dir}`)].join(' ');
  const commands = HELP_COMMANDS.map(([name, line]) => `<dt><code>${name}</code></dt><dd>${line}</dd>`).join('');
  return `<div class="help help-inner">
<h1>Help</h1>${howLink(project.key, 'help', 'the-help-view')}
<p>New to this page? The <a href="/p/${encodeURIComponent(project.key)}/manual">manual</a> explains each part of it and defines the words it uses in a glossary.</p>
<h2>What each view shows</h2>
<p>${views.map((view) => view.help).join(' ')} The <strong>Archon console</strong> and <strong>Backlog board</strong> (on a copy of the ledger) links start on the first click; neither is embedded.</p>
<h2>Project selection and links</h2>
<p>The page opens on the Overview. The Project dropdown moves every view to the chosen project. Each record has a stable address, <code>/p/&lt;project&gt;/task/&lt;id&gt;</code>, so a link opens that task at once. The project key is the manifest name made URL-safe.</p>
<h2>How to read the backlog</h2>
<p>Each stage column of Tasks is a step; a task moves from left to right as it is prepared, built and checked:</p>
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
<p>The page is read-only: it reads each project's ledger revision once, in the background, and answers from memory; long lists continue on further pages. Every minute it checks each project's local ledger tip and, when the ledger has moved, reads the newer revision in the background while the old one keeps answering; a task newer than the page's revision says so and reloads itself. Metrics and Setup keep what they first read. To read everything again, stop the command with Ctrl+C and run it again:</p>
<p><code>${escape(command)}</code></p>
<p>If a project cannot be read, its views name the reason while healthy projects stay served. The running counter, Overview's Running now and the top of Workflows read Archon's run list through its command line, as <code>hb report</code> does, so they need no console; a running console adds each run's live step detail. <code>hb doctor</code> checks the harness and project setup, <code>hb report</code> sums up the current state, and <code>hb task show &lt;id&gt;</code> shows one task in full.</p>
<h2>Commands for a project checkout</h2>
<dl>${commands}</dl>
</div>`;
}

// Help lists every view's sentence, so the page passes the named projects and the view list in the route context.
export const HELP_VIEW = {
  id: 'help', label: 'Help', manual: 'help', icon: '<svg class="icon help" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M6.2 6.2a1.8 1.8 0 1 1 2.7 1.6c-.6.35-.9.7-.9 1.35"/><path d="M8 11.9v.01"/></svg>', keepOnSwitch: true,
  help: '<strong>Help</strong> is this view.',
  route: ({ project, parts, named, views }) => (parts[2] === 'help' && parts.length === 3 ? helpPane({ project, named, views }) : null),
};
