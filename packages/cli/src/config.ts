import { Manager } from '@james-pre/config';
import * as io from 'ioium/node';
import * as z from 'zod';
import { defaultBackends } from './backends.js';
import { SourceRepository } from './scm/repo.js';

const Config = z.looseObject({
	repos: SourceRepository.array().default([]),
	/** Modules imported for their package manager backends */
	backends: z.string().array().default(defaultBackends),
});

export const configManager = new Manager(Config, { xdg: 'spamalot' });

export const config = configManager.data;

/** Loads the file at `path` instead of the default config files. */
export function loadConfig(path?: string) {
	try {
		if (path) configManager.loadFile(path, {});
		else configManager.loadDefaults();
	} catch (e) {
		io.exit('Failed to load config: ' + io.errorText(e));
	}
}
