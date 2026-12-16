import * as io from 'ioium/node';
import { EventEmitter } from 'node:events';
import { userInfo } from 'node:os';
import * as flatpak from '../native/flatpak.js';
import {
	doQueryCmp,
	type Backend,
	type Package,
	type PackageManager,
	type QueryCmp,
	type QueryFilter,
	type Transaction,
	type TransactionEvents,
	type TransactionInit,
	type TransactionPackage,
} from '@spamalot/core';

const refKindToReason = {
	[0]: 'app',
	[1]: 'runtime',
} as const satisfies Record<flatpak.RefKind, string>;

export type RefKindReason = (typeof refKindToReason)[flatpak.RefKind];

export interface PackageFlatpak extends Package {
	kind: flatpak.RefKind;
}

function installedRefToPackage(ref: flatpak.InstalledRef): PackageFlatpak {
	return {
		name: ref.name,
		version: ref.appdataVersion,
		license: ref.appdataLicense,
		url: ref.origin,
		description: ref.appdataSummary,
		dependencies: [],
		conflicts: [],
		installSize: BigInt(ref.installedSize),
		kind: ref.kind,
		reason: refKindToReason[ref.kind],
	};
}

function remoteRefToPackage(ref: flatpak.RemoteRef): PackageFlatpak {
	return {
		name: ref.name,
		version: ref.branch,
		url: ref.remoteName,
		dependencies: [],
		conflicts: [],
		downloadSize: BigInt(ref.downloadSize),
		installSize: BigInt(ref.installedSize),
		kind: ref.kind,
		reason: refKindToReason[ref.kind],
	};
}

const filterableFields = ['name', 'version', 'description', 'url', 'license'] as const;
type FilterableField = (typeof filterableFields)[number];

/** Matches packages where any of the filter's values compares true. */
function makePredicate([field, cmp, value]: [FilterableField, QueryCmp, string | string[]]): (pkg: PackageFlatpak) => boolean {
	const values = Array.isArray(value) ? value : [value];
	return pkg => values.some(v => doQueryCmp(pkg[field] ?? '', cmp, v));
}

/** Resolves an application ID to its installed ref, passing full refs through. */
function resolveInstalledRef(installation: flatpak.Installation, spec: string): string {
	if (spec.includes('/')) return spec;

	const match = installation.listInstalledRefs().find(ref => ref.name === spec);
	if (!match) throw new Error(`Flatpak package '${spec}' is not installed`);

	return match.formatRef();
}

/** Splits a `remote:ref` spec, finding a remote that provides the ref when none is given. */
function parseInstallSpec(installation: flatpak.Installation, spec: string): [remote: string, ref: string] {
	const sep = spec.indexOf(':');
	if (sep !== -1) return [spec.slice(0, sep), spec.slice(sep + 1)];

	for (const remote of installation.listRemotes()) {
		if (remote.getDisabled()) continue;

		const match = installation.listRemoteRefsSync(remote.getName()).find(ref => ref.name === spec);
		if (match) return [remote.getName(), match.formatRef()];
	}

	throw new Error(`Could not find a remote providing flatpak '${spec}'; specify one as 'remote:${spec}'`);
}

/** Uses the installed ref's metadata when there is one. */
function toTxPackage(installation: flatpak.Installation, ref: string, action: string, origin?: string): TransactionPackage {
	const [, name, , branch] = ref.split('/');
	const installed = installation.listInstalledRefs().find(r => r.formatRef() === ref);

	const pkg: Package = installed
		? installedRefToPackage(installed)
		: {
				name: name ?? ref,
				version: branch ?? '',
				url: origin,
				dependencies: [],
				conflicts: [],
				installSize: 0n,
			};

	return { package: pkg, action, reason: pkg.reason ?? 'user' };
}

export class FlatpakTransaction extends EventEmitter<TransactionEvents> implements Transaction {
	protected tx: flatpak.Transaction;

	public readonly packages: TransactionPackage[] = [];

