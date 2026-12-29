// Generates the README diagrams (docs/assets/readme-*.svg). Run `node scripts/readme-graphics.mjs` after an edit;
// test/readme-quickstart.test.mjs checks the committed files match byte for byte.
import { writeFileSync } from 'node:fs';

// Chromatic Motion (docs/guide/ui-look.md). An opaque lilac ground keeps diagrams legible on light and dark pages.
const INK = '#1a1430', GROUND = '#f6f2fb', GLASS = '#ffffff', LILAC = '#f2ecf9', EDGE = '#a78acb', ACCENT = '#6b2bd9';
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const text = (x, y, lines, attrs = '', lead = 15) => `<text x="${x}" y="${y}"${attrs}>${lines
  .map((line, i) => `<tspan x="${x}" dy="${i ? lead : 0}">${esc(line)}</tspan>`).join('')}</text>`;
// Rewraps lines into lines of at most `max` characters, for the narrow drawings (DH-1652).
const wrap = (lines, max) => lines.join(' ').split(' ').reduce((out, word) => {
  if (out.length && `${out.at(-1)} ${word}`.length <= max) out[out.length - 1] += ` ${word}`;
  else out.push(word);
  return out;
}, []);
const box = (x, y, w, h, cls) => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`;
const arrow = (x1, y1, x2, y2) => `<path class="link" d="M${x1} ${y1}L${x2} ${y2}" marker-end="url(#head)"/>`;

function svg(name, height, title, body, style = '', W = 740) {
  writeFileSync(new URL(`../docs/assets/readme-${name}.svg`, import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-labelledby="title">
  <title id="title">${esc(title)}</title>
  <style>
    text { font: 12px system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${INK} }
    .heading { font-size: 17px; font-weight: 700 }
    .stage, .node { fill: ${ACCENT}; stroke: ${ACCENT}; stroke-width: 2 }
    .stage-label, .node-label { fill: ${GLASS}; font-weight: 700; text-anchor: middle }
    .stage-label { font-size: 13px; letter-spacing: 0.5px }
    .node-label { font-size: 15px }
    .shared, .full { fill: ${LILAC}; stroke: ${EDGE}; stroke-width: 1.5 }
    .fast { fill: ${GLASS}; stroke: ${ACCENT}; stroke-width: 1.5; stroke-dasharray: 5 3 }
    .tag { font-weight: 700; fill: ${ACCENT} }
    .gate { font-style: italic; fill: ${ACCENT}; font-weight: 600 }
    .link { stroke: ${ACCENT}; stroke-width: 2; fill: none }${style}
  </style>
  <defs>
    <linearGradient id="chroma" x2="100%" y2="100%"><stop stop-color="#ff2e88"/><stop offset="48%" stop-color="#7c5cff"/><stop offset="100%" stop-color="#22d3ee"/></linearGradient>
    <marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${ACCENT}"/></marker>
  </defs>
  <rect x="1" y="1" width="${W - 2}" height="${height - 2}" rx="14" fill="${GROUND}" stroke="url(#chroma)" stroke-width="2"/>
  ${body.join('\n  ')}
</svg>\n`);
}

// The task stages in order (components/backlog/lib/state.mjs). A row is shared by both routes, or split into the full
// route and the fast lane; `gate` labels the arrow into the next stage.
const stages = [
  { stage: 'IDEA', shared: ['A person or an agent files the task.'] },
  { stage: 'REFINING', full: ['Drafted, then checked by', 'two independent grills.'],
    fast: ['Fast-lane selection recorded for an', 'eligible small fix: no full groom', 'and no grills.'],
    gate: 'Gate: product owner approval, the same for both routes' },
  { stage: 'READY', shared: ['Approved and waiting for its claim.'], gate: 'Gate: claim' },
  { stage: 'IMPLEMENTING', shared: ['The claimant builds the change against its acceptance criteria.'] },
  { stage: 'REVIEW', full: ['An independent reviewer checks', 'the change.'],
    fast: ['An independent reviewer checks it,', 'and the coordinator or PO attests the', 'reviewed diff before it lands.'] },
  { stage: 'VERIFY', shared: ['The coordinator or PO verifies and lands a checked candidate: one task,',
    'or a batch with one check run on the combined candidate.'], gate: 'Landed' },
  { stage: 'ACCEPTANCE', shared: ['The owner decides whether to accept the change.'], gate: 'Gate: owner accepts' },
  { stage: 'DONE', shared: ['Accepted and closed.'] },
];
{
  const SPINE = 20, SPINE_W = 150, COL = 190, COL_W = 262, GAP = 26;
  const body = [
    text(SPINE, 34, ['How a task moves from an idea to an accepted change'], ' class="heading"'),
    text(COL + 12, 62, ['Full route'], ' class="tag"'),
    text(COL + COL_W + 14, 62, ['Fast lane, for an eligible small fix'], ' class="tag"'),
  ];
  let y = 74;
  stages.forEach((row, i) => {
    const lines = Math.max(...[row.shared, row.full, row.fast].filter(Boolean).map((l) => l.length));
    const h = 20 + 15 * lines;
    body.push(box(SPINE, y, SPINE_W, h, 'stage'), text(SPINE + SPINE_W / 2, y + h / 2 + 4.5, [row.stage], ' class="stage-label"'));
    if (row.shared) body.push(box(COL, y, 2 * COL_W + 2, h, 'shared'), text(COL + 12, y + 22, row.shared));
    else {
      body.push(box(COL, y, COL_W - 6, h, 'full'), text(COL + 12, y + 22, row.full));
      body.push(box(COL + COL_W + 2, y, COL_W, h, 'fast'), text(COL + COL_W + 14, y + 22, row.fast));
    }
    y += h;
    if (i === stages.length - 1) return;
    body.push(arrow(SPINE + SPINE_W / 2, y + 2, SPINE + SPINE_W / 2, y + GAP - 2));
    if (row.gate) body.push(text(SPINE + SPINE_W / 2 + 14, y + GAP / 2 + 4, [row.gate], ' class="gate"'));
    y += GAP;
  });
  svg('workflow', y + 20, 'Hornbook task stages: IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE and DONE. '
    + 'The full route drafts and grills in REFINING; the fast lane records its selection there instead. Both need the same '
    + 'product owner approval into READY, and the fast lane needs a reviewed-diff attestation before landing.', body);
}

