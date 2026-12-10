// DH-1761: the sidebar footer's Turn off button. One POST to `/hb-ui/stop`, guarded as `/hb-ui/restart` is (the page's own
// Host, a loopback Origin on the page's port and the per-boot token in the `x-hb-restart-token` header), stops the page
// as Ctrl+C does but leaves a console it started running. src/ui.mjs routes and stops, src/ui-shell.mjs renders the
// button; this file holds the button's client script.

const js = (value) => JSON.stringify(String(value)).replace(/</g, '\\u003c');

// One confirmation (cancelling sends nothing), then one POST with the token; a 202 replaces the page's content with one
// line saying hb ui is off and the command that starts it again, anything else shows one failure line.
export const stopScript = (token, command) => `(function(){var T=${js(token)},C=${js(command)};
var b=document.getElementById('stop-button'),s=document.getElementById('stop-status');
b.addEventListener('click',function(){if(!confirm('Turn off hb ui? Builds, the pump, hb monitor and the Archon console keep running.'))return;
b.disabled=true;s.textContent='Turning off\\u2026';
function fail(){s.textContent='Turn off failed; press Ctrl+C where hb ui runs';b.disabled=false}
fetch('/hb-ui/stop',{method:'POST',headers:{'x-hb-restart-token':T}}).then(function(r){if(r.status!==202)return fail();
var m=document.createElement('main');m.className='main';m.setAttribute('role','status');m.textContent='hb ui is off. Start it again with: '+C;document.body.replaceChildren(m)},fail)});})();`;
