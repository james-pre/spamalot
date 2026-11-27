// Utility types and functions for interacting with the npm API.

import { cacheDir } from '@spamalot/core/node/cache';
import { debug } from 'ioium/node';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { dirname, join } from 'node:path';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const scopedPackageName = /^@[-\w.]+\/[-\w.]+$/;

export let diagnostics = {
	requests: 0,
	retries: 0,
};

export type RequestMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface RequestOptions {
	/** The URL that relative paths resolve against, `https://api.npmjs.org/` by default */
	base?: string;
	/** Sent as search parameters for GET requests and as JSON otherwise */
	body?: object;
	onWarning?(message: string): void;
}

const maxRetries = 5;

export class ApiError extends Error {
	override name = 'ApiError';

	constructor(
		public readonly status: number,
		message: string,
		/** Parsed as JSON when possible */
		public readonly body?: unknown
	) {
		super(message);
	}
}

async function responseError(response: Response): Promise<ApiError> {
	const text = (await response.text().catch(() => '')).trim();

	let body: unknown = text || undefined;
	try {
		body = JSON.parse(text);
	} catch {}

	const fields = typeof body == 'object' && body ? (body as Record<string, unknown>) : {};
	const detail = [fields.error, fields.reason, fields.message].find(value => typeof value == 'string') ?? text;

	const status = `${response.status} ${response.statusText || STATUS_CODES[response.status] || ''}`.trim();
	return new ApiError(response.status, detail ? `${status}: ${detail}` : status, body);
}

export async function apiRequest<T>(method: RequestMethod, href: string, options: RequestOptions = {}): Promise<T> {
	const { base = 'https://api.npmjs.org/', body, onWarning } = options;

	const url = new URL(href, base);
	if (method == 'GET' && body) for (const [key, value] of Object.entries(body)) url.searchParams.set(key, JSON.stringify(value));

	for (let retry = 1; ; retry++) {
		debug(method, url.href);

		const res = await fetch(url, {
			method,
			headers: {
				'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:1.0) spam/1.0',
				Accept: 'application/json',
			},
			body: typeof body == 'undefined' || method == 'GET' ? undefined : JSON.stringify(body),
		});

		if (res.status == 429 && retry <= maxRetries) {
			onWarning?.('Too many requests, waiting...');
			diagnostics.retries++;
			await wait(Math.pow(2, retry) * 1000);
			continue;
		}

		if (!res.ok) throw await responseError(res);

		diagnostics.requests++;
		return await res.json();
	}
}

const firstDay = Temporal.PlainDate.from('2015-01-10');

const today = Temporal.Now.plainDateISO('UTC');

/** Counts for days on or after this may not be published yet, so they are never cached. */
const cacheCutoff = today.subtract({ days: 3 });

/** Single package queries are silently truncated beyond about 18 months. */
const maxSingleRangeDays = 540;

const maxBulkRangeDays = 365;

const maxBulkPackages = 128;

export interface DailyDownloads {
	/** ISO date in UTC */
	day: string;
	downloads: number;
}

function downloadsWeightedAverage(downloads: DailyDownloads[], span: number, window: number, weight: number): number {
	const latest = downloads.at(-1);
	const latestIsZero = latest?.day == today.toString() && latest?.downloads == 0;

	let weightedSum = 0,
		totalWeight = 0;
	for (let block = 0; block < window; block++) {
		let sum = 0,
			days = 0;
		for (let day = 1 + block * span; day <= (block + 1) * span; day++) {
			// if latest day is zero then stats probably haven't been loaded yet
			const entry = downloads.at(-(day + +latestIsZero));
			if (!entry) break;
			sum += entry.downloads;
			days++;
		}

		if (!days) break;

		const blockWeight = Math.pow(weight, block);
		weightedSum += (days < span ? (sum * span) / days : sum) * blockWeight;
		totalWeight += blockWeight;
	}

	return Math.round(totalWeight ? weightedSum / totalWeight : 0);
}

export interface PackageDownloadRates {
	/** Average over the past week */
	day: number;
	/** Average over the past month */
	week: number;
	/** Average over the past three months */
	month: number;
}

function computeDownloadRates(downloads: DailyDownloads[]): PackageDownloadRates {
	return {
		day: downloadsWeightedAverage(downloads, 1, 7, 0.5),
		week: downloadsWeightedAverage(downloads, 7, 4, 0.5),
		month: downloadsWeightedAverage(downloads, 30, 3, 0.5),
	};
}

interface DownloadsRange {
	package: string;
	start: string;
	end: string;
	downloads: DailyDownloads[];
}

