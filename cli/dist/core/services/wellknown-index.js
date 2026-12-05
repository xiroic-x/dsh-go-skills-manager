import { createHash } from 'node:crypto';
import { SkillsManagerError } from '../../shared/errors.js';
import { assertSafeSkillName } from '../../shared/validation.js';
/** Resolve an entry's artifact URL against the index URL. The index is a
 *  hostile input, so a malformed reference is an index-invalid error, never a
 *  bare TypeError escaping the checkout. */
export function resolveWellknownArtifactUrl(entry, indexUrl) {
    try {
        return new URL(entry.url, indexUrl).href;
    }
    catch {
        throw invalidIndex(`entry "${entry.name}" has an unresolvable url ${JSON.stringify(entry.url)}`);
    }
}
/** Candidate index URLs for a source URL, in probe order: both candidate
 *  file names (`agent-skills` first — the current convention — then the
 *  legacy `skills` name), site root before the URL's own basePath. */
export function wellknownCandidateUrls(sourceUrl) {
    const url = new URL(sourceUrl);
    const segments = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
    const basePath = segments.slice(0, -1).join('/');
    const roots = basePath ? [url.origin, `${url.origin}/${basePath}`] : [url.origin];
    return roots.flatMap((root) => ['agent-skills', 'skills'].map((name) => `${root}/.well-known/${name}/index.json`));
}
function unsupportedIndex(detail = '') {
    return new SkillsManagerError('wellknown_index_unsupported', `The well-known index at this site uses an unsupported format${detail} — only the V2 agent-skills discovery index ($schema 0.2.0) is supported.`);
}
function invalidIndex(detail) {
    return new SkillsManagerError('wellknown_index_invalid', `The well-known index is invalid: ${detail}`);
}
/** The V2 marker, anchored to its publishing host: an equivalent spelling of
 *  the 0.2.0 identifier (scheme-optional, `/schema.json` suffix optional)
 *  passes; a string that merely *contains* the identifier anywhere (query
 *  strings, other hosts) does not. */
function isV2Schema(schema) {
    if (typeof schema !== 'string')
        return false;
    return /^((https?:\/\/)?schemas\.agentskills\.io)\/discovery\/0\.2\.0(\/|$)/.test(schema);
}
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
/** Validate a parsed index document: the V2 marker decides support, then every
 *  entry must carry the full consumable shape. Names go through the same
 *  untrusted-metadata checks as SKILL.md frontmatter — an index is a hostile
 *  input exactly like any other source (US-31). */
export function parseWellknownIndex(parsed) {
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw unsupportedIndex();
    if (!isV2Schema(parsed.$schema))
        throw unsupportedIndex();
    const skills = parsed.skills;
    if (!Array.isArray(skills))
        throw unsupportedIndex();
    const entries = [];
    const seen = new Set();
    for (const raw of skills) {
        if (typeof raw !== 'object' || raw === null)
            throw invalidIndex('an entry is not an object');
        const entry = raw;
        const name = entry.name;
        if (typeof name !== 'string' || !name.trim())
            throw invalidIndex('an entry has no name');
        assertSafeSkillName(name.trim());
        const trimmed = name.trim();
        if (seen.has(trimmed))
            throw invalidIndex(`duplicate entry name "${trimmed}"`);
        seen.add(trimmed);
        const type = entry.type;
        if (type !== 'skill-md' && type !== 'archive')
            throw invalidIndex(`entry "${trimmed}" has an unsupported type ${JSON.stringify(type ?? null)} (expected skill-md or archive)`);
        if (typeof entry.url !== 'string' || !entry.url.trim())
            throw invalidIndex(`entry "${trimmed}" has no url`);
        if (typeof entry.digest !== 'string' || !DIGEST_PATTERN.test(entry.digest)) {
            throw invalidIndex(`entry "${trimmed}" has no sha256 digest ("sha256:<hex>") — the digest is mandatory, an unverifiable artifact is never installed`);
        }
        entries.push({
            name: trimmed,
            description: typeof entry.description === 'string' ? entry.description : '',
            type,
            url: entry.url.trim(),
            digest: entry.digest,
        });
    }
    return entries;
}
/** The install-time integrity gate (US-22): the artifact bytes must hash to the
 *  digest the index declared, or the mismatch is an error — index and content
 *  disagreeing is exactly what the anchor exists to catch. */
export function assertDigestMatches(bytes, digest, entryName) {
    const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    if (actual !== digest) {
        throw new SkillsManagerError('wellknown_digest_mismatch', `The downloaded artifact for well-known entry "${entryName}" does not match the digest the index declared (${digest}) — the index and its content disagree, refusing to install.`);
    }
}
/** The registry anchor keys on the entry name; a discovered skill's subpath
 *  always sits inside its entry directory (`<entry-name>/…`), so the first
 *  segment is the entry name. */
export function wellknownEntryNameOfSubpath(subpath) {
    return subpath.split('/')[0];
}
//# sourceMappingURL=wellknown-index.js.map