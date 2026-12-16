import type { Backend } from './backend.js';
import type { PackageManager } from './manager.js';

export const sourceControlTools = ['git'] as const;

export type SourceControlTool = (typeof sourceControlTools)[number];

/** `system` is shared by every user, `user` belongs to one user, and `local` is a directory such as a repository. */
export type ScopeType = 'system' | 'user' | 'local';

export interface ScopeLike {
	readonly type: ScopeType;
	readonly name: string;
	readonly path: string;
	readonly writable: boolean;

	readonly contains?: ScopeLike[];

	/** Set when the scope is under source control. */
	readonly sourceControl?: SourceControlTool;
}

export interface GetPackageOptions {
	onManagerFail?(from: string, error: Error): void;
}

function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}

/** Yields the manager of every backend that applies to `scope`. */
export async function* detectManagers(
	scope: ScopeLike,
	backends: Iterable<Backend>,
	options: GetPackageOptions = {}
): AsyncGenerator<PackageManager> {
	for (const backend of backends) {
		let manager: PackageManager | undefined;
		try {
			manager = await backend.detect(scope);
		} catch (error) {
			options.onManagerFail?.(backend.name, toError(error));
		}
		if (manager) yield manager;
	}
}

/** Yields the installed packages of every manager that applies to `scope`. */
export async function* getPackages(scope: ScopeLike, backends: Iterable<Backend>, options: GetPackageOptions = {}) {
	for await (const manager of detectManagers(scope, backends, options)) {
		let packages;
		try {
			await manager.load({ write: false });
			packages = await manager.query('installed');
		} catch (error) {
			options.onManagerFail?.(manager.name, toError(error));
			continue;
		}

		for (const pkg of packages) yield Object.assign(pkg, { from: manager.name });
	}
}
