import type { Backend, PackageManager, QueryFilter, Transaction, TransactionInit } from '@spamalot/core';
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

	/** Packages without a lockfile have nothing installed. */
	async query(...filters: QueryFilter[]) {
		const lock = fs.existsSync(this.lockFilePath) ? Array.from(parseLockFile(this.lockFilePath)) : [];

		for (const filter of filters)
			switch (filter) {
				case 'installed':
					return lock;
				default:
					throw new Error('Unsupported filter: ' + JSON.stringify(filter));
			}

		return [];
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
