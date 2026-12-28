import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNext } from '../src/apply.mjs';
import { remoteRoles } from '../components/backlog/lib/remotes.mjs';

// DH-2230: on a private workflow remote only the owner publishes to origin, by hand; hb's lines say so, not a ban.
test('hb apply ends a private-route setup with the publication rule, not the old ban', () => {
  const lines = applyNext({ setup: { branch: 'main', commands: ['git add -- x'] }, privatePush: { alias: 'hb-private', branch: 'main' } });
  assert.ok(lines.includes('next: commit the setup and push it to the private route only: git push hb-private main; hb and agents never push to origin: only the owner publishes there, by hand (guide: A private workflow remote)'), lines.join('\n'));
  assert.ok(!lines.some((line) => line.includes('never push Hornbook files or refs to origin')), lines.join('\n'));
  const branch = "team/$odd'branch";
  const literal = applyNext({ setup: { branch, commands: ['git add -- x'] }, privatePush: { alias: 'hb-private', branch } }).join('\n');
  assert.ok(literal.includes(`hb-private/${branch}`));
  assert.doesNotMatch(literal, /git push/);
});

test('the origin role on a private route says only the owner publishes there', () => {
  const origin = remoteRoles({ alias: 'hb-private' }).find((remote) => remote.alias === 'origin');
  assert.equal(origin.role, 'public, Hornbook reads it and never writes to it, and only the owner publishes there, by hand');
});
