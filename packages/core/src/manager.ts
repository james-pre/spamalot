import type { Transaction, TransactionInit } from './transaction.js';
import type { Package } from './package.js';
import type { QueryFilter } from './query.js';

export const packageManagerNames = ['dnf', 'flatpak', 'npm', 'yarn'] as const;

export type PackageManagerName = (typeof packageManagerNames)[number];

export interface PackageManagerLoadOptions {
	write?: boolean;
}

export interface PackageManager {
	readonly name: PackageManagerName;

	/** Loads the repositories, registries, or other sources the manager uses. */
	load(options?: PackageManagerLoadOptions): Promise<void>;

	query(...filters: QueryFilter[]): Promise<Package[]>;

	transaction(init: TransactionInit): Promise<Transaction>;
}
