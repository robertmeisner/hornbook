import { execFileSync } from 'node:child_process';

export function historicalRevision(cwd, { original, timestamp, subject, pins }) {
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  }).trimEnd();
  let revision = original;
  try {
    git('rev-parse', '--verify', '--quiet', original + '^{commit}');
  } catch (error) {
    if (error.status !== 1) throw error;
    const history = git('log', '--fixed-strings', '--grep', subject, '--format=%H %at %s', 'HEAD');
    const matches = history.split('\n').filter(line => line.slice(line.indexOf(' ') + 1) === `${timestamp} ${subject}`);
    if (!matches.length) throw new Error(`${original}: missing historical commit`);
    if (matches.length > 1) throw new Error(`${original}: ambiguous historical commits`);
    revision = matches[0].split(' ')[0];
  }

  const entries = git('ls-tree', revision, '--', ...Object.keys(pins)).split('\n');
  for (const [path, id] of Object.entries(pins)) {
    if (!entries.some(entry => entry.endsWith(` ${id}\t${path}`))) {
      throw new Error(`${original}: content mismatch at ${path} in ${revision}`);
    }
  }
  return revision;
}

export const fastLane = {
  original: '25847bd728be12148f803caf5a50042abf318c8a',
  timestamp: 1795908910,
  subject: 'Activate hornbook-0.12.270 and regenerate docs/costs.md',
  pins: {
    '.hornbook/bin': '4283c8059af7992443efea020620ef3f63108539',
  },
};

// The last task script that knows the word taskSize but neither the setting taskLimits nor a selection's own numbers.
export const beforeTaskLimits = {
  original: '08a22020ab17db05b3da9c8cf7c94581343de321',
  timestamp: 1798105771,
  subject: 'Activate Hornbook 0.12.750 for two reviewed repairs',
  pins: {
    '.hornbook/bin': 'e4267d3cef6b358d6ab005e7eceed2cc2b8487b9',
  },
};

export const retainedHost = {
  original: 'cd9b31de06c87ee1fa6d298940bd2ea3bf4fe6d1',
  timestamp: 1794528881,
  subject: 'Activate retained-host handling and project goal duties',
  pins: {
    '.harness/releases/hornbook-0.12.127/archon/harness/.shared': '9a298fb0373ff80b87bc36384f21f75401c5df1c',
    '.harness/releases/hornbook-0.12.127/archon/harness/harness-task/harness-task.yaml': 'fdf4ec8d25ffd70b64ae77cb90b5032339337c7b',
    '.harness/releases/hornbook-0.12.127/release.json': '3a2772b8bd48b605e5d98f3ed0668e4abe478f01',
    'bin': 'be4b2726d1fc7873de8eea0b9121716d5db119a4',
    'components/backlog/lib': '60fac5fccfb09bf684e90cb97beceab8c79b2d7c',
    'package.json': 'f4bc08fb5ef90f7ece93c0cfd85826d91ff7ec8f',
    'src': '5632feb916d8829a513dc4197e9a81cadc8b7073',
  },
};

export const handover = {
  original: 'ea4b85bf77e55e02e75f7c03435d879ab30382c3',
  timestamp: 1797234955,
  subject: 'Integrate DH-2138 (75a52d0b6004)',
  pins: {
    'components/backlog': '242f8e3071182092b433a23d49f202225b04bae7',
  },
};

export const beforeOpenHandover = {
  original: 'f0a06e0edd28f48839652708e092efb259fd50db',
  timestamp: 1798420469,
  subject: 'Record the costs of the finished batch',
  pins: { 'components/backlog': '1380e05fbceea5ff371b0dce10c09de17bf0a7f5' },
};

export const legacy = {
  original: '97fe0b6bf2b7fb1cadcc04714055bd4ff1caa8bc',
  timestamp: 1794112135,
  subject: 'Check restoration of a missing END marker',
  pins: {
    '.agents/skills': '08c35346827a57df2578f0b49d6b95dcd717f9cd',
    '.claude/skills/hb-egm': '41dddccddbc2fb8171bc6e4130d7d43a613148be',
    '.claude/skills/hb-ponytail': '3775cb60f80db7b9c40449d9f51ee3078b2f47c9',
    'bin': '36c0ace41333e93dea6df347cfe883937589171e',
    'components': '1900e1871533ee5d8c2ea910ac69300a4cf494e5',
    'docs/guide.md': 'e192a71bf447d4aad781ea2288905bc0a7f3ea1d',
    'harness.json': 'e05e9f223dbd51bf2a256cd185ec782d4cad2773',
    'harness.lock.json': '3767073c6eee6c3fbfd31831f5669969d809b98c',
    'model-sets': '47c634129e17213e70815b11bdf3d625f11490f3',
    'package.json': 'ce370790f82e00a834a49d6056cf8d6a22ff3e55',
    'profiles/default/harness.json': 'c3429eee42d9b276a55d60e64d3d0182d7d67d1a',
    'src': 'e831ad394c1b5c2f88834b7cd8b1f40646236776',
    'workflow-models.yaml': '2f6aa92c2b555fe252bb4e76535d5eb958128d38',
  },
};
