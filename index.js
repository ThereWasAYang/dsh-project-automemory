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
import { isWorkspaceProfile, sameLocation, sessionWorkspace } from './lib/workspace.js';
import { memoryPathParts } from './lib/paths.js';
import { ownerLocation } from './lib/workspace-store.js';
import { installUpgrades } from './lib/upgrade.js';
import { projectReminder, retireReminder } from './lib/context.js';
import { installAutoExtraction, askDream, optsOut } from './lib/extract.js';
import { createAutoDream } from './lib/dream.js';
import { createUsageLedger } from './lib/usage.js';
import { createExtractionUsage } from './lib/extraction-usage.js';
import { installMemoryPanel, MAX_RECENT_COUNT } from './lib/panel.js';
import { createReplacements } from './lib/replacements.js';
import { installNotifications } from './lib/notifications.js';

/** Cordis plugin name used by loader diagnostics. */
export const name = 'project-memory';

/** Services required before the plugin can activate. */
export const inject = ['tools', 'workingDirectory'];

const DEFAULT_EXTRACT_TIMEOUT_MS = 20000;
const DEFAULT_AUTO_DREAM = true;
const DEFAULT_EXTRACT_FIELD_BYTES = 4 * 1024;
const DEFAULT_RECENT_COUNT = 5;
const DEFAULT_RECENT_LIMIT = 10;
const MAX_TIMEOUT_MS = 2147483647;
const DEFAULT_MAX_BYTES = 16384;
const DEFAULT_INDEX_FILE = 'MEMORY.md';

const byteBudget = (min, value) => z.number().min(min).max(Number.MAX_SAFE_INTEGER).step(1).default(value).volatile();
const filename = String.raw`(?!\s)(?!(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$))(?!.*[.\s]$)[^/\\<>:"|?*\p{Cc}]+`;
const indexName = new RegExp(String.raw`^(?!AUTO_MEMORY\.md$)(?!\.dsh-automemory-tmp-)${filename}\.md$`, 'iu');
const routeId = /^[^\p{Cc}]*$/u;

