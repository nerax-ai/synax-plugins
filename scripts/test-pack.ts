import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { retainedPackages } from './packages';
import { endpointDeployment } from './endpoint-deployment';
import { generateDeploymentContract } from './openapi-extensions';

const root = resolve(import.meta.dir, '..');
const artifactsRoot = join(root, '.artifacts');
const pluginArtifacts = join(artifactsRoot, 'plugins');
const dependencyArtifacts = join(artifactsRoot, 'dependencies');
const dependencyRoots = [
  resolve(root, '../nerax/packages/storage'),
  resolve(root, '../nerax/packages/logger'),
  resolve(root, '../nerax/packages/plugin'),
  resolve(root, '../synax/packages/sdk'),
  resolve(root, '../synax/packages/core'),
  resolve(root, '../synax/packages/server'),
  resolve(root, 'node_modules/hono'),
  resolve(root, 'node_modules/undici'),
];

await run(['bun', 'scripts/prepack-all.ts'], root);
rmSync(dependencyArtifacts, { recursive: true, force: true });
mkdirSync(dependencyArtifacts, { recursive: true });
for (const directory of dependencyRoots) {
  await run(['bun', 'pm', 'pack', '--destination', dependencyArtifacts, '--ignore-scripts', '--quiet'], directory);
}

const pluginArchives = retainedPackages.map((directory) => archiveFor(join(root, directory), pluginArtifacts)!);
const dependencyArchives = dependencyRoots.map((directory) => archiveFor(directory, dependencyArtifacts)!);
for (const archive of pluginArchives) auditArchive(archive);

const consumer = mkdtempSync(join(tmpdir(), 'synax-plugin-pack-'));
try {
  const dependencies: Record<string, string> = {};
  for (const [index, name] of retainedPackages.entries()) dependencies[packageJson(join(root, name)).name] = `file:${pluginArchives[index]!}`;
  // A normal application installs the host and plugins. All SDK/Nerax/transport packages
  // must arrive via their actual transitive or peer declarations, not as direct test dependencies.
  const serverIndex = dependencyRoots.findIndex((directory) => packageJson(directory).name === '@synax-ai/server');
  dependencies['@synax-ai/server'] = `file:${dependencyArchives[serverIndex]!}`;
  const overrides = Object.fromEntries(
    dependencyRoots.map((directory, index) => [packageJson(directory).name, `file:${dependencyArchives[index]!}`]),
  );
  writeFileSync(join(consumer, 'package.json'), `${JSON.stringify({
    name: 'synax-plugin-packed-consumer',
    version: '0.0.0',
    private: true,
    type: 'module',
    dependencies,
    // Reuse the existing conformance validator only in this disposable test app.
    devDependencies: { ajv: packageJson(join(root, 'node_modules/ajv')).version },
    overrides,
  }, null, 2)}\n`);
  await run(['bun', '--no-env-file', 'install', '--ignore-scripts'], consumer, process.env, 60_000);
  const originalLock = readFileSync(join(consumer, 'bun.lock'), 'utf8');
  rmSync(join(consumer, 'node_modules'), { recursive: true, force: true });
  await run(['bun', '--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'], consumer, process.env, 60_000);
  if (readFileSync(join(consumer, 'bun.lock'), 'utf8') !== originalLock) throw new Error('Frozen installation changed the lock');

  const pluginMetadata = retainedPackages.map((directory) => {
    const pkg = packageJson(join(root, directory));
    const manifest = JSON.parse(readFileSync(join(root, directory, 'manifest.json'), 'utf8'));
    const [type, declarations] = Object.entries(manifest.contributes)[0] as [string, Array<{ id: string }>];
    return { name: pkg.name, id: manifest.id, type, contributionId: declarations[0]!.id };
  });
  writeFileSync(join(consumer, 'verify.ts'), readFileSync(join(root, 'scripts/packed-consumer.ts'), 'utf8'));
  writeFileSync(join(consumer, 'verify-server-deployment.ts'), readFileSync(join(root, 'scripts/verify-server-deployment.ts'), 'utf8'));
  writeFileSync(join(consumer, 'endpoint-deployment.json'), JSON.stringify(endpointDeployment));
  writeFileSync(join(consumer, 'openapi-deployment.json'), JSON.stringify(await generateDeploymentContract()));
  writeFileSync(join(consumer, 'plugins.json'), JSON.stringify(pluginMetadata));
  writeFileSync(join(consumer, 'types.ts'), declarationConsumer(pluginMetadata.map((entry) => entry.name)));
  writeFileSync(join(consumer, 'tsconfig.json'), `${JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: false }, include: ['types.ts'] }, null, 2)}\n`);

  const xdgRoot = join(consumer, 'xdg');
  const env = {
    ...process.env,
    XDG_DATA_HOME: join(xdgRoot, 'data'),
    XDG_CONFIG_HOME: join(xdgRoot, 'config'),
    XDG_CACHE_HOME: join(xdgRoot, 'cache'),
    XDG_STATE_HOME: join(xdgRoot, 'state'),
  };
  await run(['bun', '--no-env-file', 'verify.ts'], consumer, env);
  await run(['bunx', '--bun', 'tsc', '-p', join(consumer, 'tsconfig.json')], root, env);
  await run(['bunx', '--bun', 'tsc', '-p', join(consumer, 'tsconfig.json'), '--module', 'NodeNext', '--moduleResolution', 'NodeNext'], root, env);

  const lockText = readFileSync(join(consumer, 'bun.lock'), 'utf8');
  if (lockText.includes('../synax/packages/') || lockText.includes('../nerax/packages/') || lockText.includes('workspace:') || lockText.includes('link:')) {
    throw new Error('clean consumer lock references a sibling source or workspace override');
  }

  const report = [...pluginArchives, ...dependencyArchives].map((archive) => ({
    file: basename(archive),
    sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
  }));
  writeFileSync(join(artifactsRoot, 'packed-consumer-lock.txt'), lockText);
  writeFileSync(join(artifactsRoot, 'packed-consumer-package.json'), readFileSync(join(consumer, 'package.json')));
  const heads = Object.fromEntries([['plugins', root], ['synax', resolve(root, '../synax')], ['nerax', resolve(root, '../nerax')]].map(([name, cwd]) => {
    const result = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error('Cannot bind package evidence to source');
    return [name, result.stdout.toString().trim()];
  }));
  writeFileSync(join(artifactsRoot, 'pack-report.json'), `${JSON.stringify({ bun: Bun.version, platform: `${process.platform}-${process.arch}`, heads, lockSha256: createHash('sha256').update(lockText).digest('hex'), artifacts: report }, null, 2)}\n`);
} finally {
  rmSync(consumer, { recursive: true, force: true });
}

