/**
 * Project memory for DeepSeek Harness.
 *
 * Every project gets one private memory directory under the harness home:
 * `$DSH_HOME/projects/<project-slug>/memory`. The first step of every
 * conversation in that project loads top-level Markdown and available topic
 * paths into a durable `<system-reminder>` message. Completed turns can produce
 * automatic notes alongside files maintained with the `memory` tool.
 * Memory stays outside the project directory, so project-specific
 * knowledge no longer has to be mixed into the user-global `~/.dsh/AGENTS.md`
 * (which every project reads) or into a project `AGENTS.md` (which every agent
 * working in that checkout reads).
 *
 * The reminder is ordinary sourced `user/message` content: it replays, compacts,
 * and resumes like other history, and a conversation whose memory changed is
 * handed a complete replacement snapshot on the next turn.
 *
 * @module dsh-project-automemory
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { dshHomeDisplay, resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import z from '@deepseek-ai/schemastery';
import { createMemoryTool } from './lib/tool.js';
import { findProjectRoot, memoryDirectoryDisplay, memoryPathParts, resolveProjectLocation } from './lib/paths.js';
import { renderMemoryContext } from './lib/render.js';
import { loadMemorySnapshot, memoryDigest } from './lib/store.js';
import { installAutoExtraction } from './lib/extract.js';
import { CAPACITY_THRESHOLD, MIN_AUTO_MEMORY_BYTES } from './lib/auto-memory.js';
import { installMemoryPanel, MAX_RECENT_COUNT } from './lib/panel.js';

/** Cordis plugin name used by loader diagnostics. */
export const name = 'project-memory';

/** Services required before the plugin can activate. */
export const inject = ['tools', 'workingDirectory'];

const DEFAULT_EXTRACT_TIMEOUT_MS = 20000;
const DEFAULT_AUTO_MEMORY_BYTES = 64 * 1024;
const DEFAULT_RECENT_COUNT = 5;
const MAX_TIMEOUT_MS = 2147483647;
const DEFAULT_MAX_BYTES = 16384;
const DEFAULT_MAX_SOURCE_BYTES = 262144;
const DEFAULT_PROJECT_ROOT_MARKERS = ['.git'];
const DEFAULT_INDEX_FILE = 'MEMORY.md';

const byteBudget = (min, value) => z.number().min(min).max(Number.MAX_SAFE_INTEGER).step(1).default(value);

/** Schemastery validation for the row's configuration. */
export const Config = z.object({
  maxBytes: byteBudget(0, DEFAULT_MAX_BYTES),
  maxSourceBytes: byteBudget(1, DEFAULT_MAX_SOURCE_BYTES),
  projectRootMarkers: z.array(z.string()).default(DEFAULT_PROJECT_ROOT_MARKERS),
  indexFile: z.string().default(DEFAULT_INDEX_FILE),
  autoExtract: z.boolean().default(true),
  extractProvider: z.string().default(''),
  extractModel: z.string().default(''),
  extractToolTrace: z.boolean().default(false),
  autoExtractTimeoutMs: z.number().min(1).max(MAX_TIMEOUT_MS).step(1).default(DEFAULT_EXTRACT_TIMEOUT_MS),
  maxAutoMemoryBytes: byteBudget(1, DEFAULT_AUTO_MEMORY_BYTES),
  recentMemoryCount: z.number().min(1).max(MAX_RECENT_COUNT).step(1).default(DEFAULT_RECENT_COUNT),
});

/** Source `kind` of the durable project-memory reminder message. */
const SOURCE_KIND = 'project-memory';

/**
 * Normalize and validate the row configuration, resolve the process harness home.
 * @param rowConfig - raw plugin configuration from the loader row.
 * @returns normalized runtime configuration.
 */