// The architecture: each part and what it does, joined by named relationships.
const parts = [
  { name: 'Builder', about: ['The Hornbook repository and its hb command.'], link: 'produces a versioned release' },
  { name: 'Versioned release', about: ['Pinned skills, hooks, policy and workflows,', 'installed in your project.'], link: 'ships the workflows' },
  { name: 'Workflows', about: ['Archon runs each step: groom, build, review,', 'integrate.'], link: 'read task and receipt records from' },
  { name: 'hb/backlog Git ledger', about: ['Tasks, decisions and receipts on the', 'hb/backlog branch.'] },
];
{
  const X = 30, BOX_W = 230, H = 50, GAP = 42;
  const body = [text(X - 10, 34, ['How Hornbook fits together'], ' class="heading"')];
  let y = 54;
  parts.forEach((part, i) => {
    body.push(box(X, y, BOX_W, H, 'node'), text(X + BOX_W / 2, y + H / 2 + 5, [part.name], ' class="node-label"'));
    body.push(text(X + BOX_W + 30, y + H / 2 + (part.about.length > 1 ? -3 : 4), part.about));
    y += H;
    if (!part.link) return;
    body.push(arrow(X + BOX_W / 2, y + 2, X + BOX_W / 2, y + GAP - 2), text(X + BOX_W / 2 + 14, y + GAP / 2 + 4, [part.link], ' class="gate"'));
    y += GAP;
  });
  svg('architecture', y + 22, 'Hornbook architecture: the builder produces a versioned release, the release ships the workflows, '
    + 'and the workflows read task and receipt records from the hb/backlog Git ledger.', body);
}

// DH-1536: how a task goes from an idea to an accepted change, in four plain steps side by side. It is kept short (no
// heading or footer of its own) so the README's first screen shows it with the promise and the value points.
const HOW_TITLE = 'How Hornbook works in four steps: an idea becomes a small task with acceptance criteria, an AI agent '
  + 'builds it, an independent reviewer and your own checks test it, and a person accepts the result.';
const steps = [
  { title: '1. Plan', about: ['An idea becomes a', 'small task with clear', 'acceptance criteria.'] },
  { title: '2. Build', about: ['An AI agent builds', 'the change on its', 'own branch.'] },
  { title: '3. Check', about: ['An independent', 'reviewer and your', 'own checks test it.'] },
  { title: '4. Accept', about: ['A person accepts the', 'result, or sends it', 'back.'] },
];
{
  const X = 18, BOX_W = 158, GAP = 24, TOP = 14, HEAD = 32, BODY = 60;
  const body = [];
  steps.forEach((step, i) => {
    const x = X + i * (BOX_W + GAP);
    body.push(box(x, TOP, BOX_W, HEAD + BODY, 'shared'), box(x, TOP, BOX_W, HEAD, 'node'));
    body.push(text(x + BOX_W / 2, TOP + HEAD / 2 + 5, [step.title], ' class="node-label"'), text(x + 12, TOP + HEAD + 18, step.about));
    if (i < steps.length - 1) body.push(arrow(x + BOX_W + 3, TOP + HEAD + BODY / 2, x + BOX_W + GAP - 3, TOP + HEAD + BODY / 2));
  });
  svg('how-it-works', TOP + HEAD + BODY + TOP, HOW_TITLE, body);
}

