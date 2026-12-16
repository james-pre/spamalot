import type { ScopeLike } from '@spamalot/core';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { basename, join } from 'node:path';
import { isRoot, processHasGid, processHasUid } from './system/utils.js';

export class LocalScope implements ScopeLike {
	readonly type = 'local';
	readonly name: string;
	protected readonly ownerName?: string;
	protected readonly ownerUid: number;
	protected readonly ownerGid: number;

	get writable() {
		return isRoot() || this.ownerName == os.userInfo().username || processHasUid(this.ownerUid) || processHasGid(this.ownerGid);
	}

	constructor(readonly path: string) {
		if (path.startsWith('/home/')) this.ownerName = path.split('/')[2];
		const stats = fs.statSync(path);
		this.ownerUid = stats.uid;
		this.ownerGid = stats.gid;

		this.name = basename(this.path);
	}

	get sourceControl() {
		if (fs.existsSync(join(this.path, '.git'))) return 'git' as const;
	}
}

export class UserScope implements ScopeLike {
	readonly type = 'user';

	get writable() {
		return isRoot() || this.name == os.userInfo().username;
	}

	get path() {
		return this.name == os.userInfo().username ? os.homedir() : join('/home', this.name);
	}

	constructor(readonly name: string) {}

	get contains(): LocalScope[] {
		// @todo
		return [];
	}
}