function resolveRuntimeConfig(rowConfig) {
  const maxBytes = rowConfig?.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError('project-memory: maxBytes must be a non-negative safe integer');
  }
  const maxSourceBytes = rowConfig?.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes <= 0) {
    throw new TypeError('project-memory: maxSourceBytes must be a positive safe integer');
  }
  const autoExtract = rowConfig?.autoExtract ?? true;
  if (typeof autoExtract !== 'boolean') {
    throw new TypeError('project-memory: autoExtract must be a boolean');
  }
  const extractToolTrace = rowConfig?.extractToolTrace ?? false;
  if (typeof extractToolTrace !== 'boolean') {
    throw new TypeError('project-memory: extractToolTrace must be a boolean');
  }
  function routeField(name) {
    const value = rowConfig?.[name] ?? '';
    if (typeof value !== 'string' || /\p{Cc}/u.test(value)) throw new TypeError(`project-memory: ${name} must be a string without control characters`);
    return value.trim();
  }
  const extractProvider = routeField('extractProvider');
  const extractModel = routeField('extractModel');
  const autoExtractTimeoutMs = rowConfig?.autoExtractTimeoutMs ?? DEFAULT_EXTRACT_TIMEOUT_MS;
  if (!Number.isSafeInteger(autoExtractTimeoutMs) || autoExtractTimeoutMs < 1 || autoExtractTimeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError('project-memory: autoExtractTimeoutMs must be an integer from 1 to 2147483647');
  }
  const maxAutoMemoryBytes = rowConfig?.maxAutoMemoryBytes ?? DEFAULT_AUTO_MEMORY_BYTES;
  if (!Number.isSafeInteger(maxAutoMemoryBytes) || maxAutoMemoryBytes < 1) {
    throw new TypeError('project-memory: maxAutoMemoryBytes must be a positive integer');
  }
  const recentMemoryCount = rowConfig?.recentMemoryCount ?? DEFAULT_RECENT_COUNT;
  if (!Number.isInteger(recentMemoryCount) || recentMemoryCount < 1 || recentMemoryCount > MAX_RECENT_COUNT) {
    throw new TypeError(`project-memory: recentMemoryCount must be an integer from 1 to ${MAX_RECENT_COUNT}`);
  }
  const markers = rowConfig?.projectRootMarkers ?? DEFAULT_PROJECT_ROOT_MARKERS;
  if (!Array.isArray(markers) || markers.length === 0 || markers.some((marker) => typeof marker !== 'string' || marker.length === 0 || /[\\/]/.test(marker))) {
    throw new TypeError('project-memory: projectRootMarkers must be a non-empty array of directory names');
  }
  const indexFile = rowConfig?.indexFile ?? DEFAULT_INDEX_FILE;
  if (typeof indexFile !== 'string' || indexFile.length === 0 || indexFile === '.' || indexFile === '..' || /[\\/]/.test(indexFile)) {
    throw new TypeError('project-memory: indexFile must be a plain file name inside the memory directory');
  }
  memoryPathParts(indexFile);
  const dshHome = resolveDshHome();
  const autoMemoryLimit = Math.min(maxAutoMemoryBytes, maxSourceBytes);
  return {
    maxBytes,
    maxSourceBytes,
    autoExtract: autoExtract && maxBytes > 0 && autoMemoryLimit >= MIN_AUTO_MEMORY_BYTES,
    extractProvider,
    extractModel,
    extractToolTrace,
    autoExtractTimeoutMs,
    maxAutoMemoryBytes: autoMemoryLimit,
    recentMemoryCount,
    projectRootMarkers: [...markers],
    indexFile,
    dshHome,
    homeDisplay: dshHomeDisplay(dshHome),
  };
}

/**
 * Read the source of the newest project-memory message still visible on
 * the session surface. The source records the digest of the memory *content*
 * (not of the rendered text), so re-rendering the same memory in different
 * wording still counts as the same snapshot.
 * @param session - owning session.
 * @returns the visible source, or `undefined` when no snapshot is visible.
 */
function visibleMemorySource(session) {
  const nodes = session.surface?.nodes;
  if (nodes === undefined || nodes.length === 0) return undefined;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const event = session.eventAt(nodes[index]);
    if (event?.type !== 'user/message') continue;
    const source = event.data?.source;
    if (source?.kind === SOURCE_KIND) return source;
  }
  return undefined;
}

/**
 * Load the calling project's memory and render the message that should enter
 * the next request, if the conversation is missing a current snapshot.
 * @param config - normalized runtime configuration.
 * @param states - per-session cache of the last verified snapshot.
 * @param session - the session whose step is being prepared.
 * @param location - verified location shared with the turn's automatic writer.
 * @param signal - the turn's cancellation signal.
 * @param observeIndex - track newly saved explicit notes without storing their text.
 * @returns the durable reminder message, or `undefined` when it is unchanged.
 */
