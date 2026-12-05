#!/usr/bin/env node
import { createRequire } from 'node:module';
import { Command } from 'commander';
import { createRuntimeServices, projectRootFromImportMeta } from '../infra/runtime.js';
import { isInsecureHttpSource, normalizeGitSourceUrl } from '../core/services/source-service.js';
import { isUpdatableSourceType } from '../core/services/update-service.js';
import { parseFormatFlag } from '../core/services/url-payload.js';
import { findDescriptionOverlaps } from '../core/services/description-overlap.js';
import { lintDescriptions } from '../core/services/description-lint.js';
import { confirmInsecureHttp } from './insecure-http-confirm.js';
import { SkillsManagerError } from '../shared/errors.js';
import { redactCheckout, redactDiscovered } from '../shared/redact.js';
import { NodeFileSystem } from '../infra/fs-skill-home.js';
import { GitHubApiClient } from '../infra/github-api-client.js';
import { HttpDownloadClient } from '../infra/http-download-client.js';
import { DetectionService, detectionLogPath } from '../core/services/detection-service.js';
import { runBootstrap, managerSkillBundle } from './bootstrap.js';
import { renderCostLedger, renderCostShare } from './cost-output.js';
import { renderDoctorShare } from './doctor-output.js';
const pkg = createRequire(import.meta.url)('../../package.json');
const projectRoot = projectRootFromImportMeta(import.meta.url);
function services(cmd, options = {}) {
    const opts = cmd.optsWithGlobals();
    const runtime = createRuntimeServices({ home: opts.home, ensureDefaultHub: Boolean(options.bootstrap) }, projectRoot);
    if (!options.bootstrap && !runtime.resolution.exists) {
        throw new SkillsManagerError('no_skill_home', `No skill home at ${runtime.resolution.root} yet. Run \`npx skills-manager-cli\` first — it creates the hub and installs the manager skill. (Or point --home at an existing hub.)`);
    }
    selfCheckManagerSkill(runtime);
    return runtime;
}
/**
 * Every CLI run keeps the hub's manager skill in step with the bundled copy
 * (ADR-0014) — refresh silently when we still own it, never touch a
 * user-modified copy, and never let this break the actual command. Notices go
 * to stderr so stdout stays parseable JSON.
 */
function selfCheckManagerSkill(s) {
    try {
        const result = s.managerSkill.selfCheck(managerSkillBundle());
        if (result?.status === 'refreshed')
            console.error(`Refreshed the manager skill to v${pkg.version} to match this CLI version.`);
    }
    catch {
        /* the manager skill must never break an unrelated command */
    }
}
function print(value) {
    if (typeof value === 'string')
        console.log(value);
    else
        console.log(JSON.stringify(value, null, 2));
}
const program = new Command();
program
    .name('skills-manager')
    .description('Local-first CLI and dashboard for managing agent skills')
    .version(pkg.version)
    .option('--home <path>', 'skill home path; overrides SKILL_HOME and cwd detection')
    .showHelpAfterError();
// Bootstrap is the product's front door (ADR-0014): the no-arg run and the
// named command share one handler. `--agent`/`--force` live on the named
// command only — the no-arg path is the interactive/default experience.
program.command('bootstrap')
    .description('One-time setup: create the hub, install the manager skill, mount it to your agents (the default when no subcommand is given)')
    .option('-a, --agent <id...>', 'catalog agent ids to mount to; skips the interactive picker')
    .option('--force', 'replace an unmanaged skills-manager directory at a runtime path')
    .action(runBootstrap);
program.argument('[stray...]');
program.action((stray, opts, cmd) => {
    // A typo'd subcommand must not silently run bootstrap: with a program-level
    // action, commander hands it over as an operand instead of erroring.
    if (stray && stray.length > 0)
        throw new Error(`unknown command '${stray[0]}'. Run 'skills-manager --help' for the command list.`);
    return runBootstrap(opts, cmd);
});
// Pure output with /bin/echo semantics — an install sanity check. Touches no
// hub state, so it deliberately skips services() (and the hub check therein).
program.command('echo')
    .description('Print the given text to stdout and exit 0 (install sanity check)')
    .argument('[text...]')
    .action((text) => print(text.join(' ')));
