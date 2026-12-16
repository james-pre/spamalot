import { cacheDir } from '@spamalot/core/node/cache';
import { dirname, join } from 'node:path';
import { apiRequest, type RequestMethod } from './api.js';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import * as io from 'ioium/node';

function request<T>(method: RequestMethod, href: string, body?: object): Promise<T> {
	return apiRequest<T>(method, href, { base: 'https://replicate.npmjs.com/', body });
}

export interface Metadata {
	db_name: string;
	engine: string;
	doc_count: number;
	update_seq: number;
}

export async function getMetadata(): Promise<Metadata> {
	return await request<Metadata>('GET', '/');
}

export interface ChangesParams {
	since?: Seq;
	limit?: number;
	descending?: boolean;
	doc_ids?: string[];
}

export type Seq = number;

export interface Change {
	seq: Seq;
	id: string;
	changes?: { rev: string }[];
	deleted?: boolean;
}

export interface Changes {
	results: Change[];
	last_seq: Seq;
	pending?: number;
}

/** Pages through the changes feed starting at `since`. */
export async function* getChanges(params: ChangesParams = {}): AsyncGenerator<Change> {
	let since = params.since ?? 0;
	const limit = Math.min(params.limit ?? 1000, 10000);

	while (true) {
		const data = await request<Changes>('GET', '/_changes', { ...params, limit, since });

		if (!data.results?.length) break;

		yield* data.results;

		since = data.last_seq;

		if (data.results.length < limit) break;
	}
}

export interface AllDocsParams {
	start_key?: string;
	start_key_doc_id?: string;
	end_key?: string;
	end_key_doc_id?: string;
	key?: string;
	keys?: string[];
	limit?: number;
	descending?: boolean;
}

export interface AllDocsRow {
	id: string;
	key: string;
	value: {
		rev: string;
	};
}

export interface AllDocs {
	total_rows: number;
	offset: number;
	rows: AllDocsRow[];
}

/** Pages through every document in the registry. */
export async function* getAll(params: AllDocsParams = {}): AsyncGenerator<AllDocsRow> {
	const limit = Math.min(params.limit ?? 1000, 10000);
	let inclusive_end = true,
		start_key = params.start_key;

	while (true) {
		const data = await request<AllDocs>('POST', '/_all_docs', { ...params, limit, inclusive_end, start_key });

		if (!data.rows?.length) break;

		yield* data.rows;

		if (data.rows.length < limit) break;

		const lastRow = data.rows[data.rows.length - 1];
		start_key = lastRow.key;
		inclusive_end = false;
	}
}

export const cachePath = join(cacheDir, 'npm_couchdb.json');

export interface CouchDBCache {
	doc_count: number;
	update_seq: number;
	/** Revisions by package ID */
	entries: Record<string, string>;
}

function saveCache(cache: CouchDBCache): void {
	mkdirSync(dirname(cachePath), { recursive: true });
	io.writeJSON(cachePath, cache);
}

/** Returns `undefined` when there is no cache. */
export function readCache(): CouchDBCache | undefined {
	let text: string;
	try {
		text = readFileSync(cachePath, 'utf8');
	} catch (error: any) {
		if (error.code == 'ENOENT') return;
		throw new Error(`Could not read ${cachePath}: ${io.errorText(error)}`);
	}

	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`Could not parse ${cachePath}: ${io.errorText(error)}`);
	}
}

/** Downloads every entry in the registry and saves them as the cache, which takes a while. */
export async function download(): Promise<CouchDBCache> {
	const { doc_count, update_seq } = await getMetadata();

	using _ = io.start('Downloading entries');

	const entries = Object.create(null);

	let rowIndex = 0;
	for await (const row of getAll({ limit: 10000 })) {
		entries[row.id] = row.value.rev;
		rowIndex++;
		if (rowIndex % 1000 === 0) io.progress(rowIndex, doc_count, Math.round((rowIndex / doc_count) * 100) + '%');
	}
	io.progress(rowIndex, doc_count);

	saveCache({ doc_count, update_seq, entries });
	return { doc_count, update_seq, entries };
}

/** Returns whether there was a cache to remove. */
export function removeCache(): boolean {
	if (existsSync(cachePath)) {
		unlinkSync(cachePath);
		return true;
	}
	return false;
}

/** Applies the changes since the cached sequence and resolves to how many were applied. */
export async function update(cache: CouchDBCache): Promise<number> {
	let applied = 0;
	const { update_seq, doc_count } = await getMetadata();

	const expectedChanged = update_seq - cache.update_seq;

	io.start('Downloading and applying changes');

	for await (const change of getChanges({ since: cache.update_seq })) {
		if (change.seq > update_seq) break;

		applied++;
		if (applied % 1000 === 0) io.progress(applied, expectedChanged, Math.round((applied / expectedChanged) * 100) + '%');

		if (change.deleted) {
			delete cache.entries[change.id];
			continue;
		}

		const rev = change.changes?.[0]?.rev as string | undefined;
		if (rev) {
			cache.entries[change.id] = rev;
			continue;
		}

		const doc = await apiRequest<{ _rev?: string }>('GET', `/${change.id}`, { base: 'https://registry.npmjs.org/' }).catch(() => null);

		if (doc?._rev) cache.entries[change.id] = doc._rev;
	}

	io.done();

	cache.doc_count = doc_count;
	cache.update_seq = update_seq;

	saveCache(cache);

	return applied;
}
