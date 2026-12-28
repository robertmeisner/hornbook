// Only for interpreting a downloaded ledger and checking for updates. The transfer needs the user's Git access.
export function isolatedGitEnv(env, protocol) {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(GIT_|SSH_ASKPASS$)/i.test(key)));
  // Git for Windows understands /dev/null as an empty config but rejects Node's Windows device name.
  return { ...clean, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: protocol };
}
