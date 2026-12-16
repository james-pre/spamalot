import type { Transaction, TransactionInit } from './transaction.js';
import type { Package } from './package.js';
import type { QueryFilter } from './query.js';

export interface PackageManagerLoadOptions {
	write?: boolean;
}

export interface PackageManager<Filter = QueryFilter> {
	readonly name: string;

	/** Loads the repositories, registries, or other sources the manager uses. */
	load(options?: PackageManagerLoadOptions): Promise<void>;

	query(...filters: (QueryFilter | Filter)[]): Promise<Package[]>;

	transaction(init: TransactionInit): Promise<Transaction>;
}
