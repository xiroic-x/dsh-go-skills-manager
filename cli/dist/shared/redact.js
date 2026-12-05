/**
 * Presentation-shaped copies that drop filesystem internals (temp clone paths,
 * absolute machine paths) from values crossing into CLI/dashboard output.
 * Internal callers keep the full objects — these are for the conversation
 * layer only (ticket manager-skill-first/02).
 */
export function redactCheckout(checkout) {
    const { repoDir: _repoDir, treeRest: _treeRest, kind: _kind, ...publicShape } = checkout;
    return publicShape;
}
export function redactDiscovered(skill) {
    const { absoluteDir: _absoluteDir, ...publicShape } = skill;
    return publicShape;
}
//# sourceMappingURL=redact.js.map