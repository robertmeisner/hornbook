// hb lane runs the active release's hb, so a landed hb change reaches lanes only after a release (DH-1918).
// Given versionsOf(project) (src/changes.mjs), the one line a lane command prints when the hb that was called is
// newer than the release's builder or cannot be ordered against it; null for the same hb, an older one (the start
// gate refuses that) and no active release.
export function laneHostNotice(versions) {
  if (!['newer', 'unknown'].includes(versions?.order)) return null;
  return `hb: lanes run release ${versions.release}, built by hb ${versions.built}, not this hb ${versions.hb}; changes in this hb do not run in lanes until a release is built and activated: hb upgrade --bump patch`;
}
