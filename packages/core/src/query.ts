import * as semver from 'semver';
import type { Package } from './package.js';

export type QueryCmp =
	| 'eq'
	| 'neq'
	| 'gt'
	| 'gte'
	| 'lt'
	| 'lte'
	| 'exact'
	| 'not_exact'
	| 'iexact'
	| 'not_iexact'
	| 'contains'
	| 'not_contains'
	| 'icontains'
	| 'not_icontains'
	| 'startswith'
	| 'istartswith'
	| 'endswith'
	| 'iendswith'
	| 'regex'
	| 'iregex'
	| 'glob'
	| 'not_glob'
	| 'iglob'
	| 'not_iglob';

export const queryFlags = ['installed', 'available', 'upgradable'] as const;

export type QueryFlag = (typeof queryFlags)[number];

export const queryFields = ['name', 'version', 'description', 'url', 'license'] as const satisfies (keyof Package)[];

export type QueryField = (typeof queryFields)[number];

/** Matches when any of the values compares true, or when none do for negated comparisons. */
export type FieldFilter<Field extends string = QueryField> = [field: Field, cmp: QueryCmp, value: string | string[]];

/** The filters every package manager supports. */
export type QueryFilter = QueryFlag | FieldFilter;

export function isFieldFilter(filter: unknown): filter is FieldFilter {
	return Array.isArray(filter) && (queryFields as readonly unknown[]).includes(filter[0]);
}

export class UnsupportedFilterError extends Error {
	override name = 'UnsupportedFilterError';

	constructor(
		public readonly manager: string,
		public readonly filter: unknown
	) {
		super(`${manager} does not support the query filter ${JSON.stringify(filter)}`);
	}
}

/** Uses semver when both versions are valid, and otherwise compares digit runs as numbers. */
export function compareVersions(left: string, right: string): number {
	if (semver.valid(left) && semver.valid(right)) return semver.compare(left, right);
	return left.localeCompare(right, 'en', { numeric: true });
}

/** Converts an fnmatch-style pattern, supporting `*`, `?`, and bracket expressions. */
export function globToRegExp(pattern: string, flags?: string): RegExp {
	let source = '';
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];

		if (char == '*') source += '.*';
		else if (char == '?') source += '.';
		else if (char == '[' && pattern.indexOf(']', i + 2) != -1) {
			const end = pattern.indexOf(']', i + 2);
			const body = pattern.slice(i + 1, end).replaceAll('\\', '\\\\');
			source += '[' + (body[0] == '!' ? '^' + body.slice(1) : body) + ']';
			i = end;
		} else source += RegExp.escape(char);
	}
	return new RegExp('^' + source + '$', flags);
}

const negations = {
	neq: 'eq',
	not_exact: 'exact',
	not_iexact: 'iexact',
	not_contains: 'contains',
	not_icontains: 'icontains',
	not_glob: 'glob',
	not_iglob: 'iglob',
} as const satisfies Partial<Record<QueryCmp, QueryCmp>>;

type PositiveCmp = Exclude<QueryCmp, keyof typeof negations>;

const versionOrderings: Partial<Record<PositiveCmp, (order: number) => boolean>> = {
	gt: order => order > 0,
	gte: order => order >= 0,
	lt: order => order < 0,
	lte: order => order <= 0,
};

function compare(actual: string, cmp: PositiveCmp, expected: string): boolean {
	switch (cmp) {
		case 'eq':
		case 'exact':
			return actual === expected;
		case 'iexact':
			return actual.toLowerCase() === expected.toLowerCase();
		case 'contains':
			return actual.includes(expected);
		case 'icontains':
			return actual.toLowerCase().includes(expected.toLowerCase());
		case 'startswith':
			return actual.startsWith(expected);
		case 'istartswith':
			return actual.toLowerCase().startsWith(expected.toLowerCase());
		case 'endswith':
			return actual.endsWith(expected);
		case 'iendswith':
			return actual.toLowerCase().endsWith(expected.toLowerCase());
		case 'gt':
			return actual > expected;
		case 'gte':
			return actual >= expected;
		case 'lt':
			return actual < expected;
		case 'lte':
			return actual <= expected;
		case 'regex':
			return new RegExp(expected).test(actual);
		case 'iregex':
			return new RegExp(expected, 'i').test(actual);
		case 'glob':
			return globToRegExp(expected).test(actual);
		case 'iglob':
			return globToRegExp(expected, 'i').test(actual);
	}
}

/** Orders `version` with {@link compareVersions} and compares every other field as text. */
export function matchesFilter(pkg: Package, [field, cmp, value]: FieldFilter): boolean {
	const actual = pkg[field] ?? '';
	const negated = cmp in negations;
	const positive: PositiveCmp = negated ? negations[cmp as keyof typeof negations] : (cmp as PositiveCmp);
	const ordering = versionOrderings[positive];

	const matches = (expected: string) =>
		field == 'version' && ordering ? ordering(compareVersions(actual, expected)) : compare(actual, positive, expected);

	const values = Array.isArray(value) ? value : [value];
	return values.some(matches) != negated;
}
