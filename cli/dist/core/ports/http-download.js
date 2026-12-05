import { SkillsManagerError } from '../../shared/errors.js';
/** Ruled transport bounds (spec source-formats): 100MB download / 5 redirects
 *  / 10s connect / 30s idle-no-progress, no total cap. */
export const DEFAULT_DOWNLOAD_REQUEST = {
    maxBytes: 100 * 1024 * 1024,
    maxRedirects: 5,
    connectTimeoutMs: 10_000,
    idleTimeoutMs: 30_000,
};
/** Test-injectability channel for the download size limit (PO ruling, same
 *  standing as SKILLS_MANAGER_ARCHIVE_MAX_BYTES): the ruled default above is
 *  the only production behavior — this override exists so tests can exercise
 *  the size branch with small fixtures, and is deliberately not a documented
 *  configuration surface. */
export function downloadRequestFromEnv(env) {
    const raw = env?.SKILLS_MANAGER_DOWNLOAD_MAX_BYTES;
    const maxBytes = typeof raw === 'string' && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : DEFAULT_DOWNLOAD_REQUEST.maxBytes;
    return { ...DEFAULT_DOWNLOAD_REQUEST, maxBytes };
}
/** The transport a SourceService gets when none was injected: url sources are
 *  the only consumers, so an unwired hub fails explicitly the moment it tries
 *  to download, instead of silently skipping. Production wiring (runtime.ts)
 *  always injects the real adapter. */
export function unconfiguredHttpDownload() {
    const missing = () => {
        throw new SkillsManagerError('download_transport_missing', 'No HTTP download transport is configured for this service — a url source needs an HttpDownloadPort injection.');
    };
    return {
        download: missing,
        probe: missing,
    };
}
//# sourceMappingURL=http-download.js.map