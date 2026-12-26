// The one list of files that record the version, shared by set-version and check-version-sync.
export const PACKAGES = [
    'package.json',
    'application/package.json',
    'application/client/package.json',
];
export const LOCK = 'package-lock.json';
// Workspace entries inside the lockfile ('' is the root package).
export const LOCK_ENTRIES = ['', 'application', 'application/client'];