program.command('doctor')
    .description('Run health checks')
    .option('--share', 'privacy-safe paste card (counts only — no paths / skill names) for X / HN / chat')
    .option('--migrate-views', 'distribute leftover hub views to user runtimes')
    .option('--delete-views', 'with --migrate-views, remove generated view symlinks')
    .option('--force', 'with --migrate-views, overwrite unmanaged runtime paths')
    .action((opts, cmd) => {
    const s = services(cmd);
    if (opts.share && opts.migrateViews)
        throw new Error('use either --share or --migrate-views, not both');
    if (opts.migrateViews) {
        const migrated = s.distribute.migrateViews({ deleteViews: Boolean(opts.deleteViews), force: Boolean(opts.force) });
        s.activity.record({ action: 'cli-migrate-views', summary: 'Migrated leftover hub views', details: migrated });
        return print({ migrated, doctor: s.doctor.check() });
    }
    const report = s.doctor.check();
    if (opts.share) {
        process.stdout.write(renderDoctorShare(report));
        return;
    }
    print(report);
});
program.command('status')
    .description('Summarize managed distribution health (managed/foreign/outdated/stale)')
    .action((_opts, cmd) => {
    const s = services(cmd);
    const health = s.distribute.status();
    console.log(`managed: ${health.managedEntries}, agents: ${health.agentCoverage}, foreign: ${health.foreign}`);
    console.log(`outdated: ${health.outdated}, errored: ${countErrored(s)}`);
    if (health.outdated > 0) {
        console.log(`Stale copy targets: ${health.outdated}. Run \`skills redistribute --refresh\` to sync.`);
    }
    const records = s.distribute.listIndex();
    const errored = records.flatMap((r) => r.entries.filter((e) => e.error));
    if (errored.length > 0) {
        console.log(`Refresh errors:`);
        for (const entry of errored) {
            console.log(`  ${entry.runtimePath}: ${entry.error?.message}`);
        }
    }
});
function countErrored(s) {
    let count = 0;
    for (const record of s.distribute.listIndex()) {
        for (const entry of record.entries)
            if (entry.error)
                count += 1;
    }
    return count;
}
/** Stale-or-errored target count, same predicate as the dashboard stale badge (`entry.error || entryOutdated`), so the two never disagree. */
function staleOrErroredCount(s) {
    return Object.values(s.distribute.staleSummary()).reduce((total, count) => total + count, 0);
}
/** Report-only security scan after install/update: one stderr line per skill so stdout JSON stays parseable. */
function remindSecurityScan(s, skills) {
    if (skills.length === 0)
        return;
    for (const skill of skills) {
        try {
            console.error(s.security.formatSummaryLine(s.security.scanSkill(skill)));
        }
        catch {
            /* scan must never break the install/update that already succeeded */
        }
    }
}
function remindStaleTargets(s) {
    const stale = staleOrErroredCount(s);
    if (stale > 0) {
        console.log(`Stale or errored copy targets: ${stale}. Run \`skills-manager redistribute --refresh\` to sync.`);
    }
}
program.command('init')
    .description('Import skills already living in agent runtime dirs into the hub (reverse of distribute); origins become managed symlinks')
    .option('-a, --agent <id...>', 'catalog agent ids to scan; defaults to the detected set')
    .option('-r, --resolve <skill=choice...>', 'conflict decisions: <skill>=<runtime-dir|agent-id|hub>')
    .option('--prefer <item...>', 'conflict priority this run: ordered runtime-dir, agent-id, or hub')
    .option('--dry-run', 'print the full plan without touching disk')
    .action((opts, cmd) => {
    const s = services(cmd);
    const result = s.init.run({ agents: opts.agent, resolve: parseResolve(opts.resolve), prefer: opts.prefer, dryRun: Boolean(opts.dryRun) });
    if (!opts.dryRun)
        s.activity.record({ action: 'cli-init', summary: `Imported ${result.imported.join(', ') || 'nothing'} from runtime dirs`, details: { imported: result.imported, conflicts: result.conflicts, failed: result.failed } });
    print(result);
});
function parseResolve(values = []) {
    const resolve = {};
    for (const value of values) {
        const eq = value.indexOf('=');
        if (eq <= 0)
            throw new Error(`--resolve expects <skill>=<runtime-dir|agent-id|hub>, got "${value}"`);
        resolve[value.slice(0, eq)] = value.slice(eq + 1);
    }
    return resolve;
}
program.command('edit')
    .description('Edit safe registry fields for a skill (e.g. supply the upstream source of an imported skill)')
    .argument('<skill>')
    .option('--source-git <owner/repo|url>', 'upstream git source (owner/repo or repo URL); normalized to the canonical repo URL')
    .option('--source-url <url>', 'upstream repository URL; enables update management for imported skills')
    .option('--source-ref <ref>', 'branch or tag to track')
    .option('--subpath <path>', 'skill path inside the source repository (requires --source-git or --source-url); enables updates')
    .option('--title <title>', 'display title')
    .option('--description <description>', 'short description')
    .option('--category <category>', 'category')
    .option('--categories <categories...>', 'domain categories (replace semantics; same as `categories set`)')
    .option('--tags <tags...>', 'tags')
    .action((skill, opts, cmd) => {
    const s = services(cmd);
    if (opts.sourceGit !== undefined && opts.sourceUrl !== undefined)
        throw new Error('Pass either --source-git or --source-url, not both.');
    if (opts.subpath !== undefined && opts.sourceGit === undefined && opts.sourceUrl === undefined)
        throw new Error('--subpath requires --source-git or --source-url (a source to attach the path to).');
    const patch = {};
    if (opts.title !== undefined)
        patch.title = opts.title;
    if (opts.description !== undefined)
        patch.description = opts.description;
    if (opts.category !== undefined)
        patch.category = opts.category;
    if (opts.categories !== undefined)
        patch.categories = opts.categories;
    if (opts.tags !== undefined)
        patch.tags = opts.tags;
    if (opts.sourceGit !== undefined) {
        patch.source = { type: 'git', url: normalizeGitSourceUrl(opts.sourceGit), ...(opts.subpath !== undefined ? { subpath: opts.subpath } : {}), ...(opts.sourceRef !== undefined ? { ref: opts.sourceRef } : {}) };
    }
    else if (opts.sourceUrl !== undefined || opts.sourceRef !== undefined || opts.subpath !== undefined) {
        patch.source = { ...(opts.sourceUrl !== undefined ? { type: 'git', url: opts.sourceUrl } : {}), ...(opts.subpath !== undefined ? { subpath: opts.subpath } : {}), ...(opts.sourceRef !== undefined ? { ref: opts.sourceRef } : {}) };
    }
    const result = s.registry.editSafeFields(skill, patch);
    s.activity.record({ action: 'cli-edit', summary: `Edited ${skill}`, details: patch });
    print(result);
});
const provenance = program.command('provenance').description('Backfill provenance for source-less skills (frontmatter & lockfile evidence adoption, ADR-0011/0012/0017)');
provenance.command('adopt')
    .description('Adopt frontmatter/lockfile evidence onto legacy imported skills that have no source yet')
    .option('--dry-run', 'print what would be adopted without touching the registry')
    .option('-s, --skill <skill...>', 'limit adoption to specific skills')
    .action((opts, cmd) => {
    const s = services(cmd);
    const result = s.provenance.adopt({ dryRun: Boolean(opts.dryRun), skills: opts.skill });
    if (!opts.dryRun)
        s.activity.record({ action: 'cli-provenance-adopt', summary: `Adopted provenance evidence for ${result.adopted.map((item) => item.skill).join(', ') || 'nothing'}`, details: { adopted: result.adopted.map((item) => item.skill), skipped: result.skipped } });
    print(result);
});
provenance.command('list')
    .description('List skills still missing a source: imported-without-source vs locally authored')
    .option('--json', 'machine-readable output for agents')
    .option('--fail-on-imported', 'exit 1 when any imported-without-source skill remains (CI / hub-hygiene gate; locally authored never fails)')
    .action((opts, cmd) => {
    const pending = services(cmd).provenance.pending();
    if (opts.json)
        print(pending);
    else {
        console.log(`Imported without source (${pending.importedWithoutSource.length}):`);
        for (const item of pending.importedWithoutSource)
            console.log(`  ${item.skill}${item.importedAt ? ` (imported ${item.importedAt})` : ''}`);
        console.log(`Locally authored, no upstream recorded (${pending.locallyAuthored.length}):`);
        for (const skill of pending.locallyAuthored)
            console.log(`  ${skill}`);
    }
    // Hygiene gate: imported skills without a source cannot get tree-SHA updates.
    // Locally authored skills are intentional and never trip this flag.
    if (opts.failOnImported) {
        const n = pending.importedWithoutSource.length;
        if (n > 0) {
            process.stderr.write(`Provenance: ${n} imported skill(s) still missing a source — FAIL (--fail-on-imported); run \`skills-manager provenance adopt\` or \`edit --source-*\`\n`);
            process.exitCode = 1;
        }
        else {
            process.stderr.write('Provenance: no imported-without-source skills — within hygiene gate\n');
        }
    }
});
// Hub git-ification for multi-machine sync (ADR-0020): each command thin, git
// stays the merge tool, and the operator keeps every git decision.
const backup = program.command('backup').description('Inspect and restore init backups (hub .backups/, 30-day retention)');
backup.command('list')
    .description('List saved backups')
    .action((_opts, cmd) => print(services(cmd).backups.list()));
