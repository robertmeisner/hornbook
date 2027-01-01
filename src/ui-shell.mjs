// The hb ui page frame (DH-1278): the base style, brand, project switcher, nav and `shell`. It follows the owner's
// mockups (DH-1259): Hornbook brand, project switcher, nav in a fixed order, a footer with the page address, Help and
// the console link, and a top bar with the breadcrumb and live counters.
import fs from 'node:fs';
import { BRAND_MARK } from './ui-brand-mark.mjs';
import { ALL_RUNS, NAV_ORDER, dash, escapeHtml as escape, repeatsBacklog } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { unitsJoined } from './ui-numbers.mjs';
import { HELP_VIEW } from './ui-help.mjs';
import { HOST_LOAD_STYLE, hostLoadHtml } from './host-load.mjs';
import { LIVE_SCRIPT, LIVE_STATUS, LIVE_STYLE, isLive } from './ui-live.mjs';
import { upgradeBuilding } from './upgrade-mark.mjs';
import { figures } from './ui-numbers.mjs';
import { landingLabel, runLabel } from './ui-own-runs.mjs';
import { MANUAL_VIEW } from './ui-manual.mjs';
import { SCENES, viewPhoto } from './ui-photos.mjs';
import { REST_SCRIPT, REST_STYLE } from './ui-rest.mjs';
import { restartScript } from './ui-restart.mjs';
import { STAGE_STRIP_STYLE } from './ui-stage-strip.mjs';
import { stopScript } from './ui-stop.mjs';

// DH-1017: the page's glyphs are drawn inline in code and the logo is embedded as a data address (DH-1314), so it
// fetches no asset and names no URL of its own. Each view's own icon is in its descriptor.
const ICONS = {
  console: '<svg class="icon glyph-console" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="m4.7 6.2 1.9 1.9-1.9 1.9M8.9 10h2.4"/></svg>',
  menu: '<svg class="icon glyph-menu" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>',
  fold: '<svg class="icon glyph-fold" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M6 2.75v10.5M10.6 6.1 8.7 8l1.9 1.9"/></svg>',
  star: '<svg class="icon glyph-star" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="m8 1.9 1.85 3.75 4.15.6-3 2.92.7 4.13L8 11.35 4.3 13.3l.7-4.13-3-2.92 4.15-.6z"/></svg>',
  board: '<svg class="icon glyph-board" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.2"/><path d="M6 2.75v10.5M10 2.75v10.5"/></svg>',
};
// DH-2381: Hornbook's home on GitHub, from the package's repository field, so it changes in that one line; with no
// https address there, or no readable package.json beside src (a copy of bin and src only), the link is left out.
// Its words are its name; the title is the new-tab hint.
const REPOSITORY = (() => { try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).repository; } catch { return undefined; } })();
export const starLink = (address) => typeof address === 'string' && address.startsWith('https://')
  ? `<a class="console-link" title="Opens a new tab" href="${escape(address)}" target="_blank" rel="noopener noreferrer">${ICONS.star} Star on GitHub <span class="ext" aria-hidden="true">↗</span></a>` : '';
function sidebarBrand({ name, logo } = {}) {
  const fallback = logo ? ` onerror="this.onerror=null;this.src=document.querySelector('link[rel=icon]').href"` : '';
  return `<span class="brand"><img class="brand-mark" src="${logo || BRAND_MARK}" alt="" width="24" height="24"${fallback}>${escape(name || 'Hornbook')}</span>`;
}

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
// DH-1859: LIGHT and DARK are Chromatic Motion, a pale lilac dawn and a deep ink night with a magenta, violet and cyan
// chroma, glass surfaces (--glass, --glass-2, --glass-line) over a drifting backdrop (--ground, the aura and streak
// opacities, --grain-opacity) and a graded photo behind each view's title (--photo-opacity); GREEN and GREEN_DARK are
// the DH-1328 green palette with its sidebar band, under Green only, where the glass is opaque and the backdrop is off.
// DH-1845: Green's ground is off-white behind white panels; each palette carries one --stage-… colour per stage, readable
// as small text on its ground and panels, and --badge-bg, a count badge fill that shows on both.
const COMMON = '--font-title:"Inter Tight",Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--font-text:Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace;--text-xs:12px;--text-sm:13px;--text-md:14px;--text-lg:17px;--text-xl:22px;--weight-text:400;--weight-strong:600;--weight-title:700;--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-5:24px;--space-6:32px;--radius-sm:6px;--radius:12px;--radius-lg:18px;--radius-pill:999px;--shadow:var(--elev-1);--lift:var(--elev-2);--ok:var(--done);--ok-bg:var(--done-bg);--bad:var(--trouble-text);--bad-bg:var(--trouble-bg);--state-ok:var(--done);--state-ok-bg:var(--done-bg);--ease:cubic-bezier(.2,.8,.2,1);--drift:64s;--blur-glass:18px';
const LIGHT = '--bg:#e2ddf1;--panel:#ffffff;--panel-2:#ece8f8;--line:#cdc4e3;--text:#150f29;--muted:#4d4569;--accent:#5a1fc8;--accent-soft:#e3d7fc;--badge-bg:#d4c3f8;--brand:#32125f;--done:#075c3d;--done-bg:#cdf0df;--trouble:#b3124f;--trouble-text:#970c42;--trouble-bg:#fdd9e6;--warn:#7a3c00;--warn-bg:#ffe6c2;--elev-1:0 1px 2px rgba(38,16,84,.10),0 2px 6px rgba(38,16,84,.06);--elev-2:0 10px 26px rgba(52,24,120,.16);--elev-3:0 22px 50px rgba(52,24,120,.22);--dot:#5a5177;--stage-idea:#5d5580;--stage-refining:#7d4e00;--stage-ready:#085f55;--stage-implementing:#3f42d6;--stage-review:#7d1fdb;--stage-verify:#035e6e;--stage-acceptance:#ad0d5c;--stage-done:#08603f;--stage-closed:#525b6a;--ok-step:#e6f7ee;--ok-step-line:#9fdcc0;--bad-step:#ffe9f1;--glass:rgba(243,239,252,.84);--glass-2:rgba(255,255,255,.94);--glass-line:rgba(74,36,156,.20);--glass-hi:inset 0 1px 0 rgba(255,255,255,.9);--sheen:rgba(167,139,250,.14);--chroma-1:#ff4d97;--chroma-2:#8b66ff;--chroma-3:#22b8f0;--chroma-4:#ffb38a;--chroma:linear-gradient(100deg,#ff5fa2,#a78bfa 48%,#5ec8ff);--chroma-strong:linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490);--chroma-soft:linear-gradient(100deg,rgba(255,77,151,.20),rgba(139,102,255,.22) 50%,rgba(34,184,240,.20));--brand-text:linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490);--glow:0 8px 28px rgba(124,58,237,.18);--ca-1:rgba(255,46,136,.30);--ca-2:rgba(14,140,220,.30);--ground:linear-gradient(160deg,#dcd2f3,#d8d7f2 45%,#c9dff4);--aura-opacity:.20;--streak-opacity:.35;--grain-opacity:.04;--photo-opacity:.85;--hue-turn:.15;--photo-veil:linear-gradient(100deg,color-mix(in srgb,var(--bg) 88%,transparent) 20%,color-mix(in srgb,var(--bg) 55%,transparent) 62%,transparent 88%);--photo-veil-phone:color-mix(in srgb,var(--bg) 64%,transparent)';
const DARK = '--bg:#07060e;--panel:#13111f;--panel-2:#1c1930;--line:#2c2846;--text:#f4f1ff;--muted:#b1aacb;--accent:#c6aaff;--accent-soft:#2a1d52;--badge-bg:#2a1d52;--brand:#ffc2e6;--done:#7cf0c4;--done-bg:#0e2a22;--trouble:#ff8fab;--trouble-text:#ff9db5;--trouble-bg:#3a1224;--warn:#ffc36e;--warn-bg:#33230b;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 10px 28px rgba(0,0,0,.5);--elev-3:0 22px 52px rgba(0,0,0,.6);--dot:#9a92b8;--stage-idea:#8b84a8;--stage-refining:#f59e0b;--stage-ready:#14b8a6;--stage-implementing:#6c6ff2;--stage-review:#a855f7;--stage-verify:#06b6d4;--stage-acceptance:#ec4899;--stage-done:#10b981;--stage-closed:#9ca3af;--ok-step:#0f2620;--ok-step-line:#1f5a45;--bad-step:#2b1220;--glass:rgba(19,17,31,.74);--glass-2:rgba(30,27,52,.72);--glass-line:rgba(255,255,255,.09);--glass-hi:inset 0 1px 0 rgba(255,255,255,.06);--sheen:rgba(255,255,255,.07);--chroma-1:#ff2e88;--chroma-2:#7c5cff;--chroma-3:#22d3ee;--chroma-4:#ffb347;--chroma:linear-gradient(100deg,#ff2e88,#7c5cff 48%,#22d3ee);--chroma-strong:linear-gradient(100deg,#c2185b,#6d28d9 52%,#0e7490);--chroma-soft:linear-gradient(100deg,rgba(255,46,136,.18),rgba(124,92,255,.18) 50%,rgba(34,211,238,.18));--brand-text:linear-gradient(100deg,#ff7ac0,#c6aaff 50%,#67e8f9);--glow:0 10px 34px rgba(124,92,255,.28);--ca-1:rgba(255,46,136,.45);--ca-2:rgba(34,211,238,.45);--ground:linear-gradient(160deg,#0c0a18,#07060e 55%,#050a12);--aura-opacity:.4;--streak-opacity:.55;--grain-opacity:.09;--photo-opacity:.82;--hue-turn:1;--photo-veil:linear-gradient(100deg,color-mix(in srgb,var(--bg) 72%,transparent),transparent 58%);--photo-veil-phone:color-mix(in srgb,var(--bg) 50%,transparent)';
const GREEN = '--bg:#f3f6f5;--panel:#ffffff;--panel-2:#f2f6f4;--line:#dfe6e3;--text:#0d1f1b;--muted:#52645f;--accent:#00463c;--accent-soft:#e3efeb;--badge-bg:#cbe1da;--brand:#e6f5c8;--band:#00463c;--band-soft:#0d5c4f;--band-line:#1f6a5d;--band-text:#ffffff;--band-muted:#b4d3ca;--done:#2f5d12;--done-bg:#e6f5c8;--trouble:#d9452f;--trouble-text:#c03a25;--trouble-bg:#fdebe7;--warn:#8a5a00;--warn-bg:#fff3d6;--elev-1:0 1px 2px rgba(13,31,27,.06);--elev-2:0 4px 12px rgba(13,31,27,.1);--elev-3:0 12px 32px rgba(13,31,27,.16);--dot:#5f716c;--stage-idea:#617087;--stage-refining:#a75c05;--stage-ready:#0b7d72;--stage-implementing:#2563eb;--stage-review:#7c3aed;--stage-verify:#077995;--stage-acceptance:#c2410c;--stage-done:#117f3a;--stage-closed:#666f7f;--ok-step:#f3faea;--ok-step-line:#cfe8ad;--bad-step:#fdf1ee;--glass:#ffffff;--glass-2:#f2f6f4;--glass-line:#dfe6e3;--glass-hi:0 0 0 transparent;--sheen:transparent;--chroma-1:#00463c;--chroma-2:#2f8f6f;--chroma-3:#7cc9a8;--chroma-4:#c9ec9a;--chroma:linear-gradient(100deg,#00463c,#2f8f6f);--chroma-strong:linear-gradient(100deg,#00463c,#00463c);--chroma-soft:linear-gradient(100deg,#e3efeb,#e3efeb);--brand-text:linear-gradient(100deg,#e6f5c8,#e6f5c8);--glow:0 4px 12px rgba(13,31,27,.1);--ca-1:transparent;--ca-2:transparent;--ground:#f3f6f5;--aura-opacity:0;--streak-opacity:0;--grain-opacity:0;--photo-opacity:0;--radius:10px;--radius-lg:14px;--hue-turn:0;--photo-veil:none;--photo-veil-phone:none';
const GREEN_DARK = '--bg:#0b1714;--panel:#11211d;--panel-2:#172b26;--line:#24403a;--text:#e9f1ee;--muted:#9fb3ad;--accent:#2bb39a;--accent-soft:#12352e;--badge-bg:#12352e;--brand:#c9ec9a;--band:#0e3029;--band-soft:#174438;--band-line:#215548;--band-text:#e9f1ee;--band-muted:#9fc0b6;--done:#c9ec9a;--done-bg:#1e3a2c;--trouble:#ff8a76;--trouble-text:#ff8a76;--trouble-bg:#3a1a15;--warn:#f0c36a;--warn-bg:#33270f;--elev-1:0 1px 2px rgba(0,0,0,.5);--elev-2:0 6px 18px rgba(0,0,0,.45);--elev-3:0 16px 40px rgba(0,0,0,.55);--dot:#8fa39d;--stage-idea:#79899f;--stage-refining:#d97706;--stage-ready:#0d998c;--stage-implementing:#5183ef;--stage-review:#9d6bf1;--stage-verify:#0893b4;--stage-acceptance:#f0500f;--stage-done:#16a34a;--stage-closed:#9ca3af;--ok-step:#14271f;--ok-step-line:#2c5a3a;--bad-step:#2a1512;--glass:#11211d;--glass-2:#172b26;--glass-line:#24403a;--glass-hi:0 0 0 transparent;--sheen:transparent;--chroma-1:#2bb39a;--chroma-2:#2f8f6f;--chroma-3:#7cc9a8;--chroma-4:#c9ec9a;--chroma:linear-gradient(100deg,#2bb39a,#7cc9a8);--chroma-strong:linear-gradient(100deg,#0e5f52,#0e5f52);--chroma-soft:linear-gradient(100deg,#12352e,#12352e);--brand-text:linear-gradient(100deg,#c9ec9a,#c9ec9a);--glow:0 6px 18px rgba(0,0,0,.45);--ca-1:transparent;--ca-2:transparent;--ground:#0b1714;--aura-opacity:0;--streak-opacity:0;--grain-opacity:0;--photo-opacity:0;--radius:10px;--radius-lg:14px;--hue-turn:0;--photo-veil:none;--photo-veil-phone:none';

