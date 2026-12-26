import { existsSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import ts from 'typescript';

const packageRoot = process.cwd();
const entry = join(packageRoot, 'src', 'index.ts');
if (!existsSync(entry)) throw new Error(`Missing package entry: ${entry}`);

const dist = join(packageRoot, 'dist');
rmSync(dist, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [entry],
  outdir: dist,
  // Registry snapshots contain the artifact, not the consumer's node_modules.
  target: 'node',
  format: 'esm',
  packages: 'bundle',
  // Undici uses this for stack traces. Never bake the builder's workspace into the bundle.
  define: { __filename: 'import.meta.filename' },
  minify: true,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const output = await Bun.file(join(dist, 'index.js')).text();
if (output.includes(realpathSync(join(packageRoot, '..')) + '/')) {
  throw new Error('Plugin bundle contains an absolute build path');
}

const pluginRoot = dirname(Bun.resolveSync('@nerax-ai/plugin', packageRoot));
const semver = dirname(Bun.resolveSync('semver/package.json', pluginRoot));
await Bun.write(join(dist, 'LICENSE.semver'), Bun.file(join(semver, 'LICENSE')));
if (basename(packageRoot).startsWith('provider-')) {
  const undici = dirname(Bun.resolveSync('undici/package.json', packageRoot));
  await Bun.write(join(dist, 'LICENSE.undici'), Bun.file(join(undici, 'LICENSE')));
  await Bun.write(join(dist, 'LICENSE.fetch'), Bun.file(join(undici, 'lib/web/fetch/LICENSE')));
}

const tsc = Bun.spawn(
  ['bunx', '--bun', 'tsc', '-p', 'tsconfig.json', '--emitDeclarationOnly', '--declaration', '--noEmit', 'false'],
  { cwd: packageRoot, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
);
const code = await tsc.exited;
if (code !== 0) process.exit(code);
// TypeScript preserves bundler-style imports. NodeNext needs explicit .js
// specifiers in both the public re-export and its nested declaration graph.
for await (const file of new Bun.Glob('types/**/*.d.ts').scan({ cwd: dist, absolute: true })) {
  const source = await Bun.file(file).text();
  let output = source;
  for (const ref of ts.preProcessFile(source).importedFiles.reverse()) {
    if (!ref.fileName.startsWith('.') || !existsSync(join(dirname(file), ref.fileName + '.d.ts'))) continue;
    // FileReference offsets start at the opening quote. Edit right to left.
    const end = ref.end + 1;
    output = output.slice(0, end) + '.js' + output.slice(end);
  }
  if (output !== source) await Bun.write(file, output);
}

const types = `./types/${basename(packageRoot)}/src/index.js`;
await Bun.write(join(dist, 'index.d.ts'), `export * from '${types}';\nexport { default } from '${types}';\n`);
