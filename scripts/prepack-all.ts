import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { retainedPackages } from './packages';

const root = resolve(import.meta.dir, '..');
const output = join(root, '.artifacts', 'plugins');
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

for (const directory of retainedPackages) {
  const child = Bun.spawn(['bun', 'pm', 'pack', '--destination', output], {
    cwd: join(root, directory),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}
