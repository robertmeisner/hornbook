// Runs the hb ui page of one fixture project in a process of its own for silent-remote.test.mjs, so a page that never
// opens cannot hold the test. Prints the page's lines; the page stops when stdin ends. Not a test file itself.
import { EventEmitter } from 'node:events';
import { openUi } from '../src/ui.mjs';
import { fetchAside } from '../src/ui-project.mjs';
import { boxFor, install, optionsFor } from './ui-page-helpers.mjs';

const signals = new EventEmitter();
process.stdin.on('end', () => signals.emit('SIGTERM')).resume();
const out = { say: (line) => console.log(line), note: (line) => console.log(line) };
process.exitCode = await openUi([install(process.argv[2])], optionsFor(boxFor('silent'), out, { signals, extra: { refreshMs: 300, fetchNewest: fetchAside } }));
