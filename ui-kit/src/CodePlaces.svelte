<script lang="ts" module>
  /**
   * One place in code of a task (`code:`) as the engine resolved it (`tasks.code_places`) and the hub answered it
   * (`GET code`): no path of the machine, and `open` only where the hub can open the docmap page here.
   */
  export interface CodePlace {
    /** As written in `code:` (`[<repo>:]<path>[#<name>]`). */
    place: string;
    /** The repo folder name; the area's when the place names none. */
    repo: string;
    /** Repo-relative, `/` between the parts; empty: the root of the repo. */
    path: string;
    /** The declared name of a function in the node, behind `#`. */
    name?: string;
    /** `found`: the docmap map names it; `stale`: the map is there and does not; `no_map`: no map. */
    docmap: 'found' | 'stale' | 'no_map';
    /** The repository on GitHub. */
    github?: string;
    /** The file or folder on GitHub (`<github>/blob/HEAD/<path>`); the root of the repo is the repository. */
    github_file?: string;
    /** The hub opens the docmap page at this place (not on a page without a hub, not on a phone). */
    open?: boolean;
  }

  export interface CodePlacesLabels {
    /** The name and heading of the section ("Affects"). */
    title: string;
    /** The name of the group of one repo ("Repo appkit"). */
    repo: (name: string) => string;
    /** The link of a repo to GitHub ("GitHub") and its hint. */
    github: string;
    githubHint: string;
    /** The link of a place to its file on GitHub ("File") and its hint. */
    file: string;
    fileHint: string;
    /** The docmap button ("In docmap") and its hint. */
    docmap: string;
    docmapHint: string;
    /** The mark of a place the map no longer names ("outdated") and what it means. */
    stale: string;
    staleHint: string;
    /**
     * The mark of a place in a repo without a map ("no map") and what to do. Left out, such a place has no mark: on a
     * page without a hub every place is `no_map`, and a mark on each would say nothing.
     */
    noMap?: string;
    noMapHint?: string;
  }

  export interface CodeRepo {
    repo: string;
    github: string | null;
    places: CodePlace[];
  }

  // Only GitHub's own addresses: a place comes from a task file, and a link must not become `javascript:` or a link
  // into the machine.
  const REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
  const FILE_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}(?:\/blob\/HEAD\/[A-Za-z0-9._~%/-]+)?$/;

  /**
   * Is the address the one the browser goes to? A dot segment moves it: `..` and `.`, also written as `%2e` (the URL
   * parser reads `%2e%2e` as `..`, so `<repo>/blob/HEAD/%2e%2e/%2e%2e/%2e%2e/%2e%2e/o/r` leaves the repository), and a
   * repository named `..`. Such an address changes when it is parsed; the link takes only one that does not.
   */
  function unmoved(url: string): boolean {
    try {
      return new URL(url).href === url;
    } catch {
      return false;
    }
  }

  /** The address of a repository on GitHub as the engine gave it, or null for anything else. */
  export function repoHref(url: unknown): string | null {
    return typeof url === 'string' && REPO_URL.test(url) && unmoved(url) ? url : null;
  }

  /** The address of a file on GitHub as the engine gave it (or of the repository, for its root), or null. */
  export function fileHref(url: unknown): string | null {
    return typeof url === 'string' && FILE_URL.test(url) && unmoved(url) ? url : null;
  }

  /** The places grouped by repo, the repos and the places in the order the task names them. */
  export function byRepo(places: readonly CodePlace[]): CodeRepo[] {
    const out: CodeRepo[] = [];
    for (const place of places) {
      let group = out.find((g) => g.repo === place.repo);
      if (!group) {
        group = { repo: place.repo, github: null, places: [] };
        out.push(group);
      }
      group.github ??= repoHref(place.github);
      group.places.push(place);
    }
    return out;
  }

  /** How a place reads: its path (`/` for the root of the repo) and, behind `#`, the function. */
  export function placeLabel(place: Pick<CodePlace, 'path' | 'name'>): string {
    const path = place.path === '' ? '/' : place.path;
    return place.name ? `${path}#${place.name}` : path;
  }
