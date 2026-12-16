import { styleText, type InspectColor } from 'node:util';
import type { Package } from '../package.js';

export const packageManagerColors: Record<string, InspectColor> = {
	dnf: 'blue',
	flatpak: 'cyanBright',
	npm: 'red',
	yarn: 'red',
};

function styleManager(name: string): string {
	return styleText(packageManagerColors[name] ?? 'white', name);
}

export function formatPackage(dep: Package & { from: string }) {
	return `- ${styleManager(dep.from)}/${dep.name} ${styleText('dim', dep.version || '(unknown version)')}`;
}

export function formatPackageSummary(deps: Iterable<Package & { from: string }>, packageManagers?: string[]) {
	return (
		Object.entries(Object.groupBy(deps, dep => dep.from))
			.filter(([from]) => !packageManagers || packageManagers.includes(from))
			.map(([from, dependencies]) => `${dependencies!.length} ${styleManager(from)}`)
			.join(', ') || styleText('dim', '(no dependencies)')
	);
}
