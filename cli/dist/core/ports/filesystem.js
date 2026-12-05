/** The one broken-symlink predicate, so doctor's broken-links report and the
 *  cost ledger's errors section can never silently diverge (ADR-0018, US26). */
export function isBrokenSymlink(fs, path) {
    return fs.kind(path) === 'symlink' && fs.targetKind(path) === 'missing';
}
//# sourceMappingURL=filesystem.js.map