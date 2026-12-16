import { sourceControlTools } from '@spamalot/core';
import { relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import * as z from 'zod';
import { config } from '../config.js';
import { prettyPath } from './paths.js';

export const SourceRepository = z.object({
	path: z.string(),
	name: z.string().nullish(),
	scm: z.literal(sourceControlTools),
});
export interface SourceRepository extends z.infer<typeof SourceRepository> {}

export function* resolveSourceRepos(args: string[], recursive: boolean = false): Generator<SourceRepository> {
	const resolved = args.map(a => [a, resolve(a)]);
	repo_iter: for (const repo of config.repos) {
		for (const [arg, path] of resolved) {
			if (repo.name == arg || (!relative(path, repo.path).startsWith('../') && (recursive || path === repo.path))) {
				yield repo;
				continue repo_iter;
			}
		}
	}
}

export function formatSourceRepo(repo: SourceRepository, managers: string[]): string {
	return `Name             : ${repo.name || styleText('dim', '(unnamed)')}
			Path             : ${repo.path}
			Source Control   : ${repo.scm}
			Package Managers : ${managers.join(', ') || styleText('dim', '(none)')}
			`.replaceAll('\t', '');
}

export function shortSourceRepoString(repo: SourceRepository): string[] {
	return [styleText(repo.scm == 'git' ? 'green' : 'red', repo.scm), prettyPath(repo.path)];
}