export interface PackageDownloadInfo extends DownloadsRange {
	total: number;
	/** Weighted average download rates */
	rates: PackageDownloadRates;
}

interface DownloadsCache {
	/** The last day covered by the cache */
	end: string;
	/** Starts at the first day with downloads */
	downloads: DailyDownloads[];
}

export const downloadsCacheDir = join(cacheDir, 'npm', 'downloads');

const downloadsCachePath = (packageName: string) => join(downloadsCacheDir, packageName + '.json');

async function readDownloadsCache(packageName: string): Promise<DownloadsCache | undefined> {
	try {
		const cache: DownloadsCache = JSON.parse(await readFile(downloadsCachePath(packageName), 'utf8'));
		debug(`Using cached downloads for ${packageName} through ${cache.end}`);
		return cache;
	} catch {
		debug(`No cached downloads for ${packageName}`);
		return;
	}
}

export async function cachedDownloadPackages(): Promise<string[]> {
	const files = await readdir(downloadsCacheDir, { recursive: true }).catch(() => []);
	return files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -'.json'.length));
}

export interface CachedDownloadsInfo {
	package: string;
	/** The first day with downloads, if any */
	start?: string;
	/** The last day covered by the cache */
	end: string;
	/** Size of the cache file in bytes */
	size: number;
}

/** Skips cache files that can't be read. */
export async function listCachedDownloads(): Promise<CachedDownloadsInfo[]> {
	const entries: CachedDownloadsInfo[] = [];

	for (const packageName of await cachedDownloadPackages()) {
		const path = downloadsCachePath(packageName);
		try {
			const { size } = await stat(path);
			const { end, downloads }: DownloadsCache = JSON.parse(await readFile(path, 'utf8'));
			entries.push({ package: packageName, start: downloads[0]?.day, end, size });
		} catch (error) {
			debug(`Skipping unreadable downloads cache ${path}: ${error}`);
		}
	}

	return entries;
}

/** Removes cached downloads for the given packages, or for every package if none are given, and resolves to the removed package names. */
export async function removeCachedDownloads(packageNames: string[] = []): Promise<string[]> {
	const cached = await cachedDownloadPackages();

	if (!packageNames.length) {
		await rm(downloadsCacheDir, { recursive: true, force: true });
		return cached;
	}

	const removed = cached.filter(name => packageNames.includes(name));
	for (const name of removed) await rm(downloadsCachePath(name));
	return removed;
}

async function writeDownloadsCache(packageName: string, downloads: DailyDownloads[]): Promise<void> {
	const published = downloads.filter(entry => entry.day < cacheCutoff.toString());
	const firstUsed = published.findIndex(entry => entry.downloads);

	const cache: DownloadsCache = {
		end: cacheCutoff.subtract({ days: 1 }).toString(),
		downloads: firstUsed == -1 ? [] : published.slice(firstUsed),
	};

	const path = downloadsCachePath(packageName);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, JSON.stringify(cache));
	debug(`Cached downloads for ${packageName} through ${cache.end}`);
}

/** Resolves to `null` for packages that don't exist. */
type RangeFetcher = (
	start: Temporal.PlainDate,
	end: Temporal.PlainDate,
	packageNames: string[]
) => Promise<Record<string, DownloadsRange | null>>;

interface PendingDownloads {
	cache?: DownloadsCache;
	/** The first day not covered by the cache */
	start: Temporal.PlainDate;
	fetched: DailyDownloads[];
}

