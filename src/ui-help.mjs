// The hb ui Help view (DH-1018, DH-1278): it answers the person already using the page and describes the native page:
// its views, project selection, stable links, reading the backlog, who decides, what to do when something looks stale,
// and the checkout commands.
import fs from 'node:fs';
import path from 'node:path';
import { NAV_ORDER, details, escapeHtml as escape, howLink, manualHref, panel } from './ui-components.mjs';
import { stageName } from './ui-assets/fun/stage-names.mjs';
import { slug } from './ui-documents.mjs';
import { MANUAL_DIR } from './ui-manual.mjs';
import { printedArg } from './project.mjs';
import { CREDITS } from './ui-photos.mjs';

// DH-1018: what a person can do from a project checkout, each with one plain line.
const HELP_COMMANDS = [
  ['hb report', "the project's current state as one status panel"],
  ['hb task list', 'the tasks on the ledger, with their stage and owner'],
  ['hb task show &lt;id&gt;', 'one task in full: its text, notes, decisions and history'],
  ['hb task decision list', 'the decisions recorded on the ledger'],
  ['hb task decision show &lt;id&gt;', 'one recorded decision in full'],
  ['hb doctor', 'checks this harness and project setup, and names what to fix'],
];

// DH-2880: what each view is for, in one plain sentence that opens its card before the view's own help text. A view without
// one here (a project's or a test's own) opens with the help text's first sentence.
const PURPOSE = {
  live: 'Watch all work as it happens: what each agent does, what needs you and how tasks move on.',
  workflows: 'Follow a run: what it is doing now, what it did and how long it took.',
  tasks: 'Find a task, see how far it is and read what was agreed for it.',
  docs: "Read and search the project's documents without leaving this page.",
  decisions: 'See what waits for a decision and look up what was already decided.',
  metrics: 'Check whether the work gets faster, cheaper and better over the weeks.',
  setup: 'Check how hb is set up here and which models do the work.',
  improvements: 'See which changes to the way of working helped, which did not and what was suggested next.',
  manual: 'Look up what a part of this page, or a word on it, means.',
};

// DH-1478: a view's help is shown whole up to this many words; a longer one is folded behind More.
const WHOLE_WORDS = 80;

// The id of a manual page's title heading, so a card's manual link names a heading; none for a missing page.
function titleId(page) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(page)) return undefined;
  try {
    const title = /^# +(.+)$/m.exec(fs.readFileSync(path.join(MANUAL_DIR, `${page}.md`), 'utf8'))?.[1];
    return title ? slug(title.trim()) : undefined;
  } catch {
    return undefined;
  }
}

// A step of the backlog: its plain name, and the one commands use beside it.
const stageLine = (stage) => `<strong>${stageName(stage)}</strong> (${stage})`;

// One card per view: its icon and label linking the view, its help text, and its manual page when it declares one.
function viewCard(key, view) {
  const words = view.help.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
  const purpose = Object.hasOwn(PURPOSE, view.id) ? PURPOSE[view.id] : '';
  const long = words > WHOLE_WORDS;
  const end = long && !purpose ? /[.!?](?=\s|$)/.exec(view.help) : null;
  const at = end ? end.index + 1 : long && purpose ? 0 : view.help.length;
  const rest = view.help.slice(at).trim();
  const manual = view.manual && view.id !== 'manual';
  const anchor = manual ? titleId(view.manual) : undefined;
  const link = manual ? howLink(key, view.manual, anchor) : '';
  // DH-1738: More is one short point per sentence, ending with a link into the view's manual page.
  const points = rest ? rest.split(/(?<=[.!?])\s+(?=[A-Z<])/).map((s) => `<li>${s}</li>`) : [];
  if (points.length && link) points.push(`<li><a href="${manualHref(key, view.manual, anchor)}">More in the manual</a></li>`);
  return `<article class="help-card"><h3><a href="/p/${encodeURIComponent(key)}/${encodeURIComponent(view.id)}">${view.icon} ${escape(view.label)}</a>${link && ` ${link}`}</h3>
${purpose && `<p>${purpose}</p>`}${at ? `<p>${view.help.slice(0, at)}</p>` : ''}${points.length ? details('More', `<ul class="help-points">${points.join('')}</ul>`) : ''}</article>`;
}

// DH-1858: the photos behind the view titles, folded at the end: each photo once (a scene may use one photo for both
// themes), linked to its page, with its photographer linked to their profile, and the licence linked once; none
// when the credits file is missing, as then no photo shows.
function photoCredits() {
  if (!CREDITS.files.length) return '';
  const photos = [...new Map(CREDITS.files.map((f) => [f.photo, f])).values()];
  const item = (f) => `<li><a href="${escape(f.photo)}">${escape(f.subject.charAt(0).toUpperCase() + f.subject.slice(1))}</a> by <a href="${escape(f.profile)}">${escape(f.photographer)}</a></li>`;
  return `<details class="more photo-credits"><summary>Photos</summary><p>The photo behind each view's title is a free photo from Unsplash, used under the <a href="${escape(CREDITS.licenceUrl)}">${escape(CREDITS.licence)}</a>. ${escape(CREDITS.grade)}</p><ul>${photos.map(item).join('')}</ul></details>`;
}

