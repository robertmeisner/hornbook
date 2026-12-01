// The hb ui page frame (DH-1278): the base style, brand, project switcher, nav and `shell`. It follows the owner's
// mockups (DH-1259): Hornbook brand, project switcher, nav in a fixed order, a footer with the page address, Help and
// the console link, and a top bar with the breadcrumb and live counters.
import { escapeHtml as escape } from './ui-components.mjs';
import { HELP_VIEW } from './ui-help.mjs';

// DH-1017: the page's glyphs are drawn inline in code, so it fetches no asset and names no URL of its own. Each view's
// own icon is in its descriptor.
const ICONS = {
  console: '<svg class="icon glyph-console" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="m4.7 6.2 1.9 1.9-1.9 1.9M8.9 10h2.4"/></svg>',
  overview: '<svg class="icon overview" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="1.75" y="9" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="9" width="5.25" height="5.25" rx="1.2"/></svg>',
};
const BRAND = '<span class="brand"><svg class="brand-mark" viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4.1C6.9 3.1 5.3 2.8 3.1 3v9c2.2-.2 3.8.1 4.9 1 1.1-.9 2.7-1.2 4.9-1V3c-2.2-.2-3.8.1-4.9 1.1Z"/><path d="M8 4.1V13"/></svg>Hornbook</span>';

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

