import { getPackages, type ScopeLike } from '@spamalot/core';
import { formatPackage, formatPackageSummary, managerColors } from '@spamalot/core/node/display';
import { program } from 'commander';
import * as io from 'ioium/node';
import $pkg from '../../package.json' with { type: 'json' };
import { configCommand } from '@james-pre/config/cli';
import { loadBackends } from '../backends.js';
import { config, configManager, loadConfig } from '../config.js';
import { prettyPath } from '../scm/paths.js';
import { shortSourceRepoString } from '../scm/repo.js';
import { LocalScope } from '../scope.js';
import * as scm from '../scm/scm.js';
import { system } from '../system/scope.js';

const spam = program
	.name('spam')
	.version($pkg.version)
	.description($pkg.description)
	.option('--debug', 'Enable debug mode')
	.option('-c, --config <path>', 'Use this config file instead of the default ones');

spam.hook('preAction', cmd => {
	const opts = cmd.opts();
	loadConfig(opts.config);
	io._setDebugOutput(opts.debug ?? false);
});

configCommand(spam, configManager);

spam.command('pull')
	.description('Fetch and fast-forward the current branch of all managed repositories')
	.action(async function spam_pull() {
		await scm.run({ name: 'pull', operation: scm.pull, concurrency: 4 });
	});

spam.command('ls')
	.description('List packages and managed repositories')
	.option('-x, --no-summary', 'Actually list out every package instead of a summary')
	.option('-m, --manager <pm...>', 'Filter by package manager')
	.option('-s, --scope <type...>', 'Filter by scope type')
	.option('-q, --quiet', 'Hide some output, e.g. manager failures')
	.action(async function (options) {
		function onFail(name: string, error: Error) {
			if (!options.quiet) io.warn(name, 'failed:', io.errorText(error));
		}

		const backends = (await loadBackends(config.backends, { onFail })).filter(
			backend => !options.manager || options.manager.includes(backend.name)
		);
		const colors = managerColors(backends);

		async function list(label: string, scope: ScopeLike) {
			const packages = await Array.fromAsync(getPackages(scope, backends, { onManagerFail: onFail }));

			if (options.manager && !packages.length) return;

			if (options.summary) {
				console.log(label + ':', formatPackageSummary(packages, colors));
				return;
			}

			console.log(label + ':');
			for (const pkg of packages) console.log(formatPackage(pkg, colors));
		}

		if (!options.scope || options.scope.includes('local'))
			for (const repo of config.repos) {
				let scope: LocalScope;
				try {
					scope = new LocalScope(repo.path);
				} catch (error) {
					onFail(prettyPath(repo.path), error as Error);
					continue;
				}
				await list(shortSourceRepoString(repo).join(' '), scope);
			}

		if (!options.scope || options.scope.includes('system')) await list('<global>', system);
	});

export default spam;
