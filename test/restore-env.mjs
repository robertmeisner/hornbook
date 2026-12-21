// Capture only the keys a fixture owns, keeping Windows' native case-insensitive lookup.
export function restoreEnv(...keys) {
  const saved = keys.map(key => [key, process.env[key]]);
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
