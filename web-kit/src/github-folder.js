// A repository on GitHub as a folder that is only read: for a web variant that shows one without a clone. What the page
// reads of a picked folder (`readFolder`, `readFileAt` of folder-files.js, an app's own walk) it reads here the same way.
//
// Everything lies in memory and is the state of one commit; a later push is not seen, and nothing can be written: the
// handles have no method for it. The kept files small enough are fetched at once, a hundred to a request; any other one
// (a picture of a report) when somebody opens it.
//
// The names and sizes come from GitHub and are untrusted like those of a picked folder: a path with a part that is no
// safe name is left out, and a repository over a budget is refused as a whole before a file is fetched.

import { DEFAULT_LIMITS, FolderLimitError, safeName } from './folder-files.js';
import { BLOB_BATCH } from './github.js';
import { blobContents } from './working-copy.js';

/** Requests at the same time: a vault of ten thousand files is a hundred of them. */
const LANES = 4;

/** The contents of `files` by blob id, `LANES` batches at a time; the first failure ends all. */
async function fetchAll(gh, repo, files) {
  const unique = [...new Map(files.map((f) => [f.sha, f])).values()];
  const contents = new Map();
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (next < unique.length && !failed) {
      const batch = unique.slice(next, (next += BLOB_BATCH));
      try {
        for (const [sha, bytes] of await blobContents(gh, repo, batch)) contents.set(sha, bytes);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  return contents;
}

/**
 * The branch `branch` of `repo` (`account/name`) as a folder, over `gh` (a client of github.js).
 *
 * `keep(path)` says which files the folder holds, `load(path, size)` which of them are fetched now (all by default).
 * Throws the `GitHubError` of the client, or `FolderLimitError`.
 */
export async function githubFolder(gh, repo, branch, { keep, load = () => true, limits = {} }) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const head = await gh.head(repo, branch);
  const files = (await gh.tree(repo, head.tree, keep)).filter((f) => f.path.split('/').every(safeName));
  if (files.length > lim.maxFiles) throw new FolderLimitError('maxFiles', `the repository holds more than ${lim.maxFiles} files to read`);
  const now = files.filter((f) => f.size <= lim.maxFileBytes && load(f.path, f.size));
  if (now.reduce((sum, f) => sum + f.size, 0) > lim.maxTotalBytes) {
    throw new FolderLimitError('maxTotalBytes', `the files to read are larger than ${lim.maxTotalBytes} bytes together`);
  }
  const contents = await fetchAll(gh, repo, now);

  async function bytesOf(sha) {
    let bytes = contents.get(sha);
    if (!bytes) {
      bytes = await gh.blobBytes(repo, sha);
      contents.set(sha, bytes);
    }
    // A copy: what a reader does with its bytes does not change the folder.
    return bytes.slice().buffer;
  }
  const fileHandle = (name, file) => ({
    kind: 'file',
    name,
    // Git keeps no time of a file, so none is told.
    getFile: async () => ({ size: file.size, arrayBuffer: () => bytesOf(file.sha) }),
  });
  const dirHandle = (name) => {
    const entries = new Map();
    return {
      entries,
      handle: {
        kind: 'directory',
        name,
        async *values() {
          for (const entry of entries.values()) yield entry.handle ?? entry;
        },
      },
    };
  };
  const root = dirHandle(repo.slice(repo.lastIndexOf('/') + 1));
  for (const file of files) {
    const parts = file.path.split('/');
    const name = parts.pop();
    let dir = root;
    for (const part of parts) {
      let next = dir.entries.get(part);
      if (!next) {
        next = dirHandle(part);
        dir.entries.set(part, next);
      }
      dir = next;
    }
    dir.entries.set(name, fileHandle(name, file));
  }
  return { folder: root.handle, commit: head.commit, files: files.length };
}
