import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { Credential, RemoteCallbacks, Repository, TransferProgress } from 'libgit2.node';
import { format } from 'utilium';

type HelperFields = Record<string, string>;

/** Credentials from helpers, shared by every repository for the life of the process. */
const helperCache = new Map<string, HelperFields | null>();

function helperCommand(helper: string): string {
	if (helper.startsWith('!')) return helper.slice(1);
	if (isAbsolute(helper)) return helper;
	return 'git credential-' + helper;
}

function parseFields(text: string): HelperFields {
	const fields: HelperFields = {};
	for (const line of text.split('\n')) {
		const separator = line.indexOf('=');
		if (separator > 0) fields[line.slice(0, separator)] = line.slice(separator + 1);
	}
	return fields;
}

/**
 * Asks a git credential helper for credentials, using the protocol from gitcredentials(7).
 */
function runHelper(helper: string, request: HelperFields): HelperFields {
	const input =
		Object.entries(request)
			.map(([key, value]) => `${key}=${value}\n`)
			.join('') + '\n';
	const output = execFileSync('/bin/sh', ['-c', helperCommand(helper) + ' get'], {
		input,
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'inherit'],
	});
	return parseFields(output);
}

/**
 * Finds the helper for a URL, preferring `credential.<origin>.helper` over `credential.helper`.
 * An empty value disables helpers.
 */
function findHelper(repository: Repository, origin: string): string | null {
	return repository.getConfig(`credential.${origin}.helper`) ?? repository.getConfig('credential.helper') ?? null;
}

function getHelperCredential(repository: Repository, url: URL, username: string | null): HelperFields | null {
	const protocol = url.protocol.slice(0, -1);
	const key = `${protocol}://${username ?? ''}@${url.host}`;
	if (helperCache.has(key)) return helperCache.get(key)!;

	const helper = findHelper(repository, url.origin);
	const request: HelperFields = { protocol, host: url.host };
	if (username) request.username = username;

	const fields = helper ? runHelper(helper, request) : null;
	const result = fields?.username && fields.password ? fields : null;
	helperCache.set(key, result);
	return result;
}

/**
 * Creates a credentials callback that uses the SSH agent and the configured git credential helpers.
 * Each URL is only tried once.
 */
export function credentialCallback(repository: Repository): NonNullable<RemoteCallbacks['onCredentials']> {
	const attempted = new Set<string>();

	return (url, username, allowed): Credential | null => {
		if (attempted.has(url)) return null;
		attempted.add(url);

		if (allowed.includes('ssh-key')) return { type: 'ssh-agent', username: username ?? 'git' };
		if (!allowed.includes('userpass') || !URL.canParse(url)) return null;

		const parsed = new URL(url);
		const fields = getHelperCredential(repository, parsed, username ?? (decodeURIComponent(parsed.username) || null));
		if (!fields) return null;
		return { type: 'userpass', username: fields.username, password: fields.password };
	};
}

export function formatTransfer(transfer: TransferProgress): string {
	const { receivedObjects, totalObjects, indexedDeltas, totalDeltas, receivedBytes } = transfer;
	if (!totalObjects) return '';
	if (receivedObjects < totalObjects) return `${format.bytes(receivedBytes)} (${receivedObjects}/${totalObjects} objects)`;
	return `${format.bytes(receivedBytes)} (${indexedDeltas}/${totalDeltas} deltas)`;
}

/**
 * Callbacks for network operations, reporting transfer progress as text through `progress`.
 */
export function remoteCallbacks(repository: Repository, progress?: (text: string) => void): RemoteCallbacks {
	return {
		onCredentials: credentialCallback(repository),
		onProgress: progress && (transfer => progress(formatTransfer(transfer))),
	};
}