// DH-2370: the menu fold, run in the theme switch's head script, so a stored fold (`hb-menu`) marks the root before the
// body is parsed and the first layout is already folded; the style folds only wider than the 760 px phone breakpoint. Each
// sync names the button and, while folded, gives every menu link its name as a title (a console link keeps its hint).
// DH-2379: a click, wider than a phone and without reduced motion, marks the root `data-menu-moving` for 200 ms: the grid
// column moves from its old to its new width, the button glides from its measured old box (first, last, invert, play),
// the link names fade and the parts the fold hides fade and collapse. The page's first layout runs none of it.
const FOLD_HIDES = '.project-switcher,.nav-scope,.side-body .host-load,.sidebar .menu,.theme-switch,.foot-row,.sidebar .ext';
const FOLD_LINKS = '.section-link,.foot-link,.console-link';
const FOLD_SCRIPT = `(function(){var K='hb-menu',d=document,r=d.documentElement,run=[];
try{if(localStorage.getItem(K)==='folded')r.setAttribute('data-menu','folded')}catch(e){}
function sync(){var f=r.getAttribute('data-menu')==='folded',t=f?'Open the menu':'Fold the menu',b=d.querySelectorAll('#fold-button')[0],a=d.querySelectorAll('.sidebar .section-link,.sidebar .foot-link,.sidebar .console-link');
if(b){b.setAttribute('aria-expanded',String(!f));b.setAttribute('aria-label',t);b.title=t}
for(var i=0;i<a.length;i++){var l=a[i],s=l.dataset;if(s.tip==null){s.tip=l.getAttribute('title')||'';s.name=[].filter.call(l.childNodes,function(n){return n.nodeType===3}).map(function(n){return n.textContent}).join('').trim()}
var w=f?s.name+(s.tip?' · '+s.tip:''):s.tip;if(w)l.title=w;else l.removeAttribute('title')}}
d.addEventListener('DOMContentLoaded',sync);
function parts(){var a=[],l=d.querySelectorAll('${FOLD_HIDES}'),i,e,s,g;for(i=0;i<l.length;i++){e=l[i];if(!e.getClientRects().length)continue;s=getComputedStyle(e);for(g=e.parentNode;getComputedStyle(g).display==='contents';g=g.parentNode);
a.push([e,{opacity:1,height:e.offsetHeight+'px',paddingTop:s.paddingTop,paddingBottom:s.paddingBottom,borderTopWidth:s.borderTopWidth,borderBottomWidth:s.borderBottomWidth,marginTop:s.marginTop,marginBottom:s.marginBottom},{opacity:0,height:'0px',paddingTop:'0px',paddingBottom:'0px',borderTopWidth:'0px',borderBottomWidth:'0px',marginTop:'0px',marginBottom:-(parseFloat(getComputedStyle(g).rowGap)||0)+'px'}])}return a}
function move(f){var b=d.getElementById('fold-button'),app=d.querySelector('.app'),go=!!(b&&app&&app.animate)&&matchMedia('(min-width:761px) and (prefers-reduced-motion:no-preference)').matches,first,from,h,last,o,p,i,done;
if(go){first=b.getBoundingClientRect();from=getComputedStyle(app).gridTemplateColumns;h=b.parentNode.offsetHeight}
for(i=0;i<run.length;i++)run[i].cancel();run=[];
if(go)r.setAttribute('data-menu-moving','');else r.removeAttribute('data-menu-moving');
if(f)r.setAttribute('data-menu','folded');else r.removeAttribute('data-menu');sync();if(!go)return;
o={duration:200,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'};if(!f)p=parts();
run.push(app.animate({gridTemplateColumns:[from,getComputedStyle(app).gridTemplateColumns]},o),b.parentNode.animate({marginBottom:[h-b.parentNode.offsetHeight+'px','0px']},o),d.querySelector('.sidebar').animate([{'--menu-names':0,offset:f?1:0}],o));
last=b.getBoundingClientRect();if(f)p=parts();
run.push(b.animate({transform:['translate('+(first.left-last.left)+'px,'+(first.top-last.top)+'px)','none']},o));
for(i=0;i<p.length;i++)run.push(p[i][0].animate(f?[p[i][1],p[i][2]]:[p[i][2],p[i][1]],o));
done=run;Promise.all(run.map(function(a){return a.finished})).then(function(){if(run!==done)return;r.removeAttribute('data-menu-moving');for(i=0;i<run.length;i++)run[i].cancel();run=[]},function(){})}
d.addEventListener('click',function(e){if(!(e.target&&e.target.closest&&e.target.closest('#fold-button')))return;var f=r.getAttribute('data-menu')!=='folded';move(f);try{if(f)localStorage.setItem(K,'folded');else localStorage.removeItem(K)}catch(e){}});})();`;

// DH-1381: the theme switch. It runs in the head before the style, so the first paint already has the stored theme;
// DH-1569: a missing, unknown (the old System included) or blocked value sets none, so the neutral palette follows the
// system setting. Clicks are delegated, as the buttons are parsed after it runs. DH-1737: that default is the Auto
// choice, marked when nothing is stored; a click on Auto removes the stored choice.
const THEME_SCRIPT = `<script id="theme-switch">(function(){var K='hb-theme',d=document,r=d.documentElement,v=null;
try{r.style.setProperty('--drift-at',-(Date.now()/1e3%86400).toFixed(1)+'s')}catch(e){}
try{v=localStorage.getItem(K)}catch(e){}
if(v!=='light'&&v!=='dark'&&v!=='green')v=null;
function apply(){if(v)r.setAttribute('data-theme',v);else r.removeAttribute('data-theme');var b=d.querySelectorAll('[data-theme-choice]');for(var i=0;i<b.length;i++)b[i].setAttribute('aria-pressed',String(b[i].getAttribute('data-theme-choice')===(v||'auto')))}
apply();d.addEventListener('DOMContentLoaded',apply);
d.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-theme-choice]');if(!b)return;v=b.getAttribute('data-theme-choice');if(v==='auto')v=null;apply();try{if(v)localStorage.setItem(K,v);else localStorage.removeItem(K)}catch(e){}});})();${FOLD_SCRIPT}</script>`;
const FOLD_BUTTON = `<button class="fold-button" id="fold-button" type="button" aria-expanded="true" aria-label="Fold the menu" title="Fold the menu">${ICONS.fold}</button>`;
const THEMES = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'], ['green', 'Green']];
const THEME_SWITCH = `<div class="theme-switch" role="group" aria-label="Theme">${THEMES.map(([v, label]) => `<button type="button" data-theme-choice="${v}" aria-pressed="false">${label}</button>`).join('')}</div>`;

