// When an open page of Fun mode asks (DH-2888): a second after the last answer while somebody can see the page, not at
// all while it is hidden, and at once when it is seen again.
export function asker({ ask, hidden, wait = setTimeout, everyMs = 1000 }) {
  let busy = false;
  const start = async () => {
    if (busy || hidden()) return;
    busy = true;
    try { await ask(); } catch { /* the next question asks again */ }
    wait(() => { busy = false; return start(); }, everyMs);
  };
  return { start, seen: start };
}

// The project whose page this is, by its address; null for all of them.
export const projectOf = (pathname) => { const key = /^\/p\/([^/]+)\//.exec(pathname)?.[1]; return key === undefined ? null : decodeURIComponent(key); };
// The address of an answer about a project, or about all of them, and what else is asked for.
export const askFor = (name, project, more = {}) => `/hb-ui/fun/${name}?${new URLSearchParams({ ...(project !== null && { project }), ...more })}`;
