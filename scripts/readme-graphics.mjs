import { writeFileSync } from 'node:fs';

for (const [name, labels] of Object.entries({
  architecture: ['Builder', 'Release', 'Workflows', 'Backlog'],
  workflow: ['Groom', 'Build', 'Review', 'Accept'],
})) {
  const boxes = labels.map((label, i) => `<rect x="${10 + i * 190}" y="15" width="150" height="50" rx="8"/><text x="${85 + i * 190}" y="46">${label}</text>${i < labels.length - 1 ? `<path d="M${165 + i * 190} 40h30"/>` : ''}`).join('\n  ');
  writeFileSync(new URL(`../docs/assets/readme-${name}.svg`, import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 740 80" role="img">
  <rect width="740" height="80" fill="#fff"/>
  <g fill="#eaf2ff" stroke="#16437a" stroke-width="2">${boxes}</g>
  <style>text { fill: #102b50; stroke: none; text-anchor: middle; font: 16px sans-serif }</style>
</svg>\n`);
}