// DH-1846: the view cards in the sidebar's order, a view the sidebar does not list after them by name, the Manual last;
// Help has no card of its own, as it is the page itself.
const rank = (v) => (v.id === 'manual' ? NAV_ORDER.length + 1 : NAV_ORDER.includes(v.id) ? NAV_ORDER.indexOf(v.id) : NAV_ORDER.length);
const cardOrder = (views) => views.filter((v) => v.id !== 'help').sort((a, b) => rank(a) - rank(b) || String(a.label).localeCompare(String(b.label)));

const remoteGuide = `<p><code>hb ui --remote &lt;URL&gt;</code> opens a project by the Git address that holds its hb/backlog branch, with the same menu and pages as one on this computer. Only the shared backlog is read: the tasks first, then the runs it recorded, then the documents of the default branch. A task that somebody has taken shows in Live as being built, until the backlog holds the end of the build.</p>
<p>What only the computer that runs the project knows, such as the step of a run, logs, landings and setup, is named as not known. Each page says how old its reading is. hb ui reads again about every minute while somebody looks; a reading that fails is named and the last state stays.</p>
<p>If a reading keeps failing, check your Git access and the hb/backlog branch. Sign in through Git separately. The address is not kept, so replace each <code>&lt;URL&gt;</code> with it when you start hb ui again.</p>`;

function helpPane({ project, projects, named, views }) {
  const command = ['hb ui', ...named.map((dir) => `--project ${printedArg(dir)}`), ...projects.filter((p) => p.remote).map(() => '--remote <URL>')].join(' ');
  const commands = HELP_COMMANDS.map(([name, line]) => `<dt><code>${name}</code></dt><dd>${line}</dd>`).join('');
  return `<div class="help help-inner">
<h1>Help</h1>${howLink(project.key, 'help', 'the-help-view')}
<p>New to this page? The <a href="/p/${encodeURIComponent(project.key)}/manual">manual</a> explains each part of it and defines the words it uses in a glossary.</p>
<h2>What each view shows</h2>
<section class="help-grid">
${cardOrder(views).map((view) => viewCard(project.key, view)).join('\n')}
<p class="help-wide">The <strong>Archon console</strong> link starts the console if needed and opens it in a new tab. The <strong>Backlog.md</strong> link starts the board if needed and opens it in a new tab. The board uses a copy of the project ledger. Neither tool is embedded. In the top bar, <strong>need you</strong> and the paused runs open Look here first on Live, the active runs open Agents at work, and an open landing opens Landing. Three runs for A, B and C and one landing for B, C, D and E cover five tasks on Tasks. In the menu, <strong>Tasks</strong> and <strong>Decisions</strong> show a small count of the tasks that wait there for approval, acceptance or a decision, and <strong>Workflows</strong> a pulsing dot while runs are in progress; a cue shows only when something waits or runs. The theme switch's <strong>Auto</strong>, the default, follows the computer's setting; in Green, links in the page are underlined.</p>
${panel('Project selection and links', `<p>Choose a project in the Project dropdown. All projects shows Live of every project together. A project opened by its address stands in the same list. The sidebar and phone menu show the selected project's name and logo from <code>ui.brand.name</code> and <code>ui.brand.logo</code> in <code>hornbook.json</code>. Each defaults to Hornbook. Use a project-relative PNG up to 64 KiB and 512 pixels per side. Restart <code>hb ui</code> after changing or removing either setting. All projects keeps the Hornbook name and logo. Dropdown labels, addresses, tab titles and the Hornbook page icon stay the same.</p>
<p>Each record has a stable address, <code>/p/&lt;project&gt;/task/&lt;id&gt;</code>, so a link opens that task at once. A local project’s key is the manifest name made URL-safe, and a name two projects share is shown with its folder.</p>
`, 'help-box')}
${projects.some((p) => p.remote) ? panel('A project opened by its address', remoteGuide, 'help-box') : ''}
${panel('How to read the backlog', `<p>Each stage column of Tasks is a step; a task moves from left to right as it is prepared, built and checked:</p>
<ul>
<li>${stageLine('IDEA')} — a wish, not yet shaped or agreed.</li>
<li>${stageLine('REFINING')} — being turned into a clear, testable task.</li>
<li>${stageLine('READY')} — approved; a builder can claim it.</li>
<li>${stageLine('IMPLEMENTING')} — the change is being built on its own branch.</li>
<li>${stageLine('REVIEW')} — a reviewer checks the change against the task.</li>
<li>${stageLine('VERIFY')} — built and reviewed; it lands in the project next, and the landed result is checked.</li>
<li>${stageLine('ACCEPTANCE')} — waiting for the owner's decision.</li>
<li>${stageLine('DONE')} — accepted and finished.</li>
</ul>
`, 'help-box')}
${panel('Who decides what', `<p>The <strong>owner</strong> sets scope, spend and publication. The <strong>product owner</strong> approves a task as ${stageName('READY')} and accepts the result where the owner delegates it. The <strong>coordinator</strong> runs the workflow. The <strong>implementer</strong> builds the change, and the <strong>reviewer</strong> checks it. Decisions happen in chat, not on this page.</p>
`, 'help-box')}
${panel('When something looks wrong or stale', `<p>The page is read-only: it reads each project's ledger revision once, in the background, and answers from memory; long lists continue on further pages. Every minute it checks each project's local ledger tip and, when the ledger has moved, reads the newer revision in the background while the old one keeps answering, but only while somebody looks: a project no page was asked for in the last five minutes is not read, and its next page starts that reading at once. Until it is done, the top bar says how old the shown backlog is, such as <strong>Backlog 12 h old</strong>; the mark goes when the page shows the new state. A task newer than the page's revision says so and reloads itself. Metrics and Setup keep what they first read. To read everything again, stop the page with the Turn off button in the sidebar footer (or Ctrl+C where it runs) and run it again; Turn off stops only the page and its reads, while builds, the pump, hb monitor and the Archon console keep running:</p>
<p><code>${escape(command)}</code></p>
<p>If a project cannot be read, its views name the reason while healthy projects stay served. The run counter, Live and the top of Workflows read Archon's run list through its command line, as <code>hb report</code> does, so they need no console; a running console adds each run's live step detail. <code>hb doctor</code> checks the harness and project setup, <code>hb report</code> sums up the current state, and <code>hb task show &lt;id&gt;</code> shows one task in full.</p>
`, 'help-box')}
${panel('Commands for a project checkout', `<dl>${commands}</dl>`, 'help-box')}
</section>
${photoCredits()}
</div>`;
}

