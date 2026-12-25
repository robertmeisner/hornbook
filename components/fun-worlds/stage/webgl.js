// webgl.js: can this browser draw 3D at all? Needs no library, so a page may ask before it loads one.
export function hasWebGL() {
  try { const gl = document.createElement('canvas').getContext('webgl2'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return Boolean(gl); }
  catch { return false; }
}
