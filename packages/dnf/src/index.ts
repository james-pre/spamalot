import * as dnf5 from 'libdnf';
import { EventEmitter } from 'node:events';
import type {
	Backend,
	Package,
	PackageManager,
	QueryFilter,
	Transaction,
	TransactionEvents,
	TransactionInit,
	TransactionPackage,
} from '@spamalot/core';

function convertFilters(filters: QueryFilter[]): dnf5.PackageQueryFilter[] {
	return filters.map(f =>
		!Array.isArray(f)
			? f
			: f[0] == 'recent'
				? ({ type: 'recent', timestamp: f[1] } satisfies dnf5.PackageQueryFilterRecent)
				: f[0] == 'advisories'
					? ({
							type: 'advisories',
							advisories: f.filter(f => f !== 'advisories').map(([filter, cmp, value]) => ({ filter, cmp, value })),
						} satisfies dnf5.PackageQueryFilterAdvisories)
					: ({ type: f[0], cmp: f[1], value: f[2] } satisfies dnf5.PackageQueryFilterWithValue)
	);
}

function parsePackage(pkg: dnf5.Package): Package {
	return {
		...pkg,
		dependencies: pkg.requires,
	};
}

function parseTxPackage(txPkg: dnf5.TransactionPackage): TransactionPackage {
	return {
		...txPkg,
		package: parsePackage(txPkg.package),
		replaces: txPkg.replaces.map(parsePackage),
		replacedBy: txPkg.replacedBy.map(parsePackage),
	};
}

export class DnfTransaction extends EventEmitter<TransactionEvents> implements Transaction {
	protected tx: dnf5.Transaction;

	constructor(public readonly init: TransactionInit) {
		super();
		const dnfInit: dnf5.TransactionInit = { allowErasing: init.allowErasing, operations: [] };

		for (const [type, values] of [
			['install', init.install],
			['remove', init.remove],
			['upgrade', init.upgrade],
			['downgrade', init.downgrade],
			['reinstall', init.reinstall],
		] as const) {
			if (!values?.length) continue;
			for (const spec of values) dnfInit.operations.push({ type, spec });
		}

		this.tx = new dnf5.Transaction(dnfInit);
	}

	get packages(): TransactionPackage[] {
		return this.tx.packages.map(parseTxPackage);
	}

	get brokenDependencyPackages(): Package[] {
		return this.tx.brokenDependencyPackages.map(parsePackage);
	}

	get conflictingPackages(): Package[] {
		return this.tx.conflictingPackages.map(parsePackage);
	}

	get isEmpty(): boolean {
		return this.tx.isEmpty;
	}

	async download(): Promise<void> {
		this.tx.download({
			onDownload: (description, total) => this.emit('download:start', description, total),
			onProgress: (total, downloaded) => this.emit('download:progress', downloaded, total),
			onEnd: (status, message) => this.emit('download:end', status, message),
			onMirrorFailure: (message, url, metadata) => this.emit('download:mirror_failure', message, url, metadata),
		});
	}

	async run(): Promise<void> {
		const script = (item: dnf5.TransactionPackage | null) => item && parseTxPackage(item);

		this.tx.run({
			onBeforeBegin: total => this.emit('begin', total),
			onAfterComplete: success => this.emit('complete', success),
			onTransactionStart: total => this.emit('prepare:start', total),
			onTransactionProgress: (amount, total) => this.emit('prepare:progress', amount, total),
			onTransactionStop: total => this.emit('prepare:stop', total),
			onInstallStart: (item, total) => this.emit('install:start', parseTxPackage(item), total),
			onInstallProgress: (item, amount, total) => this.emit('install:progress', parseTxPackage(item), amount, total),
			onInstallStop: (item, amount, total) => this.emit('install:stop', parseTxPackage(item), amount, total),
			onUninstallStart: (item, total) => this.emit('uninstall:start', parseTxPackage(item), total),
			onUninstallProgress: (item, amount, total) => this.emit('uninstall:progress', parseTxPackage(item), amount, total),
			onUninstallStop: (item, amount, total) => this.emit('uninstall:stop', parseTxPackage(item), amount, total),
			onVerifyStart: total => this.emit('verify:start', total),
			onVerifyProgress: (amount, total) => this.emit('verify:progress', amount, total),
			onVerifyStop: total => this.emit('verify:stop', total),
			onUnpackError: item => this.emit('package:error', parseTxPackage(item), 'unpack'),
			onCpioError: item => this.emit('package:error', parseTxPackage(item), 'cpio'),
			onScriptStart: (item, nevra, type) => this.emit('script:start', script(item), type),
			onScriptStop: (item, nevra, type, returnCode) => this.emit('script:stop', script(item), type, returnCode),
			onScriptError: (item, nevra, type, returnCode) => this.emit('script:error', script(item), type, returnCode),
			onElemProgress: (item, amount, total) => this.emit('package:progress', parseTxPackage(item), amount, total),
		});
	}

	setDescription(description: string): void {
		this.tx.setDescription(description);
	}
}

const manager = {
	name: 'dnf',
	async load(options?: dnf5.LoadReposOptions) {
		dnf5.loadRepos(options);
	},
	async query(...filters) {
		return dnf5.query(...convertFilters(filters)).map(parsePackage);
	},
	async transaction(init) {
		return new DnfTransaction(init);
	},
} satisfies PackageManager;

export const backend: Backend = {
	name: 'dnf',
	color: 'blue',
	detect: scope => (scope.type == 'system' ? manager : undefined),
};
