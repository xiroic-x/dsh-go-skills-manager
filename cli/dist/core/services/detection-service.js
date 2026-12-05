import { execFile as execFileCb } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { GitHubApiError } from '../ports/github-api.js';
import { DEFAULT_DOWNLOAD_REQUEST, unconfiguredHttpDownload } from '../ports/http-download.js';
import { REGISTERED_SOURCE_RECHECK, parseGitHubRepoRef } from './source-service.js';
import { treeContentSha } from './tree-content-hash.js';
import { wellknownEntryNameOfSubpath } from './wellknown-index.js';
import { appendDetectionFailure } from './detection-log.js';
export { detectionLogPath } from './detection-log.js';
const execFileAsync = promisify(execFileCb);
export async function gitLsRemoteHead(url, ref) {
    const args = ref ? ['ls-remote', url, ref] : ['ls-remote', url, 'HEAD'];
    const { stdout } = await execFileAsync('git', args, { timeout: 15000 });
    return stdout.trim().split('\t')[0] || null;
}
/** The US-24 pre-check verdict: an ETag present on both sides compares —
 *  equal means skip, anything else cannot skip (the ETag is the strong
 *  validator, so a Last-Modified never overrides it). Only when neither side
 *  carries an ETag does Last-Modified speak. No validators at all means the
 *  content hash must decide, i.e. re-download. */
export function urlValidatorsUnchanged(stored, current) {
    if (stored.upstream_etag && current.etag)
        return stored.upstream_etag === current.etag;
    if (stored.upstream_etag || current.etag)
        return false;
    return Boolean(stored.upstream_last_modified && current.lastModified && stored.upstream_last_modified === current.lastModified);
}
const REMOTE_HEAD_TTL_MS = 5 * 60 * 1000;
/**
 * Upstream-freshness detection (ADR-0013), shared by the dashboard's live
 * state and the CLI's `update --check`: hasUpdate is a real content diff, not
 * plan membership. Extracted from the dashboard server so the conversation
 * layer can answer "is anything actually new" without the web (ticket
 * manager-skill-first/03). One instance owns the remote-head TTL cache —
 * keep it long-lived per app/process, not per request.
 */