	constructor(
		protected readonly installation: flatpak.Installation,
		public readonly init: TransactionInit
	) {
		super();
		this.tx = new flatpak.Transaction(installation);
		if (init.allowErasing) this.tx.setForceUninstall(true);
		if (init.reinstall?.length) this.tx.setReinstall(true);

		for (const spec of init.install ?? []) {
			const [remote, ref] = parseInstallSpec(installation, spec);
			this.tx.addInstall(remote, ref, []);
			this.packages.push(toTxPackage(installation, ref, 'install', remote));
		}

		for (const spec of init.reinstall ?? []) {
			const [remote, ref] = parseInstallSpec(installation, spec);
			this.tx.addInstall(remote, ref, []);
			this.packages.push(toTxPackage(installation, ref, 'reinstall', remote));
		}

		for (const spec of [...(init.upgrade ?? []), ...(init.downgrade ?? [])]) {
			const ref = resolveInstalledRef(installation, spec);
			this.tx.addUpdate(ref, [], null);
			this.packages.push(toTxPackage(installation, ref, 'upgrade'));
		}

		for (const spec of init.remove ?? []) {
			const ref = resolveInstalledRef(installation, spec);
			this.tx.addUninstall(ref);
			this.packages.push(toTxPackage(installation, ref, 'remove'));
		}
	}

	readonly brokenDependencyPackages = [];
	readonly conflictingPackages = [];

	get isEmpty(): boolean {
		return this.tx.isEmpty();
	}

	/** Packages are downloaded by {@link run}. */
	async download(): Promise<void> {}

	async run(): Promise<void> {
		this.emit('begin', BigInt(this.packages.length));

		let success = false;
		try {
			success = this.tx.run();
		} finally {
			this.emit('complete', success);
		}
	}

	setDescription(description: string): void {
		this.tx.setParentWindow(description);
	}
}

export type InstallationKind = 'system' | 'user';

export class Flatpak implements PackageManager {
	readonly name = 'flatpak';

	protected _installation?: flatpak.Installation;

	constructor(readonly kind: InstallationKind) {}

	get installation(): flatpak.Installation {
		if (!this._installation) throw new Error('Flatpak manager not loaded');
		return this._installation;
	}

	async load() {
		this._installation = this.kind == 'user' ? flatpak.Installation.newUser() : flatpak.getSystemInstallations()[0];
		if (!this._installation) throw new Error('No system installation');
		io.debug(`flatpak: using ${this.kind} installation ${this._installation.getId()}`);
	}

	async query(...filters: QueryFilter[]): Promise<PackageFlatpak[]> {
		const { installation } = this;

		const predicates: ((pkg: PackageFlatpak) => boolean)[] = [];
		let packages: PackageFlatpak[] | undefined;

		for (const filter of filters) {
			if (Array.isArray(filter)) {
				const [field, cmp, value] = filter;
				if (!(filterableFields as readonly string[]).includes(field)) throw new Error(`Unsupported flatpak query field '${field}'`);
				predicates.push(makePredicate([field as FilterableField, cmp as QueryCmp, value as string | string[]]));
				continue;
			}

			switch (filter) {
				case 'installed':
					packages = installation.listInstalledRefs().map(installedRefToPackage);
					break;
				case 'upgradable':
					packages = installation.listInstalledRefsForUpdate().map(installedRefToPackage);
					break;
				case 'available':
					break;
				default:
					throw new Error(`Unsupported flatpak query filter '${filter}'`);
			}
		}

		packages ??= installation
			.listRemotes()
			.filter(remote => !remote.getDisabled())
			.flatMap(remote => installation.listRemoteRefsSync(remote.getName()))
			.map(remoteRefToPackage);

		return packages.filter(pkg => predicates.every(predicate => predicate(pkg)));
	}

	async transaction(init: TransactionInit) {
		return new FlatpakTransaction(this.installation, init);
	}
}

export const backend: Backend = {
	name: 'flatpak',
	color: 'cyanBright',
	detect(scope) {
		if (scope.type == 'system') return new Flatpak('system');
		if (scope.type == 'user' && scope.name == userInfo().username) return new Flatpak('user');
	},
};
