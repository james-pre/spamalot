import type { InspectColor } from 'node:util';
import type { PackageManager } from './manager.js';
import type { ScopeLike } from './scope.js';

export interface Backend {
	readonly name: string;
	readonly color?: InspectColor;
	/** Returns the manager for `scope`, or nothing when the backend does not apply to it. */
	detect(scope: ScopeLike): PackageManager | undefined | Promise<PackageManager | undefined>;
}

export function isBackend(value: unknown): value is Backend {
	return (
		typeof value == 'object'
		&& !!value
		&& 'name' in value
		&& typeof value.name == 'string'
		&& 'detect' in value
		&& typeof value.detect == 'function'
	);
}
