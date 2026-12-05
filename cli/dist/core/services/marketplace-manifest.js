import { SkillsManagerError } from '../../shared/errors.js';
export function parseMarketplacePlugins(manifestJson) {
    let manifest;
    try {
        manifest = JSON.parse(manifestJson);
    }
    catch {
        throw new SkillsManagerError('marketplace_manifest_invalid', 'The marketplace manifest (.claude-plugin/marketplace.json) is not valid JSON.');
    }
    const plugins = manifest?.plugins;
    if (!Array.isArray(plugins)) {
        throw new SkillsManagerError('marketplace_manifest_invalid', 'The marketplace manifest has no plugins[] array — not a Claude Code marketplace manifest.');
    }
    const parsed = [];
    for (const entry of plugins) {
        const plugin = entry;
        if (typeof plugin.name !== 'string' || !plugin.name.trim())
            continue;
        const name = plugin.name.trim();
        const source = plugin.source;
        if (typeof source === 'string') {
            const skillPaths = plugin.skills;
            if (Array.isArray(skillPaths) && skillPaths.length > 0 && skillPaths.every((skillPath) => typeof skillPath === 'string' && skillPath.trim() !== '')) {
                parsed.push({ name, form: 'form1', sourcePath: source, skillPaths });
            }
            continue;
        }
        if (source !== null && typeof source === 'object') {
            const form = source.source;
            if (form === 'git-subdir')
                parsed.push({ name, form: 'unsupported', reason: 'git-subdir' });
            else if (form === 'url')
                parsed.push({ name, form: 'unsupported', reason: 'url' });
            else
                parsed.push({ name, form: 'unsupported', reason: 'external-source' });
        }
    }
    return parsed;
}
//# sourceMappingURL=marketplace-manifest.js.map