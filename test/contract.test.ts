import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  normalizeContributionDescriptors,
  validateContributionBindings,
  validateManifest,
  validateOptions,
  runPluginFixtureHost,
} from '@nerax-ai/plugin';
import { endpointPackages, providerPackages, retainedPackages } from '../scripts/packages';

const root = resolve(import.meta.dir, '..');

describe('published plugin contracts', () => {
  for (const directory of retainedPackages) {
    test(`${directory} has one authoritative descriptor and one runtime-only binding`, async () => {
      const packageRoot = join(root, directory);
      const manifest = JSON.parse(readFileSync(join(packageRoot, 'manifest.json'), 'utf8'));
      const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
      const validation = validateManifest(manifest);
      expect(validation.issues).toEqual([]);
      expect(validation.ok).toBe(true);
      expect(manifest.runtime).toEqual({ main: 'dist/index.js', module: 'esm' });
      expect(pkg.name).toBe(manifest.id);
      expect(pkg.version).toBe(manifest.version);
      expect(pkg.main).toBe('./dist/index.js');
      expect(pkg.types).toBe('./dist/index.d.ts');
      expect(pkg.files).toEqual(['dist', 'manifest.json']);
      expect(pkg.exports).toEqual({ '.': { types: './dist/index.d.ts', import: './dist/index.js' } });
      expect(pkg.peerDependencies).toEqual({ '@nerax-ai/plugin': '^0.2.0', '@synax-ai/sdk': '^0.2.0' });

      const descriptors = normalizeContributionDescriptors(manifest.contributes ?? {});
      expect(descriptors.issues).toEqual([]);
      expect(descriptors.descriptors).toHaveLength(1);
      expect(descriptors.descriptors?.[0]?.executable).toBe(true);

      const moduleUrl = `${pathToFileURL(join(packageRoot, 'src/index.ts')).href}?contract=${crypto.randomUUID()}`;
      const plugin = (await import(moduleUrl)).default;
      const host = await runPluginFixtureHost({ plugin });
      try {
        expect(host.snapshot.plugins[manifest.id]?.state).toBe('active');
        expect(host.contributions).toEqual(descriptors.descriptors!);
        const descriptor = host.contributions[0]!;
        const lease = await host.registry.resolveContribution(manifest.id, descriptor.type, descriptor.id);
        expect(lease.descriptor).toEqual(descriptor);
      } finally { await host.close(); }
    });
  }

  test('provider descriptors expose only scalar authorized options', () => {
    for (const directory of providerPackages) {
      const manifest = JSON.parse(readFileSync(join(root, directory, 'manifest.json'), 'utf8'));
      const pkg = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8'));
      expect(pkg.dependencies).toEqual({ undici: '^7.0.0' });
      expect(manifest.permissions).toEqual(['network']);
      const descriptor = normalizeContributionDescriptors(manifest.contributes).descriptors![0]!;
      if (directory === 'provider-systemone') {
        expect(validateOptions(descriptor.schema, { endpoint: 'https://service.example/v1/systemone' }, descriptor.defaultOptions).ok).toBe(true);
        expect(validateOptions(descriptor.schema, {}, descriptor.defaultOptions).ok).toBe(false);
        expect(descriptor.schema?.fields?.find((field) => field.name === 'apiKey')).toMatchObject({ secret: true, required: false });
        expect(validateOptions(descriptor.schema, { endpoint: 'https://service.example', headers: {} }, descriptor.defaultOptions).ok).toBe(false);
        continue;
      }
      expect(validateOptions(descriptor.schema, { ...descriptor.defaultOptions, apiKey: 'test-key' }, descriptor.defaultOptions).ok).toBe(true);
      for (const removed of ['headers', 'models']) {
        const result = validateOptions(descriptor.schema, { apiKey: 'test-key', [removed]: {} }, descriptor.defaultOptions);
        expect(result.ok).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'unknown_option')).toBe(true);
      }
      expect(descriptor.schema?.fields?.find((field) => field.name === 'apiKey')).toMatchObject({ secret: true, required: true });
    }
  });

  test('endpoint descriptors reject Host-owned basePath and carry no privilege', () => {
    for (const directory of endpointPackages) {
      const manifest = JSON.parse(readFileSync(join(root, directory, 'manifest.json'), 'utf8'));
      const pkg = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8'));
      expect(pkg.dependencies).toEqual({ hono: '^4.11.7' });
      expect(manifest.permissions).toBeUndefined();
      const descriptor = normalizeContributionDescriptors(manifest.contributes).descriptors![0]!;
      expect(validateOptions(descriptor.schema, { basePath: '/forbidden' }, descriptor.defaultOptions).issues).toContainEqual(
        expect.objectContaining({ code: 'unknown_option', field: 'options.basePath' }),
      );
    }
  });

  test('binding contract rejects every divergent runtime shape before publication', () => {
    const descriptors = [{ type: 'provider', id: 'main', executable: true }] as const;
    const factory = () => ({ id: 'test' });
    const issueCodes = (bindings: unknown[]) => validateContributionBindings(descriptors, bindings, { requireExecutableBindings: true }).issues.map((issue) => issue.code);
    expect(issueCodes([])).toContain('missing_binding');
    expect(issueCodes([{ type: 'provider', id: 'extra', factory }])).toContain('undeclared_binding');
    expect(issueCodes([{ type: 'provider', id: 'main', factory }, { type: 'provider', id: 'main', factory }])).toContain('duplicate_binding');
    expect(issueCodes([{ type: 'endpoint', id: 'main', factory }])).toContain('binding_type_mismatch');
    expect(issueCodes([{ type: 'provider', id: 'main', factory, displayName: 'forbidden' }])).toContain('metadata_redeclaration');
    expect(validateContributionBindings([{ type: 'provider', id: 'main', executable: false }], [{ type: 'provider', id: 'main', factory }]).issues.map((issue) => issue.code)).toContain('non_executable_binding');
  });

  test('runtime package installation and obsolete package surfaces are absent', () => {
    expect(existsSync(join(root, 'provider-ai-sdk')) && walk(join(root, 'provider-ai-sdk')).length > 0).toBe(false);
    const forbidden: string[] = [];
    for (const file of walk(root)) {
      if (file.includes('/node_modules/') || file.endsWith('/bun.lock') || file.endsWith('/bun.lockb')) continue;
      if (file === import.meta.path) continue;
      const content = readFileSync(file, 'utf8');
      if (/\bbun\s+add\b|ctx\.register\(|PluginStorage|test-schema\.js|test-stream\.ts/.test(content)) forbidden.push(file);
    }
    expect(forbidden).toEqual([]);
    for (const directory of retainedPackages) {
      expect(existsSync(join(root, directory, 'bun.lock'))).toBe(false);
      expect(existsSync(join(root, directory, 'bun.lockb'))).toBe(false);
    }
  });
});

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === '.git' || entry === 'node_modules' || entry === '.artifacts') continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (/\.(?:ts|js|json|md)$/.test(entry)) files.push(path);
  }
  return files;
}
