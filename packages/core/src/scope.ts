import type { PackageManager, PackageManagerName } from './manager.js';

export const sourceControlTools = ['git'] as const;

export type SourceControlTool = (typeof sourceControlTools)[number];

export interface GetPackageOptions {
	onManagerFail?(from: PackageManagerName, error: Error): void;
}

export interface ScopeLike {
	/** `system` is shared by every user, `user` belongs to one user, and `local` is a directory such as a repository. */
	readonly type: string;
	readonly name: string;
	readonly writable: boolean;

	readonly contains?: ScopeLike[];
	packageManagers(): IterableIterator<PackageManager> | PackageManager[];

	/** Set when the scope is under source control. */
	readonly sourceControl?: SourceControlTool;
}

export async function* getPackages(scope: ScopeLike, opts: GetPackageOptions = {}) {
	for (const manager of scope.packageManagers()) {
		try {
			await manager.load({ write: false });

			for (const pkg of await manager.query('installed')) yield Object.assign(pkg, { from: manager.name } as const);
		} catch (err: any) {
			opts.onManagerFail?.(manager.name, err);
		}
	}
}
