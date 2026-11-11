// The words for a provider program that is not installed; `hb doctor` and `hb validate` both read them.
export const PROVIDER_CLI = {
  claude: { title: 'Claude Code CLI is not installed', install: 'npm install -g @anthropic-ai/claude-code' },
  codex: { title: 'Codex CLI is not installed', install: 'npm install -g @openai/codex' },
};
