import path from 'node:path';
import { SkillsManagerError } from '../../shared/errors.js';
import { parseSkillMarkdownMetadata } from '../../shared/validation.js';
export const MANAGER_SKILL_NAME = 'skills-manager';
/** Compare date-versioned release tags (`2026.9.9`, `2026.9.9-2`) segment by segment. */
export function compareDateVersions(a, b) {
    const parse = (value) => {
        const [main, suffix = ''] = value.replace(/^v/, '').split('-');
        return { parts: main.split('.').map((n) => Number(n) || 0), suffix: Number(suffix) || 0 };
    };
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < Math.max(left.parts.length, right.parts.length); i += 1) {
        const delta = (left.parts[i] || 0) - (right.parts[i] || 0);
        if (delta !== 0)
            return delta;
    }
    return left.suffix - right.suffix;
}
/**
 * Seed and refresh the hub's manager skill from the copy bundled inside the npm
 * package (ADR-0014). Bootstrap seeds it; every CLI run self-checks it. The
 * entry's `source.baseline_hash` records the exact tree we laid down — the
 * line between "safe to refresh" and "the user owns this copy now".
 */
export class ManagerSkillService {
    fs;
    registry;
    distribute;
    views;
    constructor(fs, registry, distribute, views) {
        this.fs = fs;
        this.registry = registry;
        this.distribute = distribute;
        this.views = views;
    }
    bundledDir(bundle) {
        return path.join(bundle.root, 'skills', MANAGER_SKILL_NAME);
    }
    /**
     * The every-run hook: refresh the hub copy when we still own it; null when
     * the hub holds no manager skill yet (bootstrap seeds it, an ordinary
     * command never writes one into existence — no surprise writes).
     */
    selfCheck(bundle) {
        if (!this.registry.skillExists(MANAGER_SKILL_NAME))
            return null;
        return this.seed(bundle);
    }
    seed(bundle) {
        const bundledDir = this.bundledDir(bundle);
        if (this.fs.kind(path.join(bundledDir, 'SKILL.md')) !== 'file') {
            throw new SkillsManagerError('manager_skill_bundle_missing', `Bundled manager skill not found at ${bundledDir}.`);
        }
        const fingerprint = this.distribute.fingerprintDir(bundledDir);
        if (!this.registry.skillExists(MANAGER_SKILL_NAME))
            return this.layDown(bundle, bundledDir, fingerprint);
        const hubFingerprint = this.distribute.fingerprint(MANAGER_SKILL_NAME);
        if (hubFingerprint === fingerprint)
            return { status: 'up-to-date', fingerprint };
        const entry = this.registry.getEntry(MANAGER_SKILL_NAME);
        if (!this.oursToRefresh(entry, hubFingerprint, bundle.version))
            return { status: 'user-managed', fingerprint: hubFingerprint };
        this.layDown(bundle, bundledDir, fingerprint, entry);
        return { status: 'refreshed', fingerprint };
    }
    /** Refresh only what we seeded and nobody has touched since; never roll back to an older bundle. */
    oursToRefresh(entry, hubFingerprint, bundleVersion) {
        if (!entry?.source?.baseline_hash || entry.source.baseline_hash !== hubFingerprint)
            return false;
        const seededRef = entry.source.ref?.replace(/^v/, '');
        if (seededRef && compareDateVersions(bundleVersion, seededRef) < 0)
            return false;
        return true;
    }
    layDown(bundle, bundledDir, fingerprint, existing) {
        const metadata = parseSkillMarkdownMetadata(this.fs.readText(path.join(bundledDir, 'SKILL.md')));
        const hubDir = this.registry.skillDir(MANAGER_SKILL_NAME);
        if (this.fs.kind(hubDir) !== 'missing')
            this.fs.removeTree(hubDir);
        this.fs.makeDirectory(hubDir);
        this.fs.copyDirectoryContents(bundledDir, hubDir);
        const source = {
            type: 'git',
            url: bundle.repoUrl,
            subpath: `skills/${MANAGER_SKILL_NAME}`,
            ref: `v${bundle.version}`,
            upstream_commit: null,
            upstream_tree: null,
            baseline_hash: fingerprint,
        };
        this.registry.ensureEntry(MANAGER_SKILL_NAME, {
            ...(existing || {}),
            title: String(metadata.title || MANAGER_SKILL_NAME),
            description: String(metadata.description || ''),
            source,
        });
        this.views.rebuildCollections();
        return { status: existing ? 'refreshed' : 'seeded', fingerprint };
    }
}
//# sourceMappingURL=manager-skill-service.js.map