export class DetectionService {
    deps;
    remoteHeads = new Map();
    remoteHeadsInFlight = new Map();
    http;
    constructor(deps) {
        this.deps = deps;
        this.http = deps.http ?? unconfiguredHttpDownload();
    }
    async detect(services, skills) {
        const fs = this.deps.fs;
        const candidates = new Set(services.update.plan().groups.flatMap((group) => group.skills.map((skill) => skill.skill)));
        const outcomes = new Map();
        const homeRoot = services.resolution.root;
        const githubGroups = new Map();
        const remoteHeadChecks = [];
        for (const skill of skills) {
            const source = skill.source;
            if (!candidates.has(skill.name) || !source.url || !source.subpath)
                continue;
            if (source.type === 'local') {
                try {
                    const sourceDir = path.resolve(source.url, source.subpath);
                    const sourceHash = treeContentSha(fs, sourceDir);
                    if (sourceHash === null)
                        throw new Error(`local source directory is missing: ${sourceDir}`);
                    outcomes.set(skill.name, { detection: 'ok', hasUpdate: sourceHash !== services.distribute.fingerprint(skill.name) });
                }
                catch (error) {
                    outcomes.set(skill.name, { detection: 'failed', hasUpdate: false });
                    this.recordDetectionFailure(fs, homeRoot, [skill.name], source.url, error, 'local');
                }
                continue;
            }
            if (source.type === 'url') {
                this.detectUrlSource(services, skill.name, source, homeRoot, outcomes);
                continue;
            }
            if (source.type === 'wellknown') {
                this.detectWellknownSource(services, skill.name, source, homeRoot, outcomes);
                continue;
            }
            const github = parseGitHubRepoRef(source.url);
            if (github) {
                // Per-source fan-in (ADR-0013): one fetchRepoTree per owner/repo@ref,
                // shared by every skill of that source — 60 skills / 23 repos stay
                // within rate limits even on the anonymous tier.
                const ref = source.ref || 'HEAD';
                const key = `${github.owner}/${github.repo}@${ref}`;
                const group = githubGroups.get(key) ?? { ...github, ref, skills: [] };
                group.skills.push({ name: skill.name, subpath: source.subpath, anchoredTree: source.upstream_tree ?? null });
                githubGroups.set(key, group);
                continue;
            }
            const url = source.url;
            const ref = source.ref;
            remoteHeadChecks.push((async () => {
                try {
                    const remote = await this.remoteHeadSha(url, ref);
                    if (remote === null)
                        throw new Error(`ls-remote resolved no head for ${ref || 'HEAD'}`);
                    if (!source.upstream_commit) {
                        outcomes.set(skill.name, { detection: 'skipped', hasUpdate: false });
                        return;
                    }
                    outcomes.set(skill.name, { detection: 'ok', hasUpdate: remote !== source.upstream_commit });
                }
                catch (error) {
                    outcomes.set(skill.name, { detection: 'failed', hasUpdate: false });
                    this.recordDetectionFailure(fs, homeRoot, [skill.name], ref ? `${url}@${ref}` : url, error, 'ls_remote');
                }
            })());
        }
        await Promise.all([
            ...remoteHeadChecks,
            ...[...githubGroups.values()].map(async (group) => {
                try {
                    const tree = await this.deps.githubApi.fetchRepoTree(group.owner, group.repo, group.ref);
                    this.applyRepoTree(services, group, tree, outcomes);
                }
                catch (error) {
                    // Group-level isolation: the failure marks exactly this source's rows
                    // and every other row / field of the payload stays intact.
                    for (const member of group.skills)
                        outcomes.set(member.name, { detection: 'failed', hasUpdate: false });
                    this.recordDetectionFailure(fs, homeRoot, group.skills.map((member) => member.name), `${group.owner}/${group.repo}@${group.ref}`, error, 'github_api');
                }
            }),
        ]);
        return outcomes;
    }
    /** Resolved heads are cached per url@ref for the TTL; misses (ls-remote
     *  resolves no head — a just-pushed ref) and failures are not, so they are
     *  visible on the next request instead of failing out the whole TTL window
     *  (adversary L8). Concurrent detections of the same url@ref share one
     *  in-flight request, mirroring GitHubApiClient (L9). */
    async remoteHeadSha(url, ref) {
        const key = `${url}|${ref || ''}`;
        const now = this.deps.now ?? Date.now;
        const cached = this.remoteHeads.get(key);
        if (cached && now() - cached.fetchedAt < REMOTE_HEAD_TTL_MS)
            return cached.sha;
        const pending = this.remoteHeadsInFlight.get(key);
        if (pending)
            return pending;
        const request = (this.deps.remoteHead ?? gitLsRemoteHead)(url, ref ?? null)
            .then((sha) => {
            if (sha !== null)
                this.remoteHeads.set(key, { sha, fetchedAt: now() });
            return sha;
        })
            .finally(() => this.remoteHeadsInFlight.delete(key));
        this.remoteHeadsInFlight.set(key, request);
        return request;
    }
    /** url-source freshness (US-23/24, ADR-0016): a headers-only probe compares
     *  ETag / Last-Modified against the validators the last confirmed sync
     *  recorded — unchanged headers skip the payload download and judge "no
     *  update"; changed or absent headers force a re-download through the very
     *  same source dispatch install uses, where the extracted content hash is
     *  the only verdict that matters (the ETag is a bandwidth economy, never an
     *  anchor). The comparison side is the persisted `upstream_content_sha`
     *  anchor — the hub tree legitimately differs from upstream by the
     *  frontmatter mirror bytes (ADR-0017), so the hub fingerprint no longer
     *  compares; rows predating the anchor (no mirror ever written) keep the
     *  fingerprint verdict. A probe failure is not a verdict: it falls through
     *  to the re-download (some servers refuse HEAD), whose own failure keeps
     *  the failed visibility. Validators — and a missing anchor — recalibrate
     *  only when the content hash confirms "no update": a detected update must
     *  stay detected on every later probe until an install actually moves the
     *  content. */
    detectUrlSource(services, name, source, homeRoot, outcomes) {
        const fs = this.deps.fs;
        try {
            let probe = null;
            try {
                probe = this.http.probe(source.url, DEFAULT_DOWNLOAD_REQUEST);
            }
            catch {
                // Not a verdict: some servers refuse HEAD. Fall through to the full
                // download, whose own failure keeps the failed visibility.
            }
            if (probe && urlValidatorsUnchanged(source, probe.headers)) {
                outcomes.set(name, { detection: 'ok', hasUpdate: false });
                return;
            }
            services.source.withCheckout(source.url, undefined, (checkout) => {
                const upstreamHash = treeContentSha(fs, path.join(checkout.repoDir, source.subpath));
                if (upstreamHash === null)
                    throw new Error(`url source no longer materializes ${source.subpath}`);
                const hasUpdate = source.upstream_content_sha
                    ? upstreamHash !== source.upstream_content_sha
                    : upstreamHash !== services.distribute.fingerprint(name);
                if (!hasUpdate) {
                    this.calibrateHttpValidators(services, name, checkout.httpHeaders);
                    // Evidence-is-calibration (ADR-0013 posture): a legacy row that just
                    //  proved "no update" adopts the observed hash as its anchor — and
                    //  the registry write lands the mirror with it. No migration command.
                    if (!source.upstream_content_sha)
                        services.registry.editSafeFields(name, { source: { upstream_content_sha: upstreamHash } });
                }
                outcomes.set(name, { detection: 'ok', hasUpdate });
            }, REGISTERED_SOURCE_RECHECK);
        }
        catch (error) {
            outcomes.set(name, { detection: 'failed', hasUpdate: false });
            this.recordDetectionFailure(fs, homeRoot, [name], source.url, error, 'url');
        }
    }
    /** wellknown-source freshness (US-25, ADR-0016): the index itself is the
     *  anchor's comparison side — re-pull it, find the skill's entry, compare
     *  digests. The artifact is downloaded only by the actual update reinstall,
     *  never by detection. A vanished entry is 'skipped' (the upstream no longer
     *  offers it — the row cannot be judged, exactly like a git subdirectory the
     *  tree listing lost); an unreachable index is a failed row with a
     *  detection-log line. An entry missing its anchor (legacy data) adopts the
     *  digest this pull observed — detection-as-calibration, no update flagged. */
    detectWellknownSource(services, name, source, homeRoot, outcomes) {
        const fs = this.deps.fs;
        try {
            const pulled = services.source.fetchWellknownIndex(source.url, REGISTERED_SOURCE_RECHECK);
            if (!pulled)
                throw new Error(`well-known index is no longer reachable for ${source.url}`);
            const entryName = wellknownEntryNameOfSubpath(source.subpath);
            const entry = pulled.entries.find((candidate) => candidate.name === entryName);
            if (!entry) {
                outcomes.set(name, { detection: 'skipped', hasUpdate: false });
                return;
            }
            if (!source.upstream_digest) {
                services.registry.editSafeFields(name, { source: { upstream_digest: entry.digest } });
                outcomes.set(name, { detection: 'ok', hasUpdate: false });
                return;
            }
            outcomes.set(name, { detection: 'ok', hasUpdate: entry.digest !== source.upstream_digest });
        }
        catch (error) {
            outcomes.set(name, { detection: 'failed', hasUpdate: false });
            this.recordDetectionFailure(fs, homeRoot, [name], source.url, error, 'wellknown');
        }
    }
    /** Detection-as-calibration, url flavor: the re-download's validators become
     *  the next probe's comparison side — but only once the content hash agreed
     *  (see detectUrlSource); installs recalibrate their own headers. Idempotent,
     *  and only the skill's own row is touched. */
    calibrateHttpValidators(services, skill, headers) {
        services.registry.editSafeFields(skill, { source: { upstream_etag: headers?.etag ?? null, upstream_last_modified: headers?.lastModified ?? null } });
    }
    /** Detection-as-calibration (ADR-0013): an uncalibrated entry (`upstream_tree`
     *  null) adopts the tree SHA this detection just observed. Idempotent and
     *  low-write by construction — calibrated entries never re-enter this path,
     *  so repeated refreshes only read. */
    calibrateUpstreamTree(services, skill, treeSha) {
        services.registry.editSafeFields(skill, { source: { upstream_tree: treeSha } });
    }
    /** Failure visibility: every detection failure marks its rows 'failed'
     *  (hasUpdate meaningless) and appends one JSON line to the hub's detection
     *  log. Never throws — a logging problem must not break detection. */
    recordDetectionFailure(fs, homeRoot, names, source, error, fallbackKind) {
        const detail = error instanceof GitHubApiError
            ? { kind: error.kind, message: error.message }
            : { kind: fallbackKind, message: error instanceof Error ? error.message : String(error) };
        appendDetectionFailure(fs, homeRoot, { source, skills: names, kind: detail.kind, message: detail.message });
    }
    /** Applies one fetched repo tree to the group's skills: uncalibrated entries
     *  adopt the observed SHA (no update flagged on first calibration), anchored
     *  entries compare — only a real content change lights hasUpdate. */
    applyRepoTree(services, group, tree, outcomes) {
        for (const member of group.skills) {
            // Root-anchored skills compare the commit SHA (GitHub's recursive tree
            // has no root entry); sub-directory skills look up their own tree SHA.
            // A sub-directory the upstream no longer has cannot be judged — the row
            // reports 'skipped' rather than guessing.
            const upstreamTree = member.subpath ? tree.trees[member.subpath] : tree.commitSha;
            if (upstreamTree === undefined) {
                outcomes.set(member.name, { detection: 'skipped', hasUpdate: false });
                continue;
            }
            if (member.anchoredTree === null) {
                this.calibrateUpstreamTree(services, member.name, upstreamTree);
                outcomes.set(member.name, { detection: 'ok', hasUpdate: false });
                continue;
            }
            outcomes.set(member.name, { detection: 'ok', hasUpdate: upstreamTree !== member.anchoredTree });
        }
    }
}
//# sourceMappingURL=detection-service.js.map