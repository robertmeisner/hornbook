// Fun mode's descriptor (DH-2888): its name, its icon and its Help card. The page is one of its own, without the menu
// and the top bar, so it is answered at /fun (src/ui-fun-page.mjs) and the menu links it at its foot (src/ui-shell.mjs).
export const FUN_VIEW = {
  id: 'fun', label: 'Fun mode', manual: 'fun-mode',
  icon: '<svg class="icon fun" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4.2V2"/><rect x="2.25" y="4.2" width="11.5" height="9" rx="3.2"/><path d="M5.7 7.6v1.2M10.3 7.6v1.2M6.4 11h3.2"/></svg>',
  help: '<strong>Fun mode</strong> fills the window with what every agent is doing now. One sentence says what is going on, then come failures and what waits for you, the agents at their steps, the stations of the tasks and the landing. A change shows about two seconds later. Point at anything, or reach it with Tab, to read what it is and what comes next; a click opens its page.',
  route: () => null,
};