function packageJson(directory: string): any {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
}

function archiveFor(directory: string, output: string): string | undefined {
  if (!existsDirectory(output)) return undefined;
  const pkg = packageJson(directory);
  const expected = `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`;
  const exact = join(output, expected);
  return readdirSync(output).includes(expected) ? exact : readdirSync(output).map((name) => join(output, name)).find((file) => basename(file).endsWith(`-${pkg.version}.tgz`) && basename(file).includes(pkg.name.split('/').at(-1)));
}

function existsDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function auditArchive(archive: string): void {
  const result = Bun.spawnSync(['tar', '-tzf', archive], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`cannot inspect ${archive}: ${result.stderr.toString()}`);
  const entries = result.stdout.toString().trim().split('\n').filter(Boolean);
  const forbidden = entries.filter((entry) =>
    (entry.includes('/src/') && !(entry.startsWith('package/dist/types/') && entry.endsWith('.d.ts'))) ||
    entry.includes('/test/') || /(?:bun\.lockb?|tsconfig[^/]*\.json|\.tsbuildinfo)$/.test(entry),
  );
  if (forbidden.length) throw new Error(`${basename(archive)} contains forbidden files: ${forbidden.join(', ')}`);
  const metadata = ['package/package.json', 'package/manifest.json', 'package/LICENSE', 'package/README.md'];
  const required = [...metadata, 'package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/LICENSE.semver'];
  if (basename(archive).startsWith('synax-ai-provider-')) required.push('package/dist/LICENSE.undici', 'package/dist/LICENSE.fetch');
  if (!required.every((file) => entries.includes(file))) {
    throw new Error(`${basename(archive)} is missing deterministic package files`);
  }
  if (entries.some((entry) => !entry.startsWith('package/dist/') && !metadata.includes(entry))) {
    throw new Error(`${basename(archive)} contains a non-allowlisted file`);
  }
}

async function run(
  command: string[],
  cwd: string,
  env: Record<string, string | undefined> = process.env,
  timeoutMs = 120_000,
): Promise<void> {
  const child = Bun.spawn(command, { cwd, env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      child.exited.then((code) => ({ kind: 'exit' as const, code })),
      new Promise<{ kind: 'timeout' }>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), timeoutMs);
      }),
    ]);
    if (result.kind === 'timeout') {
      await terminateProcessTree(child.pid, child.exited);
      throw new Error(`${command.join(' ')} timed out after ${timeoutMs}ms`);
    }
    if (result.code !== 0) throw new Error(`${command.join(' ')} failed with exit code ${result.code}`);
  } finally {
    if (timer) clearTimeout(timer);
    if (isProcessAlive(child.pid)) await terminateProcessTree(child.pid, child.exited);
  }
}

async function terminateProcessTree(pid: number, exited: Promise<number>): Promise<void> {
  const pids = processTree(pid);
  signalProcesses(pids, 'SIGTERM');
  const stopped = await Promise.race([
    exited.then(() => true),
    Bun.sleep(2_000).then(() => false),
  ]);
  const survivors = pids.filter(isProcessAlive);
  if (!stopped || survivors.length > 0) signalProcesses(survivors, 'SIGKILL');
  await Promise.race([exited.catch(() => 0), Bun.sleep(2_000)]);
}

function processTree(rootPid: number): number[] {
  const result = Bun.spawnSync(['ps', '-axo', 'pid=,ppid='], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) return [rootPid];
  const children = new Map<number, number[]>();
  for (const line of result.stdout.toString().split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    const entries = children.get(parentPid) ?? [];
    entries.push(pid);
    children.set(parentPid, entries);
  }
  const ordered: number[] = [];
  const visit = (pid: number): void => {
    for (const childPid of children.get(pid) ?? []) visit(childPid);
    ordered.push(pid);
  };
  visit(rootPid);
  return ordered;
}

function signalProcesses(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try { process.kill(pid, signal); } catch (error: any) {
      if (error?.code !== 'ESRCH') throw error;
    }
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}


function declarationConsumer(packageNames: string[]): string {
  return `import type { SynaxPluginContext } from '@synax-ai/sdk';\n${packageNames.map((name, index) => `import plugin${index} from '${name}';`).join('\n')}\nconst plugins = [${packageNames.map((_name, index) => `plugin${index}`).join(', ')}];\nfor (const plugin of plugins) { const setup: (ctx: SynaxPluginContext) => void | Promise<void> = plugin.setup; void setup; }\n`;
}
