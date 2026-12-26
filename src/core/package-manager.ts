import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PackageManager, PackageManagerSchema } from './config.js';
import { isInsidePath, normalizeExistingAncestor, pathExists } from './file-system.js';
import { getGitRoot } from './git.js';

async function detectPackageManagerInDirectory(dir: string): Promise<PackageManager | undefined> {
  if (await pathExists(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await pathExists(path.join(dir, 'bun.lockb'))) return 'bun';
  if (await pathExists(path.join(dir, 'bun.lock'))) return 'bun';
  if (await pathExists(path.join(dir, 'yarn.lock'))) return 'yarn';
  if (await pathExists(path.join(dir, 'package-lock.json'))) return 'npm';

  const packageJsonPath = path.join(dir, 'package.json');
  if (await pathExists(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
        packageManager?: unknown;
      };
      if (typeof packageJson?.packageManager === 'string') {
        const manager = packageJson.packageManager.split('@')[0];
        const parsed = PackageManagerSchema.safeParse(manager);
        if (parsed.success) return parsed.data;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export async function detectPackageManager(cwd: string): Promise<PackageManager> {
  const direct = await detectPackageManagerInDirectory(cwd);
  if (direct) return direct;

  const gitRoot = await getGitRoot(cwd);
  if (!gitRoot) return 'npm';

  const resolvedStart = normalizeExistingAncestor(path.resolve(cwd));
  const resolvedGitRoot = normalizeExistingAncestor(path.resolve(gitRoot));

  let current = resolvedStart;
  while (current !== resolvedGitRoot && isInsidePath(resolvedGitRoot, current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
    const detected = await detectPackageManagerInDirectory(current);
    if (detected) return detected;
  }

  return 'npm';
}

export function packageManagerRunCommand(manager: PackageManager, scriptName: string) {
  return `${manager} run ${scriptName}`;
}
