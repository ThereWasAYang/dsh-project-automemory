/**
 * Project memory for DeepSeek Harness.
 *
 * A project owns its formal memory/, optional TEMP_MEMORY/ review queue
 * and private .memory-state/ under $DSH_HOME/projects/<project-slug>.
 * Conversation reminders contain up to 256 verified formal links. The tool
 * and background extraction submit proposals to one decision engine.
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
import { isDeepStrictEqual } from 'node:util';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { dshHomeDisplay, resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import z from '@deepseek-ai/schemastery';
import zh from './locale/zh.json' with { type: 'json' };
import en from './locale/en.json' with { type: 'json' };
import { createMemoryTool } from './lib/tool.js';
import { sameLocation, sessionWorkspace } from './lib/workspace.js';
import { memoryPathParts, resolveProjectLocation } from './lib/paths.js';
import { installUpgrades } from './lib/upgrade.js';
import { projectReminder, retireReminder } from './lib/context.js';
import { installAutoExtraction } from './lib/extract.js';
import { createExtractionUsage } from './lib/extraction-usage.js';
import { installMemoryPanel, MAX_RECENT_COUNT } from './lib/panel.js';

/** Cordis plugin name used by loader diagnostics. */
export const name = 'project-memory';

/** Services required before the plugin can activate. */
export const inject = ['tools', 'workingDirectory'];

const DEFAULT_EXTRACT_TIMEOUT_MS = 20000;
const DEFAULT_EXTRACT_FIELD_BYTES = 4 * 1024;
const DEFAULT_AUTO_MEMORY_BYTES = 64 * 1024;
const DEFAULT_RECENT_COUNT = 5;
const MAX_TIMEOUT_MS = 2147483647;
const DEFAULT_MAX_BYTES = 16384;
const DEFAULT_MAX_SOURCE_BYTES = 262144;
const DEFAULT_INDEX_FILE = 'MEMORY.md';

const byteBudget = (min, value) => z.number().min(min).max(Number.MAX_SAFE_INTEGER).step(1).default(value).volatile();
const filename = String.raw`(?!\s)(?!(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$))(?!.*[.\s]$)[^/\\<>:"|?*\p{Cc}]+`;
const indexName = new RegExp(String.raw`^(?!AUTO_MEMORY\.md$)(?!\.dsh-automemory-tmp-)${filename}\.md$`, 'iu');
const routeId = /^[^\p{Cc}]*$/u;

/** Schemastery validation for the row's configuration. */
export const Config = z.object({
  maxBytes: byteBudget(0, DEFAULT_MAX_BYTES),
  maxSourceBytes: byteBudget(1, DEFAULT_MAX_SOURCE_BYTES),
  indexFile: z.string().pattern(indexName).default(DEFAULT_INDEX_FILE).volatile(),
  autoExtract: z.boolean().default(true).volatile(),
  extractProvider: z.string().pattern(routeId).default('').volatile(),
  extractModel: z.string().pattern(routeId).default('').volatile(),
  maxExtractUserBytes: byteBudget(1, DEFAULT_EXTRACT_FIELD_BYTES),
  maxExtractAnswerBytes: byteBudget(1, DEFAULT_EXTRACT_FIELD_BYTES),
  autoExtractTimeoutMs: z.number().min(1).max(MAX_TIMEOUT_MS).step(1).default(DEFAULT_EXTRACT_TIMEOUT_MS).volatile(),
  maxAutoMemoryBytes: byteBudget(1, DEFAULT_AUTO_MEMORY_BYTES),
  recentMemoryCount: z.number().min(1).max(MAX_RECENT_COUNT).step(1).default(DEFAULT_RECENT_COUNT).volatile(),
}).i18n({ zh: zh.config, en: en.config });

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
  function positiveBytes(name, fallback) {
    const value = rowConfig?.[name] ?? fallback;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TypeError(`project-memory: ${name} must be a positive safe integer`);
    }
    return value;
  }
  const maxSourceBytes = positiveBytes('maxSourceBytes', DEFAULT_MAX_SOURCE_BYTES);
  const maxExtractUserBytes = positiveBytes('maxExtractUserBytes', DEFAULT_EXTRACT_FIELD_BYTES);
  const maxExtractAnswerBytes = positiveBytes('maxExtractAnswerBytes', DEFAULT_EXTRACT_FIELD_BYTES);
  const autoExtract = rowConfig?.autoExtract ?? true;
  if (typeof autoExtract !== 'boolean') {
    throw new TypeError('project-memory: autoExtract must be a boolean');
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
  positiveBytes('maxAutoMemoryBytes', DEFAULT_AUTO_MEMORY_BYTES);
  const recentMemoryCount = rowConfig?.recentMemoryCount ?? DEFAULT_RECENT_COUNT;
  if (!Number.isInteger(recentMemoryCount) || recentMemoryCount < 1 || recentMemoryCount > MAX_RECENT_COUNT) {
    throw new TypeError(`project-memory: recentMemoryCount must be an integer from 1 to ${MAX_RECENT_COUNT}`);
  }
  const indexFile = rowConfig?.indexFile ?? DEFAULT_INDEX_FILE;
  if (typeof indexFile !== 'string' || !indexName.test(indexFile)) {
    throw new TypeError('project-memory: indexFile must name a top-level Markdown file other than AUTO_MEMORY.md');
  }
  memoryPathParts(indexFile);
  const dshHome = resolveDshHome();
  // A partial legacy route is ambiguous across sessions. Keep it editable,
  // but never fill in its missing half from a different provider.
  const extractionDisabled = !autoExtract ? 'off' : !maxBytes ? 'loading-off'
    : Boolean(extractProvider) !== Boolean(extractModel) ? 'route-incomplete' : undefined;
  return {
    maxBytes,
    maxSourceBytes,
    extractionDisabled,
    autoExtract: !extractionDisabled,
    extractProvider,
    extractModel,
    maxExtractUserBytes,
    maxExtractAnswerBytes,
    autoExtractTimeoutMs,
    recentMemoryCount,
    indexFile,
    dshHome,
    homeDisplay: dshHomeDisplay(dshHome),
  };
}


