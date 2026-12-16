import { isBackend, type Backend } from '@spamalot/core';

export const defaultBackends = ['@spamalot/npm', '@spamalot/dnf', '@spamalot/flatpak'];

export interface LoadBackendsOptions {
	onFail?(specifier: string, error: Error): void;
}

/** Imports each module and takes its `backend` export, skipping modules that fail. */
export async function loadBackends(specifiers: string[], options: LoadBackendsOptions = {}): Promise<Backend[]> {
	const results = await Promise.allSettled(
		specifiers.map(async specifier => {
			const { backend } = await import(specifier);
			if (!isBackend(backend)) throw new Error('Module does not export a backend');
			return backend;
		})
	);

	const backends: Backend[] = [];
	for (const [i, result] of results.entries()) {
		if (result.status == 'fulfilled') backends.push(result.value);
		else options.onFail?.(specifiers[i], result.reason instanceof Error ? result.reason : new Error(String(result.reason)));
	}
	return backends;
}