backup.command('restore')
    .description('Roll one skill fully back to its pre-init state')
    .argument('<skill>')
    .action((skill, _opts, cmd) => {
    const s = services(cmd);
    const result = s.backups.restore(skill);
    s.activity.record({ action: 'cli-backup-restore', summary: `Restored ${skill} from backup`, details: result });
    print(result);
});
const catalog = program.command('catalog').description('Manage the bundled agent catalog snapshot');
catalog.command('refresh')
    .description('Pull the upstream agent table and overwrite the local catalog snapshot')
    .action(async (_opts, cmd) => {
    const s = services(cmd);
    const result = await s.catalog.refresh();
    s.activity.record({ action: 'cli-catalog-refresh', summary: `Refreshed agent catalog to ${result.commit.slice(0, 10)} (${result.agentCount} agents)`, details: result });
    print(result);
});
catalog.command('info')
    .description('Show the current catalog snapshot stamp and detected agents')
    .action((_opts, cmd) => {
    const s = services(cmd);
    // Detected agents carry their runtime dir: a bare id list gives a
    // conversation nothing to choose by (ticket manager-skill-first/04).
    const detected = s.catalog.detected().map((id) => ({ id, runtimeDir: s.catalog.resolveGlobalDir(id) }));
    print({ snapshot: s.catalog.snapshotInfo(), detected });
});
program.command('list')
    .description('List installed skills')
    .option('--category <category>', 'filter category')
    .option('--include-archived', 'include archived entries')
    .option('--brief', 'compact rows (name, title, category, updatable) — for conversation-sized output')
    .action((opts, cmd) => {
    const rows = services(cmd).registry.listSkills({ category: opts.category, includeArchived: opts.includeArchived });
    if (!opts.brief)
        return print(rows);
    // Full rows carry complete descriptions and consumer lists — tens of KB on
    // a real hub. The brief form answers "what do I have" without them.
    return print(rows.map((row) => ({
        name: row.name,
        title: row.title,
        category: row.category,
        updatable: Boolean(row.source?.url && row.source?.subpath && isUpdatableSourceType(row.source.type)),
        archived: Boolean(row.archived),
    })));
});
// The reference layer (ADR-0017): a zero-retention read channel. Raw stdout
// under the `status` human-readable precedent — never JSON `print` — so agents
// can pipe the skill body; the archived notice rides stderr to keep stdout
// byte-exact. No borrow/cleanup lifecycle.
program.command('get')
    .description("Print a hub skill's full SKILL.md to stdout (zero-retention read; provenance evidence rides the frontmatter)")
    .argument('<skill>')
    .option('--path', 'print the canonical hub directory (absolute) for read-only borrowing of sibling files, instead of the file body')
    .action((skill, opts, cmd) => {
    const s = services(cmd);
    const target = s.get.resolve(skill);
    const archivedNotice = `Note: ${skill} is archived — still readable; it only left the management plane (updates, distribution).`;
    if (opts.path) {
        console.log(target.dir);
        console.log('Read-only borrow: do not write into this directory — the hub is canonical; changes go through skills-manager commands.');
        if (target.archived)
            console.log(archivedNotice);
        return;
    }
    if (target.archived)
        console.error(archivedNotice);
    process.stdout.write(s.get.read(target));
});
// The resident-cost ledger (ADR-0018): a read-only account grouped by physical
// runtime path. Suggestions are report-only — each names the verbatim
// undistribute command and never runs it. No filter flags in v1: consumers
// filter the `--json` structure themselves.
program.command('cost')
    .description('Show the resident context-cost ledger: per-runtime-path token cost of distributed skill frontmatter, with report-only recall suggestions')
    .option('--json', 'machine-readable output for agents')
    .option('--share', 'privacy-safe paste card (no absolute paths) for X / HN / chat')
    .option('--top <n>', 'how many of the most expensive descriptions to list', '5')
    .option('--budget <tokens>', 'exit 1 when total resident tokens exceed this budget (CI / pre-commit gate)')
    .action((opts, cmd) => {
    const top = Number.parseInt(opts.top, 10);
    if (!Number.isInteger(top) || top < 0)
        throw new Error(`--top expects a non-negative integer, got "${opts.top}"`);
    if (opts.json && opts.share)
        throw new Error('use either --json or --share, not both');
    const budget = opts.budget === undefined ? null : Number(opts.budget);
    if (budget !== null && (!Number.isInteger(budget) || budget < 0))
        throw new Error(`--budget expects a non-negative integer token count, got "${opts.budget}"`);
    const s = services(cmd);
    const ledger = s.cost.ledger(top);
    if (opts.json)
        print(ledger);
    else
        process.stdout.write(opts.share ? renderCostShare(ledger) : renderCostLedger(ledger));
    // Budget gate on stderr so stdout (JSON / card) stays script-stable.
    if (budget !== null) {
        const over = ledger.totalTokens > budget;
        process.stderr.write(`Resident budget: ${ledger.totalTokens} / ${budget} tokens — ${over ? 'OVER (exit 1); see Suggestions or run `skills-manager cost` for recalls' : 'within budget'}\n`);
        if (over)
            process.exitCode = 1;
    }
});
program.command('add')
    .description('Discover from a source, then install selected skills')
    .argument('<source>', 'Git URL, GitHub owner/repo, GitHub tree URL, local path, local .zip archive, or http(s) URL of a single SKILL.md / zip / tar archive')
    .option('--list', 'only list discovered skills')
    .option('--all', 'install all discovered skills')
    .option('-s, --skill <skill...>', 'skill name or source subpath to install')
    .option('-f, --format <format>', 'how to interpret a url payload: md, zip, or tar (tar covers tar/tar.gz/tgz) — the escape hatch when extension and Content-Type identify nothing')
    .option('-y, --yes', 'overwrite existing skills without prompting; also confirms plain-http URL downloads')
    .action(async (source, opts, cmd) => {
    const s = services(cmd);
    const format = parseFormatFlag(opts.format);
    // A plain-http url source downloads only with explicit confirmation
    // (US-12): --yes on the command line or an interactive y/N — https and
    // every other source kind needs none.
    const allowInsecureHttp = isInsecureHttpSource(s.source.normalize(source))
        ? Boolean(opts.yes) || await confirmInsecureHttp(source)
        : false;
    if (opts.list) {
        return s.source.withCheckout(source, undefined, (checkout) => {
            const discovered = s.source.discover(checkout);
            // Marketplace sources present the two-level plugin → skills structure
            // (US-15/17): every manifest plugin shows either its skills or why it
            // cannot be consumed. Ordinary sources have no second level.
            const view = s.source.marketplaceView(checkout, discovered);
            return print({
                source: redactCheckout(checkout),
                ...(view ? { plugins: view.plugins } : {}),
                discovered: discovered.map(redactDiscovered),
            });
        }, { allowInsecureHttp, format });
    }
    if (!opts.all && (opts.skill || []).length === 0)
        throw new Error('Use --all or --skill <name-or-subpath> to choose skills in this non-interactive CLI.');
    // Empty selectors mean "everything discovered" — the --all semantics.
    const selectors = opts.all ? [] : (opts.skill || []);
    const result = s.install.installFromSourceSelection({ source, selectors, overwrite: Boolean(opts.yes), allowInsecureHttp, format });
    s.activity.record({ action: 'cli-add', summary: `Installed ${result.installed.join(', ')}`, details: { source, installed: result.installed } });
    print({ ...result, plan: { ...result.plan, source: redactCheckout(result.plan.source), selected: result.plan.selected.map(redactDiscovered) } });
    remindSecurityScan(s, result.installed);
    remindStaleTargets(s);
});
program.command('update')
    .description('Update skills from registry sources')
    .option('-s, --skill <skill...>', 'skill(s) to update')
    .option('--source <key>', 'source group key from updates plan')
    .option('--plan', 'print update plan (candidates only)')
    .option('--check', 'run upstream freshness detection: stale / upToDate / failed / skipped per skill (git/marketplace: skill subdirectory tree SHA, not whole-repo HEAD; uncalibrated entries adopt their observed anchor, ADR-0013)')
    .option('--fail-on-stale', 'with --check: also exit 1 when any skill is stale (failed checks already exit 1; CI / hub-freshness gate)')
    .action(async (opts, cmd) => {
    if (opts.failOnStale && !opts.check)
        throw new Error('--fail-on-stale requires --check');
    const s = services(cmd);
    if (opts.check) {
        const detection = new DetectionService({ githubApi: new GitHubApiClient(), http: new HttpDownloadClient(), fs: new NodeFileSystem() });
        const listed = s.registry.listSkills({ includeArchived: false });
        const outcomes = await detection.detect(s, listed);
        const detectionLog = detectionLogPath(s.resolution.root);
        const stale = [];
        const failed = [];
        const upToDate = [];
        const skipped = [];
        for (const skill of listed) {
            const outcome = outcomes.get(skill.name);
            // No outcome = not part of this round (source-less rows and friends):
            // counted as skipped, same wording the dashboard uses — never dropped
            // silently (adversary M4).
            if (!outcome || outcome.detection === 'skipped') {
                skipped.push(skill.name);
                continue;
            }
            if (outcome.detection === 'failed')
                failed.push({ skill: skill.name, log: detectionLog });
            else if (outcome.hasUpdate)
                stale.push({ skill: skill.name, url: skill.source.url ?? '' });
            else
                upToDate.push(skill.name);
        }
        print({ checked: stale.length + failed.length + upToDate.length + skipped.length, stale, upToDate, failed, skipped });
        // Growth tip (stderr): JSON stdout stays script-stable; the differentiator is the git/marketplace tree-SHA anchor.
        console.error('Update signal (git/marketplace): skill subdirectory tree SHA — upstream noise outside the skill never lights an update.');
        // A failed check is a failed check — scripts read the exit code (adversary M6).
        if (failed.length > 0)
            process.exitCode = 1;
        // Optional CI gate: stale skills are informational by default; --fail-on-stale
        // turns the tree-SHA freshness signal into a nonzero exit (stdout JSON unchanged).
        if (opts.failOnStale) {
            if (stale.length > 0) {
                process.stderr.write(`Update check: ${stale.length} stale skill(s) — FAIL (--fail-on-stale); run \`skills-manager update --plan\` then update\n`);
                process.exitCode = 1;
            }
            else if (failed.length === 0) {
                process.stderr.write('Update check: no stale skills — within freshness gate\n');
            }
        }
        return;
    }
    if (opts.plan || (!opts.skill && !opts.source))
        return print(s.update.plan());
    const result = opts.source ? s.update.updateSource(opts.source) : s.update.updateSkills(opts.skill);
    s.activity.record({ action: 'cli-update', summary: `Updated ${result.updated.join(', ')}`, details: result });
    print(result);
    remindSecurityScan(s, result.updated);
    remindStaleTargets(s);
});
// One exit code for CI: the offline hub gates (security high, imported-without-source)
// always run; the resident budget and the networked freshness check are opt-in.
program.command('check')
    .description('Run the hub CI gates in one go: audit security (high) + provenance (imported-without-source), plus optional --budget, --freshness, --overlap and --descriptions; exit 1 if any gate fails')
    .option('--budget <tokens>', 'also fail when total resident tokens exceed this budget (same as cost --budget)')
    .option('--freshness', 'also run update --check (network) and fail on stale or failed detection')
    .option('--overlap', 'also fail when any two skill descriptions compete (same as audit overlap --strict, threshold 0.3)')
    .option('--descriptions', 'also fail on error-level description lint findings (same as audit descriptions --strict; warnings never fail)')
    .option('--json', 'machine-readable gate results')
    .action(async (opts, cmd) => {
    const budget = opts.budget === undefined ? null : Number(opts.budget);
    if (budget !== null && (!Number.isInteger(budget) || budget < 0))
        throw new Error(`--budget expects a non-negative integer token count, got "${opts.budget}"`);
    const s = services(cmd);
    const gates = [];
    const names = s.registry.listSkills().map((skill) => skill.name);
    const high = s.security.countHighFindings(s.security.scanSkills(names));
    gates.push({ gate: 'security', ok: high === 0, detail: `${high} high finding(s) across ${names.length} skill(s)${high ? ' — run `skills-manager audit security --strict`' : ''}` });
    const imported = s.provenance.pending().importedWithoutSource.length;
    gates.push({ gate: 'provenance', ok: imported === 0, detail: `${imported} imported skill(s) missing a source${imported ? ' — run `skills-manager provenance adopt`' : ''}` });
    if (budget !== null) {
        const total = s.cost.ledger(0).totalTokens;
        gates.push({ gate: 'budget', ok: total <= budget, detail: `${total} / ${budget} resident tokens${total > budget ? ' — run `skills-manager cost` for recalls' : ''}` });
    }
    if (opts.overlap || opts.descriptions) {
        const inputs = s.registry.listSkills().map((skill) => ({ name: skill.name, description: skill.description }));
        if (opts.overlap) {
            const pairs = findDescriptionOverlaps(inputs, 0.3).pairs.length;
            gates.push({ gate: 'overlap', ok: pairs === 0, detail: `${pairs} competing description pair(s)${pairs ? ' — run `skills-manager audit overlap`' : ''}` });
        }
        if (opts.descriptions) {
            const lint = lintDescriptions(inputs);
            gates.push({ gate: 'descriptions', ok: lint.errors === 0, detail: `${lint.errors} error(s), ${lint.warnings} warning(s) in skill descriptions${lint.errors ? ' — run `skills-manager audit descriptions`' : ''}` });
        }
    }
    if (opts.freshness) {
        const detection = new DetectionService({ githubApi: new GitHubApiClient(), http: new HttpDownloadClient(), fs: new NodeFileSystem() });
        const listed = s.registry.listSkills({ includeArchived: false });
        const outcomes = await detection.detect(s, listed);
        let stale = 0;
        let failed = 0;
        for (const outcome of outcomes.values()) {
            if (outcome.detection === 'failed')
                failed += 1;
            else if (outcome.detection !== 'skipped' && outcome.hasUpdate)
                stale += 1;
        }
        gates.push({ gate: 'freshness', ok: stale === 0 && failed === 0, detail: `${stale} stale, ${failed} failed (tree-SHA)${stale || failed ? ' — run `skills-manager update --check`' : ''}` });
    }
    const ok = gates.every((g) => g.ok);
    if (opts.json)
        print({ ok, gates });
    else {
        for (const g of gates)
            console.log(`${g.ok ? 'PASS' : 'FAIL'} ${g.gate}: ${g.detail}`);
        console.log(`check: ${ok ? 'PASS' : 'FAIL'} (${gates.filter((g) => g.ok).length}/${gates.length} gates)`);
    }
    if (!ok)
        process.exitCode = 1;
});
const distribute = program.command('distribute')
    .description('Distribute hub skills to user or project runtime directories')
    .option('--to <kind>', 'user or project')
    .option('--project <path>', 'project root (required when --to project)')
    .option('-s, --skill <skill...>', 'canonical skill names')
    .option('-a, --agent <id...>', 'catalog agent ids (repeatable); defaults to the detected set')
    .option('--mode <mode>', 'symlink or copy')
    .option('--force', 'overwrite unmanaged runtime paths')
    .enablePositionalOptions()
    .action((opts, cmd) => {
    if (!opts.to)
        throw new Error('--to is required (user or project)');
    const s = services(cmd);
    const result = s.distribute.apply({ to: opts.to, projectRoot: opts.project, skills: opts.skill || [], agents: opts.agent, mode: opts.mode, force: Boolean(opts.force) });
    s.activity.record({ action: 'cli-distribute', summary: `Distributed ${(opts.skill || []).join(', ')} to ${opts.to} for ${result.agents.join(', ')}`, details: opts });
    print(result);
});
function runDistributeRollback(opts, cmd) {
    const s = services(cmd);
    // The `distribute` group owns `--to`/`--project`; commander parses them onto
    // the parent, so the rollback subcommand's same-named options never receive
    // values — fall back to the command chain. The subcommand keeps its own
    // declarations so `--help` still documents the interface.
    const globals = cmd.optsWithGlobals();
    const to = opts.to ?? globals.to;
    const project = opts.project ?? globals.project;
    if (to !== 'user' && to !== 'project')
        throw new Error('--to must be user or project');
    const result = s.distribute.rollback(to, project);
    s.activity.record({ action: 'cli-distribute-rollback', summary: `Rolled back ${to} distribution`, details: { to, project } });
    print(result);
}
distribute.command('rollback')
    .description('Restore the last distribute snapshot for a target')
    .option('--to <kind>', 'user or project (required)')
    .option('--project <path>', 'project root (required when --to project)')
    .action((opts, cmd) => runDistributeRollback(opts, cmd));
