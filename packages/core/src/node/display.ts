import { styleText, type InspectColor } from 'node:util';
import type { Backend } from '../backend.js';
import type { Package } from '../package.js';

export type ManagerColors = Record<string, InspectColor | undefined>;

export function managerColors(backends: Iterable<Backend>): ManagerColors {
	return Object.fromEntries(Array.from(backends, backend => [backend.name, backend.color]));
}

function styleManager(name: string, colors: ManagerColors): string {
	return styleText(colors[name] ?? 'white', name);
}

export function formatPackage(dep: Package & { from: string }, colors: ManagerColors = {}) {
	return `- ${styleManager(dep.from, colors)}/${dep.name} ${styleText('dim', dep.version || '(unknown version)')}`;
}

export function formatPackageSummary(deps: Iterable<Package & { from: string }>, colors: ManagerColors = {}) {
	return (
		Object.entries(Object.groupBy(deps, dep => dep.from))
			.map(([from, dependencies]) => `${dependencies!.length} ${styleManager(from, colors)}`)
			.join(', ') || styleText('dim', '(no dependencies)')
	);
}
