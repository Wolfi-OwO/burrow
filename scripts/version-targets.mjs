// The one list of files that record the version, shared by set-version and check-version-sync.
export const PACKAGES = ['package.json', 'apps/api/package.json', 'apps/frontend/package.json'];
export const LOCK = 'package-lock.json';
// Workspace entries inside the lockfile ('' is the root package).
export const LOCK_ENTRIES = ['', 'apps/api', 'apps/frontend'];