// The page style: the base rules, then each view's own `style`.
// DH-1936: every box gets a thin scroll bar whose thumb mixes its own --muted, so the Green sidebar band's bar follows it.
const BASE_STYLE = `
:root{color-scheme:light dark;${COMMON};${LIGHT}}
:root[data-theme=light]{color-scheme:light;${LIGHT}}
:root[data-theme=dark]{color-scheme:dark;${DARK}}
@media (prefers-color-scheme: dark){:root:not([data-theme]){${DARK}}}
:root[data-theme=green]{${GREEN}}
@media (prefers-color-scheme: dark){:root[data-theme=green]{${GREEN_DARK}}}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--muted) 45%,transparent) transparent}
html{scroll-padding-top:80px}
html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:var(--text-md)/1.5 var(--font-text);-webkit-font-smoothing:antialiased}
h1,h2{font-family:var(--font-title)}
a{color:var(--accent)}
a:hover{text-decoration-thickness:2px}
button:hover,select:hover{border-color:var(--accent)}
.control{min-height:32px;padding:5px 10px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel);color:var(--text);font:inherit}
button.control{padding:5px 14px;border-color:transparent;background:var(--chroma-strong);color:#fff;font-weight:600;cursor:pointer;box-shadow:0 6px 18px rgba(109,40,217,.25);transition:filter .2s,box-shadow .2s}
button.control:hover{filter:brightness(1.1) saturate(1.1);box-shadow:var(--glow)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:var(--radius-sm)}
:where(:root:not([data-theme=green])) :focus-visible{box-shadow:0 0 0 5px color-mix(in srgb,var(--accent) 22%,transparent)}
/* DH-1859: Chromatic Motion. The backdrop holds the ground, three colour fields drifting slowly, light streaks and film
   grain; the app sits on it in glass. The drift starts at --drift-at, set from the clock, so a reload does not jump.
   DH-1947: the fields and streaks move in one-second steps (64 over the 64 s --drift, 38 over 38 s), since each move
   redraws, recolours and blurs the whole backdrop under the glass; per-frame motion kept the graphics card busy. */
.backdrop{position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;background:var(--ground)}
.aura{position:absolute;width:72vmax;height:72vmax;border-radius:50%;opacity:var(--aura-opacity);will-change:transform;animation:hb-drift var(--drift) steps(64) calc(var(--drift-at,0s) - var(--lag,0s)) infinite alternate}
.aura-1{top:-36vmax;left:-24vmax;background:radial-gradient(closest-side,var(--chroma-1),transparent)}
.aura-2{top:-20vmax;right:-32vmax;background:radial-gradient(closest-side,var(--chroma-2),transparent);--lag:21s}
.aura-3{bottom:-44vmax;left:16vw;background:radial-gradient(closest-side,var(--chroma-3),transparent);--lag:43s}
@keyframes hb-drift{to{transform:translate3d(7vmax,5vmax,0) scale(1.12)}}
.streaks{position:absolute;inset:-25% -40%;opacity:var(--streak-opacity);transform:rotate(-12deg);background:linear-gradient(90deg,transparent,var(--chroma-1),transparent) 8% 18%/34% 1px no-repeat,linear-gradient(90deg,transparent,var(--chroma-3),transparent) 72% 31%/28% 1px no-repeat,linear-gradient(90deg,transparent,var(--chroma-2),transparent) 26% 57%/42% 2px no-repeat,linear-gradient(90deg,transparent,var(--chroma-4),transparent) 88% 74%/24% 1px no-repeat,linear-gradient(90deg,transparent,var(--chroma-3),transparent) 40% 88%/30% 1px no-repeat;animation:hb-streak 38s steps(38) var(--drift-at,0s) infinite alternate}
/* A view that asks for a still ground (stillGround) has the same fields and streaks without the drift; the
   scroll motion below still moves them. */
.backdrop[data-still] :is(.aura,.streaks){animation:none}
@keyframes hb-streak{from{transform:rotate(-12deg) translate3d(-4%,0,0)}to{transform:rotate(-12deg) translate3d(4%,0,0)}}
/* The grain is fine rings and rays from off-grid centres whose interference reads as noise; gradients only, no image address. */
.grain{position:absolute;inset:0;opacity:var(--grain-opacity);mix-blend-mode:overlay;background:repeating-radial-gradient(circle at 13% 27%,#000 0 .6px,transparent .6px 2.1px),repeating-radial-gradient(circle at 71% 64%,#fff 0 .6px,transparent .6px 1.7px),repeating-conic-gradient(from 17deg at 41% 83%,#000 0 .7deg,transparent 0 1.9deg,#fff 0 2.4deg,transparent 0 3.1deg)}
.view-photo{position:absolute;z-index:-1;top:0;right:0;transform-origin:100% 0;width:min(76%,1120px);height:clamp(200px,21vw,300px);overflow:hidden;pointer-events:none;-webkit-mask-image:linear-gradient(to left,#000 35%,transparent 94%),linear-gradient(to bottom,#000 40%,transparent);-webkit-mask-composite:source-in;mask-image:linear-gradient(to left,#000 35%,transparent 94%),linear-gradient(to bottom,#000 40%,transparent);mask-composite:intersect}
.view-photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:var(--photo-opacity)}
/* The scrim: the ground colour laid over the photo where the title sits, so the title stays readable on any photo.
   DH-1999: each palette has its own veil; in Light four scenes show their dark photo turned to daylight. */
.view-photo::after{content:"";position:absolute;inset:0;background:var(--photo-veil)}
.view-photo .turned{filter:invert(1) hue-rotate(180deg) saturate(1.05)}
.view-photo .turned.tinted{filter:invert(1) grayscale(1) sepia(.35) hue-rotate(215deg) saturate(2.2)}
.view-photo .photo-dark,:root[data-theme=dark] .view-photo .photo-light{display:none}
:root[data-theme=dark] .view-photo .photo-dark{display:block}
@media (prefers-color-scheme: dark){:root:not([data-theme]) .view-photo .photo-dark{display:block}:root:not([data-theme]) .view-photo .photo-light{display:none}}
:root[data-theme=green] .backdrop,:root[data-theme=green] .view-photo{display:none}
/* Each family of views has its own scene: its photo and the hue its colour fields start from, so views differ while they
   share one language. DH-1999: --hue-turn is the share of that hue, and of the scroll's travel, a palette takes. */
.backdrop{filter:hue-rotate(calc(var(--scene-hue,0deg) * var(--hue-turn)))}
.backdrop[data-scene=trails]{--scene-hue:30deg}.backdrop[data-scene=tunnel]{--scene-hue:-50deg}.backdrop[data-scene=prism]{--scene-hue:150deg}.backdrop[data-scene=dancer]{--scene-hue:-25deg}.backdrop[data-scene=horizon]{--scene-hue:60deg}
/* Scroll-driven motion, only where the browser has scroll timelines and the person has not asked for reduced motion:
   a chromatic progress line under the top bar, the photo sinking and blurring away, the title splitting into colour
   fringes as it leaves, the colour fields rising at their own speeds while their hue travels the spectrum, the light
   streaks stretching, and cards, opted-in blocks (.reveal), every view's panels and a task's detail sections rising
   as they enter, readable from their first line, done 200 px in or once fully in, whichever comes first. The Step graph's panel is left out:
   a transform on it would pin its fixed step card to the panel instead of the window. The panel selector counts one
   class, so a view's own later panel effect (Help's focus, Metrics' compare split) still wins. */
@keyframes hb-grow{to{transform:scaleX(1)}}
@keyframes hb-photo{to{transform:translate3d(0,90px,0) scale(1.08);filter:blur(10px) saturate(1.4);opacity:0}}
@keyframes hb-split{to{text-shadow:-6px 0 var(--ca-1),6px 0 var(--ca-2);opacity:.3}}
@keyframes hb-hue{from{filter:hue-rotate(calc(var(--scene-hue,0deg) * var(--hue-turn)))}to{filter:hue-rotate(calc((var(--scene-hue,0deg) + 80deg) * var(--hue-turn)))}}
@keyframes hb-rise-1{to{transform:translate3d(0,-16vmax,0)}}
@keyframes hb-rise-3{to{transform:translate3d(0,-34vmax,0)}}
@keyframes hb-stretch{to{transform:scaleX(1.7)}}
@keyframes hb-reveal{from,to{transform-origin:top}from{transform:translate3d(0,22px,0) scale(.985)}}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){
:where(:root:not([data-theme=green])) .topbar::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--chroma);transform-origin:0 50%;transform:scaleX(0);animation:hb-grow linear both;animation-timeline:scroll(root)}
:where(:root:not([data-theme=green])) .view-photo{animation:hb-photo linear both;animation-timeline:scroll(root);animation-range:0 380px}
:where(:root:not([data-theme=green])) .main>h1,:where(:root:not([data-theme=green])) .board-col>h1,:where(:root:not([data-theme=green])) .help>h1{animation:hb-split linear both;animation-timeline:scroll(root);animation-range:0 240px}
:where(:root:not([data-theme=green])) .backdrop{animation:hb-hue linear both;animation-timeline:scroll(root)}
:where(:root:not([data-theme=green])) .aura-1{animation:hb-drift var(--drift) steps(64) calc(var(--drift-at,0s) - var(--lag,0s)) infinite alternate,hb-rise-1 linear both;animation-timeline:auto,scroll(root);animation-composition:replace,add}
:where(:root:not([data-theme=green])) .aura-3{animation:hb-drift var(--drift) steps(64) calc(var(--drift-at,0s) - var(--lag,0s)) infinite alternate,hb-rise-3 linear both;animation-timeline:auto,scroll(root);animation-composition:replace,add}
:where(:root:not([data-theme=green])) .streaks{animation:hb-streak 38s steps(38) var(--drift-at,0s) infinite alternate,hb-stretch linear both;animation-timeline:auto,scroll(root);animation-composition:replace,add}
:where(:root:not([data-theme=green])) .backdrop[data-still] .aura-1{animation:hb-rise-1 linear both;animation-timeline:scroll(root);animation-composition:add}
:where(:root:not([data-theme=green])) .backdrop[data-still] .aura-3{animation:hb-rise-3 linear both;animation-timeline:scroll(root);animation-composition:add}
:where(:root:not([data-theme=green])) .backdrop[data-still] .streaks{animation:hb-stretch linear both;animation-timeline:scroll(root);animation-composition:add}
:where(:root:not([data-theme=green])) .card,:where(:root:not([data-theme=green])) .entry,:where(:root:not([data-theme=green])) .needs-list li,:where(:root:not([data-theme=green])) .reveal,:where(:root:not([data-theme=green])) .panel:where(:not(.graph-section)),:where(:root:not([data-theme=green])) .task-pane .detail>section{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0% entry min(200px,100%)}
}}
.app{position:relative;z-index:1;display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;background:var(--glass);border-right:1px solid var(--glass-line);-webkit-backdrop-filter:blur(var(--blur-glass)) saturate(1.5);backdrop-filter:blur(var(--blur-glass)) saturate(1.5);padding:18px 12px 14px;display:flex;flex-direction:column;gap:18px}
:root[data-theme=green] .sidebar{background:var(--band);color:var(--band-text);color-scheme:dark;--text:var(--band-text);--muted:var(--band-muted);--accent:var(--band-text);--accent-soft:var(--band-soft);--panel:var(--band);--panel-2:var(--band-soft);--glass:var(--band);--glass-2:var(--band-soft);--glass-line:var(--band-line);--chroma-soft:var(--band-soft);--badge-bg:var(--band-line);--line:var(--band-line)}
.brand{display:flex;flex:none;overflow-wrap:anywhere;align-items:center;gap:9px;padding:0 8px;font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;letter-spacing:-.01em;color:var(--brand);background:var(--brand-text);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
@media (forced-colors: active){.brand{background:none;-webkit-text-fill-color:currentColor}}
.brand-mark{object-fit:contain;flex:none;width:24px;height:24px}
.brand-row{display:flex;flex:none;align-items:center;justify-content:space-between;gap:var(--space-1)}
.brand-row .brand{flex:1 1 auto;min-width:0}
.fold-button{display:none;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--radius-sm);background:transparent;color:var(--muted);cursor:pointer}
.fold-button:hover{background:var(--glass-2);color:var(--text)}
@property --menu-names{syntax:'<number>';inherits:true;initial-value:1}
/* Folded, the menu is a 64 px strip of the logo mark and the link icons; a count sits as a small mark on its
   icon. Font size 0 hides the words but keeps them as the links' names. */
@media (min-width:761px){.fold-button{display:inline-flex}
:root[data-menu=folded] .app{grid-template-columns:64px minmax(0,1fr)}
:root[data-menu=folded] .sidebar{padding-inline:8px}
:root[data-menu=folded] .brand-row{flex-direction:column;gap:var(--space-2);width:47px}
:root[data-menu=folded] .brand{gap:0;padding:0;font-size:0}
:root[data-menu=folded] .fold-button .icon{transform:scaleX(-1)}
:root[data-menu=folded]:not([data-menu-moving]) :is(${FOLD_HIDES}){display:none}
:root[data-menu=folded] :is(${FOLD_LINKS}){position:relative}
:root[data-menu=folded]:not([data-menu-moving]) :is(${FOLD_LINKS}){justify-content:center;gap:0;padding-inline:0;font-size:0}
:root[data-menu=folded] .nav-cue{position:absolute;top:-2px;right:-2px;margin:0;padding:0 var(--space-1)}
/* The logo row keeps the strip's content width (64 px less padding and border), so the logo stays put while the
   strip narrows. While it folds, the names (their line height and colour follow --menu-names from 1 to 0) and the parts
   it hides stay, clipped and fading, with each icon at its folded place. */
:root[data-menu-moving] .sidebar{overflow-x:hidden}
:root[data-menu-moving] :is(.brand,${FOLD_LINKS}){white-space:nowrap}
:root[data-menu-moving] :is(.brand,${FOLD_HIDES}){overflow:hidden}
:root[data-menu-moving] :is(${FOLD_LINKS}){-webkit-text-fill-color:color-mix(in srgb,currentcolor calc(var(--menu-names) * 100%),transparent);line-height:calc(1.5 * var(--menu-names))}
:root[data-menu-moving] :is(${FOLD_LINKS}) svg{flex:none}
:root[data-menu=folded][data-menu-moving] :is(${FOLD_LINKS}){padding-left:16px}
:root[data-menu-moving] .fold-button .icon{transition:transform .2s var(--ease)}}
.side-body{display:contents}
.menu-button{display:none;align-items:center;gap:6px;min-height:36px;padding:4px 12px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel);color:var(--text);font:inherit;font-weight:600;cursor:pointer}
.project-switcher{display:flex;flex-direction:column;gap:5px;padding:0 4px;font-size:var(--text-xs);font-weight:var(--weight-strong);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.project-switcher select{width:100%;padding:7px 9px;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass-2);color:var(--text);font:inherit;font-size:var(--text-sm);font-weight:var(--weight-text);text-transform:none;letter-spacing:0}
.sections{display:flex;flex-direction:column;gap:2px}
.section-link{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:var(--radius);color:var(--muted);text-decoration:none;font-weight:var(--weight-text);transition:background .2s,color .2s}
.section-link .icon{flex:none;width:16px;height:16px}
a.section-link:hover{background:var(--glass-2);color:var(--text)}
.section-link.on{background:var(--chroma-soft);color:var(--text);font-weight:var(--weight-strong);box-shadow:inset 2px 0 0 var(--chroma-2)}
.section-link.on .icon{color:var(--accent)}
/* DH-1929: a menu entry's cue sits at the row's end: a count pill in the shared badge fill, or the shared live dot. */
.nav-cue{margin-left:auto;padding:calc(var(--space-1) / 2) var(--space-2);border-radius:var(--radius-pill);background:var(--badge-bg);color:var(--accent);font-size:var(--text-xs);font-weight:var(--weight-strong);line-height:1.4;white-space:nowrap;font-variant-numeric:tabular-nums}
.nav-cue-dot{background:none}
.nav-cue-dot>[aria-hidden]{display:inline-flex;align-items:center;gap:var(--space-1)}
.nav-cue.off{color:var(--muted);font-weight:inherit}
.nav-cue.amber{background:var(--warn-bg);color:var(--warn)}
.side-heading{margin:0 0 6px;padding:0 10px;font-size:var(--text-xs);text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.nav-scope{margin:var(--space-2) 0 0;padding:0 10px;font-size:var(--text-xs);color:var(--muted);overflow-wrap:anywhere}
.menu{display:flex;flex-direction:column;gap:2px}
.menu-link{padding:6px 10px;border-radius:var(--radius-sm);color:var(--accent);text-decoration:none;word-break:break-word}
.menu-link:hover{background:var(--panel-2)}
/* DH-1844: the footer stays pinned to the bottom of the sidebar while the views above it scroll. DH-1999: its glass tint
   lies on the opaque ground, without a blur, so no menu entry shows through it. */
.side-foot{position:sticky;bottom:0;z-index:1;margin-top:auto;padding-top:12px;border-top:1px solid var(--glass-line);background:linear-gradient(var(--glass),var(--glass)),var(--bg);display:flex;flex-direction:column;gap:2px;font-size:var(--text-sm)}
.foot-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}
.address{padding:4px 10px;color:var(--muted);font:var(--text-xs) var(--font-mono)}
.sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.stage-name{position:relative}
.foot-link,.console-link{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:var(--radius-sm);color:var(--muted);text-decoration:none;font-weight:var(--weight-text)}
.foot-link:hover,.console-link:hover{background:var(--panel-2);color:var(--text)}
.ext{font-size:var(--text-xs)}
.foot-link.on{background:var(--accent-soft);color:var(--accent)}
.content{display:flex;flex-direction:column;min-width:0}
/* Out of sight until the keyboard reaches it; the line of a page being left lies over everything. */
.skip-link{position:fixed;z-index:5;top:var(--space-2);left:var(--space-2);padding:var(--space-2) var(--space-3);border:0;border-radius:var(--radius-sm);background:var(--panel);color:var(--accent);box-shadow:var(--shadow);font:inherit;font-weight:var(--weight-strong)}
.skip-link:not(:focus){transform:translateY(-200%)}
.main:focus{outline:none;box-shadow:none}
.page-loading{position:fixed;z-index:6;top:0;left:0;right:0;border-radius:0}
.page-loading[hidden]{display:none}
.phone-place{display:none}
.topbar{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:flex-end;gap:12px;padding:12px clamp(20px,3vw,32px);background:var(--glass);border-bottom:1px solid var(--glass-line);-webkit-backdrop-filter:blur(var(--blur-glass)) saturate(1.5);backdrop-filter:blur(var(--blur-glass)) saturate(1.5)}
.breadcrumb{margin:0 auto 0 0;color:var(--muted);overflow-wrap:anywhere}
.breadcrumb a{color:var(--muted);text-decoration:none}
.breadcrumb [aria-current]{color:var(--text);font-weight:600}
.counters{display:flex;flex-wrap:wrap;gap:8px}
${HOST_LOAD_STYLE}
.counter-link{display:inline-flex;border-radius:var(--radius-pill);text-decoration:none}
.counter-link:hover .counter{border-color:var(--accent)}
.theme-switch{display:flex;margin:8px 0 0;padding:2px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2)}
.theme-switch button{flex:1 1 0;min-width:0;padding:2px 4px;border:0;border-radius:var(--radius-pill);background:transparent;color:var(--muted);font:inherit;font-size:var(--text-xs);font-weight:var(--weight-strong);cursor:pointer}
.theme-switch button:hover{color:var(--text)}
.theme-switch button[aria-pressed=true]{background:var(--chroma-soft),var(--panel);color:var(--text);box-shadow:var(--shadow)}
.theme-switch button:focus-visible{outline:2px solid var(--accent);outline-offset:1px;border-radius:var(--radius-pill)}
.counter{display:inline-flex;align-items:center;justify-content:flex-end;font-variant-numeric:tabular-nums;gap:6px;padding:2px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass);font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--muted);white-space:nowrap}
.counter::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.counter.running{color:var(--accent)}
/* A figure that changes moves no word beside it. The words of a counter stand at its right end, with room for two
   digits before them; a figure between words has a slot of its own. */
.counter::before,.counter>.live-dot{margin-right:auto}
.counter.running,.counter.paused,.counter-link:last-child .counter{min-width:calc(var(--words) + var(--around))}
/* --around is the padding, the line and the dot of a counter; on a narrow window only a running one has a dot. */
.counter{--words:10.2ch;--around:35px}.counter.running{--words:6.5ch}.counter.paused{--words:8.6ch}
.topbar .fig{display:inline-block;min-width:2ch;text-align:right;font-variant-numeric:tabular-nums}
.topbar .load-values .fig{min-width:3ch}
.counter.unread{color:var(--muted)}
.dash{color:var(--muted);cursor:help}
details.more{margin:0 0 14px}
details.more>summary{cursor:pointer;color:var(--muted);font-size:var(--text-sm);width:max-content}
details.more[open]>summary{margin-bottom:var(--space-2)}
.release-banner{margin:0;padding:10px clamp(20px,3vw,32px);background:var(--warn-bg);color:var(--warn);border-bottom:1px solid var(--line);font-weight:600}
.release-banner code{font:var(--text-sm) var(--font-mono);overflow-wrap:anywhere}
.release-banner .control{margin-left:4px}
#release-banner{display:flex;flex-wrap:wrap;align-items:center;gap:0 var(--space-3);padding-block:var(--space-1)}
#release-banner .control{margin:0}
#release-banner summary{min-height:32px;align-content:center;cursor:pointer}
#release-banner details[open]{flex-basis:100%;padding-bottom:var(--space-2)}
.stop-button{padding:4px 10px;border:0;border-radius:var(--radius-sm);background:none;color:var(--muted);font:inherit;font-size:var(--text-xs);font-weight:var(--weight-text);cursor:pointer}
.stop-button:hover{background:var(--panel-2);color:var(--text)}
.stop-status{padding:0 10px;color:var(--muted)}
.stop-status:empty{display:none}
.counter.amber{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.main{position:relative;isolation:isolate;padding:clamp(24px,3vw,40px);width:100%;min-width:0;overflow-wrap:anywhere}
th{overflow-wrap:normal}
td{overflow-wrap:break-word}
td .task-link{white-space:nowrap;overflow-wrap:normal}
h1{font-size:var(--text-xl);line-height:1.2;letter-spacing:-.02em;font-weight:var(--weight-title);margin:0 0 var(--space-3);text-shadow:-.5px 0 var(--ca-1),.5px 0 var(--ca-2)}
h2{font-size:var(--text-lg);font-weight:var(--weight-strong);letter-spacing:-.005em;margin:0 0 10px}
h3{font-size:var(--text-md)}
.badge{display:inline-block;margin-left:var(--space-2);padding:calc(var(--space-1) / 2) var(--space-2);border-radius:var(--radius-pill);background:var(--badge-bg);color:var(--accent);font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:0;vertical-align:middle}
/* DH-1880: the shared parts. Each takes its size, weight, spacing and corners from the tokens only; the helpers in
   src/ui-components.mjs write their markup (docs/designs/ui-design-system.md, Parts). */
.panel{margin:0 0 var(--space-5);padding:var(--space-4) var(--space-5);background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.panel>h2{margin:0 0 var(--space-3);font-size:var(--text-lg);font-weight:var(--weight-strong)}
.label{display:block;margin:0 0 var(--space-1);font-size:var(--text-xs);font-weight:var(--weight-strong);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.tabs{display:flex;flex-wrap:wrap;gap:var(--space-1);margin:0 0 var(--space-4);border-bottom:1px solid var(--glass-line)}
.tab{padding:var(--space-2) var(--space-3);border-radius:var(--radius-sm) var(--radius-sm) 0 0;color:var(--muted);font-size:var(--text-sm);font-weight:var(--weight-strong);text-decoration:none}
.tab:hover{background:var(--glass-2);color:var(--text)}
.tab[aria-current=page]{color:var(--text);box-shadow:inset 0 -2px 0 var(--accent)}
.task-link{font-size:var(--text-sm);font-weight:var(--weight-strong)}
.lead{color:var(--muted);margin:0 0 22px}
/* DH-1463, DH-1846: a section's manual link (howLink) is one quiet round "?" that follows its heading as a sibling, so the
   heading shrinks to its text and the mark sits beside it; the task pane places the mark at its title itself. */
.how-link{display:inline-flex;flex:none;align-items:center;justify-content:center;width:1.6em;height:1.6em;margin-left:var(--space-2);border:1px solid var(--glass-line);border-radius:var(--radius-pill);color:var(--muted);font-size:var(--text-xs);font-weight:var(--weight-strong);line-height:1;letter-spacing:0;white-space:nowrap;text-decoration:none;vertical-align:middle}
.how-link:hover{border-color:var(--accent);color:var(--accent)}
/* DH-1915: such a heading leaves room on its line for the mark (19.2px), the margin before it (8px) and the widest flex
   gap it sits in (12px in a card's heading), so a heading that takes two lines on a phone keeps its mark beside it. */
:is(h1,h2,h3):not(.pane-title):has(+.how-link){display:inline-block;max-width:calc(100% - 40px)}
.panel:has(>h2:first-child+.how-link){flex-flow:row wrap;align-items:baseline}
.panel:has(>h2:first-child+.how-link)>:not(h2:first-child,.how-link){flex-basis:100%;min-width:0}
.crumb{font-size:var(--text-sm);color:var(--muted);margin:0 0 14px}
.crumb a{text-decoration:none;font-weight:var(--weight-strong)}
.needs-you{margin:0 0 28px;padding:18px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.needs-you h2{font-size:var(--text-xl);color:var(--text);margin-bottom:14px}
.needs-list{list-style:none;margin:0;padding:0;column-width:340px;column-gap:14px}
.needs-list li{display:flex;flex-direction:column;gap:3px;margin:0 0 14px;break-inside:avoid;padding:14px 16px;background:var(--glass-2);border:1px solid var(--glass-line);border-left:3px solid var(--warn);border-radius:var(--radius);box-shadow:var(--shadow)}
.needs-task{font-weight:700;text-decoration:none}
.needs-outcome{font-weight:var(--weight-strong)}
.needs-why{color:var(--muted);font-size:var(--text-md)}
.chat-note{margin:14px 0 0;font-size:var(--text-sm);color:var(--muted)}
.ledger-more{margin:0 0 18px;color:var(--muted);font-size:var(--text-xs)}
.ledger-more>summary,.fold>summary{cursor:pointer;color:var(--muted)}
.fold>summary{margin:var(--space-2) 0;font-size:var(--text-sm)}
.empty{color:var(--muted)}
.empty-state{margin:0;padding:var(--space-6) var(--space-5);border:1px dashed var(--glass-line);border-radius:var(--radius-lg);background:var(--glass);color:var(--muted);text-align:center}
.is-loading{opacity:.6;cursor:progress;pointer-events:none;animation:hb-loading 1.4s steps(5) infinite}
@keyframes hb-loading{50%{opacity:.35}}
/* DH-1682: the shared signs of work happening now; reduced motion stops every animation, the words and clocks stay. */
.live-dot{display:inline-block;flex:none;width:7px;height:7px;border-radius:50%;background:currentColor;animation:hb-pulse 1.6s steps(6) infinite}
@keyframes hb-pulse{50%{opacity:.35;transform:scale(.75)}}
.counter:has(.live-dot)::before{content:none}
.attention{animation:hb-attention 1.2s ease-out 1}
@keyframes hb-attention{from{box-shadow:0 0 0 0 var(--warn)}to{box-shadow:0 0 0 8px transparent}}
.waiting-bar{display:block;height:3px;border-radius:var(--radius-pill);background:linear-gradient(90deg,transparent,var(--chroma-1),var(--chroma-3),transparent) no-repeat var(--accent-soft);background-size:40% 100%;animation:hb-slide 1.2s steps(9) infinite}
@keyframes hb-slide{from{background-position:-100% 0}to{background-position:200% 0}}
/* DH-1686: a place still reading its data: the bar over one line with its clock and its countdown. */
.waiting{margin:0 0 12px}.waiting>p{margin:6px 0 0}.waiting time{font-variant-numeric:tabular-nums}
/* DH-1765: one sign per run verdict or step state (src/ui-components.mjs sign); its state class sets --sign and --sign-bg. */
.sign-done,.sign-running{--sign:var(--done);--sign-bg:var(--done-bg)}
.sign-paused{--sign:var(--warn);--sign-bg:var(--warn-bg)}
.sign-failed{--sign:var(--trouble-text);--sign-bg:var(--trouble-bg)}
.sign-stopped,.sign-skipped,.sign-not-yet{--sign:var(--muted);--sign-bg:var(--panel-2)}
.sign{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:var(--radius-pill);background:var(--sign-bg);color:var(--sign);font-size:var(--text-xs);font-weight:var(--weight-strong);white-space:nowrap;vertical-align:1px}
.sign-icon{flex:none;min-width:14px;text-align:center;font-weight:700;color:var(--sign)}
:is(.sign-running .sign-icon,.sign-icon.sign-running){display:inline-block;animation:hb-pulse 1.6s steps(6) infinite}
@media (prefers-reduced-motion: reduce){.is-loading,.live-dot,.attention,.waiting-bar,.aura,.streaks,:is(.sign-running .sign-icon,.sign-icon.sign-running){animation:none}}
@media (prefers-reduced-motion: reduce){.card,.card::after{transition:none}.card:hover{transform:none}}
[data-stage=IDEA]{--dot:var(--stage-idea)}[data-stage=REFINING]{--dot:var(--stage-refining)}[data-stage=READY]{--dot:var(--stage-ready)}[data-stage=IMPLEMENTING]{--dot:var(--stage-implementing)}[data-stage=REVIEW]{--dot:var(--stage-review)}[data-stage=VERIFY]{--dot:var(--stage-verify)}[data-stage=ACCEPTANCE]{--dot:var(--stage-acceptance)}[data-stage=DONE]{--dot:var(--stage-done)}[data-stage=CLOSED]{--dot:var(--stage-closed)}
.card-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.card{position:relative;overflow:hidden;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:12px 14px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi);transition:box-shadow .25s var(--ease),border-color .25s,transform .25s var(--ease)}
.card::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(105deg,transparent 35%,var(--sheen) 50%,transparent 65%);transform:translateX(-110%);transition:transform .7s var(--ease)}
.card:hover{box-shadow:var(--lift),var(--glow);border-color:color-mix(in srgb,var(--accent) 45%,transparent);transform:translateY(-1px)}
.card:hover::after{transform:translateX(110%)}
.card .task-link{order:1;text-decoration:none}
.card .claimant{order:2;margin-left:auto;min-width:0;font-size:var(--text-xs);color:var(--muted);overflow-wrap:anywhere}
.card .task-title{order:3;flex:1 1 100%;font-weight:var(--weight-text);line-height:1.4}
.card .stage-tag{order:4;padding:1px 8px;border-radius:var(--radius-pill);background:var(--glass-2);font-size:var(--text-xs);color:var(--muted)}
.detail{max-width:960px;display:flex;flex-direction:column;gap:16px}
.detail section{margin:0;padding:16px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.detail h2{margin-bottom:10px}
.detail p{margin:0;white-space:pre-line}
.criteria,.findings,.advice,.history{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.criteria li,.history li{padding:9px 12px;background:var(--glass-2);border-radius:var(--radius)}
.finding,.advice-item{padding:10px 12px;background:var(--glass-2);border-radius:var(--radius)}
.finding .severity,.advice-item .severity{display:inline-block;padding:0 8px;margin-right:8px;border-radius:var(--radius-pill);background:var(--warn-bg);font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--warn)}
.history .type{font-weight:var(--weight-strong);margin-right:8px}
.history .who,.history .outcome{color:var(--muted);font-size:var(--text-sm)}
.timeline{list-style:none;margin:0;padding:0}
.tl-stage{position:relative;padding:0 0 12px 22px;border-left:2px solid var(--line);margin-left:6px}
.tl-stage:last-child{padding-bottom:0}
.tl-stage::before{content:"";position:absolute;left:-7px;top:3px;width:12px;height:12px;border-radius:50%;background:var(--dot)}
.tl-heading{margin:0 0 6px;font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:.04em;color:var(--dot)}
.tl-entries{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.tl-entry{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;padding:6px 10px;background:var(--glass-2);border-radius:var(--radius-sm);overflow-wrap:anywhere}
.tl-entry .type{font-weight:var(--weight-strong)}
.tl-entry .who,.tl-entry .outcome{color:var(--muted);font-size:var(--text-sm)}
.tl-entry .who:last-child{margin-left:auto}
.tl-entry.mark{background:var(--accent-soft);border-left:3px solid var(--accent)}
.all-receipts{margin-top:12px}
.all-receipts summary{cursor:pointer;color:var(--muted);font-size:var(--text-sm);margin-bottom:8px}
.detail.wide{max-width:1100px}
.stage-tag{display:inline-block;padding:1px 8px;border-radius:var(--radius-pill);background:var(--panel-2);font-size:var(--text-xs);color:var(--muted)}
.entries .card-list{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.entries .card-list:has(.entry){grid-template-columns:repeat(auto-fill,minmax(440px,1fr));align-items:start}
.entries h2 .badge{margin-left:8px}
.entry{padding:14px 16px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius);box-shadow:var(--shadow),var(--glass-hi)}
.entry-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:var(--text-md)}
.entry-option{margin:10px 0 12px;font-size:var(--text-lg);font-weight:var(--weight-strong);white-space:normal}
.facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 14px;margin:0 0 10px;font-size:var(--text-md)}
.facts dt{color:var(--muted)}.facts dd{margin:0}
.evidence{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;font-size:var(--text-md)}
.evidence li{padding:8px 12px;background:var(--glass-2);border-radius:var(--radius)}
.evidence .when,.evidence .who{color:var(--muted);font-size:var(--text-xs)}
.stage-tag.flag{background:var(--warn-bg);color:var(--warn)}
.source-problems{list-style:none;margin:0 0 12px;padding:0;display:flex;flex-direction:column;gap:6px}
.source-problem{padding:10px 12px;background:var(--warn-bg);color:var(--warn);border-radius:var(--radius)}
.stable{margin:0 0 20px;font-size:var(--text-sm);color:var(--muted)}
.help-inner{padding:22px 26px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}

.help>h2{margin:22px 0 6px}
.help p{margin:0 0 10px;color:var(--muted)}
.help ul,.help ol{padding-left:20px;color:var(--muted)}
.help dt{margin:12px 0 2px}
.help dd{margin:0;color:var(--muted)}
.help code{background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius-sm);padding:1px 6px;color:var(--text);font:var(--text-sm) var(--font-mono)}
/* DH-1999: a low, wide window gets a tighter menu, so every entry fits above the footer at 674 px. */
@media (max-height:760px) and (min-width:761px){.sidebar{gap:12px;padding-top:14px;padding-bottom:10px}.section-link{padding-block:4px}.foot-link,.console-link{padding-block:3px}}
/* DH-1844: below 760 px the sidebar (only the menu button there) and the top bar share one sticky header row; the menu
   opens over the page. The sidebar's glass is on ::before, as a backdrop-filter or overflow on the sidebar itself would
   hold the fixed menu inside it. */
@media (max-width:760px){.app{--bar:52px;grid-template-columns:auto minmax(0,1fr);align-content:start}.content{display:contents}.release-banner,.main{grid-column:1/-1}.sidebar{z-index:3;height:var(--bar);overflow:visible;border-right:0;border-bottom:1px solid var(--glass-line);padding:0 0 0 14px;flex-direction:row;align-items:center;background:none;-webkit-backdrop-filter:none;backdrop-filter:none}.sidebar::before{content:"";position:absolute;inset:0;z-index:-1;background:var(--glass);-webkit-backdrop-filter:blur(var(--blur-glass)) saturate(1.5);backdrop-filter:blur(var(--blur-glass)) saturate(1.5)}.menu-button{display:inline-flex}.project-switcher{padding:0}.side-body{display:none;position:fixed;top:var(--bar);right:0;bottom:0;left:0;overflow:auto;flex-direction:column;gap:14px;padding:14px;background:linear-gradient(var(--glass),var(--glass)),var(--bg)}.sidebar.open .side-body{display:flex}.section-link,.foot-link,.console-link,.menu-link,#project-switcher{min-height:32px}.task-link{display:inline-flex;align-items:center;min-height:32px}.fold>summary,details.more>summary{min-height:32px;align-content:center}.topbar{min-height:var(--bar);flex-wrap:nowrap;padding:0 14px 0 10px}.breadcrumb{display:none}.counters{flex:none;flex-wrap:nowrap;gap:6px}.counter::before{content:none}.main{padding:20px 18px}.view-photo{left:0;width:auto;height:210px;-webkit-mask-image:linear-gradient(to bottom,#000 30%,transparent);mask-image:linear-gradient(to bottom,#000 30%,transparent)}.view-photo img{opacity:calc(var(--photo-opacity) * .55)}.view-photo::after{background:var(--photo-veil-phone)}.help-inner{padding:16px}.doc{padding:16px}}
@media (max-width:760px){
  /* The project's name under the header row, clear of the Updated pill at its right; a tap opens the menu at the list. */
  .phone-place{position:relative;z-index:1;grid-column:1/-1;justify-self:start;display:flex;align-items:center;gap:var(--space-1);max-width:calc(100% - 140px);min-height:32px;padding:0 var(--space-1) 0 18px;border:0;background:none;color:var(--text);font:inherit;font-size:var(--text-sm);font-weight:var(--weight-strong);cursor:pointer}
  .phone-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .phone-place+.main{padding-top:var(--space-2)}
  .phone-place+.main .view-photo{top:-32px}
  .how-link{position:relative}
  .how-link::after{content:"";position:absolute;inset:-8px}
  .counters:has(.dash,.upgrading,.aged,.paused){flex:0 1 auto;min-width:0;justify-content:flex-end;flex-wrap:wrap;row-gap:3px}
  .counter-link{min-width:0}
  .counter.running{white-space:normal;flex-wrap:wrap;row-gap:0}
  .counter:not(.running){--around:22px}
}
@media (max-width:480px){.sidebar{padding-left:6px}.menu-button{padding:4px 6px;gap:3px}.topbar{padding:0 6px}.counters{gap:3px}.counter{padding:2px 4px;gap:3px;--around:20px}.counter:not(.running){--around:10px}}
/* So narrow a window has no room to keep free. */
@media (max-width:359px){.counter{--words:0px!important}}
/* DH-1859: Green stays as it was. Each shared rule the Chromatic look restyled gets its earlier values back under Green;
   :where() keeps the specificity of the rule it restores, so a view's own style still wins as before. */
:where(:root[data-theme=green]) h1{font-size:22px;line-height:1.25;letter-spacing:-.015em;font-weight:650;margin:0 0 var(--space-3);text-shadow:none}
:where(:root[data-theme=green]) button.control{border-color:var(--accent);background:var(--accent);color:var(--panel);box-shadow:none;transition:none}
:where(:root[data-theme=green]) button.control:hover{filter:none;box-shadow:none}
:where(:root[data-theme=green]) .app{position:static;z-index:auto}
:where(:root[data-theme=green]) .sidebar,:where(:root[data-theme=green]) .topbar{-webkit-backdrop-filter:none;backdrop-filter:none}
:where(:root[data-theme=green]) .brand{background:none;-webkit-background-clip:border-box;background-clip:border-box;-webkit-text-fill-color:currentColor}
:where(:root[data-theme=green]) .project-switcher select{border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel)}
:where(:root[data-theme=green]) .section-link{border-radius:var(--radius-sm);transition:none}
:where(:root[data-theme=green]) a.section-link:hover{background:var(--panel-2)}
:where(:root[data-theme=green]) .section-link.on{background:var(--accent-soft);color:var(--accent);box-shadow:none}
:where(:root[data-theme=green]) .section-link.on .icon{color:inherit}
:where(:root[data-theme=green]) .side-foot{border-top:1px solid var(--line)}
:where(:root[data-theme=green]) .topbar{z-index:1;background:var(--panel);border-bottom:1px solid var(--line)}
:where(:root[data-theme=green]) .theme-switch{border:1px solid var(--line);background:var(--panel-2)}
:where(:root[data-theme=green]) .theme-switch button{padding:2px 10px}
:where(:root[data-theme=green]) .theme-switch button[aria-pressed=true]{background:var(--panel)}
:where(:root[data-theme=green]) .counter{border:1px solid var(--line);background:var(--panel)}
:where(:root[data-theme=green]) .main{padding:clamp(20px,3vw,32px);position:static;isolation:auto}
:where(:root[data-theme=green]) .needs-you{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
:where(:root[data-theme=green]) .needs-list li{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--warn)}
:where(:root[data-theme=green]) .empty-state{border:1px dashed var(--line);border-radius:var(--radius);background:var(--panel)}
:where(:root[data-theme=green]) .waiting-bar{background-image:linear-gradient(90deg,transparent,var(--accent),transparent)}
:where(:root[data-theme=green]) .card{background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);transition:box-shadow .15s,border-color .15s;position:static;overflow:visible}
:where(:root[data-theme=green]) .card::after{content:none}
:where(:root[data-theme=green]) .card:hover{box-shadow:var(--lift);border-color:var(--accent);transform:none}
:where(:root[data-theme=green]) .card .stage-tag{background:var(--panel-2)}
:where(:root[data-theme=green]) .detail section,:where(:root[data-theme=green]) .help-inner{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
:where(:root[data-theme=green]) .criteria li,:where(:root[data-theme=green]) .history li,:where(:root[data-theme=green]) .finding,:where(:root[data-theme=green]) .advice-item,:where(:root[data-theme=green]) .tl-entry,:where(:root[data-theme=green]) .evidence li{background:var(--panel-2)}
:where(:root[data-theme=green]) .entry{background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow)}
@media (max-width:760px){:where(:root[data-theme=green]) .main{padding:18px}}
${REST_STYLE}
`;

