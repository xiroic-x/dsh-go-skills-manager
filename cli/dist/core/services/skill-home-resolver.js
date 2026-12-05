import os from 'node:os';
import path from 'node:path';
import { createSkillHome, SkillHomeService } from './skill-home-service.js';
export class SkillHomeResolver {
    fs;
    constructor(fs) {
        this.fs = fs;
    }
    resolve(input = {}) {
        const env = input.env || process.env;
        const cwd = path.resolve(input.cwd || process.cwd());
        const defaultHome = path.resolve(input.defaultHome || path.join(os.homedir(), '.skills-manager'));
        // An explicit home (flag or env) is operator intent: it is ensured, as before.
        if (input.explicitHome)
            return this.ensure(path.resolve(input.explicitHome), 'explicit');
        if (env.SKILL_HOME)
            return this.ensure(path.resolve(env.SKILL_HOME), 'env');
        if (this.isSkillHome(cwd))
            return { root: cwd, reason: 'cwd', created: false, exists: true };
        if (!input.createDefault)
            return { root: defaultHome, reason: 'default', created: false, exists: this.isSkillHome(defaultHome) };
        return this.ensure(defaultHome, 'default');
    }
    isSkillHome(root) {
        return this.fs.kind(path.join(root, 'skills')) === 'directory'
            && this.fs.kind(path.join(root, 'registry.yaml')) === 'file';
    }
    ensure(root, reason) {
        const existed = this.isSkillHome(root);
        const service = new SkillHomeService(this.fs, createSkillHome(root));
        service.ensure();
        this.fs.makeDirectory(path.dirname(service.home.activityFile));
        return { root, reason, created: !existed, exists: true };
    }
}
//# sourceMappingURL=skill-home-resolver.js.map