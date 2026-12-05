/**
 * Read access to GitHub repository metadata needed for update detection
 * (ADR-0013): one call returns a ref's commit SHA plus the tree SHA of every
 * sub-directory, so callers compare a skill's anchored tree SHA against the
 * upstream one without cloning.
 */
/** Thrown for every fetch failure; never swallowed into null (detection-failure visibility). */
export class GitHubApiError extends Error {
    kind;
    owner;
    repo;
    ref;
    constructor(kind, owner, repo, ref, message) {
        super(message);
        this.name = 'GitHubApiError';
        this.kind = kind;
        this.owner = owner;
        this.repo = repo;
        this.ref = ref;
    }
}
//# sourceMappingURL=github-api.js.map