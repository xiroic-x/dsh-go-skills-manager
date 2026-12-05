import { randomUUID } from 'node:crypto';
import path from 'node:path';
export class ActivityService {
    fs;
    git;
    home;
    constructor(fs, git, home) {
        this.fs = fs;
        this.git = git;
        this.home = home;
    }
    record(input) {
        const record = {
            id: input.id || randomUUID(),
            timestamp: input.timestamp || new Date().toISOString(),
            action: input.action,
            summary: input.summary,
            actor: input.actor,
            details: input.details,
        };
        this.fs.makeDirectory(path.dirname(this.home.activityFile));
        this.fs.appendText(this.home.activityFile, `${JSON.stringify(record)}\n`);
        return record;
    }
    list(options = {}) {
        if (!this.fs.exists(this.home.activityFile))
            return [];
        const lines = this.fs.readText(this.home.activityFile).split('\n').filter(Boolean);
        const records = lines.map((line) => JSON.parse(line)).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        return typeof options.limit === 'number' ? records.slice(0, options.limit) : records;
    }
    gitHistory(options = {}) {
        return this.git.log(this.home.root, options.limit || 20);
    }
}
//# sourceMappingURL=activity-service.js.map