// DH-1259, DH-1271: one project gets the labelled dropdown too, as in the mockups; options carry the name only.
// DH-1440: a view that does not keep its place on a switch opens Tasks. DH-1284, DH-1737: All projects, first for any
// number of projects, opens Live of all of them (DH-2947).
function switcher(projects, current, view, views, all) {
  const target = (p) => `/p/${encodeURIComponent(p.key)}/${views.some((v) => v.keepOnSwitch && v.id === view) ? view : 'tasks'}`;
  const options = projects.map((p) => `<option value="${escape(target(p))}"${!all && p === current ? ' selected' : ''}>${escape(p.name)}</option>`).join('');
  const every = `<option value="/live"${all ? ' selected' : ''}>All projects</option>`;
  return `<label class="project-switcher"><span>Project</span><select id="project-switcher" aria-label="Project" onchange="if(this.value)location.assign(this.value)">${every}${options}</select></label>`;
}

// DH-1259: the nav reads in the mockup order (NAV_ORDER, src/ui-components.mjs); any other labelled view follows. Help and the Manual (DH-1462) sit in the footer.
// DH-1262 registers Tasks; DH-1440 folds Board and Backlog into Tasks, DH-1442 Connections.
// On All projects Live links `/live` and every other entry the first named project, which a line above them
// and each entry's title name (DH-2877).
const isOn = (v, view) => (v.on ?? [v.id]).includes(view);

