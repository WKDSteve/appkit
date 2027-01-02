// The kit as one module. The Svelte components are imported by their file (`appkit-ui/MenuBar.svelte`), so that an
// app takes only what it uses; the styles are `appkit-ui/tokens.css` and `appkit-ui/base.css`.

export {
  Preferences,
  StreamSession,
  type Connection,
  type PreferenceKeys,
  type Profile,
  type StreamDeps,
  type Theme,
} from './session.svelte';
export { signOut } from './signout';
export { focusFirstInvalid } from './formErrors';
export { leaveGuard, type LeaveOptions } from './leaveGuard';
export { warnBeforeUnload } from './unsaved';
export {
  cacheableClass,
  indexedDbStore,
  type CacheStore,
  type DataClass,
  type IndexedDbOptions,
} from './cache';
export {
  frameOf,
  playing,
  policyOf,
  screenBlocked,
  screenFrame,
  settled,
  stopStream,
  type Blocked,
  type ScreenEnv,
} from './capture';
export {
  ApiError,
  etagOf,
  failure,
  HubClient,
  offersLocal,
  PLAIN,
  textOf,
  type Hello,
  type SnapshotResult,
} from './client';
export {
  ago,
  fill,
  formatNumber,
  hintOf,
  coreTexts,
  githubTexts,
  kitTexts,
  repoTexts,
  labelOf,
  lookup,
  pickLang,
  type AgoKey,
  type Dictionary,
  type KitKey,
} from './i18n';
export {
  defaultKeymap,
  matches,
  resolveKey,
  withChord,
  type ChordState,
  type Command,
  type KeyPress,
  type KeyResult,
  type Keymap,
} from './keymap';
export {
  ariaShortcut,
  flatItems,
  letterOfCode,
  menuEntries,
  menuForMnemonic,
  splitMnemonic,
  subItems,
  submenuCurrent,
  toBlocks,
  TYPE_AHEAD_MS,
  typeAheadIndex,
  type Menu,
  type MenuBlock,
  type MenuEntry,
  type MenuItem,
  type MenuRow,
  type PlainItem,
  type SubmenuItem,
} from './menu';
export {
  groupsOfTab,
  isViewOfGroups,
  viewMenu,
  viewMenuItems,
  type OfferedView,
  type ViewEntry,
  type ViewFacts,
  type ViewGroup,
  type ViewGroupForm,
  type ViewMenuEntry,
  type ViewMenuTexts,
  type ViewRadio,
  type ViewTab,
} from './viewTabMenu';
export {
  CONFLICT_CODES,
  CONFLICTS_MAX,
  DEFAULT_CONFLICT_MODE,
  formatValue,
  mergeConflicts,
  parseConflictMode,
  type ConflictAction,
  type ConflictItem,
  type ConflictMode,
  type ConflictRow,
} from './conflicts';
export {
  ACTION_PREFIX,
  bumped,
  frecencyBonus,
  FRECENCY_MAX,
  matchScore,
  PALETTE_LIMIT,
  paletteItems,
  parseFrecency,
  stepIndex,
  wordScore,
  type Frecency,
  type PaletteAction,
  type PaletteEntry,
  type PaletteItem,
  type PaletteOptions,
} from './palette';
export type { ToastKind, ToastMessage } from './toast';
export { drawableImageUrl } from './image-url';
// The parser itself (`parseMarkdown`) is `appkit-ui/markdown` only: markdown-it is about 100 kB, and a bundler keeps
// it whenever a module that loads it is reached, used or not (`rootImport.bundle.test.ts`).
export { ASSET_IMAGE_TYPES, hostOf, MAX_SOURCE, safeAssetPath, safeHref, safeRecordingPlace } from './markdown-links';
export type { Block, ImageSource, Inline, ParseOptions, RefInline, RefTarget, RefWhere } from './markdown';
export {
  installNav,
  placeOf,
  type Nav,
  type NavAddress,
  type NavHistory,
  type NavOptions,
  type NavWindow,
} from './nav';
export { hasPairing, MAX_VALUE, readRoute, routeHash, routeHref, type Route } from './route';
export { ASK_MS, askForSession, shareSession, type AskOptions, type ChannelLike, type ShareOptions } from './handoff';
export { takePairingCode, type HistoryLike, type LocationLike } from './pair';
export {
  DEVICE_URL,
  githubClientSource,
  githubHubSource,
  githubPhoneLabels,
  githubPickerLabels,
  githubProblem,
  githubWebLabels,
  githubWebTokenLabels,
  parseRepoAddress,
  searchRepos,
  type GithubAccount,
  type GithubClientRepo,
  type GithubHub,
  type GithubOutcome,
  type GithubPage,
  type GithubPickerLabels,
  type GithubProblem,
  type GithubReader,
  type GithubRepo,
  type GithubRoute,
  type GithubSource,
  type GithubStep,
  type GithubTokenLabels,
} from './github';
export {
  problemStep,
  repoPanelLabels,
  repoProblem,
  REVOKE_URL,
  TOKEN_SOON_DAYS,
  tokenDaysLeft,
  type RepoActions,
  type RepoChange,
  type RepoInfo,
  type RepoNextStep,
  type RepoPanelLabels,
  type RepoProblem,
  type RepoSource,
  type RepoToken,
} from './repo';
export {
  isOccupied,
  poolColor,
  poolFrom,
  poolMark,
  poolNote,
  poolRows,
  poolStateWord,
  poolTexts,
  poolUnreachable,
  type PoolAnswer,
  type PoolUnread,
  type PoolKey,
  type PoolMachine,
  type PoolResult,
  type PoolRow,
  type PoolRun,
  type PoolState,
  type PoolStatus,
  type PoolText,
} from './pool';
export {
  autoUpdateHintDue,
  autoUpdateLabels,
  autoUpdateLocked,
  autoUpdateOf,
  autoUpdateText,
  type AutoUpdate,
  type AutoUpdateChange,
  type AutoUpdateLabels,
  type AutoUpdateState,
} from './autoUpdate';
export {
  CHANNELS,
  commitUrl,
  pinMatch,
  releaseOf,
  releaseUrl,
  shortCommit,
  versionsGroups,
  versionsLabels,
  versionsText,
  type Versions,
  type VersionsApp,
  type VersionsEngine,
  type VersionsGroup,
  type VersionsLabels,
  type VersionsPart,
  type VersionsRow,
  type VersionsVariant,
} from './versions';
export { DIFF_CONTEXT, diffLines, foldSame, splitLines, type DiffLine, type DiffRow } from './linediff';
export {
  backoffSeconds,
  IDLE_MS,
  MAX_BUFFER,
  readStream,
  SseParser,
  StreamRefused,
  type SseMessage,
  type StreamHandlers,
} from './sse';
export {
  helpItems,
  isHttps,
  searchDocs,
  SNIPPET,
  type DocEntry,
  type DocHit,
  type HelpOptions,
} from './docs';
export {
  buildContextMenu,
  contextTarget,
  ContextRegistry,
  isEditable,
  placeMenu,
  targetChain,
  type ContextEntry,
  type ContextEnv,
  type ContextItem,
  type ContextProvider,
  type ContextTarget,
} from './contextmenu';
export {
  Integration,
  INTEGRATION_MODES,
  type IntegrationAction,
  type IntegrationChoice,
  type IntegrationMenuOptions,
  type IntegrationMode,
  type IntegrationOffer,
  type IntegrationOptions,
  type IntegrationProvider,
} from './integration.svelte';
export { closeOnBackdrop, isOutside, type BackdropOptions, type Rect } from './backdrop';
export { hasHidden, markHidden } from './text';
export { folderLabel, pageTitle } from './title';
export { everyWhileVisible, latestWins, whenVisible, type VisibleDocument } from './visible';
export {
  closeHint,
  HIDE_DELAY_MS,
  hintAttributes,
  hintDelay,
  installTooltips,
  MAX_DELAY_MS,
  placeTip,
  SHOW_DELAY_MS,
  TIP_ID,
  tooltip,
  withoutToken,
  withToken,
  type Box,
  type TooltipOptions,
  type TooltipParams,
} from './tooltip';
export {
  ipcFetch,
  isWay,
  KEPT_AT,
  LinkError,
  nextStep,
  WAY_ABILITIES,
  type Bridge,
  type BridgeRequest,
  type BridgeResponse,
  type Connection as MobileConnection,
  type LinkFailure,
  type Way,
  type WayAbilities,
} from './mobile';
export {
  WriteQueue,
  type FlushReport,
  type Pending,
  type PendingState,
  type QueueDeps,
  type QueueStore,
  type SendOutcome,
} from './queue';
export { applyChange, applyToField, formatMarkdown, formatOfKey, MD_FORMATS, type MdChange, type MdFormat } from './markdownEdit';
