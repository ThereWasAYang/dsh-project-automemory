import { randomUUID } from 'node:crypto';

// A zero-input, output-only stream on the Host's existing Remote gateway.
// Keep the descriptor in sync with the browser bundle in client.js.
const service = 'projectMemoryNotifications';
const manifest = {
	package: 'dsh-project-automemory', face: 'host',
	model: { services: [], objects: [], events: [] }, schemas: [],
	invocations: [{
		id: 'dsh-project-automemory#follow', service, namespace: service, method: 'follow',
		parameters: [], mode: 'stream', invocation: { kind: 'direct' },
		cancellation: { parameter: 'signal' }, result: { mode: 'src-json' },
	}],
};

// Own the revisions in the parent so replacing the extraction runtime on a
// settings change does not restart subscriptions or roll back the counters.
export function installNotifications(ctx) {
	const hostInstance = randomUUID();
	let memory = 0, dream = 0, timer;
	const listeners = new Set();
	function changed() {
		// No transport work on the conversation path. A slow consumer only
		// needs the newest pair of revisions, never a queue of old changes.
		if (!listeners.size || timer) return;
		// DSH can publish several workspace records for a single change.
		// Batch a short burst without postponing delivery on continuous work.
		timer = setTimeout(() => {
			timer = undefined;
			for (const wake of listeners) wake();
		}, 60).unref();
	}
	ctx.inject(['typert', 'typertGateway', 'connection'], async scope => {
		const lifetime = new AbortController();
		scope.effect(() => () => lifetime.abort(), 'project-memory.notifications');
		try {
			const { TypertRemoteService } = await import('@deepseek-ai/dsh-typert-protocol');
			if (lifetime.signal.aborted) return;
			class Notifications extends TypertRemoteService {
				constructor() { super(scope, service); }
				async *follow(signal) {
					// Shared sessions and delegated principals never get even timing
					// information about the owner's other workspaces.
					if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') throw new Error('forbidden');
					const until = AbortSignal.any([signal, lifetime.signal]);
					if (until.aborted) return;
					let next;
					const wake = () => next.resolve();
					const detach = () => {
						if (!listeners.delete(wake)) return;
						if (!listeners.size) { clearTimeout(timer); timer = undefined; }
						wake();
					};
					listeners.add(wake);
					// A consumer may be suspended at yield and never ask for another
					// frame. Release it immediately on either disconnect or unload.
					until.addEventListener('abort', detach, { once: true });
					try {
						// Subscribe before taking the snapshot, including on reconnect.
						while (!until.aborted) {
							next = Promise.withResolvers();
							yield { hostInstance, memory, dream };
							await next.promise;
						}
					} finally {
						detach();
						until.removeEventListener('abort', detach);
					}
				}
			}
			new Notifications();
			scope.typert.register(manifest);
		} catch {
			if (!lifetime.signal.aborted) scope.logger.warn('project-memory: live notifications unavailable');
		}
	});
	return {
		memory() { memory++; changed(); },
		dream() { dream++; changed(); },
	};
}
