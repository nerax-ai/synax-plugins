import { existsSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

const packageRoot = process.cwd();
const entry = join(packageRoot, 'src', 'index.ts');
if (!existsSync(entry)) throw new Error(`Missing package entry: ${entry}`);

const dist = join(packageRoot, 'dist');
rmSync(dist, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [entry],
  outdir: dist,
  target: 'bun',
  format: 'esm',
  external: ['@nerax-ai/plugin', '@synax-ai/sdk'],
  sourcemap: 'external',
  minify: false,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const tsc = Bun.spawn(
  ['bunx', '--bun', 'tsc', '-p', 'tsconfig.json', '--emitDeclarationOnly', '--declaration', '--noEmit', 'false'],
  { cwd: packageRoot, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
);
const code = await tsc.exited;
if (code !== 0) process.exit(code);
// Shared source declarations keep their relative imports inside the plugin tarball.
// The public type entry stays stable even when tsc's common source root is wider.
const nestedTypes = join(dist, 'types', basename(packageRoot), 'src', 'index.d.ts');
if (existsSync(nestedTypes)) {
  const entry = `./types/${basename(packageRoot)}/src/index`;
  await Bun.write(join(dist, 'index.d.ts'), `export * from '${entry}';\nexport { default } from '${entry}';\n`);
}