/**
 * Register the memory tool and the per-turn memory loader.
 * @param ctx - plugin context owned by the Host row.
 * @param rowConfig - row configuration from the loader.
 */
export function apply(ctx, rowConfig) {
  // A disposed DSH session can be reopened. Keep its pause across detach
  // and reconfiguration until the owner resumes it or the plugin unloads.
  const paused = new Set();
  const usage = createExtractionUsage();
  // Direct embedders can supply plain values. The DSH Loader supplies live
  // references and keeps this parent mounted when a settings page saves.
  if (typeof rowConfig?.autoExtract?.get !== 'function') {
    return activate(ctx, resolveRuntimeConfig(rowConfig), paused, usage);
  }
  const resolve = () => resolveRuntimeConfig(Object.fromEntries(
    Object.keys(Config.dict).map(key => [key, rowConfig[key].get()]),
  ));
  ctx.inject(['settings'], scope => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber));
  });
  // Replace tools, listeners and pending work as one Cordis child. A turn
  // must not combine an old project's input with a new provider or index.
  let applied = resolve();
  const runtime = ctx.plugin({ name: 'project-memory-runtime', inject,
    apply: (scope, config) => activate(scope, config, paused, usage) }, applied);
  let updates = Promise.resolve();
  ctx.on('loader/volatile-update', () => {
    // The Loader emits to this fiber only. Serialize restarts, including
    // synchronous validation and update errors, without persisting twice.
    updates = updates.then(async () => {
      const next = resolve();
      if (isDeepStrictEqual(next, applied)) return;
      await runtime.update(next, true);
      applied = next;
    }).catch(() => ctx.logger.warn('project-memory: unable to apply settings'));
    return updates;
  });
}

// Workspace resolution and snapshot reads are best effort. A sleeping
// volume or a contended library must never hold the conversation open.
// Only the caller may install the result, so a late lookup cannot start work.
async function preload(ctx, config, session, modelSelection, parent) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(1500)]);
  async function read() {
    const projectRoot = await sessionWorkspace(ctx, session);
    if (!projectRoot) return null;
    signal.throwIfAborted();
    const source = { dshHome: config.dshHome, projectRoot, create: false, preview: true };
    const location = await resolveProjectLocation(source);
    if (location.projectRoot && location.projectRoot !== projectRoot) return;
    const reminder = await projectReminder(config, session, location, signal, modelSelection);
    signal.throwIfAborted();
    if (location.memoryDir && !sameLocation(location, await resolveProjectLocation(source))) return;
    if (await sessionWorkspace(ctx, session) !== projectRoot) return null;
    return { projectRoot, location, reminder };
  }
  const { promise, resolve } = Promise.withResolvers();
  const abort = () => resolve(undefined);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([read(), promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function activate(ctx, settings, paused, usage) {
  const config = { ...settings, upgrades: installUpgrades(ctx, settings) };
  const pending = new Map();
  const notices = new WeakMap();
  const extraction = installAutoExtraction(ctx, config, pending, notices, paused, usage);
  ctx.effect(() => ctx.tools.register(createMemoryTool({
    ctx, config, extraction,
  })), 'project-memory.tool');
  installMemoryPanel(ctx, config, { pending, notices, paused, extraction, usage });
  if (config.maxBytes <= 0) return;
  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal, modelSelection }, next) => {
    const decision = await next();
    try {
      if (decision.kind === 'reject' || signal.aborted) return decision;
      // Only real user turns load memory: a turn whose first step claimed no
      // user message must keep its "nothing to do" decision (the loop closes
      // such a turn when the entering step is empty).
      if (step !== 1 || messages.length === 0) return decision;
      const { session } = agent;
      extraction.selectRoute(session, turn, modelSelection);
      const loaded = await preload(ctx, config, session, modelSelection, signal).catch(() => {
        if (!signal.aborted) ctx.logger.warn('project-memory: unable to read project memory');
      });
      if (signal.aborted) return decision;
      if (loaded === null) extraction.observeWorkspace(session, undefined);
      if (loaded) {
        const { projectRoot, location } = loaded;
        extraction.begin(session, { turn, projectRoot, slug: location.slug, memoryDir: location.memoryDir }, modelSelection);
      }
      const reminder = loaded ? loaded.reminder : retireReminder(session);
      if (!reminder?.text) return decision;
      const message = createUserMessage({ content: [{ type: 'text', text: reminder.text }], source: reminder.source });
      return { ...decision, messages: [...decision.messages, message] };
    } catch (error) {
      if (!signal.aborted) ctx.logger.warn('project-memory: unable to load project memory');
      return decision;
    }
  });
}