// DH-2881: with reports connected (`reported`) Workflows leads to the runs on all systems, a page of All projects.
function nav(views, view, key, all, name, cues = {}, reported = false) {
  const listed = views.filter((v) => v.label && !['help', 'manual'].includes(v.id));
  const byId = new Map(listed.map((v) => [v.id, v]));
  const entries = [...NAV_ORDER.map((id) => byId.get(id)).filter(Boolean), ...listed.filter((v) => !NAV_ORDER.includes(v.id))];
  const ownPage = (v) => (all && v.id === 'live' ? '/live' : all && reported && v.id === 'workflows' ? ALL_RUNS.href : null);
  const first = all && entries.find((v) => !ownPage(v));
  return entries.map((v) => `${v === first ? `<p class="nav-scope">The views below open ${escape(name)}</p>\n` : ''}<a class="section-link${isOn(v, view) ? ' on' : ''}"${ownPage(v) ? '' : opens(all, name)} href="${ownPage(v) ?? `/p/${key}/${encodeURIComponent(v.id)}`}">${v.icon} ${escape(v.label)}${cues[v.id] ?? ''}</a>`).join('\n');
}
const opens = (all, name) => (all ? ` title="Opens ${escape(name)}"` : '');

// Amber counts tasks waiting for you. A live dot marks running work or an open landing.
const cue = (shown, said, cls = '') => `<span class="nav-cue${cls}" title="${said}"><span aria-hidden="true">${shown}</span><span class="sr-only">${said}</span></span>`;
const dot = (count, said) => cue(`<span class="live-dot"></span>${count || ''}`, said, ' nav-cue-dot');
export function navCues(project, running, landing = null) {
  const tasks = (outcomes) => new Set((project.needsYou ?? []).filter((i) => outcomes.includes(i.outcome)).map((i) => i.id)).size;
  const [ready, decide] = [tasks(['PO approval', 'Acceptance']), tasks(['Decision'])];
  const { count, old } = typeof running === 'number' ? { count: running } : running ?? {};
  const landingTasks = Array.isArray(landing) ? new Set(landing).size : null;
  const runs = Number.isInteger(count) && count > 0 && !old;
  const said = [runs && `${count} ${count === 1 ? 'run' : 'runs'} in progress`,
    landingTasks !== null && (landingTasks ? `${landingTasks} ${landingTasks === 1 ? 'task is' : 'tasks are'} landing` : 'A landing is open')].filter(Boolean);
  return {
    ...(ready > 0 && { tasks: cue(ready, `${ready} ${ready === 1 ? 'task waits' : 'tasks wait'} for your approval or acceptance`, ' amber') }),
    ...(decide > 0 && { decisions: cue(decide, `${decide} ${decide === 1 ? 'task waits' : 'tasks wait'} for your decision`, ' amber') }),
    // DH-2277: one Workflows dot while runs go or a landing is open; its number counts runs, its text joins both facts.
    ...(running?.off && !running.recorded && { workflows: cue('off', escape(running.off), ' off') }),
    ...(said.length && { workflows: dot(runs ? count : 0, said.join(' · ')) }),
  };
}

