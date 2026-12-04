// Generates the README diagrams (docs/assets/readme-*.svg). Run `node scripts/readme-graphics.mjs` after an edit;
// test/readme-quickstart.test.mjs checks the committed files match byte for byte.
import { writeFileSync } from 'node:fs';

// The DH-117 brand palette (docs/assets/prompts.md): ink navy, ivory, antique brass and bronze. The opaque ivory
// panel keeps every label and connector legible on light and dark pages alike.
const NAVY = '#1b2a41', IVORY = '#f8f1e1', PAPER = '#efe3c6', BRASS = '#b08d57', BRONZE = '#7a4e22';
const W = 740;
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const text = (x, y, lines, attrs = '') => `<text x="${x}" y="${y}"${attrs}>${lines
  .map((line, i) => `<tspan x="${x}" dy="${i ? 15 : 0}">${esc(line)}</tspan>`).join('')}</text>`;
const box = (x, y, w, h, cls) => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`;
const arrow = (x1, y1, x2, y2) => `<path class="link" d="M${x1} ${y1}L${x2} ${y2}" marker-end="url(#head)"/>`;

function svg(name, height, title, body, style = '') {
  writeFileSync(new URL(`../docs/assets/readme-${name}.svg`, import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-labelledby="title">
  <title id="title">${esc(title)}</title>
  <style>
    text { font: 12px system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${NAVY} }
    .heading { font-size: 17px; font-weight: 700 }
    .stage, .node { fill: ${NAVY}; stroke: ${BRONZE}; stroke-width: 2 }
    .stage-label, .node-label { fill: ${IVORY}; font-weight: 700; text-anchor: middle }
    .stage-label { font-size: 13px; letter-spacing: 0.5px }
    .node-label { font-size: 15px }
    .shared, .full { fill: ${PAPER}; stroke: ${BRASS}; stroke-width: 1.5 }
    .fast { fill: ${IVORY}; stroke: ${BRONZE}; stroke-width: 1.5; stroke-dasharray: 5 3 }
    .tag { font-weight: 700; fill: ${BRONZE} }
    .gate { font-style: italic; fill: ${BRONZE}; font-weight: 600 }
    .link { stroke: ${BRONZE}; stroke-width: 2; fill: none }${style}
  </style>
  <defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${BRONZE}"/></marker></defs>
  <rect x="1" y="1" width="${W - 2}" height="${height - 2}" rx="14" fill="${IVORY}" stroke="${BRASS}" stroke-width="2"/>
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

// DH-1536: how a task goes from an idea to an accepted change, in four plain steps side by side.
const steps = [
  { title: '1. Plan', about: ['An idea becomes a', 'small task with clear', 'acceptance criteria.'] },
  { title: '2. Build', about: ['An AI agent builds', 'the change on its', 'own branch.'] },
  { title: '3. Check', about: ['An independent', 'reviewer and your', 'own checks test it.'] },
  { title: '4. Accept', about: ['A person accepts the', 'result, or sends it', 'back.'] },
];
{
  const X = 18, BOX_W = 158, GAP = 24, TOP = 54, HEAD = 34, BODY = 68;
  const body = [text(X, 34, ['How it works'], ' class="heading"')];
  steps.forEach((step, i) => {
    const x = X + i * (BOX_W + GAP);
    body.push(box(x, TOP, BOX_W, HEAD + BODY, 'shared'), box(x, TOP, BOX_W, HEAD, 'node'));
    body.push(text(x + BOX_W / 2, TOP + HEAD / 2 + 5, [step.title], ' class="node-label"'), text(x + 12, TOP + HEAD + 22, step.about));
    if (i < steps.length - 1) body.push(arrow(x + BOX_W + 3, TOP + HEAD + BODY / 2, x + BOX_W + GAP - 3, TOP + HEAD + BODY / 2));
  });
  body.push(text(X, TOP + HEAD + BODY + 30, ['Each step is recorded on the hb/backlog branch of your own Git repository.'], ' class="gate"'));
  svg('how-it-works', TOP + HEAD + BODY + 50, 'How Hornbook works in four steps: an idea becomes a small task with acceptance criteria, an AI agent '
    + 'builds it, an independent reviewer and your own checks test it, and a person accepts the result. Each step is recorded '
    + 'in your Git repository.', body);
}

// DH-1536: the same coding agent used alone and through Hornbook, one row per part of the work.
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
  svg('before-after', y + 14, 'Before and after: with a coding agent alone you describe a change in a chat, read its diff yourself, '
    + 'merge when you choose and keep only the chat. Through Hornbook the change starts as an approved task with acceptance '
    + 'criteria, an independent reviewer and your checks test it, a person accepts it, every decision is kept in your Git, and '
    + 'time, tokens and cost are counted per task within spend limits.', body);
}

// DH-1536: a drawn schematic of the hb ui Tasks view: its sidebar, its top bar and the first columns of the board, with
// generic card shapes and no task data.
const views = ['Overview', 'Tasks', 'Documents', 'Decisions', 'Workflows', 'Metrics', 'Setup', 'Improvements'];
const columns = [['Needs you', 2], ['With agents', 1], ['READY', 3], ['IMPLEMENTING', 2], ['REVIEW', 1]];
{
  const X = 16, TOP = 50, SIDE_W = 120, BAR_H = 34, COL_GAP = 8, CARD_H = 44, FRAME_H = 290;
  const AREA = X + SIDE_W + 12, COL_W = (740 - 2 * X - SIDE_W - 24 - COL_GAP * (columns.length - 1)) / columns.length;
  const body = [
    text(X, 34, ['hb ui, the Tasks view (a drawing, not a screenshot)'], ' class="heading"'),
    `<rect class="frame" x="${X}" y="${TOP}" width="${740 - 2 * X}" height="${FRAME_H}" rx="8"/>`,
    `<rect class="side" x="${X}" y="${TOP}" width="${SIDE_W}" height="${FRAME_H}" rx="8"/>`,
    text(X + 14, TOP + 26, ['Hornbook'], ' class="side-title"'),
  ];
  views.forEach((view, i) => {
    const y = TOP + 50 + i * 28;
    if (view === 'Tasks') body.push(`<rect class="side-on" x="${X + 6}" y="${y - 16}" width="${SIDE_W - 12}" height="24" rx="5"/>`);
    body.push(text(X + 14, y, [view], ` class="${view === 'Tasks' ? 'side-label on' : 'side-label'}"`));
  });
  body.push(`<rect class="bar" x="${X + SIDE_W}" y="${TOP}" width="${740 - 2 * X - SIDE_W}" height="${BAR_H}"/>`,
    text(AREA, TOP + 22, ['project / Tasks'], ' class="tag"'),
    ...['Board', 'List', 'Links'].map((name, i) => text(740 - X - 150 + i * 50, TOP + 22, [name], ' class="gate"')));
  columns.forEach(([name, cards], i) => {
    const x = AREA + i * (COL_W + COL_GAP), y = TOP + BAR_H + 12;
    body.push(`<rect class="column" x="${x}" y="${y}" width="${COL_W}" height="${FRAME_H - BAR_H - 24}" rx="6"/>`,
      text(x + 8, y + 20, [name], ' class="col-label"'));
    for (let c = 0; c < cards; c++) {
      const cy = y + 32 + c * (CARD_H + 8);
      body.push(`<rect class="card" x="${x + 6}" y="${cy}" width="${COL_W - 12}" height="${CARD_H}" rx="5"/>`,
        text(x + 14, cy + 17, ['Task card']), `<rect class="line" x="${x + 14}" y="${cy + 26}" width="${COL_W - 40}" height="6" rx="3"/>`);
    }
  });
  body.push(text(X, TOP + FRAME_H + 24, ['More stage columns follow to the right: VERIFY, ACCEPTANCE and DONE.'], ' class="gate"'));
  svg('hb-ui', TOP + FRAME_H + 40, 'A drawn schematic of the hb ui Tasks view: a sidebar of views with Tasks selected, a top bar with the '
    + 'Board, List and Links switch, and the board, where each task is a card in a column for its stage after the Needs you and '
    + 'With agents columns.', body, `
    .frame { fill: ${IVORY}; stroke: ${BRASS}; stroke-width: 1.5 }
    .side { fill: ${NAVY} }
    .side-on { fill: ${BRASS} }
    .side-title, .side-label { fill: ${IVORY} }
    .side-title { font-size: 14px; font-weight: 700 }
    .on { fill: ${NAVY}; font-weight: 700 }
    .bar, .column { fill: ${PAPER} }
    .col-label { font-size: 11px; font-weight: 700; fill: ${NAVY} }
    .card { fill: ${IVORY}; stroke: ${BRASS}; stroke-width: 1 }
    .line { fill: ${PAPER} }`);
}
