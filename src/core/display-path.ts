import path from 'node:path';
import { isInsidePath, normalizeExistingAncestor } from './file-system.js';

export function toSafeDisplayPath(cwd: string, filePath: string) {
  let normalizedCwd: string;
  let normalizedTarget: string;
  try {
    normalizedCwd = normalizeExistingAncestor(path.resolve(cwd));
    normalizedTarget = normalizeExistingAncestor(path.resolve(cwd, filePath));
  } catch {
    return path.basename(filePath);
  }

  if (!isInsidePath(normalizedCwd, normalizedTarget)) {
    return path.basename(filePath);
  }
  return path.relative(normalizedCwd, normalizedTarget).split(path.sep).join('/');
}