/** Schemastery validation for the row's configuration. */
export const Config = z.object({
  maxBytes: byteBudget(0, DEFAULT_MAX_BYTES),
  indexFile: z.string().pattern(indexName).default(DEFAULT_INDEX_FILE).volatile(),
  autoExtract: z.boolean().default(true).volatile(),
  extractProvider: z.string().pattern(routeId).default('').volatile(),
  extractModel: z.string().pattern(routeId).default('').volatile(),
  // Validate these optional inputs independently below. Hand-edited YAML
  // must not take the memory tool or normal extraction down with Dream.
  autoDream: z.any().default(DEFAULT_AUTO_DREAM).volatile(),
  dreamProvider: z.any().default('').volatile(),
  dreamModel: z.any().default('').volatile(),
  maxExtractUserBytes: byteBudget(1, DEFAULT_EXTRACT_FIELD_BYTES),
  maxExtractAnswerBytes: byteBudget(1, DEFAULT_EXTRACT_FIELD_BYTES),
  autoExtractTimeoutMs: z.number().min(1).max(MAX_TIMEOUT_MS).step(1).default(DEFAULT_EXTRACT_TIMEOUT_MS).volatile(),
  recentMemoryCount: z.number().min(1).max(MAX_RECENT_COUNT).step(1).default(DEFAULT_RECENT_COUNT).volatile(),
  recentMemoryLimit: z.number().min(1).max(Number.MAX_SAFE_INTEGER).step(1).default(DEFAULT_RECENT_LIMIT).volatile(),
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
  const recentMemoryCount = rowConfig?.recentMemoryCount ?? DEFAULT_RECENT_COUNT;
  if (!Number.isInteger(recentMemoryCount) || recentMemoryCount < 1 || recentMemoryCount > MAX_RECENT_COUNT) {
    throw new TypeError(`project-memory: recentMemoryCount must be an integer from 1 to ${MAX_RECENT_COUNT}`);
  }
  const recentMemoryLimit = rowConfig?.recentMemoryLimit ?? DEFAULT_RECENT_LIMIT;
  if (!Number.isSafeInteger(recentMemoryLimit) || recentMemoryLimit < 1) {
    throw new TypeError('project-memory: recentMemoryLimit must be a positive safe integer');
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
  const dream = resolveDream(rowConfig, { autoExtract, maxBytes, extractProvider, extractModel, autoExtractTimeoutMs });
  return {
    dream,
    maxBytes,
    extractionDisabled,
    autoExtract: !extractionDisabled,
    extractProvider,
    extractModel,
    maxExtractUserBytes,
    maxExtractAnswerBytes,
    autoExtractTimeoutMs,
    display: { recentMemoryCount, recentMemoryLimit },
    indexFile,
    dshHome,
    homeDisplay: dshHomeDisplay(dshHome),
  };
}

function resolveDream(row = {}, { autoExtract, maxBytes, extractProvider, extractModel, autoExtractTimeoutMs }) {
  const { autoDream = DEFAULT_AUTO_DREAM } = row;
  if (autoDream !== true) return { disabled: autoDream === false ? 'off' : 'config-invalid' };
  if (!autoExtract || !maxBytes) return { disabled: 'privacy' };
  const { dreamProvider = '', dreamModel = '' } = row;
  if (![dreamProvider, dreamModel].every(s => typeof s === 'string' && routeId.test(s) && s === s.trim()))
    return { disabled: 'config-invalid' };
  const independent = !!(dreamProvider || dreamModel);
  const provider = independent ? dreamProvider : extractProvider;
  const model = independent ? dreamModel : extractModel;
  if (!!provider !== !!model) return { disabled: 'config-invalid' };
  return { provider, model, timeout: autoExtractTimeoutMs };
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
  const ledger = createUsageLedger(resolveDshHome(), {
    registry: () => ctx.get?.('workspaceRegistry')?.list(),
    profileDir: ctx.get?.('profileContext')?.dir,
  });
  const usage = createExtractionUsage(ledger);
  const notifications = isWorkspaceProfile(ctx) ? installNotifications(ctx) : undefined;
  const replacements = createReplacements(notifications);
  function installDream(settings) {
    if (!isWorkspaceProfile(ctx)) return;
    const dream = createAutoDream(ctx, settings, { paused, replacements, usage, optsOut, ask: askDream, notifications });
    ctx.effect(() => dream.close, 'project-memory.autodream');
    return dream;
  }
  // Direct embedders can supply plain values. The DSH Loader supplies live
  // references and keeps this parent mounted when a settings page saves.
  if (typeof rowConfig?.autoExtract?.get !== 'function') {
    const settings = resolveRuntimeConfig(rowConfig);
    activate(ctx, settings, paused, usage, replacements, installDream(settings), notifications);
    ctx.effect(() => ledger.close, 'project-memory.usage');
    ctx.effect(() => replacements.close, 'project-memory.replacements');
    return;
  }
  const resolve = () => resolveRuntimeConfig(Object.fromEntries(
    Object.keys(Config.dict).map(key => [key, rowConfig[key].get()]),
  ));
  let editor;
  ctx.inject(['settings'], scope => {
    scope.effect(() => {
      const dispose = scope.settings.configure({ auto: false }, ctx.fiber);
      editor = scope.settings;
      return () => { editor = undefined; dispose?.(); };
    });
  });
  // Replace tools, listeners and pending work as one Cordis child. A turn
  // must not combine an old project's input with a new provider or index.
  let applied = resolve();
  const dream = installDream(applied);
  ctx.effect(() => ledger.close, 'project-memory.usage');
  const namespace = ctx.fiber.entry?.options.id;
  const display = {
    get values() { return applied.display; },
    get writable() { return !!namespace && !!editor?.writable; },
    async setCount(count, previous) {
      if (!this.writable) return false;
      // Use the same profile row and compare-and-set operation as the native
      // form. Never replace the rest of the row or expose its settings over HTTP.
      const row = editor.describe({ redactSecrets: true }).find(entry => entry.ns === namespace);
      if (row?.value?.recentMemoryCount !== previous || !Number.isSafeInteger(row.revision)) return false;
      await editor.mutate(namespace, [{ op: 'set', path: ['recentMemoryCount'], value: count }], row.revision);
      await updates;
      return applied.display.recentMemoryCount === count;
    },
  };
  const runtime = ctx.plugin({ name: 'project-memory-runtime', inject,
    apply: (scope, config) => activate(scope, config, paused, usage, replacements, dream, notifications, display) }, applied);
  // This belongs to the parent. A settings reload is not owner consent.
  ctx.effect(() => replacements.close, 'project-memory.replacements');
  let updates = Promise.resolve();
  // Positive values of the legacy byte budget all mean "preload on".
  const runtimeOptions = ({ display, dream, maxBytes, ...rest }) => ({ ...rest, preload: maxBytes > 0 });
  ctx.on('loader/volatile-update', () => {
    // The Loader emits to this fiber only. Serialize restarts, including
    // synchronous validation and update errors, without persisting twice.
    updates = updates.then(async () => {
      const next = resolve();
      dream?.configure(next.dream);
      // Paging preferences must not cancel work, erase notices or drop undo.
      if (!isDeepStrictEqual(runtimeOptions(next), runtimeOptions(applied))) await runtime.update(next, true);
      applied = next;
      notifications?.memory();
    }).catch(() => ctx.logger.warn('project-memory: unable to apply settings'));
    return updates;
  });
}

// Workspace resolution and snapshot reads are best effort. A sleeping
// volume or a contended library must never hold the conversation open.
// Only the caller may install the result, so a late lookup cannot start work.
async function preload(ctx, config, session, modelSelection, parent, accepts) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(1500)]);
  async function read() {
    const ownerKey = await sessionWorkspace(ctx, session);
    if (!ownerKey) return null;
    if (!accepts(ownerKey)) return;
    signal.throwIfAborted();
    const source = { dshHome: config.dshHome, ownerKey, signal };
    const location = await ownerLocation(ctx, {
      ...source,
      async beforeClaim() {
        if (await sessionWorkspace(ctx, session) !== ownerKey || !accepts(ownerKey)) throw new Error('workspace changed');
      },
    });
    const reminder = await projectReminder(config, session, location, signal, modelSelection);
    signal.throwIfAborted();
    if (location.memoryDir && !sameLocation(location, await ownerLocation(ctx, { ...source, verifyOnly: true }))) return;
    if (await sessionWorkspace(ctx, session) !== ownerKey) return null;
    return { ownerKey, location, reminder };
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

function activate(ctx, settings, paused, usage, replacements, dream, notifications, display = { values: settings.display, writable: false }) {
  const config = { ...settings, replacements, autoDream: dream, notifications };
  config.upgrades = installUpgrades(ctx, config);
  const pending = new Map();
  const notices = new WeakMap();
  const extraction = installAutoExtraction(ctx, config, pending, notices, paused, usage);
  dream?.attach(extraction.activity);
  ctx.effect(() => ctx.tools.register(createMemoryTool({
    ctx, config, extraction,
  })), 'project-memory.tool');
  installMemoryPanel(ctx, config, { pending, notices, paused, extraction, usage, display });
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
      const accepts = extraction.selectRoute(session, turn, modelSelection);
      const loaded = await preload(ctx, config, session, modelSelection, signal, accepts).catch(() => {
        if (!signal.aborted) ctx.logger.warn('project-memory: unable to read project memory');
      });
      if (signal.aborted) return decision;
      if (loaded === null) extraction.observeWorkspace(session, undefined);
      const current = loaded && accepts(loaded.ownerKey);
      if (current) {
        const { ownerKey, location } = loaded;
        extraction.begin(session, { turn, ownerKey, slug: location.slug, memoryDir: location.memoryDir }, modelSelection);
      }
      const reminder = current ? loaded.reminder : retireReminder(session);
      if (!reminder?.text) return decision;
      const message = createUserMessage({ content: [{ type: 'text', text: reminder.text }], source: reminder.source });
      return { ...decision, messages: [...decision.messages, message] };
    } catch (error) {
      if (!signal.aborted) ctx.logger.warn('project-memory: unable to load project memory');
      return decision;
    }
  });
}
