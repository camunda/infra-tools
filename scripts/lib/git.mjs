// The repository's history as the release reads it (PLAN.md D7): files at a commit, and the files changed between two commits.
// Built-in modules only: the sign job runs without npm (M1).
import { execFileSync } from 'node:child_process';

// The git repository at dir:
// - commit(ref): the commit ref names; throws when there is none, such as a tag missing from a shallow clone;
// - show(ref, path): the file at ref, null when ref has no such file;
// - list(ref, dir): the paths of the entries of dir at ref;
// - changed(from, to, dir): the paths under dir that differ between the trees of from and to;
// - isAncestor(ancestor, ref): whether the commit ancestor names is in the history of ref (or is it).
export function gitRepository(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = (out) => out.split('\n').filter(Boolean);
  const commit = (ref) => {
    try {
      return git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    } catch {
      throw new Error(`${ref}: no such commit in ${dir} (a tag needs a full clone: fetch-depth: 0)`);
    }
  };
  return {
    commit,
    isAncestor(ancestor, ref) {
      try {
        git('merge-base', '--is-ancestor', commit(ancestor), commit(ref));
        return true;
      } catch (err) {
        if (err.status === 1) return false;
        throw err;
      }
    },
    show(ref, path) {
      try {
        return git('cat-file', 'blob', `${ref}:${path}`);
      } catch (err) {
        if (/does not exist in|exists on disk, but not in/.test(err.stderr)) return null;
        throw err;
      }
    },
    list: (ref, path) => lines(git('ls-tree', '--name-only', ref, '--', `${path}/`)),
    changed: (from, to, path) => lines(git('diff', '--name-only', '--no-renames', from, to, '--', `${path}/`)),
  };
}