// DH-1536: the same coding agent used alone and through Hornbook, one row per part of the work.
const COMPARE_TITLE = 'Before and after: with a coding agent alone you describe a change in a chat, read its diff yourself, '
  + 'merge when you choose and keep only the chat. Through Hornbook the change starts as an approved task with acceptance '
  + 'criteria, an independent reviewer and your checks test it, a person accepts it, every decision is kept in your Git, and '
  + 'time, tokens and cost are counted per task within spend limits.';
const compare = [
  { part: 'The work', alone: ['You describe a change in a chat,', 'and the agent starts.'],
    hornbook: ['A small task with acceptance criteria,', 'approved by a person before it is built.'] },
  { part: 'The check', alone: ["You read the agent's diff yourself."],
    hornbook: ['An independent reviewer and your', "project's own checks test the change."] },
  { part: 'Landing', alone: ['The change lands when you merge it.'],
    hornbook: ['It lands after the checks pass, and a', 'person accepts the result.'] },
  { part: 'The record', alone: ['What happened stays in the chat.'],
    hornbook: ['Every decision is kept on the', 'hb/backlog branch of your Git.'] },
  { part: 'Spend', alone: ["You see the cost on the provider's bill."],
    hornbook: ['Time, tokens and cost per task, with', 'spend limits per run, step and day.'] },
];
{
  const X = 16, LABEL_W = 110, COL = X + LABEL_W + 8, COL_W = 290, GAP = 8;
  const body = [
    text(X, 34, ['Before and after: one coding agent, alone and through Hornbook'], ' class="heading"'),
    text(COL + 12, 62, ['A coding agent alone'], ' class="tag"'),
    text(COL + COL_W + GAP + 12, 62, ['The same agent through Hornbook'], ' class="tag"'),
  ];
  let y = 74;
  for (const row of compare) {
    const h = 20 + 15 * Math.max(row.alone.length, row.hornbook.length);
    body.push(box(X, y, LABEL_W, h, 'stage'), text(X + LABEL_W / 2, y + h / 2 + 4.5, [row.part], ' class="stage-label"'));
    body.push(box(COL, y, COL_W, h, 'fast'), text(COL + 12, y + 22, row.alone));
    body.push(box(COL + COL_W + GAP, y, COL_W, h, 'full'), text(COL + COL_W + GAP + 12, y + 22, row.hornbook));
    y += h + GAP;
  }
  svg('before-after', y + 14, COMPARE_TITLE, body);
}

// DH-1652: narrow drawings of the two README diagrams for a phone column of about 341 px, where GitHub would shrink a
// 740 px drawing and its 12 px text to under half size. The README shows them through <picture> on a window up to 700 px.
const NW = 340, NX = 14, NBOX = NW - 2 * NX, LEAD = 21;
{
  const LABEL_W = 96, GAP = 22;
  const body = [];
  let y = NX;
  steps.forEach((step, i) => {
    const h = 20 + 15 * step.about.length;
    body.push(box(NX, y, NBOX, h, 'shared'), box(NX, y, LABEL_W, h, 'node'));
    body.push(text(NX + LABEL_W / 2, y + h / 2 + 5, [step.title], ' class="node-label"'), text(NX + LABEL_W + 14, y + 22, step.about));
    y += h;
    if (i < steps.length - 1) body.push(arrow(NX + LABEL_W / 2, y + 2, NX + LABEL_W / 2, y + GAP - 2));
    if (i < steps.length - 1) y += GAP;
  });
  svg('how-it-works-narrow', y + NX, HOW_TITLE, body, '', NW);
}
{
  const MAX = 40, BAR = 26, GAP = 6;
  const body = [text(NX, 32, ['Before and after:', 'one coding agent, alone and', 'through Hornbook'], ' class="heading"', LEAD)];
  let y = 32 + 2 * LEAD + 30;
  // The column headings of the wide drawing become a legend: a dashed box is the agent alone, a solid one Hornbook.
  [['fast', 'A coding agent alone'], ['full', 'The same agent through Hornbook']].forEach(([cls, label]) => {
    body.push(box(NX, y - 12, 26, 16, cls).replace('rx="8"', 'rx="4"'), text(NX + 36, y + 1, [label], ' class="tag"'));
    y += 22;
  });
  y += 4;
  for (const row of compare) {
    body.push(box(NX, y, NBOX, BAR, 'stage'), text(NW / 2, y + BAR / 2 + 4.5, [row.part], ' class="stage-label"'));
    y += BAR + GAP;
    for (const [cls, lines] of [['fast', wrap(row.alone, MAX)], ['full', wrap(row.hornbook, MAX)]]) {
      const h = 20 + 15 * lines.length;
      body.push(box(NX, y, NBOX, h, cls), text(NX + 12, y + 22, lines));
      y += h + GAP;
    }
    y += 10;
  }
  svg('before-after-narrow', y + NX - 16, COMPARE_TITLE, body, '', NW);
}
