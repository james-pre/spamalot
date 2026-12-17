import { errorText, prettyDate } from 'ioium/node';
import { Repository, type PushError } from 'libgit2.node';
import { hostname } from 'node:os';
import { styleText } from 'node:util';
import { remoteCallbacks } from './remote.js';

/** Remote WIP refs are mirrored locally under the same name. */
const namespace = 'refs/wip/';

const messagePrefix = 'spam wip from ';

export interface Ref {
	branch: string;
	commit: string;
	host?: string;
	date: Date;
}

export interface Status {
	path: string;
	/** Undefined when HEAD is detached */
	branch?: string;
	remote?: string;
	/** Number of uncommitted changes, including untracked files */
	changes: number;
	/** The WIP for the current branch */
	wip?: Ref;
	/** WIPs for other branches */
	others: Ref[];
}

export type State = 'clean' | 'local' | 'remote' | 'conflict';

export type Action = 'push' | 'pull' | 'sync';

export function getState(status: Status): State {
	if (status.changes && status.wip) return 'conflict';
	if (status.changes) return 'local';
	if (status.wip) return 'remote';
	return 'clean';
}

function currentBranch(repository: Repository): string | undefined {
	const head = repository.getReference('HEAD');
	if (head?.type != 'symbolic' || !head.target.startsWith('refs/heads/')) return;
	return head.target.slice('refs/heads/'.length);
}

function getRemote(repository: Repository, branch?: string): string | undefined {
	const upstream = branch && repository.getConfig(`branch.${branch}.remote`);
	if (upstream) return upstream;
	const remotes = repository.remotes().flatMap(remote => remote.name ?? []);
	return remotes.includes('origin') ? 'origin' : remotes[0];
}

function readRefs(repository: Repository): Ref[] {
	return repository.references(namespace + '*').flatMap(ref => {
		if (!ref.id) return [];
		const commit = repository.getCommit(ref.id);
		return {
			branch: ref.name.slice(namespace.length),
			commit: commit.id,
			host: commit.summary.split(messagePrefix)[1],
			date: commit.committer.time,
		};
	});
}

export async function getStatus(path: string): Promise<Status> {
	using repository = new Repository(path);
	const branch = currentBranch(repository);
	const remote = getRemote(repository, branch);

	if (remote)
		await repository.fetch(remote, {
			...remoteCallbacks(repository),
			refspecs: [`+${namespace}*:${namespace}*`],
			prune: true,
			tags: 'none',
		});

	const refs = readRefs(repository);

	return {
		path,
		branch,
		remote,
		changes: repository.status().length,
		wip: refs.find(ref => ref.branch == branch),
		others: refs.filter(ref => ref.branch != branch),
	};
}

export function formatRef(ref: Ref): string {
	return `WIP from ${ref.host ?? 'unknown host'} at ${prettyDate(ref.date)}`;
}

const stateColors = { clean: 'green', local: 'yellow', remote: 'blue', conflict: 'red' } as const;

export function formatStatus(status: Status): string {
	const state = getState(status);
	const changes = `${status.changes} uncommitted change${status.changes == 1 ? '' : 's'}`;

	let text = styleText(stateColors[state], state.padEnd(9));
	text += status.branch ? styleText('cyan', status.branch) : styleText('dim', '(detached)');
	if (status.changes) text += ' ' + changes;
	if (status.changes && status.wip) text += ',';
	if (status.wip) text += ' ' + formatRef(status.wip);
	if (!status.remote) text += styleText('dim', ' (no remote)');
	for (const other of status.others) text += styleText('dim', `\n    ${other.branch}: ${formatRef(other)}`);
	return text;
}

/**
 * Resolve what `action` does for a repository.
 * @returns The concrete action, or null when there is nothing to do
 */
