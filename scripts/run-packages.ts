import { retainedPackages } from './packages';

const command = process.argv[2];
if (!command) throw new Error('package script name is required');

for (const directory of retainedPackages) {
  const child = Bun.spawn(['bun', 'run', '--cwd', directory, command], {
    cwd: new URL('..', import.meta.url).pathname,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await child.exited;
  if (code !== 0) process.exit(code);
}
