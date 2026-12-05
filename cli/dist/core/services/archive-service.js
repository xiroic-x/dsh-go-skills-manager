import path from 'node:path';
import { SkillsManagerError } from '../../shared/errors.js';
import { assertPathInside } from '../../shared/validation.js';
export class ArchiveService {
    fs;
    home;
    registry;
    views;
    constructor(fs, home, registry, views) {
        this.fs = fs;
        this.home = home;
        this.registry = registry;
        this.views = views;
    }
    archiveSkills(skills) {
        const archived = [];
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const archiveRoot = path.join(this.home.root, '.skills', 'archive', timestamp);
        this.fs.makeDirectory(archiveRoot);
        for (const skill of skills) {
            if (!this.registry.skillExists(skill))
                throw new SkillsManagerError('skill_missing', `Skill not found: ${skill}`);
            const source = this.registry.skillDir(skill);
            const destination = path.join(archiveRoot, skill);
            assertPathInside(destination, archiveRoot);
            this.fs.move(source, destination);
            const existing = this.registry.getEntry(skill) || this.registry.defaultEntry(skill);
            this.registry.ensureEntry(skill, { ...existing, archived: true, consumers: [], archived_at: new Date().toISOString(), archive_path: path.relative(this.home.root, destination) });
            archived.push(skill);
        }
        this.views.rebuildCollections();
        return { archived, archiveRoot };
    }
}
//# sourceMappingURL=archive-service.js.map