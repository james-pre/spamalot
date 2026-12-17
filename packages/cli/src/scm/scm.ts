import * as io from 'ioium/node';
import { Repository } from 'libgit2.node';
import { styleText } from 'node:util';
import { config } from '../config.js';
import { prettyPath } from './paths.js';
import { remoteCallbacks } from './remote.js';

/**
 * Something done to every managed repository
 * @returns Text describing the result
 */
export type Operation = (repository: Repository, progress: (text: string) => void) => Promise<string | void>;

/**
 * Fetches every remote, continuing past remotes that fail.
 */
export async function fetch(repository: Repository, progress: (text: string) => void): Promise<void> {
	const callbacks = remoteCallbacks(repository, progress);
	const failures: string[] = [];
	for (const { name } of repository.remotes()) {
		if (!name) continue;
		try {
			await repository.fetch(name, callbacks);
		} catch (error) {
			failures.push(`${name}: ${io.errorText(error)}`);
		}
	}
	if (failures.length) throw new Error(failures.join(', '));
}

/**
 * Fetches the upstream of the current branch and fast-forwards to it.
 */
export async function pull(repository: Repository, progress: (text: string) => void): Promise<string> {
	const head = repository.branches({ type: 'local' }).find(branch => branch.isHead);
	if (!head) throw new Error('Not on a branch');
	if (!head.upstream) throw new Error(`${head.shorthand} has no upstream`);

	const remote = repository.getConfig(`branch.${head.shorthand}.remote`);
	if (remote && remote != '.') await repository.fetch(remote, remoteCallbacks(repository, progress));

	const { type } = repository.merge(head.upstream, { fastForward: 'only' });
	if (type == 'up-to-date') return styleText('green', 'up to date');
	return styleText('cyan', 'fast-forwarded to ') + styleText(['cyan', 'bold'], head.upstream);
}

export interface Options {
	/** The name of the operation, such as "fetch" */
	name: string;
	operation: Operation;
	concurrency: number;
}

export async function run({ name, operation, concurrency }: Options) {
	if (!config.repos.length) {
		io.warn('No repositories configured.');
		return;
	}

	const verb = name[0].toUpperCase() + name.slice(1);
	console.log(verb + 'ing', styleText('blueBright', config.repos.length.toString()), 'repositories...');

	const { failed } = await io.jobs.runWithData(
		{
			concurrency,
			jobStartText: styleText('cyan', 'starting...'),
			name: repo => prettyPath(repo.path),
			async run(repo, progress) {
				using repository = new Repository(repo.path);
				const text = await operation(repository, progress);
				return { status: 'succeeded', text: text || styleText('green', 'done') };
			},
		},
		config.repos
	);

	if (failed) io.exit(`Failed to ${name} ${failed} repositories.`);
	console.log(styleText('green', 'Complete!'));
}
