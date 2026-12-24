// stage-sweep.js: what is in a scene goes with it: shapes, materials, the pictures in their uniforms and maps.
export function sweep(scene) {
  const seen = new Set(), once = (x) => { if (x?.dispose && !seen.has(x)) { seen.add(x); x.dispose(); } };
  scene.traverse((o) => {
    once(o.geometry); if (o.isInstancedMesh || o.isBatchedMesh || o.isLight || o.isSkinnedMesh) once(o); once(o.shadow);
    for (const m of [o.material, o.customDepthMaterial].flat()) {
      if (!m) continue; for (const v of Object.values(m)) if (v?.isTexture) once(v);
      for (const u of Object.values(m.uniforms ?? {})) if (u?.value?.isTexture) once(u.value); once(m);
    }
  });
  if (scene.background?.isTexture) once(scene.background); if (scene.environment) once(scene.environment); scene.clear();
}