// DH-1430: polls the page's release route every 10 seconds and reloads once when the server has restarted (another boot
// id); a failed poll is ignored, as the server is down while it restarts. DH-1988: an answer carrying the newer-release
// banner adds it once before the main part, leaving the rest of the page as it is; insertAdjacentHTML runs no script.
export const reloadScript = (boot) => `(function(){var B=${JSON.stringify(String(boot)).replace(/</g, '\\u003c')},done=false;
setInterval(function(){fetch('/hb-ui/release').then(function(r){return r.json()}).then(function(j){if(done||!j||!j.boot)return;if(j.boot!==B){done=true;location.reload()}else if(typeof j.banner==='string'&&!document.getElementById('release-banner')){var m=document.querySelector('main.main');if(m)m.insertAdjacentHTML('beforebegin',j.banner)}},function(){})},10000);})();`;

// DH-1682: every `time.ticking` counts up each second from its datetime in the server's elapsed format (`duration`,
// serialised from src/ui-flow.mjs, so both agree); aria-live off keeps a clock in a status region from being read out
// every second. DH-2942: a clock drawn with its units joined to their numbers keeps them joined. DH-1686: every
// `time.countdown` (datetime `PT<n>S`) counts down from n seconds after the page loaded, as its refresh tag does, and
// stops at 0s.
const CLOCK_SCRIPT = `(function(){var duration=${duration},joined=${unitsJoined},loaded=Date.now();
function tick(){var t=document.querySelectorAll('time.ticking'),now=Date.now();for(var i=0;i<t.length;i++){var d=duration(now-Date.parse(t[i].getAttribute('datetime')));t[i].setAttribute('aria-live','off');if(d!==null)t[i].textContent=/\\u00a0/.test(t[i].textContent)?joined(d):d}
for(const flag of document.querySelectorAll('[data-old-at]')){if(now>Number(flag.getAttribute('data-old-at'))&&!flag.textContent)flag.textContent='Old · '}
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
// carries the restart token, and the Restart dashboard button and its status line only with an owned restart path.
// DH-1988: it also carries the command for the page's restart script, and `/hb-ui/release` answers it to open pages.
// DH-2877: one short line; the running release and the command are folded, the only way to restart where no button is.
export const releaseBanner = ({ running, active, command, token = '', owned = false }) => `<div class="release-banner" id="release-banner" role="status" data-restart-token="${escape(token)}" data-restart-command="${escape(command)}"><span>Release <code>${escape(active)}</code> is active${owned ? '' : '; restart hb ui to use it'}</span>${owned ? ` <button type="button" class="control" id="restart-button">Restart dashboard</button> <span id="restart-status" class="restart-status"></span>` : ''} <details><summary>Command</summary>This page runs release <code>${escape(running)}</code>. Restart it with <code>${escape(command)}</code></details></div>`;

// DH-1469: `running` is a count, or `{ error }` when Archon's run list cannot be read; DH-1579: `{ count, unread }` when
// some projects answered, the count with a muted mark whose hover names each unread project and why.
const unread = (why) => `Active runs are not counted: Archon's run list cannot be read (${why}). The next page load asks again`;
const partly = (list) => `Not counted: ${list.map((u) => `${u.name}, whose Archon run list cannot be read (${u.error})`).join('; ')}. The next page load asks again`;
// DH-2877: `old` names the lists older than two minutes; the count is then the last known one, with the oldest list's age.
const older = (list) => `Last known count. No newer run list from ${list.map((u) => `${u.name}, ${ageOf(u.ms)} old (${u.error})`).join('; ')}. The next page load asks again`;
// DH-1604: `{ count, paused }` adds a paused counter when any run is paused; a bare number is a count with none paused.
// DH-3077: `off` says why no run is counted (`recorded`: of projects opened by their address, DH-3071), and `away` names the projects whose runs are not.
// DH-3081: `elsewhere` counts the builds on other computers, which are known also where no run here is; they join the number.
// DH-3104: `unreadBacklogs` names the projects of which no such build can be known, so no zero stands for them.
// DH-1737: each counter links the part of Live (`live` is its address) that lists what it counts: agents at work, the
// landing, and the paused runs with what waits for a person (DH-3004). `runs` is the list of the runs where a page has its own.
function runningCounter(running, live, runs = `${live}#part-agents`) {
  const link = (html, to = runs) => `<a class="counter-link" href="${to}">${html}</a>`;
  const { count: here, landings, old, paused = 0, unread: some, error, why, off, recorded, away, elsewhere = 0, unreadBacklogs: blind } = typeof running === 'number' ? { count: running } : running ?? {};
  if (off && !elsewhere) return link(`<span class="counter running unread" title="${escape(off)}">${recorded ? 'runs not known' : 'runs off'}</span>`);
  const landing = landings > 0 ? link(`<span class="counter running">${landingLabel(landings)}</span>`, `${live}#part-landing`) : '';
  const known = Number.isInteger(here), count = elsewhere ? (known ? here : 0) + elsewhere : here;
  if (!Number.isInteger(count)) return link(`<span class="counter running unread">${dash(why ?? unread(error ?? 'no answer'))} runs</span>`) + landing;
  const beside = landing + (paused ? link(`<span class="counter paused">${paused} paused</span>`, `${live}#part-first`) : '');
  const unseen = blind?.length && `Builds on another computer are not counted: the backlog of ${blind.join(', ')} cannot be read`;
  if (unseen && !count) return link(`<span class="counter running unread" title="${escape(unseen)}">runs not known</span>`) + beside;
  const left = [elsewhere && !known && !off && (why ?? unread(error ?? 'no answer')), unseen, away?.length && `Not counted, in remote mode: ${away.join(', ')}`, some?.length && partly(some)].filter(Boolean);
  const mark = left.length ? ` <span class="dash" title="${escape(left.join('. '))}">partial</span>` : '';
  if (old) return link(`<span class="counter running unread aged" title="${escape(older(old))}"><span>${figures(runLabel(count))}${mark}${figures(`, list ${ageOf(Math.max(...old.map((u) => u.ms)))} old`)}</span></span>`) + beside;
  return link(`<span class="counter running">${count > 0 ? '<span class="live-dot" aria-hidden="true"></span>' : ''}${runLabel(count)}${mark}</span>`) + beside;
}

