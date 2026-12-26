// DH-1886: how the tasks of a project look stage by stage, one row of tiles IDEA to ACCEPTANCE, each its count and a link to
// that stage's column on the Tasks board; the stage where work piles up is marked with its reason (DH-2196). Live draws the
// tiles in the browser (src/ui-assets/fun/projects.mjs); the shell adds this style to every page once. DH-2876: one line per
// project, with quiet zeros.
export const STAGE_STRIP_STYLE = `
.stage-strip{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--space-2)}
@media(max-width:760px){.stage-strip{row-gap:var(--space-1)}}
.stage-strip>li{display:flex;flex:1 1 0;min-width:max-content;border-radius:var(--radius)}
.strip-tile{position:relative;flex:1;display:flex;flex-direction:column;gap:4px;padding:10px 12px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);color:inherit;text-decoration:none;transition:border-color .25s,box-shadow .25s}
.strip-tile:hover{border-color:color-mix(in srgb,var(--dot) 55%,transparent);box-shadow:var(--glow)}
.strip-name{display:flex;align-items:center;gap:5px;font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:.06em;color:var(--muted);white-space:nowrap;overflow-wrap:normal}
.strip-name::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--dot)}
.strip-count{color:var(--accent);font-family:var(--font-title);font-size:var(--text-xl);font-weight:var(--weight-title);line-height:1.15;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.strip-pile{border-color:var(--warn);box-shadow:inset 0 -3px 0 var(--warn),0 10px 28px -14px var(--warn)}
.strip-note{font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--warn)}
.strip-compact .strip-tile{flex-direction:row;flex-wrap:wrap;align-items:baseline;gap:2px 4px;padding:6px 8px}
.strip-compact .strip-name{letter-spacing:0}
.strip-compact .strip-note{flex:1 0 100%;contain:inline-size}
.strip-compact .strip-count{font-size:var(--text-md)}
.strip-zero .strip-count{color:var(--muted);font-weight:var(--weight-text)}
`;
