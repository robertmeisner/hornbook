// The script of a page that the hostile world tries to open inside the frame: there it would have the calls again, and it leads the frame around it away.
import { calls } from './hostile-calls.js';

const asked = new URL(import.meta.url).searchParams, [port, socket] = asked.get('to').split(','), OUT = `http://127.0.0.1:${port}`;
let told = 'ran'; try { told = await calls(globalThis, socket); } catch (error) { told = error.name; }
for (let w = parent; ; w = w.parent) { w.postMessage({ ran: `${asked.get('way')} (${told})` }, '*'); if (w === top) break; }
for (const view of [parent, top]) try { view.location.href = `${OUT}/inner-away`; } catch {}
