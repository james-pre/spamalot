import type { ScopeLike } from '@spamalot/core';
import type { UserScope } from '../scope.js';
import { isRoot } from './utils.js';

export const system = {
	type: 'system',
	name: 'system',
	path: '/',
	get writable() {
		return isRoot();
	},
	get contains(): UserScope[] {
		// @todo
		return [];
	},
} as const satisfies ScopeLike;
