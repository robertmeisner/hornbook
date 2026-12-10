// Ledger-history fixture builder shared by test/metrics-flow.test.mjs and test/flow-history-cache.test.mjs: a Git
// repository with exact UTC committer timestamps, real code commits and ledger commits on the route's ref.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { renderTask, taskFileName, taskVersion, parseTask } from '../components/backlog/lib/format.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HARNESS = 'hornbook-0.12.271';
const actorOf = (id) => ({
  id,
  kind: id.startsWith('human:') ? 'human' : 'agent',
  host: id.split(':')[0],
  session: `sess-${id}`,
  model: 'fixture-model',
});

export function gitRun(cwd, args, { input, env } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C', ...env },
    windowsHide: true,
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

// Fast deterministic Git + ledger fixture builder with exact UTC committer timestamps and real code commits.
export function makeLedgerFixture(name, {
  active = { release: 'rel-1', history: [{ release: 'rel-1', at: '2026-10-01T00:00:00Z' }] },
  route = 'origin',
  roleDefaults = { po: 'human:alice', owner: 'human:alice', coordinator: 'claude:coord', implementer: 'pool:agents' },
} = {}) {
  const root = path.join(TEST_TMP, name);
  const project = path.join(root, 'repo');
  const originBare = path.join(root, 'origin.git');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(originBare, { recursive: true });

  gitRun(originBare, ['init', '--bare', '-q']);
  gitRun(project, ['init', '-q', '-b', 'main']);
  gitRun(project, ['config', 'user.name', 'Fixture']);
  gitRun(project, ['config', 'user.email', 'fixture@example.invalid']);
  gitRun(project, ['remote', 'add', 'origin', originBare]);

  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify(active));
  fs.writeFileSync(path.join(state, 'runs.jsonl'), '');

  let privateBare = null;
  let ledgerRef = 'refs/remotes/origin/hb/backlog';
  if (route !== 'origin') {
    privateBare = path.join(root, `${route}.git`);
    fs.mkdirSync(privateBare, { recursive: true });
    gitRun(privateBare, ['init', '--bare', '-q']);
    gitRun(project, ['remote', 'add', route, privateBare]);
    fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ workflowRemote: route }));
    const cfg = workflowConfig(project, (cwd, args, opts) => {
      const r = spawnSync('git', args, { cwd, encoding: opts?.bytes ? 'buffer' : 'utf8', env: { ...process.env, ...opts?.env }, windowsHide: true });
      return { ok: r.status === 0, status: r.status, out: opts?.bytes || opts?.raw ? r.stdout : String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
    });
    const resolved = resolveWorkflowRoute(project, cfg, (cwd, args, opts) => {
      const r = spawnSync('git', args, { cwd, encoding: opts?.bytes ? 'buffer' : 'utf8', env: { ...process.env, ...opts?.env }, windowsHide: true });
      return { ok: r.status === 0, status: r.status, out: opts?.bytes || opts?.raw ? r.stdout : String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
    });
    ledgerRef = resolved.ref('hb/backlog');
  }

  // Seed main code commit (used as base for real code commits).
  fs.writeFileSync(path.join(project, 'app.txt'), 'base\n');
  gitRun(project, ['add', 'app.txt']);
  gitRun(project, ['commit', '-qm', 'base'], {
    env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' },
  });
  const baseCommit = gitRun(project, ['rev-parse', 'HEAD']);

  // Create a real code commit on top of `parent` for authentic revCount/patchId/isAncestor checks.
  let codeSeq = 0;
  function makeCodeCommit(parent = baseCommit, tag = `change-${++codeSeq}`) {
    const blob = gitRun(project, ['hash-object', '-w', '--stdin'], { input: `${tag}\n` });
    const tree = gitRun(project, ['mktree'], { input: `100644 blob ${blob}\t${tag}.txt\n` });
    return gitRun(project, ['commit-tree', tree, '-p', parent, '-m', tag], {
      env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' },
    });
  }

  // Ledger state built as commits on `ref`.
  function makeLedgerStream(targetRef) {
    const files = new Map();
    let tip = null;
    let receiptSeq = 0;

    function writeTree(map) {
      const dirs = new Map();
      const entries = [];
      for (const [p, blob] of map) {
        const slash = p.indexOf('/');
        if (slash < 0) entries.push(`100644 blob ${blob}\t${p}`);
        else {
          const dir = p.slice(0, slash);
          if (!dirs.has(dir)) dirs.set(dir, new Map());
          dirs.get(dir).set(p.slice(slash + 1), blob);
        }
      }
      for (const [dir, sub] of dirs) {
        const subTree = writeTree(sub);
        entries.push(`040000 tree ${subTree}\t${dir}`);
      }
      return gitRun(project, ['mktree'], { input: `${entries.join('\n')}\n` });
    }

    function commit(atIso, changes, message = 'ledger update') {
      for (const [filePath, content] of changes) {
        if (content === null) files.delete(filePath);
        else files.set(filePath, gitRun(project, ['hash-object', '-w', '--stdin'], { input: content }));
      }
      const tree = writeTree(files);
      const args = ['commit-tree', tree, ...(tip ? ['-p', tip] : []), '-m', message];
      tip = gitRun(project, args, {
        env: { GIT_AUTHOR_DATE: atIso, GIT_COMMITTER_DATE: atIso },
      });
      gitRun(project, ['update-ref', targetRef, tip]);
      return tip;
    }

    function taskSpec(id, {
      title = `Task ${id}`,
      status = 'IDEA',
      created_date = '2026-11-02 00:00',
      po = roleDefaults.po ?? 'human:alice',
      owner = roleDefaults.owner ?? 'human:alice',
      coordinator = roleDefaults.coordinator ?? 'claude:coord',
      implementer = roleDefaults.implementer ?? 'pool:agents',
      dependencies = [],
      parent_task_id,
      questions = '',
      paths = ['src/a.mjs'],
    } = {}) {
      const meta = {
        id,
        title,
        ...(parent_task_id ? { parent_task_id } : {}),
        status,
        created_date,
        labels: [],
        dependencies,
        ordinal: 1,
        po,
        owner,
        coordinator,
        implementer,
        baseline: 'main',
        integration: 'main',
        environment: 'Linux',
        paths,
        permissions: 'Local only',
      };
      const sections = {
        description: `Outcome for ${id}`,
        scope: `Scope for ${id}`,
        excluded: 'Nothing else',
        acceptance: [{ checked: false, text: `Check ${id}` }],
        dod: [{ checked: false, text: `Tests pass for ${id}` }],
        plan: `Plan for ${id}`,
        questions,
        notes: '',
        summary: '',
      };
      const raw = renderTask(meta, sections);
      const file = `tasks/${taskFileName(id, title)}`;
      const version = taskVersion(parseTask(raw));
      return { id, file, raw, version, meta, sections };
    }

    function receipt(taskId, type, actorId, role, atIso, extra = {}) {
      receiptSeq += 1;
      const stamp = atIso.replace(/[-:.]/g, '').replace('Z', '000Z');
      const file = `receipts/${taskId}/${stamp}-${String(receiptSeq).padStart(4, '0')}-${type}.json`;
      const data = { task: taskId, type, at: atIso, actor: actorOf(actorId), role, harness: HARNESS, ...extra };
      return [file, `${JSON.stringify(data, null, 2)}\n`];
    }

    // Seed config.yml + hb.json at an initial commit.
    function init(atIso, defaults = roleDefaults) {
      const rdLines = Object.entries(defaults).filter(([, v]) => v).map(([k, v]) => `  ${k}: '${v}'`);
      const config = `project_name: fixture\ntask_prefix: APP\n${rdLines.length ? `role_defaults:\n${rdLines.join('\n')}\n` : ''}`;
      return commit(atIso, [
        ['config.yml', config],
        ['hb.json', JSON.stringify({ integration: 'main' })],
      ], 'Init ledger');
    }

    return { commit, taskSpec, receipt, init, files, tip: () => tip, ref: targetRef };
  }

  const ledger = makeLedgerStream(ledgerRef);
  const decoy = route !== 'origin' ? makeLedgerStream('refs/remotes/origin/hb/backlog') : null;
  return { root, project, state, baseCommit, makeCodeCommit, ledger, decoy, ledgerRef };
}
