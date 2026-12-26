import { advanceFenceState, type OpenFence } from './criteria-coverage.js';

export function sectionContent(markdown: string, heading: string) {
  const lines = markdown.split(/\r?\n/);
  const headingLine = `## ${heading}`;
  let openFence: OpenFence | undefined;
  let startIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const next = advanceFenceState(line, openFence);
    openFence = next.openFence;
    if (next.skip) continue;
    if (line.trim() === headingLine) {
      startIndex = index;
      break;
    }
  }
  if (startIndex === -1) return '';

  const sectionLines: string[] = [];
  openFence = undefined;
  for (const line of lines.slice(startIndex + 1)) {
    const next = advanceFenceState(line, openFence);
    openFence = next.openFence;
    if (!next.skip && /^#{1,6}\s+/.test(line.trim())) break;
    sectionLines.push(line);
  }

  return sectionLines.join('\n').trim();
}

export function listItems(section: string) {
  const lines = section.split(/\r?\n/);
  const items: string[] = [];
  let openFence: OpenFence | undefined;

  for (const line of lines) {
    const next = advanceFenceState(line, openFence);
    openFence = next.openFence;
    if (next.skip) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      const value = trimmed.slice(2).trim();
      if (value) items.push(value);
    }
  }

  return items;
}