const ageOf = (ms) => {
  const min = Math.floor(ms / 60000);
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
};

// DH-2798: `{ ms }`, how long ago the shown backlog was last the newest; '' when it is not old.
function agedCounter(backlog) {
  if (!backlog) return '';
  return `<span class="counter aged" title="hb asks for newer changes in the background, then this page shows them"><span>Backlog ${figures(ageOf(backlog.ms))} old</span></span>`;
}

// DH-2783: a view asks to be loaded again with this tag in its content. For an address with a `#` Chrome takes the refresh
// as a jump within the page and requests nothing, so a script reloads after the tag's seconds and the tag is left to
// browsers without scripts. Leaving the page stops the timer, or the reload would cancel a link whose page answers late;
// a page the browser brings back from its cache waits again. DH-2898: waitingReload(false) holds the reload while a task
// is fetched, waitingReload(true) starts the wait anew.
const REFRESH_TAG = /<meta http-equiv="refresh" content="(\d+)">/g;
const reloadAfter = (seconds) => `<script id="waiting-reload">(() => {
  let timer;
  const wait = () => { timer = setTimeout(() => location.reload(), ${seconds * 1000}); };
  globalThis.waitingReload = (on) => { clearTimeout(timer); if (on) wait(); };
  addEventListener('beforeunload', () => clearTimeout(timer));
  addEventListener('pageshow', (e) => { if (e.persisted) wait(); });
  wait();
})();</script>\n`;

