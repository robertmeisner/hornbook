// The hb ui page frame (DH-1278): the base style, brand, project switcher, nav and `shell`. It follows the owner's
// mockups (DH-1259): Hornbook brand, project switcher, nav in a fixed order, a footer with the page address, Help and
// the console link, and a top bar with the breadcrumb and live counters.
import { BRAND_MARK } from './ui-brand-mark.mjs';
import { dash, escapeHtml as escape, repeatsBacklog } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { HELP_VIEW } from './ui-help.mjs';
import { LIVE_SCRIPT, LIVE_STATUS, LIVE_STYLE, isLive } from './ui-live.mjs';
import { MANUAL_VIEW } from './ui-manual.mjs';
import { restartScript } from './ui-restart.mjs';
import { stopScript } from './ui-stop.mjs';

// DH-1017: the page's glyphs are drawn inline in code and the logo is embedded as a data address (DH-1314), so it
// fetches no asset and names no URL of its own. Each view's own icon is in its descriptor.
const ICONS = {
  console: '<svg class="icon glyph-console" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="m4.7 6.2 1.9 1.9-1.9 1.9M8.9 10h2.4"/></svg>',
  menu: '<svg class="icon glyph-menu" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>',
  board: '<svg class="icon glyph-board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M6 2.75v10.5M10 2.75v10.5"/></svg>',
};
const BRAND = `<span class="brand"><img class="brand-mark" src="${BRAND_MARK}" alt="" width="24" height="24">Hornbook</span>`;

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

// DH-1381: the palettes. Every view colour that differs between them is a token here, so the theme switch's
// `data-theme` (or, with none, the system setting) controls every view. The ok, bad and state tokens are the status
// colours the Workflows, Setup and Improvements views use.
// DH-1328: the design system (docs/designs/ui-design-system.md, which test/ui-design-tokens.test.mjs keeps equal to these
// tokens); COMMON holds the scheme-independent tokens and the old names.
// DH-1569: LIGHT and DARK are the neutral palette of Hornbook 0.12.327 (grey ground, blue links; muted is one step darker
// to reach AA on --panel-2); GREEN and GREEN_DARK are the DH-1328 green palette with its sidebar band, under Green only.
const COMMON = '--font-title:"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--font-text:Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace;--text-xs:12px;--text-sm:13px;--text-md:14px;--text-lg:17px;--text-xl:22px;--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-5:24px;--space-6:32px;--radius-sm:6px;--radius:10px;--radius-lg:14px;--radius-pill:999px;--shadow:var(--elev-1);--lift:var(--elev-2);--ok:var(--done);--ok-bg:var(--done-bg);--bad:var(--trouble-text);--bad-bg:var(--trouble-bg);--state-ok:var(--done);--state-ok-bg:var(--done-bg)';
const LIGHT = '--bg:#f5f6f8;--panel:#fff;--panel-2:#f3f4f6;--line:#e5e7eb;--text:#111827;--muted:#6a707f;--accent:#2563eb;--accent-soft:#eff6ff;--brand:#1b2a41;--done:#15803d;--done-bg:#dcfce7;--trouble:#b91c1c;--trouble-text:#b91c1c;--trouble-bg:#fee2e2;--warn:#b45309;--warn-bg:#fef3c7;--elev-1:0 1px 2px rgba(16,24,40,.05);--elev-2:0 4px 12px rgba(16,24,40,.08);--elev-3:0 12px 32px rgba(16,24,40,.14);--dot:#64748b;--ok-step:#f0fdf4;--ok-step-line:#bbf7d0;--bad-step:#fef2f2';
const DARK = '--bg:#0d1117;--panel:#161b22;--panel-2:#1e252e;--line:#2b333e;--text:#eef1f5;--muted:#a3adba;--accent:#82b1ff;--accent-soft:#1c2b4a;--brand:#b08d57;--done:#86efac;--done-bg:#12301e;--trouble:#fca5a5;--trouble-text:#fca5a5;--trouble-bg:#3a1616;--warn:#fbbf6a;--warn-bg:#33270f;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 6px 18px rgba(0,0,0,.45);--elev-3:0 16px 40px rgba(0,0,0,.55);--dot:#8b97a7;--ok-step:#11251a;--ok-step-line:#1f5133;--bad-step:#2a1414';
const GREEN = '--bg:#ffffff;--panel:#ffffff;--panel-2:#f2f6f4;--line:#dfe6e3;--text:#0d1f1b;--muted:#52645f;--accent:#00463c;--accent-soft:#e3efeb;--brand:#e6f5c8;--band:#00463c;--band-soft:#0d5c4f;--band-line:#1f6a5d;--band-text:#ffffff;--band-muted:#b4d3ca;--done:#2f5d12;--done-bg:#e6f5c8;--trouble:#d9452f;--trouble-text:#c03a25;--trouble-bg:#fdebe7;--warn:#8a5a00;--warn-bg:#fff3d6;--elev-1:0 1px 2px rgba(13,31,27,.06);--elev-2:0 4px 12px rgba(13,31,27,.1);--elev-3:0 12px 32px rgba(13,31,27,.16);--dot:#5f716c;--ok-step:#f3faea;--ok-step-line:#cfe8ad;--bad-step:#fdf1ee';
const GREEN_DARK = '--bg:#0b1714;--panel:#11211d;--panel-2:#172b26;--line:#24403a;--text:#e9f1ee;--muted:#9fb3ad;--accent:#2bb39a;--accent-soft:#12352e;--brand:#c9ec9a;--band:#0e3029;--band-soft:#174438;--band-line:#215548;--band-text:#e9f1ee;--band-muted:#9fc0b6;--done:#c9ec9a;--done-bg:#1e3a2c;--trouble:#ff8a76;--trouble-text:#ff8a76;--trouble-bg:#3a1a15;--warn:#f0c36a;--warn-bg:#33270f;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 6px 18px rgba(0,0,0,.45);--elev-3:0 16px 40px rgba(0,0,0,.55);--dot:#8fa39d;--ok-step:#14271f;--ok-step-line:#2c5a3a;--bad-step:#2a1512';

