import path from 'node:path';
/** Hub-side dashboard log (ADR-0013): `<home>/.skills/dashboard.log`, one JSON
 *  line per detection failure. Append-only, low-frequency, never rotated and
 *  never read back — it exists so "the web update never finished" has a trace.
 *  A logging failure must not break /api/state: it lands on stderr instead. */
/** The single place that knows the log's path inside a hub root. */
export function detectionLogPath(homeRoot) {
    return path.join(homeRoot, '.skills', 'dashboard.log');
}
export function appendDetectionFailure(fs, homeRoot, entry) {
    const line = JSON.stringify({
        timestamp: new Date().toISOString(),
        source: entry.source,
        skills: entry.skills,
        error: { kind: entry.kind, message: entry.message },
    });
    try {
        fs.appendText(detectionLogPath(homeRoot), `${line}\n`);
    }
    catch (error) {
        console.error(`[dashboard] failed to append detection log for ${entry.source}: ${error instanceof Error ? error.message : String(error)}`);
    }
}
//# sourceMappingURL=detection-log.js.map