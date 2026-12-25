// The graphics card that draws a 3D world, in the words of its menu (DH-2967): a short plain name from the long one a browser gives, and what to do when
// the card is slow. A page cannot choose the card; only the person can, in the settings of Windows. Pure: the figures and the time are handed in.
const END = String.raw`[^(),/;]*?(?= Direct3D| OpenGL|\s*[(),/;]|\s*$)`;
const CARDS = [
  ['NVIDIA', new RegExp(String.raw`\b(?:GeForce|Quadro|(?<=NVIDIA )(?:RTX|GTX|TITAN|Tesla|MX\d|T\d))${END}`, 'i')],
  ['AMD', new RegExp(String.raw`\b(?:Radeon|FirePro)${END}`, 'i')],
  ['Intel', new RegExp(String.raw`(?<=\bIntel )(?:Iris|UHD|HD|Arc|Xe|Graphics)\b${END}`, 'i')],
  ['Apple', new RegExp(String.raw`(?<=\bApple )(?:M\d|A\d|GPU)${END}`, 'i')],
];
const WITHOUT = /SwiftShader|llvmpipe|softpipe|Basic Render|Software/i;

/** The name a person knows, '' when no card draws, or null when the browser hides the name or it is not known. Firefox names only a similar card. */
export function cardName(long) {
  if (typeof long !== 'string') return null;
  if (WITHOUT.test(long)) return '';
  const plain = long.replace(/\((?:R|TM|C)\)/gi, '').replace(/\s+/g, ' ');
  for (const [maker, model] of CARDS) {
    const found = model.exec(plain)?.[0];
    if (found) return `${maker} ${found.replace(/ (?:Laptop )?GPU$/, '').replace(/\bXe Graphics$/, 'Xe')}${/, or similar$/.test(plain) ? ' or similar' : ''}`;
  }
  return null;
}

const PATIENCE = 10000;                                               // less detail for longer than this is no dip
const LOOK = 2000;                                                    // one look counts for no more, so the time nobody looked does not count
const WAY = 'If this computer has a stronger card, open the Windows settings, then System, Display, Graphics, and set this browser to High performance. Then start the browser again. The stronger card uses more power.';

/** Answers with a function that takes the figures of the stage (`card`, `quality`) and the time at each drawing, and gives the lines of the menu. */
export function cardTeller(agent) {
  const way = /Windows/.test(agent) ? ` ${WAY}` : '';
  let slow = false, other = 0, last = null;                           // other: for how long the detail has been another than `slow` says
  return ({ card, quality }, now) => {
    const less = quality > 0 && quality < 1, name = cardName(card);   // 0: the stage has told nothing yet
    other = less === slow ? 0 : other + Math.min(LOOK, now - (last ?? now));
    last = now;
    if (other > PATIENCE) { slow = less; other = 0; }
    if (name === '') return ['Drawn without a graphics card', `Drawing without a graphics card is slow, so this world may be drawn with less detail.${way}`];
    return [name && `Drawn by ${name}`, slow && `The graphics card is slow, so this world is drawn with less detail.${way}`].filter(Boolean);
  };
}
