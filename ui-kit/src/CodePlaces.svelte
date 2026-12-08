<script lang="ts" module>
  /** One code place of a task as the hub resolved it (`GET /api/tasks/code`). */
  export interface CodePlace {
    /** The place as the task names it: `[<repo>:]<path>[#<name>]`. */
    place: string;
    /** The repo of the place (a folder name). */
    repo: string;
    /** The place on GitHub (`<repo url>/blob/HEAD/<path>`); only `https://` is shown as a link. */
    github?: string;
    /** `found`: the docmap map names it; `stale`: the map does not (any more); `no_map`: the repo has no map. */
    docmap: 'found' | 'stale' | 'no_map';
    /** The hub can open the place in docmap (not on a page without a hub). */
    open: boolean;
  }

  export interface CodePlacesLabels {
    /** The name of the whole list ("Affects"). */
    title: string;
    /** The words of the docmap button ("In docmap") and its hint. */
    openDocmap: string;
    openDocmapHint: string;
    /** The words of the link of a place to GitHub ("GitHub") and its hint. */
    github: string;
    githubHint: string;
    /** The hint of the repo chip when it links out ("The repo on GitHub, in a new tab"). */
    repoHint: string;
    /** The mark of a place the map no longer names ("stale") and what it means. */
    stale: string;
    staleHint: string;
    /** The mark of a place in a repo without a map ("no map") and what to do. */
    noMap: string;
    noMapHint: string;
  }

  /** A link out only to `https://`: a place from a file must not become a `javascript:` or a local link. */
  export const safeUrl = (url: string | undefined): string | undefined =>
    url !== undefined && /^https:\/\/[^\s]+$/i.test(url) ? url : undefined;

  /** The path and the name of a place, without its repo (`appkit:a/b.rs#f` -> `a/b.rs`, `f`). */
  export function splitPlace(place: string, repo: string): { path: string; name: string } {
    const own = place.startsWith(`${repo}:`) ? place.slice(repo.length + 1) : place;
    const at = own.indexOf('#');
    return at < 0 ? { path: own, name: '' } : { path: own.slice(0, at), name: own.slice(at + 1) };
  }
</script>

<script lang="ts">
  // "Affects": the repos and code places of a task. One chip per repo (a link out to the repo on GitHub, when the app
  // knows its address), under it the places: path, `#name`, a link to the place on GitHub and the docmap button, or a
  // mark for a place the map no longer names or a repo without a map. The kit only draws: the hub resolves the places,
  // the app gives every text and opens docmap through `onopen`.
  import { tooltip } from './tooltip';

  let {
    places,
    repoLinks = {},
    labels,
    onopen,
  }: {
    places: readonly CodePlace[];
    /** The address of each repo on GitHub, by its name; a repo without one gets a chip without a link. */
    repoLinks?: Readonly<Record<string, string>>;
    labels: CodePlacesLabels;
    /** Opens the place in docmap (the app asks the hub); the button shows only for a found place the hub can open. */
    onopen: (place: CodePlace) => void;
  } = $props();

  // The repos in the order the task names them first, each with its places.
  const groups = $derived.by(() => {
    const by = new Map<string, CodePlace[]>();
    for (const p of places) {
      const list = by.get(p.repo);
      if (list) list.push(p);
      else by.set(p.repo, [p]);
    }
    return [...by].map(([repo, list]) => ({ repo, url: safeUrl(repoLinks[repo]), places: list }));
  });
</script>

{#if groups.length > 0}
  <div class="code-places" role="group" aria-label={labels.title}>
    {#each groups as group (group.repo)}
      <div class="repo">
        {#if group.url}
          <a
            class="chip"
            href={group.url}
            target="_blank"
            rel="noopener noreferrer"
            translate="no"
            use:tooltip={labels.repoHint}>{group.repo}</a
          >
        {:else}
          <span class="chip" translate="no">{group.repo}</span>
        {/if}
        <ul aria-label={group.repo}>
          <!-- Not keyed: a task may name the same place twice, and a key must be unique. -->
          {#each group.places as p}
            {@const at = splitPlace(p.place, p.repo)}
            {@const github = safeUrl(p.github)}
            <li>
              <span class="where">
                <code translate="no">{at.path === '' ? '/' : at.path}</code>
                {#if at.name !== ''}<code class="name" translate="no">#{at.name}</code>{/if}
              </span>
              <span class="actions">
                {#if p.docmap === 'stale'}
                  <span class="state stale" data-hint={labels.staleHint}
                    >{labels.stale}<span class="sr-only">: {labels.staleHint}</span></span
                  >
                {:else if p.docmap === 'no_map'}
                  <span class="state" data-hint={labels.noMapHint}
                    >{labels.noMap}<span class="sr-only">: {labels.noMapHint}</span></span
                  >
                {:else if p.open}
                  <button type="button" class="act" use:tooltip={labels.openDocmapHint} onclick={() => onopen(p)}
                    >{labels.openDocmap}</button
                  >
                {/if}
                {#if github}
                  <a class="act" href={github} target="_blank" rel="noopener noreferrer" use:tooltip={labels.githubHint}
                    >{labels.github}</a
                  >
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/each}
  </div>
{/if}

<style>
  .code-places {
    display: grid;
    gap: 0.6rem;
  }
  .repo {
    display: grid;
    gap: 0.3rem;
    justify-items: start;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    min-block-size: 24px;
    padding: 0.1rem 0.6rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text);
    font-size: 0.9em;
    overflow-wrap: anywhere;
  }
  a.chip:hover {
    border-color: var(--accent);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.25rem;
    justify-self: stretch;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.25rem 0.6rem;
  }
  .where {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  code {
    font-family: var(--mono);
  }
  .name {
    color: var(--muted);
  }
  .actions {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }
  .act {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: 24px;
    min-block-size: 24px;
    padding: 0.1rem 0.5rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface-2);
    color: var(--text);
    font-size: 0.9em;
    text-decoration: none;
    cursor: pointer;
  }
  .act:hover {
    border-color: var(--accent);
  }
  .state {
    color: var(--muted);
    font-size: 0.9em;
    cursor: help;
  }
  .state.stale {
    color: var(--warn);
  }
  @media (pointer: coarse) {
    .chip,
    .act {
      min-inline-size: 44px;
      min-block-size: 44px;
    }
  }
</style>
