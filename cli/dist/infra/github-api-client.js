import { spawnSync } from 'node:child_process';
import { GitHubApiError } from '../core/ports/github-api.js';
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const API_BASE_URL = 'https://api.github.com';
const ANONYMOUS_HEADERS = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'skills-manager',
};
const spawnGh = (args, options) => {
    const result = spawnSync('gh', args, { timeout: options.timeoutMs, encoding: 'utf8', stdio: 'pipe' });
    const spawnError = result.error;
    const timedOut = spawnError?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM';
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        timedOut,
        spawnFailed: Boolean(result.error) && !timedOut,
    };
};
const fetchHttps = async (url, init) => {
    const response = await fetch(url, { headers: init.headers, signal: AbortSignal.timeout(init.timeoutMs) });
    const headers = {};
    response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
    return { status: response.status, headers, body: await response.text() };
};
function toRepoTree(owner, repo, ref, payloadText) {
    let payload;
    try {
        payload = JSON.parse(payloadText);
    }
    catch (error) {
        throw new GitHubApiError('api', owner, repo, ref, `${owner}/${repo}@${ref}: unparsable GitHub tree response (${errorMessage(error)})`);
    }
    if (typeof payload.sha !== 'string' || !Array.isArray(payload.tree)) {
        throw new GitHubApiError('api', owner, repo, ref, `${owner}/${repo}@${ref}: unexpected GitHub tree response shape`);
    }
    if (payload.truncated === true) {
        throw new GitHubApiError('api', owner, repo, ref, `${owner}/${repo}@${ref}: recursive tree truncated — repository too large for tree-SHA detection`);
    }
    const trees = {};
    for (const entry of payload.tree) {
        if (entry.type === 'tree' && typeof entry.path === 'string' && typeof entry.sha === 'string')
            trees[entry.path] = entry.sha;
    }
    return Object.freeze({ commitSha: payload.sha, trees: Object.freeze(trees) });
}
function excerpt(text, max = 200) {
    const trimmed = text.trim().replace(/\s+/g, ' ');
    return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * GitHubApiPort adapter: gh CLI first (logged-in, 5000 req/h — probed once and
 * pinned), anonymous HTTPS fallback (60 req/h), and a per-`owner/repo@ref`
 * in-memory TTL cache so a hit performs no I/O. Every failure throws
 * GitHubApiError with a distinguishable kind; nothing degrades to null.
 */
export class GitHubApiClient {
    ghExecutor;
    fetcher;
    ttlMs;
    probeTimeoutMs;
    requestTimeoutMs;
    now;
    ghAvailable = null;
    cache = new Map();
    inFlight = new Map();
    constructor(options = {}) {
        this.ghExecutor = options.ghExecutor ?? spawnGh;
        this.fetcher = options.fetcher ?? fetchHttps;
        this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
        this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
        this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        this.now = options.now ?? (() => Date.now());
    }
    async fetchRepoTree(owner, repo, ref = 'HEAD') {
        const normalizedRef = ref || 'HEAD';
        if (!owner || owner.includes('/') || !repo || repo.includes('/')) {
            throw new GitHubApiError('api', owner, repo, normalizedRef, `invalid repository reference: '${owner}/${repo}'`);
        }
        const key = `${owner}/${repo}@${normalizedRef}`;
        const cached = this.cache.get(key);
        if (cached && this.now() - cached.fetchedAt < this.ttlMs)
            return cached.tree;
        const pending = this.inFlight.get(key);
        if (pending)
            return pending;
        const request = this.fetchUncached(owner, repo, normalizedRef).finally(() => this.inFlight.delete(key));
        this.inFlight.set(key, request);
        return request;
    }
    async fetchUncached(owner, repo, ref) {
        const tree = this.isGhAvailable()
            ? await this.fetchViaGh(owner, repo, ref)
            : await this.fetchViaHttps(owner, repo, ref);
        this.cache.set(`${owner}/${repo}@${ref}`, { tree, fetchedAt: this.now() });
        return tree;
    }
    /** Probe verdict is computed once per client and cached; probe failures simply route to HTTPS. */
    isGhAvailable() {
        if (this.ghAvailable === null) {
            const probe = this.ghExecutor(['auth', 'status'], { timeoutMs: this.probeTimeoutMs });
            this.ghAvailable = !probe.timedOut && !probe.spawnFailed && probe.status === 0;
        }
        return this.ghAvailable;
    }
    async fetchViaGh(owner, repo, ref) {
        const apiPath = `repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
        const execution = this.ghExecutor(['api', apiPath], { timeoutMs: this.requestTimeoutMs });
        if (execution.timedOut) {
            throw new GitHubApiError('timeout', owner, repo, ref, `${owner}/${repo}@${ref}: gh api timed out after ${this.requestTimeoutMs}ms`);
        }
        if (execution.spawnFailed) {
            throw new GitHubApiError('network', owner, repo, ref, `${owner}/${repo}@${ref}: gh CLI became unavailable mid-run`);
        }
        if (execution.status !== 0) {
            throw this.ghFailure(owner, repo, ref, execution);
        }
        return toRepoTree(owner, repo, ref, execution.stdout);
    }
    ghFailure(owner, repo, ref, execution) {
        const detail = excerpt(execution.stderr || execution.stdout);
        const kind = /http 404|not found/i.test(detail)
            ? 'not_found'
            : /rate limit|http 429/i.test(detail)
                ? 'rate_limited'
                : /connect|resolve|connection|network|timed out/i.test(detail)
                    ? 'network'
                    : 'api';
        return new GitHubApiError(kind, owner, repo, ref, `${owner}/${repo}@${ref}: gh api failed (exit ${execution.status}): ${detail}`);
    }
    async fetchViaHttps(owner, repo, ref) {
        const url = `${API_BASE_URL}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
        let result;
        try {
            result = await this.fetcher(url, { headers: { ...ANONYMOUS_HEADERS }, timeoutMs: this.requestTimeoutMs });
        }
        catch (error) {
            const name = error instanceof Error ? error.name : '';
            if (name === 'TimeoutError' || name === 'AbortError') {
                throw new GitHubApiError('timeout', owner, repo, ref, `${owner}/${repo}@${ref}: GitHub API request timed out after ${this.requestTimeoutMs}ms`);
            }
            throw new GitHubApiError('network', owner, repo, ref, `${owner}/${repo}@${ref}: GitHub API request failed (${errorMessage(error)})`);
        }
        if (result.status === 404) {
            throw new GitHubApiError('not_found', owner, repo, ref, `${owner}/${repo}@${ref}: repository or ref not found`);
        }
        if ((result.status === 403 || result.status === 429) && result.headers['x-ratelimit-remaining'] === '0') {
            throw new GitHubApiError('rate_limited', owner, repo, ref, `${owner}/${repo}@${ref}: GitHub API rate limit exhausted (60 req/h anonymous)`);
        }
        if (result.status !== 200) {
            throw new GitHubApiError('api', owner, repo, ref, `${owner}/${repo}@${ref}: GitHub API responded ${result.status}: ${excerpt(result.body)}`);
        }
        return toRepoTree(owner, repo, ref, result.body);
    }
}
//# sourceMappingURL=github-api-client.js.map