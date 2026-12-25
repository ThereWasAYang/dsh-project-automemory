/** Registered as exact owner routes. State notifications carry no workspace,
 * conversation, content, token count or action credential. */
import { bounded, dreamReason } from './dream.js';
import { uniqueObject } from './dream-evidence.js';
import { opaqueId } from './dream-state.js';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (value, status = 200) => Response.json(value, { status, headers });
const malformed = () => json({ error: 'invalid-request' }, 400);
const session = id => typeof id === 'string' && !!id && id.length <= 256 && !/[/\\\p{Cc}]/u.test(id) && !['.', '..'].includes(id);

export function crossSite(request) {
	const site = request.headers.get('sec-fetch-site'), origin = request.headers.get('origin');
	if (site && site !== 'same-origin' && site !== 'none') return true;
	if (!origin) return false;
	// The DSH HTTP bridge builds Request.url against http://dsh.internal.
	// Its owner and browser-trust checks run before our handler. In that
	// carrier compare the original authority, never the synthetic URL.
	try {
		const url = new URL(request.url), source = new URL(origin);
		if (!/^https?:\/\/[^/\\?#@\s]+$/iu.test(origin) || source.username || source.password) return true;
		if (url.origin === 'http://dsh.internal') {
			const host = request.headers.get('host');
			return !host || /[/\\?#@\s]/u.test(host) || new URL(source.protocol + '//' + host).host !== source.host;
		}
		return source.origin !== url.origin;
	} catch { return true; }
}

function stream(dream, signal, lifetime) {
	if (!dream.enabled) return new Response(null, { status: 204, headers });
	const encoder = new TextEncoder();
	let dispose;
	const body = new ReadableStream({
		start(controller) {
			let ended = false, closeTimer, heartbeat;
			function close() {
				if (ended) return;
				ended = true;
				clearTimeout(closeTimer);
				clearInterval(heartbeat);
				unsubscribe();
				lifetime.removeEventListener('abort', close);
				signal.removeEventListener('abort', close);
				try { controller.close(); } catch { /* Client already closed. */ }
			}
			function send({ hostInstance, seq }) {
				if (ended || controller.desiredSize < -1) return close();
				controller.enqueue(encoder.encode('data: ' + JSON.stringify({ hostInstance, seq }) + '\n\n'));
				if (!dream.enabled) close();
			}
			const unsubscribe = dream.subscribe(send);
			dispose = close;
			signal.addEventListener('abort', close, { once: true });
			lifetime.addEventListener('abort', close, { once: true });
			heartbeat = setInterval(() => {
				if (controller.desiredSize < 0) return close();
				controller.enqueue(encoder.encode(': keepalive\n\n'));
			}, 25000).unref();
			// Bound the lifetime of each authorization, but don't force a
			// visible disconnect at the end of a healthy connection.
			closeTimer = setTimeout(close, 240000).unref();
			if (signal.aborted || lifetime.aborted) close();
			else send(dream.status());
		},
		cancel() { dispose?.(); },
	});
	return new Response(body, { headers: { ...headers, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' } });
}

export function dreamHandler(name, dream, ledger, lifetime) {
	return async request => {
		const url = new URL(request.url);
		const params = url.searchParams;
		function accepts(...allowed) {
			return [...params.keys()].every(key => allowed.includes(key) && params.getAll(key).length === 1 && !!params.get(key));
		}
		if (url.search.length > 2048 || crossSite(request)) return json({ error: 'forbidden' }, 403);
		const signal = AbortSignal.any([request.signal, lifetime, AbortSignal.timeout(name === 'usage' ? 12000 : 6000)]);
		try {
			switch (name) {
				case 'dream-events':
					if (!accepts()) return malformed();
					return stream(dream, request.signal, lifetime);
				case 'dream-status': {
					const sessionId = params.get('sessionId'), runId = params.get('runId');
					if (!accepts('sessionId', 'runId', 'sessions', 'includeLast') || (sessionId && !session(sessionId)) ||
						(runId && !opaqueId(runId)) || params.has('includeLast') && (!runId || params.get('includeLast') !== '1')) return malformed();
					if (params.has('sessions')) {
						let ids;
						try { ids = JSON.parse(params.get('sessions')); } catch { return malformed(); }
						if (sessionId || runId || !Array.isArray(ids) || !ids.length || ids.length > 16 ||
							!ids.every(session) || new Set(ids).size !== ids.length) return malformed();
						return json(dream.status({ sessions: ids }));
					}
					return json(dream.status({ sessionId, runId, includeLast: params.has('includeLast') }));
				}
				case 'dream-history': {
					const sessionId = params.get('sessionId'), groupId = params.get('groupId'), offset = Number(params.get('offset'));
					if (!accepts('sessionId', 'groupId', 'offset') || !session(sessionId) || groupId && !opaqueId(groupId) ||
						!Number.isSafeInteger(offset) || offset < 0 || offset > 192) return malformed();
					return json(await bounded(dream.history({ sessionId, groupId, offset, signal }), signal));
				}
				case 'dream-start': {
					if (request.method !== 'POST' || !accepts() || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
						return malformed();
					const text = await bounded(request.text(), signal);
					if (Buffer.byteLength(text) > 2048) return json({ error: 'invalid-request' }, 413);
					let data;
					try { data = uniqueObject(text); } catch { return malformed(); }
					if (!session(data.sessionId) || !opaqueId(data.actionToken) || !opaqueId(data.requestId)
						|| Object.keys(data).length !== 3) return malformed();
					return json(await bounded(dream.manual(data, signal), signal), 202);
				}
				case 'usage':
					if (!accepts('window', 'workspace', 'snapshot') ||
						params.has('snapshot') && !opaqueId(params.get('snapshot')) ||
						params.has('workspace') && !/^(?:[a-f0-9]{32}|all|unassigned)$/u.test(params.get('workspace'))) return malformed();
					return json(await bounded(ledger.query({ ...Object.fromEntries(params), signal }), signal));
				default: return malformed();
			}
		} catch (error) {
			if (name === 'usage') return json({ error: error.reason ?? 'unavailable' }, error.status ?? 503);
			const reason = dreamReason(error);
			return json({ error: reason }, reason === 'unavailable' ? 503 : 409);
		}
	};
}

export function registerDreamRoutes(scope, dream, ledger) {
	const lifetime = new AbortController();
	scope.effect(() => () => lifetime.abort(), 'project-memory.dream-requests');
	for (const name of ['usage', 'dream-status', 'dream-history', 'dream-start', 'dream-events']) {
		scope.effect(() => scope.connection.fetch.register({
			path: '/api/project-memory/' + name, methods: [name === 'dream-start' ? 'POST' : 'GET'],
			requestBody: 'buffered', fetch: dreamHandler(name, dream, ledger, lifetime.signal),
		}), 'project-memory.' + name);
	}
}
