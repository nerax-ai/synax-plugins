import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeContributionDescriptors, validateManifest, runPluginFixtureHost } from '@nerax-ai/plugin';

const packageRoot = resolve(process.argv[2] ?? '.');
const manifest = JSON.parse(readFileSync(join(packageRoot, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const validation = validateManifest(manifest);
if (!validation.ok) throw new Error(validation.issues.map((issue) => `${issue.field}: ${issue.message}`).join('; '));
if (pkg.name !== manifest.id) throw new Error('package name and Manifest id differ');
if (pkg.version !== manifest.version) throw new Error('package and Manifest versions differ');
if (manifest.runtime?.main !== 'dist/index.js') throw new Error('Manifest runtime must use dist/index.js');
if (pkg.exports?.['.']?.import !== './dist/index.js' || pkg.types !== './dist/index.d.ts') {
  throw new Error('package exports must point only at dist');
}
const descriptors = normalizeContributionDescriptors(manifest.contributes ?? {});
if (!descriptors.ok || descriptors.descriptors?.length !== 1 || descriptors.descriptors[0]?.executable !== true) {
  throw new Error('package must declare exactly one executable contribution');
}
for (const file of ['dist/index.js', 'dist/index.d.ts']) {
  if (!existsSync(join(packageRoot, file))) throw new Error(`missing ${basename(file)}`);
}
const topLevel = readdirSync(packageRoot);
if (topLevel.some((name) => name === 'bun.lock' || name === 'bun.lockb')) throw new Error('leaf lockfile is forbidden');

const plugin = (await import(pathToFileURL(join(packageRoot, 'dist/index.js')).href)).default;
const fixture = await runPluginFixtureHost({ plugin });
try {
  if (fixture.snapshot.plugins[manifest.id]?.state !== 'active') throw new Error('Packaged plugin did not activate');
  if (JSON.stringify(fixture.contributions) !== JSON.stringify(descriptors.descriptors)) {
    throw new Error('Packaged plugin descriptors differ from the shipped Manifest');
  }
  const descriptor = fixture.contributions[0]!;
  await fixture.registry.resolveContribution(manifest.id, descriptor.type, descriptor.id);
} finally { await fixture.close(); }
