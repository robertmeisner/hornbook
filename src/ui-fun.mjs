// Live's descriptor (DH-2888, DH-2947): its name, its icon and its Help card. Its page is drawn by src/ui-fun-page.mjs,
// so no view answers its address. DH-2966: it asks the frame for a ground that stands still, so only work moves on it.
export const FUN_VIEW = {
  id: 'live', label: 'Live', keepOnSwitch: true, stillGround: true, manual: 'fun-mode',
  icon: '<svg class="icon fun" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4.2V2"/><rect x="2.25" y="4.2" width="11.5" height="9" rx="3.2"/><path d="M5.7 7.6v1.2M10.3 7.6v1.2M6.4 11h3.2"/></svg>',
  help: 'See live what agents do, what needs you and how work flows to the landing, compare your projects, replay the last day, and find finished tasks by day. A station where work piles up says so and why. Open a day to see when each task began, how long it took and its newest build.',
  route: () => null,
};