program.command('undistribute')
    .description('Remove managed runtime entries without deleting hub skills')
    .requiredOption('--to <kind>', 'user or project')
    .option('--project <path>', 'project root (required when --to project)')
    .option('-s, --skill <skill...>', 'canonical skill names')
    .option('-a, --agent <id...>', 'catalog agent ids (repeatable); defaults to the detected set')
    .action((opts, cmd) => {
    const s = services(cmd);
    const result = s.distribute.undistribute({ to: opts.to, projectRoot: opts.project, skills: opts.skill || [], agents: opts.agent });
    s.activity.record({ action: 'cli-undistribute', summary: `Undistributed ${(opts.skill || []).join(', ')} from ${opts.to}`, details: opts });
    print(result);
});
program.command('redistribute')
    .description('Re-apply managed distributions')
    .option('--outdated', 'only outdated fingerprints (alias: --refresh)')
    .option('--refresh', 'alias of --outdated: refresh every stale copy target')
    .option('--to <kind>', 'user or project')
    .option('--project <path>', 'project root filter')
    .option('--force', 'overwrite unmanaged runtime paths')
    .action((opts, cmd) => {
    if (!opts.outdated && !opts.refresh)
        throw new Error('Pass --outdated or --refresh to refresh managed targets');
    const s = services(cmd);
    const result = s.distribute.redistributeOutdated({ to: opts.to, projectRoot: opts.project, force: Boolean(opts.force) });
    s.activity.record({ action: 'cli-redistribute', summary: 'Redistributed outdated targets', details: opts });
    if (opts.refresh)
        console.log(`Refreshed ${result.refreshed.length}, errored ${result.errored.length}.`);
    print(result);
});
program.command('distribute-rollback', { hidden: true })
    .description('Deprecated alias for distribute rollback')
    .requiredOption('--to <kind>', 'user or project')
    .option('--project <path>', 'project root (required when --to project)')
    .action((opts, cmd) => runDistributeRollback(opts, cmd));
program.parseAsync(process.argv).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
//# sourceMappingURL=main.js.map