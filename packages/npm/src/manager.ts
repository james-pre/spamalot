import {
	isFieldFilter,
	matchesFilter,
	UnsupportedFilterError,
	type Backend,
	type FieldFilter,
	type PackageManager,
	type QueryFilter,
	type Transaction,
	type TransactionInit,
} from '@spamalot/core';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { parseLockFile } from './package-json.js';

export class Npm implements PackageManager {
	readonly name = 'npm';

	constructor(readonly prefix: string) {}

	protected get lockFilePath() {
		return join(this.prefix, 'package-lock.json');
	}

	async load() {}

	/** Only installed packages are known, and packages without a lockfile have none. */
	async query(...filters: QueryFilter[]) {
		const fieldFilters: FieldFilter[] = [];
		for (const filter of filters) {
			if (isFieldFilter(filter)) fieldFilters.push(filter);
			else if (filter != 'installed') throw new UnsupportedFilterError(this.name, filter);
		}

		if (!fs.existsSync(this.lockFilePath)) return [];

		return parseLockFile(this.lockFilePath)
			.filter(pkg => fieldFilters.every(filter => matchesFilter(pkg, filter)))
			.toArray();
	}

	transaction(init: TransactionInit): Promise<Transaction> {
		throw new Error('Function not implemented.');
	}
}

const systemPrefix = '/usr/lib';

export const backend: Backend = {
	name: 'npm',
	color: 'red',
	detect(scope) {
		switch (scope.type) {
			case 'system':
				if (fs.existsSync(join(systemPrefix, 'package-lock.json'))) return new Npm(systemPrefix);
				return;
			case 'local':
				if (fs.existsSync(join(scope.path, 'package.json'))) return new Npm(scope.path);
				return;
		}
	},
};