// DH-1381: the theme switch. It runs in the head before the style, so the first paint already has the stored theme;
// DH-1569: a missing, unknown (the old System included) or blocked value sets none, so the neutral palette follows the
// system setting. Clicks are delegated, as the buttons are parsed after it runs. DH-1737: that default is the Auto
// choice, marked when nothing is stored; a click on Auto removes the stored choice.
const THEME_SCRIPT = `<script id="theme-switch">(function(){var K='hb-theme',d=document,r=d.documentElement,v=null;
try{v=localStorage.getItem(K)}catch(e){}
if(v!=='light'&&v!=='dark'&&v!=='green')v=null;
function apply(){if(v)r.setAttribute('data-theme',v);else r.removeAttribute('data-theme');var b=d.querySelectorAll('[data-theme-choice]');for(var i=0;i<b.length;i++)b[i].setAttribute('aria-pressed',String(b[i].getAttribute('data-theme-choice')===(v||'auto')))}
apply();d.addEventListener('DOMContentLoaded',apply);
d.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-theme-choice]');if(!b)return;v=b.getAttribute('data-theme-choice');if(v==='auto')v=null;apply();try{if(v)localStorage.setItem(K,v);else localStorage.removeItem(K)}catch(e){}});})();</script>`;
const THEMES = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'], ['green', 'Green']];
const THEME_SWITCH = `<div class="theme-switch" role="group" aria-label="Theme">${THEMES.map(([v, label]) => `<button type="button" data-theme-choice="${v}" aria-pressed="false">${label}</button>`).join('')}</div>`;

