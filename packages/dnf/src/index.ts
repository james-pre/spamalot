import * as dnf5 from 'libdnf';
import { EventEmitter } from 'node:events';
import {
	isFieldFilter,
	matchesFilter,
	type Backend,
	type FieldFilter,
	type Package,
	type PackageManager,
	type QueryCmp,
	type QueryField,
	type QueryFilter,
	type Transaction,
	type TransactionEvents,
	type TransactionInit,
	type TransactionPackage,
} from '@spamalot/core';

export type DnfQueryFlag =
	| 'available'
	| 'downgradable'
	| 'downgrades'
	| 'duplicates'
	| 'installed'
	| 'installonly'
	| 'leaves'
	| 'leaves_groups'
	| 'priority'
	| 'reboot_suggested'
	| 'recent'
	| 'unneeded'
	| 'upgradable'
	| 'upgrades'
	| 'userinstalled'
	| 'versionlock';

const dnfQueryKeys = [
	'arch',
	'conflicts',
	'description',
	'enhances',
	'epoch',
	'file',
	'from_repo_id',
	'location',
	'name',
	'obsoletes',
	'provides',
	'recommends',
	'release',
	'repo_id',
	'requires',
	'suggests',
	'summary',
	'supplements',
	'url',
	'version',
] as const;

export type DnfQueryKey = (typeof dnfQueryKeys)[number];

export type DnfAdvisoryFilter = [filter: 'name' | 'packages' | 'reference' | 'severity' | 'type', QueryCmp, value: string | string[]];

/** The filters libdnf supports. */
export type DnfNativeFilter =
	DnfQueryFlag | FieldFilter<DnfQueryKey> | ['recent', timestamp?: number | bigint | Date] | ['advisories', ...DnfAdvisoryFilter[]];

export type DnfQueryFilter = QueryFilter | DnfNativeFilter;

const unsupportedTextCmps = new Set<QueryCmp>([
	'gt',
	'gte',
	'lt',
	'lte',
	'startswith',
	'istartswith',
	'endswith',
	'iendswith',
	'regex',
	'iregex',
]);

/** Comparisons libdnf rejects for each common field. */
const unsupportedCmps: Partial<Record<QueryField, ReadonlySet<QueryCmp>>> = {
	name: unsupportedTextCmps,
	description: unsupportedTextCmps,
	url: unsupportedTextCmps,
	version: new Set([
		'iexact',
		'not_iexact',
		'contains',
		'not_contains',
		'icontains',
		'not_icontains',
		'startswith',
		'istartswith',
		'endswith',
		'iendswith',
		'regex',
		'iregex',
		'iglob',
		'not_iglob',
	]),
};

function isNativeFilter(filter: DnfQueryFilter): filter is DnfNativeFilter {
	if (!isFieldFilter(filter)) return true;
	const [field, cmp] = filter;
	return (dnfQueryKeys as readonly string[]).includes(field) && !unsupportedCmps[field]?.has(cmp);
}

function convertFilters(filters: DnfNativeFilter[]): dnf5.PackageQueryFilter[] {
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
	/** Filters libdnf does not support are matched after querying. */
	async query(...filters) {
		const native: DnfNativeFilter[] = [];
		const fallback: FieldFilter[] = [];
		for (const filter of filters) {
			if (isNativeFilter(filter)) native.push(filter);
			else fallback.push(filter as FieldFilter);
		}

		return dnf5
			.query(...convertFilters(native))
			.map(parsePackage)
			.filter(pkg => fallback.every(filter => matchesFilter(pkg, filter)));
	},
	async transaction(init) {
		return new DnfTransaction(init);
	},
} satisfies PackageManager<DnfQueryFilter>;

export const backend: Backend = {
	name: 'dnf',
	color: 'blue',
	detect: scope => (scope.type == 'system' ? manager : undefined),
};