// Help lists every view's sentence, so the page passes the named projects and the view list in the route context.
export const HELP_VIEW = {
  id: 'help', label: 'Help', manual: 'help', icon: '<svg class="icon help" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M6.2 6.2a1.8 1.8 0 1 1 2.7 1.6c-.6.35-.9.7-.9 1.35"/><path d="M8 11.9v.01"/></svg>', keepOnSwitch: true,
  help: '<strong>Help</strong> is this view.',
  // DH-1478: the cards fill the window's width; below the 760 px breakpoint they stack in one column. DH-1857: they are
  // glass on the Help pane's glass, so the text sits on a near-opaque ground; a chroma bar marks each section heading.
  style: '.help-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr));gap:12px}'
    + '.help-card,.help-box{--tint:var(--chroma-2);min-width:0;margin:0;background:radial-gradient(90% 70% at 100% 0%,color-mix(in srgb,var(--tint) 12%,transparent),transparent 70%),var(--glass-2)}'
    + '.help-card{padding:14px 16px;border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--glass-hi)}'
    + '.help-grid>:nth-child(3n+1){--tint:var(--chroma-1)}.help-grid>:nth-child(3n){--tint:var(--chroma-3)}'
    + '.help-card>:last-child,.help-box>:last-child{margin-bottom:0}.help-card h3{margin:0 0 6px}'
    + '.help-card h3>a{color:var(--text);text-decoration:none}.help-card h3 .icon{display:inline;color:var(--accent)}.help-wide{grid-column:1/-1}'
    + '.help-inner>h2:has(+.help-grid){margin-bottom:16px}'
    + '.help-inner>h2::after,.help-box>h2::after{content:"";display:block;width:32px;height:2px;margin-top:6px;border-radius:var(--radius-sm);background:var(--chroma)}'
    + '.help-points{margin:0;padding-left:18px;font-size:var(--text-md)}.help-points li{margin:4px 0}.help-grid code{overflow-wrap:anywhere}'
    + '.photo-credits{margin:18px 0 0}.photo-credits ul{margin:6px 0 0;padding-left:18px;columns:2 300px;column-gap:28px;font-size:var(--text-sm)}.photo-credits li{margin:0 0 4px;break-inside:avoid}'
    + '@media (max-width:760px){.help-grid{grid-template-columns:1fr}}',
  route: ({ project, projects = [], parts, named, views }) => (parts[2] === 'help' && parts.length === 3 ? helpPane({ project, projects, named, views }) : null),
};
