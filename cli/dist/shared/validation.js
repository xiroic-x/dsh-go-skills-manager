import path from 'node:path';
import YAML from 'yaml';
import { SkillsManagerError } from './errors.js';
import { LEGACY_CONSUMERS } from '../core/model/index.js';
/** Non-throwing twin of assertSafeSkillName — for callers that treat an unsafe
 *  name as an ordinary miss (the reference layer's name resolution). */
export function isSafeSkillName(name) {
    try {
        assertSafeSkillName(name);
        return true;
    }
    catch {
        return false;
    }
}
export function assertSafeSkillName(name) {
    if (!name || name === '.' || name === '..')
        throw new SkillsManagerError('invalid_skill_name', `Invalid skill name: ${name}`);
    if (name.includes('/') || name.includes('\\'))
        throw new SkillsManagerError('invalid_skill_name', `Skill name must not contain path separators: ${name}`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
        throw new SkillsManagerError('invalid_skill_name', `Invalid skill name: ${name}. Use letters, numbers, dot, underscore, or dash, and start with a letter or number.`);
    }
}
/** Preset names compose into commands and category-set records, so they must
 *  stay single-token and path-safe (ADR-0019). Unlike skill names they carry no
 *  charset regex — non-ASCII names are fine; only structure is policed. */
export function assertSafePresetName(name) {
    if (!name || /[\s\u0000-\u001f\u007f/\\]/.test(name)) {
        throw new SkillsManagerError('invalid_preset_name', `Invalid preset name: "${name}". Use a non-empty name without whitespace, control, or path-separator characters.`);
    }
}
export function assertPathInside(child, parent) {
    const resolvedChild = path.resolve(child);
    const resolvedParent = path.resolve(parent);
    if (resolvedChild !== resolvedParent && !resolvedChild.startsWith(resolvedParent + path.sep)) {
        throw new SkillsManagerError('path_escape', `Path escape blocked: ${resolvedChild} is not inside ${resolvedParent}`, { child: resolvedChild, parent: resolvedParent });
    }
}
/** Whether a value is one of the legacy consumer words (agents/claude) — the migration bridge's recognition test. */
export function isLegacyConsumer(value) {
    return LEGACY_CONSUMERS.includes(value);
}
/**
 * Parse desired/default agent tags. Catalog membership is NOT checked here —
 * callers at the catalog boundary (API endpoints) validate ids against the
 * snapshot; legacy words always fail there, with migrate-consumers as the
 * only path for old values.
 */
export function parseAgentTags(values, fallback, options = {}) {
    const raw = values !== undefined ? values : fallback;
    if (!raw || raw.length === 0) {
        if (options.allowEmpty)
            return [];
        throw new SkillsManagerError('missing_agents', 'At least one agent id is required.');
    }
    const invalid = raw.map(String).filter((value) => !/^[a-z0-9][a-z0-9-]*$/.test(value) || isLegacyConsumer(value));
    if (invalid.length > 0) {
        throw new SkillsManagerError('invalid_agent', `Invalid agent id(s): ${invalid.join(', ')}. Agent ids come from the catalog (kebab-case, e.g. claude-code). Legacy values (agents/claude) must go through \`skills-manager migrate-consumers\`.`);
    }
    return [...new Set(raw.map(String))].sort();
}
export function normalizeTags(value) {
    if (!Array.isArray(value))
        return [];
    return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))].sort();
}
export function parseSkillMarkdownMetadata(text) {
    const match = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
    if (!match)
        return {};
    const parsed = YAML.parse(match[1]);
    if (!parsed || typeof parsed !== 'object')
        return {};
    const metadata = {};
    if (typeof parsed.name === 'string') {
        const name = parsed.name.trim();
        assertSafeSkillName(name);
        metadata.name = name;
    }
    if (typeof parsed.title === 'string')
        metadata.title = parsed.title.trim();
    if (typeof parsed.description === 'string')
        metadata.description = parsed.description.trim();
    return metadata;
}
export function validateRegistrySafePatch(patch) {
    const next = {};
    if ('title' in patch && patch.title !== undefined)
        next.title = String(patch.title).trim();
    if ('category' in patch && patch.category !== undefined)
        next.category = String(patch.category).trim() || 'experimental';
    if ('tags' in patch && patch.tags !== undefined)
        next.tags = normalizeTags(patch.tags);
    if ('categories' in patch && patch.categories !== undefined)
        next.categories = normalizeTags(patch.categories);
    if ('consumers' in patch && patch.consumers !== undefined)
        next.consumers = parseAgentTags(patch.consumers, undefined, { allowEmpty: true });
    if ('description' in patch && patch.description !== undefined)
        next.description = String(patch.description).trim();
    if ('source' in patch && patch.source !== undefined) {
        const source = patch.source || {};
        const nextSource = { ...source };
        // Convert only the keys the caller actually provided; untouched keys stay absent
        // so the merge preserves what the entry already records. `type` joined with
        // the frontmatter evidence reader (ADR-0017): its github.com→`github` host
        // mapping is the first evidence path that distinguishes it from `git`.
        for (const key of ['type', 'url', 'subpath', 'ref', 'upstream_commit', 'upstream_tree', 'upstream_digest', 'upstream_content_sha', 'baseline_hash', 'upstream_etag', 'upstream_last_modified']) {
            if (source[key] !== undefined)
                nextSource[key] = source[key] ? String(source[key]) : null;
        }
        next.source = nextSource;
    }
    return next;
}
//# sourceMappingURL=validation.js.map