// The page style: the base rules, then each view's own `style`.
const BASE_STYLE = `
:root{color-scheme:light dark;${COMMON};${LIGHT}}
:root[data-theme=light]{color-scheme:light;${LIGHT}}
:root[data-theme=dark]{color-scheme:dark;${DARK}}
@media (prefers-color-scheme: dark){:root:not([data-theme]){${DARK}}}
:root[data-theme=green]{${GREEN}}
@media (prefers-color-scheme: dark){:root[data-theme=green]{${GREEN_DARK}}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:var(--text-md)/1.5 var(--font-text);-webkit-font-smoothing:antialiased}
h1,h2{font-family:var(--font-title)}
a{color:var(--accent)}
a:hover{text-decoration-thickness:2px}
button:hover,select:hover{border-color:var(--accent)}
.control{min-height:32px;padding:5px 10px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel);color:var(--text);font:inherit}
button.control{padding:5px 14px;border-color:var(--accent);background:var(--accent);color:var(--panel);font-weight:600;cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:var(--radius-sm)}
.app{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;background:var(--panel);border-right:1px solid var(--line);padding:18px 12px 14px;display:flex;flex-direction:column;gap:18px}
:root[data-theme=green] .main a{text-decoration:underline}
:root[data-theme=green] .sidebar{background:var(--band);color:var(--band-text);color-scheme:dark;--text:var(--band-text);--muted:var(--band-muted);--accent:var(--band-text);--accent-soft:var(--band-soft);--panel:var(--band);--panel-2:var(--band-soft);--line:var(--band-line)}
.brand{display:flex;align-items:center;gap:9px;padding:0 8px;font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;letter-spacing:-.01em;color:var(--brand)}
.brand-mark{flex:none;width:24px;height:24px}
.side-body{display:contents}
.menu-button{display:none;align-items:center;gap:6px;min-height:36px;padding:4px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:inherit;font-weight:600;cursor:pointer}
.project-switcher{display:flex;flex-direction:column;gap:5px;padding:0 4px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.project-switcher select{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:inherit;font-size:13px;font-weight:500;text-transform:none;letter-spacing:0}
.sections{display:flex;flex-direction:column;gap:2px}
.section-link{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;color:var(--muted);text-decoration:none;font-weight:500}
.section-link .icon{flex:none;width:16px;height:16px}
a.section-link:hover{background:var(--panel-2);color:var(--text)}
.section-link.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.side-heading{margin:0 0 6px;padding:0 10px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.menu{display:flex;flex-direction:column;gap:2px}
.menu-link{padding:6px 10px;border-radius:8px;color:var(--accent);text-decoration:none;word-break:break-word}
.menu-link:hover{background:var(--panel-2)}
.side-foot{margin-top:auto;padding-top:12px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:2px;font-size:13px}
.address{padding:4px 10px;color:var(--muted);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.foot-link,.console-link{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;color:var(--muted);text-decoration:none;font-weight:500}
.foot-link:hover,.console-link:hover{background:var(--panel-2);color:var(--text)}
.console-link{flex-wrap:wrap}
.link-hint{flex:1 1 100%;padding-left:23px;font-size:12px;font-weight:400}
.foot-link.on{background:var(--accent-soft);color:var(--accent)}
.content{display:flex;flex-direction:column;min-width:0}
.topbar{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px clamp(20px,3vw,32px);background:var(--panel);border-bottom:1px solid var(--line)}
.breadcrumb{margin:0;color:var(--muted);overflow-wrap:anywhere}
.breadcrumb a{color:var(--muted);text-decoration:none}
.breadcrumb [aria-current]{color:var(--text);font-weight:600}
.counters{display:flex;flex-wrap:wrap;gap:8px}
.counter-link{display:inline-flex;border-radius:999px;text-decoration:none}
.counter-link:hover .counter{border-color:var(--accent)}
.theme-switch{display:inline-flex;align-self:flex-start;margin:8px 10px 0;padding:2px;border:1px solid var(--line);border-radius:999px;background:var(--panel-2)}
.theme-switch button{padding:2px 10px;border:0;border-radius:999px;background:transparent;color:var(--muted);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.theme-switch button:hover{color:var(--text)}
.theme-switch button[aria-pressed=true]{background:var(--panel);color:var(--text);box-shadow:var(--shadow)}
.theme-switch button:focus-visible{outline:2px solid var(--accent);outline-offset:1px;border-radius:999px}
.counter{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border:1px solid var(--line);border-radius:999px;background:var(--panel);font-size:12px;font-weight:600;color:var(--muted);white-space:nowrap}
.counter::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.counter.running{color:var(--accent)}
.counter.unread{color:var(--muted)}
.dash{color:var(--muted);cursor:help}
details.more{margin:0 0 14px}
details.more>summary{cursor:pointer;color:var(--muted);font-size:13px;width:max-content}
details.more[open]>summary{margin-bottom:6px}
.release-banner{margin:0;padding:10px clamp(20px,3vw,32px);background:var(--warn-bg);color:var(--warn);border-bottom:1px solid var(--line);font-weight:600}
.release-banner code{font:13px var(--font-mono);overflow-wrap:anywhere}
.release-banner .control{margin-left:4px}
.side-foot .stop-button{align-self:flex-start;margin:8px 10px 0}
.stop-status{padding:0 10px;color:var(--muted)}
.stop-status:empty{display:none}
.counter.amber{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.main{padding:clamp(20px,3vw,32px);width:100%;min-width:0;overflow-wrap:anywhere}
th{overflow-wrap:normal}
td{overflow-wrap:break-word}
td .task-link{white-space:nowrap;overflow-wrap:normal}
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
.ledger-more{margin:-14px 0 18px;color:var(--muted);font-size:12px}
.ledger-more>summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:8px 0;font-size:13px}
.empty{color:var(--muted)}
.empty-state{margin:0;padding:var(--space-6) var(--space-5);border:1px dashed var(--line);border-radius:var(--radius);background:var(--panel);color:var(--muted);text-align:center}
.is-loading{opacity:.6;cursor:progress;pointer-events:none;animation:hb-loading 1.4s ease-in-out infinite}
@keyframes hb-loading{50%{opacity:.35}}
/* DH-1682: the shared signs of work happening now; reduced motion stops every animation, the words and clocks stay. */
.live-dot{display:inline-block;flex:none;width:7px;height:7px;border-radius:50%;background:currentColor;animation:hb-pulse 1.6s ease-in-out infinite}
@keyframes hb-pulse{50%{opacity:.35;transform:scale(.75)}}
.counter:has(.live-dot)::before{content:none}
.attention{animation:hb-attention 1.2s ease-out 1}
@keyframes hb-attention{from{box-shadow:0 0 0 0 var(--warn)}to{box-shadow:0 0 0 8px transparent}}
.waiting-bar{display:block;height:3px;border-radius:var(--radius-pill);background:linear-gradient(90deg,transparent,var(--accent),transparent) no-repeat var(--accent-soft);background-size:40% 100%;animation:hb-slide 1.2s linear infinite}
@keyframes hb-slide{from{background-position:-100% 0}to{background-position:200% 0}}
/* DH-1686: a place still reading its data: the bar over one line with its clock and its countdown. */
.waiting{margin:0 0 12px}.waiting>p{margin:6px 0 0}.waiting time{font-variant-numeric:tabular-nums}
/* DH-1765: one sign per run verdict or step state (src/ui-components.mjs sign); its state class sets --sign and --sign-bg. */
.sign-done,.sign-running{--sign:var(--done);--sign-bg:var(--done-bg)}
.sign-paused{--sign:var(--warn);--sign-bg:var(--warn-bg)}
.sign-failed{--sign:var(--trouble-text);--sign-bg:var(--trouble-bg)}
.sign-stopped,.sign-skipped,.sign-not-yet{--sign:var(--muted);--sign-bg:var(--panel-2)}
.sign{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:var(--radius-pill);background:var(--sign-bg);color:var(--sign);font-size:12px;font-weight:650;white-space:nowrap;vertical-align:1px}
.sign-icon{flex:none;min-width:14px;text-align:center;font-weight:700;color:var(--sign)}
:is(.sign-running .sign-icon,.sign-icon.sign-running){display:inline-block;animation:hb-pulse 1.6s ease-in-out infinite}
@media (prefers-reduced-motion: reduce){.is-loading,.live-dot,.attention,.waiting-bar,:is(.sign-running .sign-icon,.sign-icon.sign-running){animation:none}}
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
.finding,.advice-item{padding:10px 12px;background:var(--panel-2);border-radius:10px}
.finding .severity,.advice-item .severity{display:inline-block;padding:0 8px;margin-right:8px;border-radius:999px;background:var(--warn-bg);font-size:12px;font-weight:650;color:var(--warn)}
.history .type{font-weight:650;margin-right:8px}
.history .who,.history .outcome{color:var(--muted);font-size:13px}
.timeline{list-style:none;margin:0;padding:0}
.tl-stage{position:relative;padding:0 0 12px 22px;border-left:2px solid var(--line);margin-left:6px}
.tl-stage:last-child{padding-bottom:0}
.tl-stage::before{content:"";position:absolute;left:-7px;top:3px;width:12px;height:12px;border-radius:50%;background:var(--dot)}
.tl-heading{margin:0 0 6px;font-size:12px;font-weight:650;letter-spacing:.04em;color:var(--dot)}
.tl-entries{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.tl-entry{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;padding:6px 10px;background:var(--panel-2);border-radius:8px;overflow-wrap:anywhere}
.tl-entry .type{font-weight:650}
.tl-entry .who,.tl-entry .outcome{color:var(--muted);font-size:13px}
.tl-entry .who:last-child{margin-left:auto}
.tl-entry.mark{background:var(--accent-soft);border-left:3px solid var(--accent)}
.all-receipts{margin-top:12px}
.all-receipts summary{cursor:pointer;color:var(--muted);font-size:13px;margin-bottom:8px}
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
.help-inner{padding:22px 26px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}

.help h2{margin:22px 0 6px;font-size:16px}
.help p{margin:0 0 10px;color:var(--muted)}
.help ul,.help ol{padding-left:20px;color:var(--muted)}
.help dt{margin:12px 0 2px}
.help dd{margin:0;color:var(--muted)}
.help code{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;padding:1px 6px;color:var(--text);font:13px ui-monospace,SFMono-Regular,Menlo,monospace}
@media (max-width:760px){.app{grid-template-columns:1fr;align-content:start}.sidebar{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line);padding:10px 14px;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}.menu-button{display:inline-flex}.project-switcher{flex:1 1 120px;min-width:0;padding:0}.project-switcher>span{display:none}.side-body{display:none;flex:1 1 100%;flex-direction:column;gap:14px}.sidebar.open .side-body{display:flex}.side-foot{margin:0}.section-link,.foot-link,.console-link,.menu-link,#project-switcher{min-height:32px}.task-link{display:inline-flex;align-items:center;min-height:32px}.fold>summary,details.more>summary{min-height:32px;align-content:center}.topbar{position:static;flex-wrap:nowrap;padding:10px 14px}.breadcrumb{min-width:0}.counters{flex:none;flex-wrap:nowrap;gap:6px}.main{padding:18px}.help-inner{padding:16px}.doc{padding:16px}}
`;

