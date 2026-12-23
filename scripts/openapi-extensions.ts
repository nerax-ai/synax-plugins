import ts from 'typescript';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { gatewayRejectionStatusCode } from '@synax-ai/sdk';
import type { EndpointConfig } from '@synax-ai/server';
import { endpointDeployment } from './endpoint-deployment';

const root = resolve(import.meta.dir, '..');
type Schema = Record<string, unknown>;
export interface Operation {
  operationId: string;
  requestBody?: { required: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, { description: string; content: Record<string, { schema: Schema }>; headers?: Record<string, unknown> }>;
  'x-source': string;
}
export interface Contract {
  openapi: '3.1.0'; info: { title: string; version: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
  'x-provenance': { repository: string; commit: string; sources: Record<string, string>; synax: string; nerax: string };
}
export interface DeploymentContract extends Contract {
  'x-provenance': Contract['x-provenance'] & {
    deployment: { config: { endpoints: EndpointConfig[] }; configSha256: string };
    host: { version: string; commit: string; sources: Record<string, string> };
  };
}

/** The generator reads the real app.get/post handlers and c.req.json/c.json types.
 * There is no parallel route/DTO registry; missing types fail generation. */
export async function generateContracts(): Promise<Record<'openai' | 'anthropic', Contract>> {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.test.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();
  const result = {} as Record<'openai' | 'anthropic', Contract>;
  for (const name of ['openai', 'anthropic'] as const) {
    const schemas: Record<string, Schema> = {};
    const objects = new Map<ts.Type, string>();
    function schema(type: ts.Type): Schema {
      if (type.aliasSymbol?.name === 'JSONSchema') return { type: 'object', additionalProperties: true };
      if (type.flags & ts.TypeFlags.Any) throw new Error(`Untyped public DTO: ${checker.typeToString(type)}`);
      if (type.flags & ts.TypeFlags.Unknown) return {}; // Explicit opaque JSON/tool payload, not a DTO.
      if (type.flags & ts.TypeFlags.Never) return { not: {} };
      if (type.flags & ts.TypeFlags.Null) return { type: 'null' };
      if (type.isStringLiteral()) return { type: 'string', const: type.value };
      if (type.isNumberLiteral()) return { type: 'number', const: type.value };
      if (type.flags & ts.TypeFlags.BooleanLiteral) return { type: 'boolean', const: checker.typeToString(type) === 'true' };
      if (type.flags & ts.TypeFlags.StringLike) return { type: 'string' };
      if (type.flags & ts.TypeFlags.NumberLike) return { type: 'number' };
      if (type.flags & ts.TypeFlags.BooleanLike) return { type: 'boolean' };
      const known = objects.get(type);
      if (known) return { $ref: `#/components/schemas/${known}` };
      const id = `DTO${objects.size + 1}`;
      objects.set(type, id);
      if (type.isUnion()) {
        const members = type.types.filter((member) => !(member.flags & ts.TypeFlags.Undefined));
        schemas[id] = members.length === 1 ? schema(members[0]!) : { anyOf: members.map(schema) };
        return { $ref: `#/components/schemas/${id}` };
      }
      if (type.isIntersection()) {
        schemas[id] = { allOf: type.types.map(schema) };
        return { $ref: `#/components/schemas/${id}` };
      }
      if (checker.isArrayType(type)) {
        schemas[id] = { type: 'array', items: schema(checker.getTypeArguments(type as ts.TypeReference)[0]!) };
        return { $ref: `#/components/schemas/${id}` };
      }
      if (!(type.flags & ts.TypeFlags.Object)) throw new Error(`Unsupported JSON type: ${checker.typeToString(type)}`);
      const properties: Record<string, Schema> = {};
      const required: string[] = [];
      for (const property of checker.getPropertiesOfType(type)) {
        const declaration = property.valueDeclaration ?? property.declarations?.[0];
        if (!declaration) throw new Error(`Missing property declaration: ${property.name}`);
        const propertyType = checker.getTypeOfSymbolAtLocation(property, declaration);
        properties[property.name] = schema(propertyType);
        const omittedByJSON = propertyType.isUnion() && propertyType.types.some((member) => member.flags & ts.TypeFlags.Undefined);
        if (!(property.flags & ts.SymbolFlags.Optional) && !omittedByJSON) required.push(property.name);
      }
      const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
      schemas[id] = { type: 'object', properties, ...(required.length ? { required } : {}),
        // TypeScript object DTOs are open; the runtime does not reject unknown JSON fields.
        additionalProperties: index ? schema(index) : true };
      return { $ref: `#/components/schemas/${id}` };
    }
    const paths: Contract['paths'] = {};
    const sources: Record<string, string> = {};
    for (const file of program.getSourceFiles()) {
      const path = relative(root, file.fileName);
      if (!path.startsWith(`endpoint-${name}/src/`) || file.isDeclarationFile) continue;
      sources[path] = createHash('sha256').update(await readFile(file.fileName)).digest('hex');
      function visit(node: ts.Node): void {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && ['get', 'post'].includes(node.expression.name.text) && node.expression.expression.getText(file) === 'app') {
          const [pathNode, handler] = node.arguments;
          if (!pathNode || !ts.isStringLiteral(pathNode) || !handler) throw new Error(`Unresolved route in ${path}`);
          const method = node.expression.name.text;
          let request: Schema | undefined, success: Schema | undefined, error: Schema | undefined;
          let streaming = false;
          function inspect(child: ts.Node): void {
            if (ts.isCallExpression(child)) {
              const call = child.expression.getText(file);
              if (call === 'c.req.json') {
                if (!child.typeArguments?.[0]) throw new Error(`Untyped body in ${path}`);
                request = schema(checker.getTypeFromTypeNode(child.typeArguments[0]));
              }
              if (call === 'c.json') {
                if (!child.arguments[0]) throw new Error(`Empty response in ${path}`);
                const value = schema(checker.getTypeAtLocation(child.arguments[0]));
                if (child.arguments.length > 1) error = value; else success = value;
              }
              if (call === 'endpointSSE') streaming = true;
            }
            ts.forEachChild(child, inspect);
          }
          inspect(handler);
          if (!success || (method === 'post' && (!request || !error))) throw new Error(`Incomplete route contract: ${method} ${pathNode.text}`);
          const responses: Operation['responses'] = { '200': { description: 'Success', content: { 'application/json': { schema: success },
            ...(streaming ? { 'text/event-stream': { schema: { type: 'string', description: 'Protocol SSE; after first output errors use an in-band terminal frame, never a replacement HTTP status.' } } } : {}) } } };
          if (error) {
            responses.default = { description: 'Sanitized failure before response headers', content: { 'application/json': { schema: error } } };
            for (const kind of ['deny', 'throttle', 'quota_exceeded', 'capacity_exceeded'] as const) {
              const status = gatewayRejectionStatusCode(kind);
              responses[String(status)] = { description: 'Gateway Policy rejection before first output', content: { 'application/json': { schema: error } },
                ...([429, 503].includes(status) ? { headers: { 'Retry-After': { description: 'Optional ceil(retryAfterMs / 1000) seconds, including zero; invalid, negative, non-finite or unsafe values are omitted.', schema: { type: 'string', pattern: '^[0-9]+$' } } } } : {}) };
            }
          }
          const operations = paths[pathNode.text] ??= {};
          if (operations[method]) throw new Error(`Duplicate ${name} route ${method} ${pathNode.text}`);
          operations[method] = { operationId: `${name}_${method}_${pathNode.text.replace(/\W+/g, '_')}`, responses,
            ...(request ? { requestBody: { required: true, content: { 'application/json': { schema: request } } } } : {}), 'x-source': `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}` };
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
    }
    if (!Object.keys(paths).length) throw new Error(`No actual ${name} routes discovered`);
    // Include transitive local wire DTOs/helpers, not just the route-owning files.
    for (const file of program.getSourceFiles()) {
      const path = relative(root, file.fileName);
      if (!file.isDeclarationFile && ((/^provider-[^/]+\//.test(path) && path.includes('/src/') && path.endsWith('.ts')) || (path.startsWith('shared/') && path.endsWith('.ts')))) {
        sources[path] = createHash('sha256').update(await readFile(file.fileName)).digest('hex');
      }
    }
    const version = JSON.parse(await readFile(resolve(root, `endpoint-${name}/package.json`), 'utf8')).version as string;
    result[name] = { openapi: '3.1.0', info: { title: `Synax ${name} Endpoint`, version }, paths, components: { schemas },
      'x-provenance': { repository: 'nerax-ai/synax-plugins', commit: head(root), sources, synax: head(resolve(root, '../synax')), nerax: head(resolve(root, '../nerax')) } };
  }
  return result;
}

/** Materialize existing Host mounts, without changing endpoint-local contracts or
 * defining a new route registry. The input is the same explicit test deployment
 * consumed by createServer, not a promise about product-default topology. */
export async function generateDeploymentContract(
  config: { endpoints: EndpointConfig[] } = endpointDeployment,
  contracts?: Awaited<ReturnType<typeof generateContracts>>,
): Promise<DeploymentContract> {
  const local = contracts ?? await generateContracts();
  const paths: Contract['paths'] = {};
  const schemas: Record<string, Schema> = {};
  const sources: Record<string, string> = {};
  const mounts: string[] = [];
  const used = new Set<string>();
  for (const endpoint of config.endpoints) {
    const name = (['openai', 'anthropic'] as const).find((name) => endpoint.use === `@synax-ai/endpoint-${name}/${name}`);
    if (!name) throw new Error(`Unknown endpoint in deployment: ${endpoint.use}`);
    const prefix = endpoint.basePath;
    // This artifact describes an explicit canonical-prefix deployment. Reject
    // unverified normalization/root semantics instead of inventing Host behavior.
    if (!prefix || !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(prefix)) throw new Error(`Expected explicit canonical non-root basePath prefix: ${prefix}`);
    if (mounts.some((previous) => previous === prefix || previous.startsWith(`${prefix}/`) || prefix.startsWith(`${previous}/`))) throw new Error(`Deployment mount collision: ${prefix}`);
    if (used.has(endpoint.use)) throw new Error(`Duplicate endpoint instance: ${endpoint.use}`);
    if (Object.keys(endpoint.options ?? {}).length) throw new Error(`Endpoint options are Host-owned: ${endpoint.use}`);
    mounts.push(prefix);
    used.add(endpoint.use);
    const contract = local[name];
    function rewrite<T>(value: T): T {
      if (Array.isArray(value)) return value.map(rewrite) as T;
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => {
        if (key === '$ref' && typeof item === 'string') {
          if (!item.startsWith('#/components/schemas/')) throw new Error(`Unsupported contract reference: ${item}`);
          const id = item.slice('#/components/schemas/'.length);
          if (!Object.hasOwn(contract.components.schemas, id)) throw new Error(`Unresolved contract reference: ${item}`);
          return [key, `#/components/schemas/${name}_${id}`];
        }
        return [key, rewrite(item)];
      })) as T;
    }
    for (const [id, schema] of Object.entries(contract.components.schemas)) schemas[`${name}_${id}`] = rewrite(schema);
    for (const [path, methods] of Object.entries(contract.paths)) {
      const mounted = paths[`${prefix}${path}`] ??= {};
      for (const [method, operation] of Object.entries(methods)) {
        if (mounted[method]) throw new Error(`Duplicate deployment operation: ${method} ${prefix}${path}`);
        mounted[method] = rewrite(operation);
      }
    }
    Object.assign(sources, contract['x-provenance'].sources);
  }
  if (!mounts.length) throw new Error('Deployment requires actual endpoint mounts');
  for (const path of ['scripts/openapi-extensions.ts', 'scripts/endpoint-deployment.ts']) sources[path] = digest(await readFile(resolve(root, path)));
  const hostRoot = resolve(root, '../synax');
  const hostSources: Record<string, string> = {};
  for (const path of ['packages/server/package.json', 'packages/server/src/server.ts', 'packages/server/src/route-slot.ts', 'packages/server/src/types.ts']) hostSources[path] = digest(await readFile(resolve(hostRoot, path)));
  const hostPackage = JSON.parse(await readFile(resolve(hostRoot, 'packages/server/package.json'), 'utf8'));
  return {
    openapi: '3.1.0', info: { title: 'Synax explicit Endpoint deployment', version: hostPackage.version }, paths, components: { schemas },
    'x-provenance': {
      repository: 'nerax-ai/synax-plugins', commit: head(root), sources, synax: head(hostRoot), nerax: head(resolve(root, '../nerax')),
      deployment: { config: structuredClone(config), configSha256: digest(JSON.stringify(config)) },
      host: { version: hostPackage.version, commit: head(hostRoot), sources: hostSources },
    },
  };
}

function digest(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex'); }
function head(cwd: string): string {
  const result = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`Cannot resolve provenance: ${cwd}`);
  return result.stdout.toString().trim();
}

if (import.meta.main) {
  const contracts = await generateContracts();
  await mkdir(resolve(root, '.artifacts'), { recursive: true });
  for (const [name, contract] of Object.entries({ ...contracts, deployment: await generateDeploymentContract(endpointDeployment, contracts) })) {
    const path = resolve(root, '.artifacts', `openapi-${name}.json`);
    await writeFile(path, JSON.stringify(contract, null, 2) + '\n');
    console.log(`${name}: ${Object.keys(contract.paths).length} actual routes → ${path}`);
  }
}