export function resolveAction(status: Status, action: Action, force: boolean = false): 'push' | 'pull' | null {
	switch (action) {
		case 'push':
			if (!status.changes) return null;
			if (!status.branch) throw new Error('Not on a branch');
			if (!status.remote) throw new Error('No remote');
			if (status.wip && !force) throw new Error('A WIP already exists on the remote');
			return 'push';
		case 'pull':
			if (!status.wip) return null;
			if (status.changes) throw new Error('Uncommitted changes would be overwritten by the WIP');
			return 'pull';
		case 'sync':
			if (status.changes && status.wip) throw new Error('Both the remote WIP and uncommitted changes exist');
			if (status.wip) return 'pull';
			return resolveAction(status, 'push');
	}
}

/**
 * @returns The working directory of the git repository containing `path`, if any
 */
export function findRepo(path: string): string | null {
	const gitDirectory = Repository.discover(path);
	if (!gitDirectory) return null;
	using repository = new Repository(gitDirectory);
	return repository.workdir?.replace(/\/$/, '') || null;
}

/**
 * Pushes `refspec`, failing if the remote `ref` is not at `expected` or exists when `expected` is null.
 */
async function pushLeased(repository: Repository, remote: string, refspec: string, ref: string, expected: string | null): Promise<void> {
	try {
		await repository.push(remote, [refspec], { ...remoteCallbacks(repository), expect: { [ref]: expected } });
	} catch (error) {
		const rejections = (error as Partial<PushError>).rejections ?? [];
		if (rejections.some(rejection => rejection.reason == 'stale info')) throw new Error('The remote WIP changed since it was checked');
		throw error;
	}
}

export interface PushOptions {
	/** Keep the uncommitted changes in the working tree after pushing */
	keep?: boolean;
	/** Overwrite an existing remote WIP */
	force?: boolean;
}

/**
 * Move the uncommitted changes into the remote WIP ref for the current branch.
 */
export async function push(status: Status, options: PushOptions = {}): Promise<string> {
	const { path, branch, remote } = status;
	if (!branch || !remote) throw new Error('Can not push without a branch and remote');
	if (status.wip && !options.force) throw new Error('A WIP already exists on the remote');

	using repository = new Repository(path);
	const commit = repository.stash({ message: messagePrefix + hostname(), includeUntracked: true });
	if (!commit) throw new Error('No changes could be stashed');

	const ref = namespace + branch;
	try {
		await pushLeased(repository, remote, `+${commit}:${ref}`, ref, status.wip?.commit ?? null);
	} catch (error) {
		repository.popStash(0, { reinstateIndex: true });
		throw error;
	}

	repository.setReference(ref, commit);

	if (options.keep) repository.popStash(0, { reinstateIndex: true });
	else repository.dropStash(0);
	return styleText('green', `pushed ${status.changes} change${status.changes == 1 ? '' : 's'}`);
}

/**
 * Apply the remote WIP for the current branch to the working tree and remove it from the remote.
 */
export async function pull(status: Status): Promise<string> {
	const { path, branch, remote, wip } = status;
	if (!branch || !remote || !wip) throw new Error('Can not pull without a branch, remote, and WIP');

	using repository = new Repository(path);
	const head = repository.revparse('HEAD');
	const base = repository.revparse(wip.commit + '^1');

	let notes = '';
	if (head != base) {
		if (repository.isAncestor(head, base)) {
			repository.merge(base, { fastForward: 'only' });
			notes += ', fast-forwarded to ' + base.slice(0, 7);
		} else notes += styleText('yellow', `, applied onto ${head.slice(0, 7)} instead of ${base.slice(0, 7)}`);
	}

	try {
		repository.applyStash(wip.commit);
	} catch (error) {
		throw new Error('Failed to apply WIP, it was left on the remote: ' + errorText(error));
	}

	try {
		await drop(status, wip);
	} catch (error) {
		notes += styleText('yellow', ', but the remote WIP could not be removed: ' + errorText(error));
	}

	return styleText('green', 'pulled ' + formatRef(wip)) + notes;
}

/**
 * Remove a WIP from the remote, unless it changed since `status` was fetched.
 */
export async function drop(status: Status, wip: Ref): Promise<void> {
	if (!status.remote) throw new Error('Can not drop without a remote');

	using repository = new Repository(status.path);
	const ref = namespace + wip.branch;
	await pushLeased(repository, status.remote, ':' + ref, ref, wip.commit);
	repository.deleteReference(ref);
}