// DH-1259, DH-1271: one project gets the labelled dropdown too, as in the mockups; options carry the name only.
// DH-1440: a view that does not keep its place on a switch opens Tasks. DH-1284, DH-1737: All projects, first for any
// number of projects, opens the Overview of all of them.
function switcher(projects, current, view, views, all) {
  const target = (p) => `/p/${encodeURIComponent(p.key)}/${views.some((v) => v.keepOnSwitch && v.id === view) ? view : 'tasks'}`;
  const options = projects.map((p) => `<option value="${escape(target(p))}"${!all && p === current ? ' selected' : ''}>${escape(p.name)}</option>`).join('');
  const every = `<option value="/overview"${all ? ' selected' : ''}>All projects</option>`;
  return `<label class="project-switcher"><span>Project</span><select id="project-switcher" aria-label="Project" onchange="if(this.value)location.assign(this.value)">${every}${options}</select></label>`;
}

// DH-1259: the nav reads in the mockup order; any other labelled view follows. Help and the Manual (DH-1462) sit in the footer.
// DH-1262 registers Tasks; DH-1440 folds Board and Backlog into Tasks, DH-1442 Connections.
// On All projects the Overview links `/overview` and every other entry the first named project.
const NAV_ORDER = ['overview', 'tasks', 'pipeline', 'docs', 'decisions', 'workflows', 'metrics', 'setup', 'improvements'];
const isOn = (v, view) => (v.on ?? [v.id]).includes(view);

