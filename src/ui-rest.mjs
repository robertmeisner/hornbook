// DH-1941: the page rests, so an open hb ui stops drawing frames (and re-blurring the glass) nobody watches. The head
// script sets `data-rest` on the root after a minute without input, or at once when the window itself loses focus or the
// tab is hidden; the next pointer, key, wheel or touch input, the window's own focus or the tab shown again removes it.
// Scroll does not count, so a live update restoring the place cannot wake the page. The window's own timers are used,
// so a test can inject them. The style pauses every animation while the mark is set; a paused one resumes where it stood.
export const REST_AFTER_MS = 60_000;

export const REST_SCRIPT = `<script id="page-rest">(function(){var w=window,d=document,r=d.documentElement,t=null,on=false,o={passive:true};
function rest(){w.clearTimeout(t);t=null;if(!on){on=true;r.setAttribute('data-rest','')}}
function wake(){w.clearTimeout(t);t=w.setTimeout(rest,${REST_AFTER_MS});if(on){on=false;r.removeAttribute('data-rest')}}
var k=['pointermove','pointerdown','keydown','wheel','touchstart'];for(var i=0;i<k.length;i++)w.addEventListener(k[i],wake,o);
w.addEventListener('blur',function(e){if(e.target===w)rest()},o);w.addEventListener('focus',function(e){if(e.target===w)wake()},o);
d.addEventListener('visibilitychange',function(){if(d.hidden)rest();else wake()},o);
if(d.hidden)rest();else wake();})();</script>`;

export const REST_STYLE = ':root[data-rest] *,:root[data-rest] *::before,:root[data-rest] *::after{animation-play-state:paused!important}';