/** Fetches the days missing from each package's cache, walking backwards from today. */
async function collectDownloads(
	packageNames: string[],
	maxRangeDays: number,
	fetchRange: RangeFetcher
): Promise<Record<string, PackageDownloadInfo>> {
	const packages = new Map<string, PendingDownloads>();

	for (const [i, cache] of (await Promise.all(packageNames.map(readDownloadsCache))).entries()) {
		const start = cache ? Temporal.PlainDate.from(cache.end).add({ days: 1 }) : firstDay;
		packages.set(packageNames[i], { cache, start, fetched: [] });
	}

	const pending = new Map(packages);

	for (let end = today; pending.size;) {
		const earliestStart = Array.from(pending.values(), pkg => pkg.start).sort(Temporal.PlainDate.compare)[0];
		const oldestAllowed = end.subtract({ days: maxRangeDays - 1 });
		const start = Temporal.PlainDate.compare(oldestAllowed, earliestStart) > 0 ? oldestAllowed : earliestStart;

		const results = await fetchRange(start, end, Array.from(pending.keys()));

		for (const [name, pkg] of pending) {
			const result = results[name];
			if (!result) {
				pending.delete(name);
				packages.delete(name);
				continue;
			}

			const missing = result.downloads.filter(entry => entry.day >= pkg.start.toString());

			// An empty chunk before any cached history means the package didn't exist yet
			if (!pkg.cache && pkg.fetched.length && missing.every(entry => !entry.downloads)) {
				pending.delete(name);
				continue;
			}

			pkg.fetched.push(...missing);
			if (Temporal.PlainDate.compare(start, pkg.start) <= 0) pending.delete(name);
		}

		end = start.subtract({ days: 1 });
	}

	const infos: Record<string, PackageDownloadInfo> = {};

	await Promise.all(
		Array.from(packages, async ([name, { cache, fetched }]) => {
			const downloads = [...(cache?.downloads ?? []), ...fetched].sort((a, b) => a.day.localeCompare(b.day));

			if (!cache || fetched.some(entry => entry.day < cacheCutoff.toString())) await writeDownloadsCache(name, downloads);

			infos[name] = {
				package: name,
				start: downloads.find(entry => entry.downloads)?.day ?? today.toString(),
				end: today.toString(),
				downloads,
				total: downloads.reduce((total, entry) => total + entry.downloads, 0),
				rates: computeDownloadRates(downloads),
			};
		})
	);

	return infos;
}

export async function getPackageDownloads(packageName: string, onWarning?: (message: string) => void): Promise<PackageDownloadInfo> {
	const packages = await collectDownloads([packageName], maxSingleRangeDays, async (start, end) => ({
		[packageName]: await apiRequest<DownloadsRange>('GET', `/downloads/range/${start}:${end}/${packageName}`, { onWarning }),
	}));

	return packages[packageName];
}

export interface BulkPackageDownloadInfo {
	packages: Record<string, PackageDownloadInfo>;
	rates: PackageDownloadRates;
	total: number;
}

export async function getPackageDownloadsBulk(
	packageNames: string[],
	onWarning?: (message: string) => void
): Promise<BulkPackageDownloadInfo> {
	const badNames = packageNames.filter(n => scopedPackageName.test(n));
	if (badNames.length) throw new Error('Bulk download count queries are not supported for scoped packages: ' + badNames.join(', '));

	const packages = await collectDownloads(packageNames, maxBulkRangeDays, async (start, end, names) => {
		const results: Record<string, DownloadsRange | null> = {};

		for (let i = 0; i < names.length; i += maxBulkPackages) {
			const batch = names.slice(i, i + maxBulkPackages);
			// A trailing comma keeps a single package in the bulk format but counts toward the batch limit
			const list = batch.length == 1 ? batch[0] + ',' : batch.join(',');
			Object.assign(
				results,
				await apiRequest<Record<string, DownloadsRange | null>>('GET', `/downloads/range/${start}:${end}/${list}`, { onWarning })
			);
		}

		return results;
	});

	const result: BulkPackageDownloadInfo = {
		packages,
		rates: { day: 0, week: 0, month: 0 },
		total: 0,
	};

	for (const data of Object.values(packages)) {
		result.total += data.total;
		result.rates.day += data.rates.day;
		result.rates.week += data.rates.week;
		result.rates.month += data.rates.month;
	}

	return result;
}

export async function searchNpm(query: string): Promise<SearchResultEntry[]> {
	let lastResult: SearchResult;
	let results: SearchResultEntry[] = [];
	let from = 0;

	do {
		lastResult = await apiRequest<SearchResult>('GET', `/search?text=${query}&size=250&from=${from}`);

		results.push(...lastResult.objects);

		from += 250;
	} while (lastResult.total == 250);

	return results;
}

export interface SearchResult {
	objects: SearchResultEntry[];
	total: number;
	time: string;
}

export interface SearchResultEntry {
	downloads: {
		monthly: number;
		weekly: number;
	};
	dependents: any;
	updated: string;
	searchScore: number;
	package: PackageInfo;
	score: {
		final: number;
		detail: {
			popularity: number;
			quality: number;
			maintenance: number;
		};
	};
	flags: {
		insecure: number;
	};
}

export interface PackageInfo {
	_rev: string;
	name: string;
	keywords: string[];
	version: string;
	description?: string;
	sanitized_name: string;
	publisher: UserInfo;
	maintainers: UserInfo[];
	license?: string;
	date: string;
	links: {
		homepage?: string;
		repository?: string;
		bugs?: string;
		npm: string;
	};
}

export interface UserInfo {
	email: string;
	username: string;
}
