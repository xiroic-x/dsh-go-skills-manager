import path from 'node:path';
export class PackageService {
    fs;
    runner;
    projectRoot;
    constructor(fs, runner, projectRoot) {
        this.fs = fs;
        this.runner = runner;
        this.projectRoot = projectRoot;
    }
    readPackageInfo(packageJsonPath = path.join(this.projectRoot, 'package.json')) {
        return JSON.parse(this.fs.readText(packageJsonPath));
    }
    check(packageJsonPath = path.join(this.projectRoot, 'package.json')) {
        const info = this.readPackageInfo(packageJsonPath);
        const warnings = [];
        if (info.name !== 'skills-manager-cli')
            warnings.push(`Package name is ${info.name || '<missing>'}, expected skills-manager-cli`);
        const bin = typeof info.bin === 'string' ? { [info.name || '']: info.bin } : (info.bin || {});
        if (!('skills-manager' in bin))
            warnings.push('Missing skills-manager binary in package.json bin');
        if (info.private)
            warnings.push('Package is marked private');
        if (!info.files?.includes('dist'))
            warnings.push('Package files should include dist');
        return { ok: warnings.length === 0, packageJsonPath, info, warnings };
    }
    packDryRun() {
        const result = this.runner.run('pnpm', ['pack', '--dry-run', '--json'], { cwd: this.projectRoot });
        return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
    }
}
//# sourceMappingURL=package-service.js.map