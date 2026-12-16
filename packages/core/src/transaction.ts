import type { EventEmitter } from 'node:events';
import type { Package } from './package.js';

export interface TransactionInit {
	allowErasing?: boolean;
	install?: string[];
	downgrade?: string[];
	reinstall?: string[];
	remove?: string[];
	upgrade?: string[];
}

export interface TransactionPackage {
	package: Package;
	action: string;
	state?: string;
	reason: string;
	replaces?: Package[];
	replacedBy?: Package[];
}

/** Amounts and totals for downloads are in bytes. */
export interface TransactionEvents {
	'download:start': [description: string, total: number];
	'download:progress': [downloaded: number, total: number];
	'download:end': [status: number, message: string];
	'download:mirror_failure': [message: string, url: string, metadata: string];

	begin: [total: bigint];
	complete: [success: boolean];

	'prepare:start': [total: bigint];
	'prepare:progress': [amount: bigint, total: bigint];
	'prepare:stop': [total: bigint];

	'install:start': [item: TransactionPackage, total: bigint];
	'install:progress': [item: TransactionPackage, amount: bigint, total: bigint];
	'install:stop': [item: TransactionPackage, amount: bigint, total: bigint];

	'uninstall:start': [item: TransactionPackage, total: bigint];
	'uninstall:progress': [item: TransactionPackage, amount: bigint, total: bigint];
	'uninstall:stop': [item: TransactionPackage, amount: bigint, total: bigint];

	'verify:start': [total: bigint];
	'verify:progress': [amount: bigint, total: bigint];
	'verify:stop': [total: bigint];

	'script:start': [item: TransactionPackage | null, type: string];
	'script:stop': [item: TransactionPackage | null, type: string, returnCode: bigint];
	'script:error': [item: TransactionPackage | null, type: string, returnCode: bigint];

	'package:error': [item: TransactionPackage, kind: 'unpack' | 'cpio'];
	'package:progress': [item: TransactionPackage, amount: bigint, total: bigint];
}

export interface Transaction extends EventEmitter<TransactionEvents> {
	readonly packages: TransactionPackage[];
	readonly brokenDependencyPackages: Package[];
	readonly conflictingPackages: Package[];
	readonly isEmpty: boolean;

	download(): Promise<void>;

	run(): Promise<void>;

	/** Sets the description recorded in the transaction history. */
	setDescription?(description: string): void;
}