async function composeMemoryMessage(config, states, session, location, signal, observeIndex) {
  const displayPath = memoryDirectoryDisplay(config.homeDisplay, location.slug);
  const visible = visibleMemorySource(session);
  const sameDirectory = visible?.memoryDirectory === displayPath;
  const cached = states.get(session);
  const canReuse = sameDirectory && cached && cached.memoryDir === location.memoryDir && cached.digest === visible.digest;
  const snapshot = location.memoryDir ? await loadMemorySnapshot({
    memoryDir: location.memoryDir,
    createDirectory: false,
    indexFile: config.indexFile,
    maxSourceBytes: config.maxSourceBytes,
    previousFingerprint: canReuse ? cached.fingerprint : undefined,
    signal,
  }) : { files: [] };
  signal?.throwIfAborted();
  if (snapshot === undefined) return undefined;
  if (location.memoryDir) observeIndex?.(location.memoryDir, snapshot.files.find(file => file.name === snapshot.indexName)?.content);
  const digest = memoryDigest(snapshot.files, snapshot.topics);
  states.set(session, {
    memoryDir: location.memoryDir,
    digest,
    fingerprint: snapshot.cacheable ? snapshot.fingerprint : undefined,
  });
  if (sameDirectory && digest === visible.digest) return undefined;
  const rendered = renderMemoryContext({
    files: snapshot.files,
    topics: snapshot.topics,
    autoName: snapshot.autoBytes ? snapshot.autoName : undefined,
    displayPath,
    indexFile: config.indexFile,
    maxBytes: config.maxBytes,
    autoExtract: config.autoExtract,
    nearCapacity: config.autoExtract && snapshot.autoBytes >= config.maxAutoMemoryBytes * CAPACITY_THRESHOLD,
    changed: visible !== undefined,
    switched: visible !== undefined && !sameDirectory,
  });
  if (rendered.text.length === 0) return undefined;
  return createUserMessage({
    content: [{ type: 'text', text: rendered.text }],
    source: {
      kind: SOURCE_KIND,
      form: 'snapshot',
      digest,
      memoryDirectory: displayPath,
      files: rendered.includedFiles,
    },
  });
}

/**
 * Register the memory tool and the per-turn memory loader.
 * @param ctx - plugin context owned by the Host row.
 * @param rowConfig - row configuration from the loader.
 */
export function apply(ctx, rowConfig) {
  const config = resolveRuntimeConfig(rowConfig);
  const pending = new Map();
  const notices = new WeakMap();
  const extraction = config.autoExtract ? installAutoExtraction(ctx, config, pending, notices) : undefined;
  ctx.effect(() => ctx.tools.register(createMemoryTool({ ctx, config, reviewWrite: extraction?.reviewWrite })), 'project-memory.tool');
  installMemoryPanel(ctx, config, pending, notices);
  if (config.maxBytes <= 0) return;
  const sessionStates = new WeakMap();
  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal, modelSelection }, next) => {
    const decision = await next();
    try {
      if (decision.kind === 'reject' || signal.aborted) return decision;
      // Only real user turns load memory: a turn whose first step claimed no
      // user message must keep its "nothing to do" decision (the loop closes
      // such a turn when the entering step is empty).
      if (step !== 1 || messages.length === 0) return decision;
      const { session } = agent;
      const cwd = ctx.workingDirectory.get(session);
      const projectRoot = await findProjectRoot(cwd, config.projectRootMarkers);
      signal.throwIfAborted();
      const location = await resolveProjectLocation({ dshHome: config.dshHome, projectRoot, create: false, preview: true });
      const message = await composeMemoryMessage(config, sessionStates, session, location, signal, extraction?.observeIndex);
      signal.throwIfAborted();
      extraction?.begin(session, { turn, cwd, projectRoot, memoryDir: location.memoryDir }, modelSelection);
      if (message === undefined) return decision;
      return { ...decision, messages: [...decision.messages, message] };
    } catch (error) {
      if (!signal.aborted) ctx.logger.warn('project-memory: unable to load project memory: %o', error);
      return decision;
    }
  });
}
