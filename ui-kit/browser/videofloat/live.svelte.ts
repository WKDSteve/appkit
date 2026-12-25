/** Props that a mounted component follows when they are set again. */
export function live<T extends object>(props: T): T {
  const state = $state(props);
  return state;
}
