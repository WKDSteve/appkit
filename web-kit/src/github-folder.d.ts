// The types of github-folder.js: a repository on GitHub as a folder that is only read.

import type { DirHandleLike } from './folder.js';
import type { FolderLimits } from './folder-files.js';
import type { GitHubClient } from './github.js';

export interface GithubFolderOptions {
  /** Which files of the repository the folder holds (paths relative to it, `/` separated). */
  keep(path: string): boolean;
  /** Which of them are fetched at once; the others, and those over `maxFileBytes`, when they are read. All by default. */
  load?(path: string, size: number): boolean;
  limits?: Partial<FolderLimits>;
}

export interface GithubFolder {
  /** In memory, without a way to write; its files tell no time (`lastModified`). */
  folder: DirHandleLike;
  /** The commit it is the state of. */
  commit: string;
  /** How many files it holds. */
  files: number;
}

/** Throws the `GitHubError` of the client, or `FolderLimitError` before a file is fetched. */
export function githubFolder(
  gh: Pick<GitHubClient, 'head' | 'tree' | 'blobs' | 'blobBytes'>,
  repo: string,
  branch: string,
  options: GithubFolderOptions,
): Promise<GithubFolder>;