function nav(views, view, key, all) {
  const listed = views.filter((v) => v.label && v.id !== 'help' && v.id !== 'manual');
  const byId = new Map(listed.map((v) => [v.id, v]));
  const entries = [...NAV_ORDER.map((id) => byId.get(id)).filter(Boolean), ...listed.filter((v) => !NAV_ORDER.includes(v.id))];
  return entries.map((v) => `<a class="section-link${isOn(v, view) ? ' on' : ''}" href="${all && v.id === 'overview' ? '/overview' : `/p/${key}/${encodeURIComponent(v.id)}`}">${v.icon} ${escape(v.label)}</a>`).join('\n');
}

// DH-1430: polls the page's release route every 10 seconds and reloads once when the server has restarted (another boot
// id); a failed poll is ignored, as the server is down while it restarts.
export const reloadScript = (boot) => `(function(){var B=${JSON.stringify(String(boot)).replace(/</g, '\\u003c')},done=false;
setInterval(function(){fetch('/hb-ui/release').then(function(r){return r.json()}).then(function(j){if(!done&&j&&j.boot&&j.boot!==B){done=true;location.reload()}},function(){})},10000);})();`;

// DH-1682: every `time.ticking` counts up each second from its datetime in the server's elapsed format (`duration`,
// serialised from src/ui-flow.mjs, so both agree); aria-live off keeps a clock in a status region from being read out
// every second. DH-1686: every `time.countdown` (datetime `PT<n>S`) counts down from n seconds after the page loaded,
// as its refresh tag does, and stops at 0s.
const CLOCK_SCRIPT = `(function(){var duration=${duration},loaded=Date.now();
function tick(){var t=document.querySelectorAll('time.ticking'),now=Date.now();for(var i=0;i<t.length;i++){var d=duration(now-Date.parse(t[i].getAttribute('datetime')));t[i].setAttribute('aria-live','off');if(d!==null)t[i].textContent=d}
var c=document.querySelectorAll('time.countdown');for(var j=0;j<c.length;j++){var m=/^PT(\\d+)S$/.exec(c[j].getAttribute('datetime')||'');c[j].setAttribute('aria-live','off');if(m)c[j].textContent=duration(Math.max(0,m[1]*1000-(now-loaded)))}}
tick();setInterval(tick,1000);})();`;
// Only a page holding a ticking clock or a countdown carries the script, so the other pages keep no timer.
const TICKING = /<time\b[^>]*\bclass="(?:[^"]*\s)?(?:ticking|countdown)[\s"]/;

// DH-1686: a place whose read still runs: the sliding bar (DH-1682), `what` (HTML) is awaited, a clock counting from the
// read's start `since` (ms by the page's clock `now`; left out when unknown) and a countdown to the page's next look in
// `every` seconds, which the caller's refresh tag sets.
export function waitingFor(what, { since, now, every = 5, cls = 'empty' } = {}) {
  const clock = Number.isFinite(since) && Number.isFinite(now) ? `: <time class="ticking" datetime="${new Date(since).toISOString()}">${duration(Math.max(0, now - since))}</time> so far` : '';
  return `<div class="waiting" role="status"><span class="waiting-bar" aria-hidden="true"></span><p class="${cls}">${what}${clock}; this page looks again in <time class="countdown" datetime="PT${every}S">${duration(every * 1000)}</time>.</p></div>`;
}

// DH-1430: the newer-release banner, when the active release is no longer the one the page started on. DH-1599: it
// carries the restart token, and the Restart dashboard button, its status line and script only with an owned restart path.
const releaseBanner = ({ running, active, command, token = '', owned = false }, boot) => `<p class="release-banner" id="release-banner" role="status" data-restart-token="${escape(token)}">This page runs release <code>${escape(running)}</code>, but release <code>${escape(active)}</code> is now active. Restart hb ui to use it: <code>${escape(command)}</code>${owned ? ` <button type="button" class="control" id="restart-button">Restart dashboard</button> <span id="restart-status" class="restart-status"></span>` : ''}</p>${owned ? `<script id="release-restart">${restartScript(boot, token, command)}</script>` : ''}`;

// DH-1469: `running` is a count, or `{ error }` when Archon's run list cannot be read; DH-1579: `{ count, unread }` when
// some projects answered, the count with a muted mark whose hover names each unread project and why.
const unread = (why) => `Active runs are not counted: Archon's run list cannot be read (${why}). The next page load asks again`;
const partly = (list) => `Not counted: ${list.map((u) => `${u.name}, whose Archon run list cannot be read (${u.error})`).join('; ')}. The next page load asks again`;
// DH-1604: `{ count, paused }` adds a paused counter when any run is paused; a bare number is a count with none paused.
// DH-1737: each counter links `to`, the Overview's Running now panel, which lists the paused runs and names an unread list.
function runningCounter(running, to) {
  const link = (html) => `<a class="counter-link" href="${to}">${html}</a>`;
  const { count, paused = 0, unread: some, error } = typeof running === 'number' ? { count: running } : running ?? {};
  if (!Number.isInteger(count)) return link(`<span class="counter running unread">${dash(unread(error ?? 'no answer'))} running</span>`);
  const mark = Array.isArray(some) ? ` <span class="dash" title="${escape(partly(some))}">?</span>` : '';
  return link(`<span class="counter running">${count > 0 ? '<span class="live-dot" aria-hidden="true"></span>' : ''}${count} running${mark}</span>`) + (paused ? link(`<span class="counter paused">${paused} paused</span>`) : '');
}

// DH-1371: below 760 px the sidebar content folds behind the menu button; wide, `.side-body` is `display:contents`, so the
// sidebar lays out as before. DH-1604: the project switcher stays outside it, in the header row beside the button.
// `all`: the page is the All projects Overview, so the switcher, breadcrumb and title name All projects.
// `notice` (the newer-release banner) and `boot` (the reload script) are rendered only when given. DH-1761: `stop`
// ({ token, command }) renders the footer's Turn off button, its status line and script.
export function shell(projects, current, view, content, { views, pagePort, running, all = false, notice = null, boot = null, stop = null }) {
  const key = encodeURIComponent(current.key);
  // DH-1687: a page holding a live part updates itself; its clocks tick, including those an update brings.
  const live = isLive(content);
  const menu = (current.menu ?? []).map((entry) => `<a class="menu-link" href="${escape(entry.url)}">${escape(entry.title)}</a>`).join('');
  // DH-1335: the open route starts the console on the first click or redirects to the one that runs. DH-1737: its
  // visible text says so and names the new tab, so it is the link's whole name and needs no aria-label.
  const consoleLink = `<a class="console-link" href="/p/${key}/open/console" target="_blank" rel="noopener noreferrer">${ICONS.console} Archon console <span class="link-hint">Starts it if needed, opens a new tab</span></a>`;
  // DH-1336: the board's open route starts the project's Backlog.md board on a scratch copy of its pinned ledger.
  const boardLink = `<a class="console-link" href="/p/${key}/open/board">${ICONS.board} Backlog board <span class="link-hint">Starts it if needed, opens in this tab</span></a>`;
  const here = views.find((v) => v.label && isOn(v, view))?.label ?? view;
  // DH-1604: the counters count the page's project, or every named one on All projects, and their title says which.
  // DH-1653: on All projects a backlog two checkouts read counts once.
  const needYou = (all ? projects.filter((p) => !repeatsBacklog(p, projects)) : [current]).reduce((n, p) => n + (p.needsYou?.length ?? 0), 0);
  // DH-1737: each counter links the Overview panel it counts; need you is amber only when something waits.
  const overview = all ? '/overview' : `/p/${key}/overview`;
  const counters = `<div class="counters" title="${all ? 'across all projects' : `in ${escape(current.name)}`}">${runningCounter(running, `${overview}#running-now`)}<a class="counter-link" href="${overview}#needs-you"><span class="counter${needYou > 0 ? ' amber' : ''}">${needYou} need you</span></a></div>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Hornbook — ${all ? 'All projects' : escape(current.name)}</title>
<link rel="icon" type="image/png" href="${BRAND_MARK}">
${NOTICE}
${THEME_SCRIPT}
<style>${BASE_STYLE}${views.map((v) => v.style).filter(Boolean).join('\n')}${live ? LIVE_STYLE : ''}</style></head>
<body>
<div class="app">
<aside class="sidebar">
${BRAND}
${switcher(projects, current, view, views, all)}
<button class="menu-button" type="button" aria-expanded="false" aria-controls="side-body" onclick="this.setAttribute('aria-expanded',this.parentNode.classList.toggle('open'))">${ICONS.menu} Menu</button>
<div class="side-body" id="side-body">
<nav class="sections" aria-label="Views">
${nav(views, view, key, all)}
</nav>
${menu ? `<div class="menu"><h2 class="side-heading">Links</h2>${menu}</div>` : ''}
<footer class="side-foot">
<span class="address">127.0.0.1:${pagePort}</span>
<a class="foot-link${view === 'help' ? ' on' : ''}" href="/p/${key}/help">${HELP_VIEW.icon} Help</a>
<a class="foot-link${view === 'manual' ? ' on' : ''}" href="/p/${key}/manual">${MANUAL_VIEW.icon} Manual</a>
${consoleLink}
${boardLink}
${THEME_SWITCH}
${stop ? `<button type="button" class="control stop-button" id="stop-button" data-stop-token="${escape(stop.token)}">Turn off</button><span id="stop-status" class="stop-status" role="status"></span><script id="stop-page">${stopScript(stop.token, stop.command)}</script>` : ''}
</footer>
</div>
</aside>
<div class="content">
<header class="topbar"><p class="breadcrumb">${all ? '<a href="/overview">All projects</a>' : `<a href="/p/${key}/tasks">${escape(current.name)}</a>`} / <span aria-current="page">${escape(here)}</span></p>${live ? LIVE_STATUS : ''}${counters}</header>
${notice ? releaseBanner(notice, boot) : ''}<main class="main">${content}</main>
</div>
</div>
${TICKING.test(content) || live ? `<script id="live-clocks">${CLOCK_SCRIPT}</script>\n` : ''}${live ? `<script id="live-update">${LIVE_SCRIPT}</script>\n` : ''}${boot ? `<script id="release-reload">${reloadScript(boot)}</script>` : ''}</body></html>`;
}