// A page up to its body's own parts: the head with the theme, and the backdrop. `title` is HTML; `attributes` go on the body and `first` stands before the backdrop.
const opening = ({ title, scene, style, attributes = '', first = '', still = false }) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} — Hornbook</title>
<link rel="icon" type="image/png" href="${BRAND_MARK}">
${NOTICE}
${THEME_SCRIPT}
${REST_SCRIPT}
<style>${style}</style></head>
<body${attributes}>
${first}<div class="backdrop" data-scene="${scene}" aria-hidden="true"${still ? ' data-still' : ''}><i class="aura aura-1"></i><i class="aura aura-2"></i><i class="aura aura-3"></i><i class="streaks"></i><i class="grain"></i></div>
`;
const bootScripts = (boot) => (boot ? `<script id="release-reload">${reloadScript(boot)}</script><script id="release-restart">${restartScript(boot)}</script>` : '');

// DH-2877: a thin line from the moment the browser leaves the page, so a click answered in place or in a new tab shows none.
// An address that answers no page (a download) keeps this one, so the line ends by itself, as when Back returns.
// shortcut: Safari on iOS sends no beforeunload, so it shows no line.
const LINE = "document.getElementById('page-loading').hidden";
const LEAVING = `onbeforeunload="${LINE}=false;setTimeout(function(){${LINE}=true},30000)" onpagehide="${LINE}=true"`;
const SKIP = `<button type="button" class="skip-link" onclick="var m=document.querySelector('main');m.tabIndex=-1;m.focus()">Skip to content</button>`;
// DH-2877: on a phone the project's name stands under the header row; a tap opens the menu at the project list.
const phonePlace = (name) => `<button type="button" class="phone-place" title="${name}" onclick="var b=document.querySelector('.menu-button'),s=document.getElementById('project-switcher');if(!b.parentNode.classList.contains('open'))b.click();s.scrollIntoView({block:'nearest'});s.focus()"><span class="phone-name">${name}</span><span aria-hidden="true">▾</span><span class="sr-only">: open the project list</span></button>`;

// DH-1371: below 760 px the sidebar content folds behind the menu button; wide, `.side-body` is `display:contents`, so the
// sidebar lays out as before. DH-1844: on a phone the button and the top bar share one header row and the brand, the
// project switcher and the views open over the page; the button reads Close while the menu is open.
// `name`: the page's name where no view gives it. `all`: the page is one of All projects, so the switcher, breadcrumb and title name All projects.
// `notice` (the newer-release banner) and `boot` (the reload script) are rendered only when given. DH-1761: `stop`
// ({ token, command }) renders the footer's Turn off button, its status line and script. DH-1979: `landing` (the open
// landing's task ids, or null) puts the live dot beside Workflows (DH-2277). DH-1980: `hostLoad`, the last reading of how busy the
// computer is (src/host-load.mjs), shows in the top bar from 1200 px, and narrower in the left menu (DH-1989).
export function shell(projects, current, view, content, { views, pagePort, running, all = false, landing = null, notice = null, boot = null, stop = null, hostLoad = null, backlog = null, reported = false, name = null }) {
  const key = encodeURIComponent(current.key);
  // DH-1687: a page holding a live part updates itself; its clocks tick, including those an update brings.
  // DH-2798: the old-backlog mark makes a page without live parts one, named by the shown revision, so it loads itself again.
  const ownParts = isLive(content);
  const [refresh] = content.matchAll(REFRESH_TAG);
  const live = ownParts || Boolean(backlog);
  const menu = (current.menu ?? []).map((entry) => `<a class="menu-link" href="${escape(entry.url)}">${escape(entry.title)}</a>`).join('');
  // DH-1335: the open route starts the console on the first click or redirects to the one that runs. DH-1737: its
  // text says so and names the new tab, so it is the link's whole name and needs no aria-label. DH-1844: those words are
  // visually hidden and the hover title; the link shows a ↗ mark.
  const newTab = `${all ? `Opens ${escape(current.name)}. ` : ''}Starts it if needed, opens a new tab`;
  const outwardLink = (route, label) => `<a class="console-link" title="${newTab}" href="/p/${key}/open/${route}" target="_blank" rel="noopener noreferrer">${ICONS[route]} ${label} <span class="ext" aria-hidden="true">↗</span> <span class="sr-only">${newTab}</span></a>`;
  // DH-2881: under All projects only the runs on all systems are a Workflows page.
  const allRuns = all && view === 'workflows';
  const here = name ?? (allRuns ? ALL_RUNS.title : views.find((v) => v.label && isOn(v, view))?.label ?? view);
  // DH-1844: a record page's content starts with its own crumb line, its one breadcrumb, so the top bar shows no trail;
  // the record, the text after the line's last " / " without its How this works link, names the tab. The views escaped it.
  const crumb = /^\s*<p class="crumb">([\s\S]*?)<\/p>/.exec(content)?.[1];
  const record = crumb?.replace(/<a class="how-link"[\s\S]*?<\/a>/g, '').split(' / ').at(-1).replace(/<[^>]*>/g, '').trim();
  const place = all ? 'All projects' : escape(current.name);
  // DH-1604: the counters count the page's project, or every named one on All projects, and their title says which.
  // DH-1653: on All projects a backlog two checkouts read counts once.
  const counted = all ? projects : [current];
  const told = counted.filter(p => !repeatsBacklog(p, counted)), needYou = told.reduce((n, p) => n + (p.needsYou?.length ?? 0), 0);
  // DH-3105: what waits is in the backlog, so without it no zero stands there, and beside others the number is a part.
  const lost = told.filter(p => p.error).map(p => p.name), why = `What waits for a person is not known: the backlog of ${escape(lost.join(', '))} cannot be read`;
  const needs = lost.length && lost.length === told.length && !needYou ? `<span class="counter unread" title="${why}">need you not known</span>`
    : `<span class="counter${needYou > 0 ? ' amber' : ''}">${needYou} need${needYou === 1 ? 's' : ''} you${lost.length ? ` <span class="dash" title="${why}">partial</span>` : ''}</span>`;
  // DH-1737: each counter links the part of Live it counts; need you is amber only when something waits.
  const start = all ? '/live' : `/p/${key}/live`;
  const load = hostLoadHtml(hostLoad);
  const upgrading = counted.some(p => !p.remote && upgradeBuilding(p.dir));
  const upgrade = upgrading ? '<span class="counter upgrading">Upgrading</span>' : '';
  const aged = agedCounter(backlog);
  const scope = all ? 'across all projects' : `in ${escape(current.name)}`;
  const counters = `<div class="counters" title="${scope}">${runningCounter(running, start, allRuns ? `${ALL_RUNS.href}#running-now` : undefined)}${upgrade}${aged && !ownParts ? `<span data-live="backlog-${backlog.revision}">${aged}</span>` : aged}<a class="counter-link" href="${start}#part-first">${needs}</a></div>`;
  // DH-1859: the view family names the scene: the backdrop's hue and the photo behind the title; All projects has its own.
  const family = all ? 'all' : views.find((v) => v.label && isOn(v, view))?.id ?? view;
  const scene = SCENES[family] ?? 'figure';
  const first = `${SKIP}
<span id="page-loading" class="waiting-bar page-loading" aria-hidden="true" hidden></span>
`;
  return `${opening({ title: `${record ? `${record} · ` : ''}${escape(here)} · ${place}`, scene, style: `${BASE_STYLE}${STAGE_STRIP_STYLE}${views.map((v) => v.style).filter(Boolean).join('\n')}${live ? LIVE_STYLE : ''}`, attributes: ` ${LEAVING}`, first, still: Boolean(views.find((v) => v.id === view)?.stillGround) })}<div class="app">
<aside class="sidebar">
<button class="menu-button" type="button" aria-expanded="false" aria-controls="side-body" onclick="var o=this.parentNode.classList.toggle('open');this.setAttribute('aria-expanded',o);this.querySelector('.menu-label').textContent=o?'Close':'Menu'">${ICONS.menu} <span class="menu-label">Menu</span></button>
<div class="side-body" id="side-body">
<div class="brand-row">${sidebarBrand(all ? undefined : current.brand)}${FOLD_BUTTON}</div>
${switcher(projects, current, view, views, all)}
<nav class="sections" aria-label="Views">
${nav(views, view, key, all, current.name, all ? {} : navCues(current, running, landing), reported)}
</nav>
${menu ? `<div class="menu"><h2 class="side-heading">Links</h2>${menu}</div>` : ''}
${load}<footer class="side-foot">
<a class="foot-link${view === 'help' ? ' on' : ''}"${opens(all, current.name)} href="/p/${key}/help">${HELP_VIEW.icon} Help</a>
<a class="foot-link${view === 'manual' ? ' on' : ''}"${opens(all, current.name)} href="/p/${key}/manual">${MANUAL_VIEW.icon} Manual</a>
${current.remote ? '' : `${outwardLink('console', 'Archon console')}
${outwardLink('board', 'Backlog.md')}
`}${starLink(REPOSITORY)}
${THEME_SWITCH}
<div class="foot-row"><span class="address">127.0.0.1:${pagePort}</span>${stop ? `<button type="button" class="stop-button" id="stop-button" data-stop-token="${escape(stop.token)}">Turn off</button>` : ''}</div>
${stop ? `<span id="stop-status" class="stop-status" role="status"></span><script id="stop-page">${stopScript(stop.token, stop.command)}</script>` : ''}
</footer>
</div>
</aside>
<div class="content">
<header class="topbar"><div class="bar-leading">${crumb === undefined ? `<p class="breadcrumb"><a href="${start}">${place}</a></p>` : ''}${live ? LIVE_STATUS : ''}${load}</div>${counters}</header>
${phonePlace(place)}
${notice ? releaseBanner(notice) : ''}<main class="main">${viewPhoto(family)}${content.replace(REFRESH_TAG, '<noscript>$&</noscript>')}</main>
</div>
</div>
${refresh ? reloadAfter(refresh[1]) : ''}${TICKING.test(content) || live || load ? `<script id="live-clocks">${CLOCK_SCRIPT}</script>\n` : ''}${live ? `<script id="live-update">${LIVE_SCRIPT}</script>\n` : ''}${bootScripts(boot)}</body></html>`;
}
