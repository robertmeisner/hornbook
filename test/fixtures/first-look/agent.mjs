// Stands in for Claude Code and Codex in test/first-look.test.mjs. A test copies it into a folder of its own; it writes what it
// was given into call-N.json there and answers as behaviour.json beside it says: { answer }, { fail }, { nothing } or { hang }.
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const args = process.argv.slice(2);
if (args[0] === 'features') {
  console.log('shell_tool    stable    true\nview_image    stable    true\ngoals    stable    false\nan_unknown_one    stable    true');
  process.exit(0);
}
const does = JSON.parse(fs.readFileSync(path.join(here, 'behaviour.json'), 'utf8'));
const input = fs.readFileSync(0, 'utf8');
const pictures = args.filter((a) => a.startsWith('--image=')).map((a) => fs.readFileSync(a.slice('--image='.length)).toString('base64'));
const call = { args, input, pictures, env: { ...process.env }, folder: process.cwd(), files: fs.readdirSync(process.cwd()), pid: process.pid };
const n = fs.readdirSync(here).filter((name) => /^call-\d+\.json$/.test(name)).length + 1;
fs.writeFileSync(path.join(here, 'call.tmp'), JSON.stringify(call));
fs.renameSync(path.join(here, 'call.tmp'), path.join(here, `call-${n}.json`));

const say = (e) => console.log(JSON.stringify(e));
const claude = args.includes('-p');
say(claude ? { type: 'system', subtype: 'init' } : { type: 'thread.started' });
if (does.hang) setInterval(() => {}, 1000);
else if (does.fail) { console.error(does.fail); process.exit(1); }
else if (!does.nothing) {
  if (claude) say({ type: 'result', subtype: 'success', is_error: false, result: does.answer, total_cost_usd: 0.0123, usage: { input_tokens: 1200, output_tokens: 340 } });
  else {
    say({ type: 'item.completed', item: { type: 'agent_message', text: does.answer } });
    say({ type: 'turn.completed', usage: { input_tokens: 1200, output_tokens: 340 } });
  }
}
