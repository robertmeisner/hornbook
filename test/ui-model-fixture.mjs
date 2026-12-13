import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function launch(dir, run) {
  const file = path.join(dir, '.hornbook/releases/rel/provider-profiles/build/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'name: hornbook-task\nmodel: gpt-6.3-astra\neffort: low\nnodes:\n  - id: implement\n    prompt: build\n  - id: review\n    prompt: review\n    effort: high\n  - id: audit\n    prompt: audit\n    model: other\n');
  const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.appendFileSync(path.join(dir, '.hornbook/runs.jsonl'), JSON.stringify({ launch: 'build', run, task: 'DH-1', workflow: 'hornbook-task', profile: { id: 'build', variant: digest, source: digest } }) + '\n');
}