</script>

<script lang="ts">
  // "Affects": the places in code a task names. Per repo a chip with its link to GitHub, below it the places with the
  // docmap button where the hub can open the map at the place, the mark "outdated" where the map no longer names it,
  // and the file on GitHub. The kit only draws: the engine resolves the places, the hub says what opens, the app gives
  // every word and opens docmap through `onopen` (the kit opens nothing itself; its links go to GitHub only).
  import { markHidden } from './text';

  let {
    places,
    labels,
    onopen,
  }: {
    places: readonly CodePlace[];
    labels: CodePlacesLabels;
    /** Opens the place in docmap (the app asks the hub); called with the place as written. */
    onopen: (place: string) => void;
  } = $props();

  const repos = $derived(byRepo(places));
</script>

{#if repos.length > 0}
  <section class="code-places" aria-label={labels.title} data-code-places>
    <h3>{labels.title}</h3>
    {#each repos as group (group.repo)}
      <div class="repo" role="group" aria-label={labels.repo(group.repo)} data-code-repo={group.repo}>
        <div class="repo-head">
          <span class="chip" translate="no">{markHidden(group.repo)}</span>
          {#if group.github}
            <a class="act" href={group.github} target="_blank" rel="noopener noreferrer" data-hint={labels.githubHint} data-code-github
              >{labels.github}</a
            >
          {/if}
        </div>
        <ul>
          <!-- By position: a list edited by hand may name a place twice. -->
          {#each group.places as place, i (i)}
            {@const file = place.path === '' ? null : fileHref(place.github_file)}
            <li data-code-place={place.place}>
              <code translate="no">{markHidden(placeLabel(place))}</code>
              {#if place.docmap === 'stale'}
                <!-- Focusable: its hint says what the mark means, on hover and on focus. -->
                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                <span class="mark stale" tabindex="0" data-hint={labels.staleHint} data-code-stale>{labels.stale}</span>
              {:else if place.docmap === 'no_map' && labels.noMap}
                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                <span class="mark" tabindex="0" data-hint={labels.noMapHint ?? ''} data-code-no-map>{labels.noMap}</span>
              {/if}
              {#if place.open}
                <button type="button" class="act" data-hint={labels.docmapHint} data-code-open onclick={() => onopen(place.place)}
                  >{labels.docmap}</button
                >
              {/if}
              {#if file}
                <a class="act" href={file} target="_blank" rel="noopener noreferrer" data-hint={labels.fileHint} data-code-file
                  >{labels.file}</a
                >
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/each}
  </section>
{/if}

<style>
  .code-places {
    margin: 0.4rem 0 0;
  }
  h3 {
    margin: 0 0 0.3rem;
    font-size: 0.9rem;
  }
  .repo {
    margin: 0 0 0.4rem;
  }
  .repo-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }
  .chip {
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    padding: 0 0.5rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  ul {
    list-style: none;
    margin: 0.2rem 0 0;
    padding: 0 0 0 0.8rem;
  }
  /* The row wraps on a narrow screen; a long path breaks anywhere rather than pushing the page sideways. */
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem 0.5rem;
    min-block-size: 1.6rem;
    overflow-wrap: anywhere;
  }
  code {
    font-family: var(--mono);
    min-inline-size: 0;
  }
  .mark {
    display: inline-flex;
    align-items: center;
    min-block-size: 24px;
    color: var(--muted);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0 0.3rem;
    font-size: 0.8rem;
    cursor: help;
  }
  .mark.stale {
    color: var(--warn);
    border-color: var(--warn);
  }
  .act {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: 24px;
    min-block-size: 24px;
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0.1rem 0.5rem;
    font-size: 0.85rem;
    text-decoration: none;
    cursor: pointer;
  }
  .act:hover {
    border-color: var(--accent);
  }
  @media (pointer: coarse) {
    .act,
    .mark {
      min-inline-size: 44px;
      min-block-size: 44px;
    }
  }
</style>