// The page style: the base rules, then each view's own `style`. DH-1328: the tokens are the design system in
// docs/designs/ui-design-system.md, whose token table test/ui-design-tokens.test.mjs keeps equal to these two blocks.
const BASE_STYLE = `
:root{color-scheme:light dark;--ink:#1b2a41;--ivory:#f8f1e1;--paper:#efe3c6;--brass:#b08d57;--bronze:#7a4e22;--bg:#f7f2e8;--panel:#fffdf8;--panel-2:#f1e9da;--line:#e3d9c6;--text:#1b2a41;--muted:#5e5a52;--accent:#7a4e22;--accent-soft:#f4e7d3;--warn:#9c3412;--warn-bg:#fbe4d5;--font-head:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif;--font-body:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace;--text-xs:12px;--text-sm:13px;--text-md:14px;--text-lg:17px;--text-xl:22px;--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-5:24px;--space-6:32px;--radius-sm:6px;--radius:10px;--radius-lg:14px;--radius-pill:999px;--elev-1:0 1px 2px rgba(27,42,65,.06);--elev-2:0 4px 12px rgba(27,42,65,.1);--elev-3:0 12px 32px rgba(27,42,65,.16);--shadow:var(--elev-1);--lift:var(--elev-2);--dot:#64748b}
@media (prefers-color-scheme: dark){:root{--bg:#101824;--panel:#172234;--panel-2:#1f2c41;--line:#2d3b52;--text:#f4ecdc;--muted:#b3a993;--accent:#b08d57;--accent-soft:#2b2a25;--warn:#f2a26e;--warn-bg:#3a2217;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 6px 18px rgba(0,0,0,.45);--elev-3:0 16px 40px rgba(0,0,0,.55);--dot:#8b97a7}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:var(--text-md)/1.5 var(--font-body);-webkit-font-smoothing:antialiased}
a{color:var(--accent)}
a:hover{text-decoration-color:var(--brass)}
button:hover,select:hover{border-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:var(--radius-sm)}
h1,h2{font-family:var(--font-head)}
.app{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;background:var(--panel);border-right:1px solid var(--line);padding:18px 12px 14px;display:flex;flex-direction:column;gap:18px}
.brand{display:flex;align-items:center;gap:9px;padding:0 8px;font-family:var(--font-head);font-size:var(--text-lg);font-weight:700;letter-spacing:-.01em}
.brand-mark{flex:none;width:24px;height:24px;color:var(--accent)}
.project-switcher{display:flex;flex-direction:column;gap:5px;padding:0 4px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.project-switcher select{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:inherit;font-size:13px;font-weight:500;text-transform:none;letter-spacing:0}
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
.counter.unknown{color:var(--muted)}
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
.empty-state{margin:0;padding:var(--space-6) var(--space-5);border:1px dashed var(--line);border-radius:var(--radius);background:var(--panel);color:var(--muted);text-align:center}
.is-loading{cursor:progress;pointer-events:none;opacity:.6}
@media (prefers-reduced-motion:no-preference){.is-loading{animation:hb-pulse 1.2s ease-in-out infinite alternate}}
@keyframes hb-pulse{to{opacity:.35}}
.board{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:16px;align-items:start}
.stage{margin:0;padding:12px;background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius)}
.stage h2{display:flex;align-items:center;gap:8px;margin:0 0 12px;padding:0 2px;font-size:13px;text-transform:uppercase;letter-spacing:.07em}
.stage h2::before{content:"";flex:none;width:10px;height:10px;border-radius:50%;background:var(--dot)}
.stage h2 .badge{margin-left:auto;background:var(--panel);color:var(--muted);border:1px solid var(--line)}
[data-stage=IDEA]{--dot:#64748b}[data-stage=REFINING]{--dot:#d97706}[data-stage=READY]{--dot:#0d9488}[data-stage=IMPLEMENTING]{--dot:#2563eb}[data-stage=REVIEW]{--dot:#7c3aed}[data-stage=VERIFY]{--dot:#0891b2}[data-stage=ACCEPTANCE]{--dot:#c2410c}[data-stage=DONE]{--dot:#16a34a}[data-stage=CLOSED]{--dot:#9ca3af}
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

// DH-1259: All projects stays inactive until an All projects view exists (DH-1260). DH-1271: one project gets the
// labelled dropdown too, as in the mockups; options carry the name only, the release stays on the Backlog heading.
function switcher(projects, current, view, views) {
  const target = (p) => `/p/${encodeURIComponent(p.key)}/${views.some((v) => v.keepOnSwitch && v.id === view) ? view : 'backlog'}`;
  const options = projects.map((p) => `<option value="${escape(target(p))}"${p === current ? ' selected' : ''}>${escape(p.name)}</option>`).join('');
  const all = projects.length > 1 ? '<option disabled>All projects</option>' : '';
  return `<label class="project-switcher"><span>Project</span><select id="project-switcher" aria-label="Project" onchange="if(this.value)location.assign(this.value)">${all}${options}</select></label>`;
}

// DH-1259: the nav reads in the mockup order. An entry whose view is not registered yet is shown inactive, not as a link,
// until its task registers it (Overview DH-1260); any other labelled view follows. Help sits in the footer.
// DH-1261: Board is its own view; the Backlog follows it under its own name. DH-1262 registers Tasks, DH-1234 Connections.
const NAV_ORDER = ['overview', 'board', 'backlog', 'tasks', 'connections', 'docs', 'decisions', 'workflows', 'metrics', 'setup', 'improvements'];
const PENDING_NAV = { overview: { label: 'Overview', icon: ICONS.overview } };
const isOn = (v, view) => (v.on ?? [v.id]).includes(view);

function nav(views, view, key) {
  const listed = views.filter((v) => v.label && v.id !== 'help');
  const byId = new Map(listed.map((v) => [v.id, v]));
  const entries = [...NAV_ORDER.map((id) => byId.get(id) ?? PENDING_NAV[id]).filter(Boolean), ...listed.filter((v) => !NAV_ORDER.includes(v.id))];
  return entries.map((v) => (v.route
    ? `<a class="section-link${isOn(v, view) ? ' on' : ''}" href="/p/${key}/${encodeURIComponent(v.id)}">${v.icon} ${escape(v.label)}</a>`
    : `<span class="section-link off" aria-disabled="true">${v.icon} ${escape(v.label)}</span>`)).join('\n');
}

export function shell(projects, current, view, content, { consoleUrl, views, pagePort, running }) {
  const key = encodeURIComponent(current.key);
  const menu = (current.menu ?? []).map((entry) => `<a class="menu-link" href="${escape(entry.url)}">${escape(entry.title)}</a>`).join('');
  const consoleLink = consoleUrl
    ? `<a class="console-link" href="${escape(consoleUrl)}">${ICONS.console} Archon console</a>`
    : `<span class="console-unavailable">${ICONS.console} Archon console unavailable</span>`;
  const here = views.find((v) => v.label && isOn(v, view))?.label ?? view;
  const needYou = projects.reduce((n, p) => n + (p.needsYou?.length ?? 0), 0);
  const counters = `${running === null ? '<span class="counter running unknown">running unknown</span>' : `<span class="counter running">${running} running</span>`}<span class="counter amber">${needYou} need you</span>`;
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
<nav class="sections" aria-label="Views">
${nav(views, view, key)}
</nav>
${menu ? `<div class="menu"><h2 class="side-heading">Links</h2>${menu}</div>` : ''}
<footer class="side-foot">
<span class="address">127.0.0.1:${pagePort}</span>
<a class="foot-link${view === 'help' ? ' on' : ''}" href="/p/${key}/help">${HELP_VIEW.icon} Help</a>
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
