import type { PreviewStyleValue, ToolbarRowsValue } from '@asciidocollab/primitives';

/** DTO representing a user's editor preferences, returned by the API. */
export interface EditorPreferencesDto {
  /** Font size in pixels. */
  fontSize: number;
  /** Editor colour theme identifier. */
  theme: 'default' | 'high-contrast' | 'dracula' | 'tomorrow' | 'espresso';
  /** When true, the preview panel scrolls to track the editor scroll position. */
  scrollSyncEnabled: boolean;
  /** When true, the editor wraps long lines. Defaults to true. */
  softWrap?: boolean;
  /** Preview rendering style token. Defaults to 'print'. */
  previewStyle?: PreviewStyleValue;
  /** When false, spellcheck is disabled. The language is a project-level setting. Defaults to true. */
  spellcheckEnabled?: boolean;
  /** When true, the editor shows the document text-preview (minimap). Defaults to false. */
  minimapEnabled?: boolean;
  /**
   * When true, a git commit authored by this user records a privacy-preserving email instead of
   * the user's real account email. Defaults to false.
   */
  privateCommitEmail?: boolean;
  /** How many rows the editor's toolbar ribbon occupies, 1 or 2. Defaults to 2. */
  toolbarRows?: ToolbarRowsValue;
}

/**
 * Selectable spellcheck/document languages — the dictionary-backed set (mirrors the domain's
 * SPELLCHECK_LANGUAGES). The spellcheck language is configured per project, not per user.
 */
export type SpellcheckLanguageDto =
  | 'en' | 'es' | 'fr' | 'pt' | 'de' | 'it' | 'uk' | 'pl' | 'tr';
