import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
export class NodeFileSystem {
    exists(filePath) {
        return existsSync(filePath);
    }
    readText(filePath) {
        return readFileSync(filePath, 'utf8');
    }
    readBytes(filePath) {
        return readFileSync(filePath);
    }
    size(filePath) {
        return statSync(filePath).size;
    }
    writeText(filePath, contents) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, contents);
    }
    writeBytes(filePath, contents) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, contents);
    }
    appendText(filePath, contents) {
        mkdirSync(path.dirname(filePath), { recursive: true });
        appendFileSync(filePath, contents);
    }
    readDirectory(dirPath) {
        return readdirSync(dirPath, { withFileTypes: true }).map((entry) => ({ name: entry.name, kind: this.direntKind(entry) }));
    }
    kind(filePath) {
        try {
            const st = lstatSync(filePath);
            if (st.isSymbolicLink())
                return 'symlink';
            if (st.isDirectory())
                return 'directory';
            if (st.isFile())
                return 'file';
            return 'other';
        }
        catch {
            return 'missing';
        }
    }
    targetKind(filePath) {
        try {
            const st = statSync(filePath);
            if (st.isDirectory())
                return 'directory';
            if (st.isFile())
                return 'file';
            return 'other';
        }
        catch {
            return 'missing';
        }
    }
    makeDirectory(dirPath) {
        mkdirSync(dirPath, { recursive: true });
    }
    removeFileOrSymlink(filePath) {
        rmSync(filePath, { force: true });
    }
    removeTree(filePath) {
        rmSync(filePath, { recursive: true, force: true });
    }
    copyDirectoryContents(sourceDir, destinationDir) {
        mkdirSync(destinationDir, { recursive: true });
        rmSync(destinationDir, { recursive: true, force: true });
        mkdirSync(destinationDir, { recursive: true });
        cpSync(sourceDir, destinationDir, { recursive: true, dereference: false, force: true, verbatimSymlinks: true });
    }
    move(source, destination) {
        mkdirSync(path.dirname(destination), { recursive: true });
        renameSync(source, destination);
    }
    symlink(target, filePath) {
        symlinkSync(target, filePath);
    }
    readlink(filePath) {
        return readlinkSync(filePath);
    }
    modifiedAt(filePath) {
        try {
            return statSync(filePath).mtimeMs;
        }
        catch {
            return 0;
        }
    }
    direntKind(entry) {
        if (entry.isSymbolicLink())
            return 'symlink';
        if (entry.isDirectory())
            return 'directory';
        if (entry.isFile())
            return 'file';
        return 'other';
    }
}
export function createNodeFileSystem() {
    return new NodeFileSystem();
}
//# sourceMappingURL=fs-skill-home.js.map