import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { FileNode } from '../../entities/file-node';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectRepository } from '../../ports/project/project.repository';
import { ProjectRenderConfigRepository } from '../../ports/project/project-render-config.repository';
import type { RenderConfigData } from '../../entities/project-render-config';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { CollaborativeContentEditor, ContentReplacement } from '../../ports/storage/collaborative-content-editor';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { Logger } from '../../ports/observability/logger';
import { Reference } from '../../types/asciidoc';
import {
  extractReferences,
  readsAsUri,
  referenceFormOf,
  referenceTargetFor,
  resolveRenderedPositionsAt,
  RENDER_INTRINSIC_ATTRIBUTES,
  PDF_RENDER_INTRINSIC_ATTRIBUTES,
  IncludedPartsCache,
  restoreLineEndings,
  substitutePathAttributes,
} from '@asciidocollab/asciidoc-core';
import { imageTargetFor, resolveImageTarget } from '../../services/asciidoc-path';
import { projectInheritedScopes } from '../content/project-inherited-attributes';
import { resolveFileContent, liveContentDeps } from '../content/live-content';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import { resolveSandboxedPath, type SandboxedPathResult } from '../../value-objects/files/sandboxed-path';
import { relativeProjectPath } from '../../value-objects/files/relative-project-path';
import { dedupeReplacements } from '../content/content-replacements';

/** What an include of a target Asciidoctor reads as a URL resolves to: no project file. */
const URI_TARGET: SandboxedPathResult = { ok: false, reason: 'remote' };

/** Strip leading slashes so a `/docs/a.adoc` FilePath becomes the sandbox-relative `docs/a.adoc`. */
export function stripLeadingSlash(path: string): string {
  return path.replace(/^\/+/, '');
}

/**
 * Build the old → new project-relative path map for a node that moved/renamed
 * from `fileNode.path` to `newPath` — a single entry for a file, or every
 * descendant file for a folder. Must be called BEFORE the path cascade so the
 * descendants still carry their old paths. Shared by move and rename.
 *
 * @param fileNodeRepo - Repository used to enumerate folder descendants.
 * @param fileNode - The node being moved/renamed (with its current path).
 * @param newPath - The node's destination path.
 * @returns Map of old → new project-relative (no leading slash) file paths.
 */
export async function capturePathChanges(
  fileNodeRepo: FileNodeRepository,
  fileNode: FileNode,
  newPath: FilePath,
): Promise<Map<string, string>> {
  if (fileNode.type.value === 'folder') {
    return collectFolderFilePathChanges(fileNodeRepo, fileNode.id, fileNode.path.value + '/', newPath.value + '/');
  }
  return new Map([[stripLeadingSlash(fileNode.path.value), stripLeadingSlash(newPath.value)]]);
}

/** Dependencies the cross-file reference rewrite needs, all injected at the composition root. */
export interface ReferenceRewriteDeps {
  /** Lists the project's file nodes to scan for references. */
  fileNodeRepo: FileNodeRepository;
  /** Reads/writes the persisted file content being rewritten. */
  fileStore: ProjectFileStore;
  /**
   * Optional: resolves a file node's collaborative {@link Document}. When provided together with
   * {@link collaborativeContentEditor}, a referencing file that has a Document is rewritten through
   * the Yjs source of truth instead of the file store (avoiding the live-clobber bug).
   */
  documentRepo?: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Optional: applies the rewrite to a document's live Yjs content (source of truth). */
  collaborativeContentEditor?: CollaborativeContentEditor;
  /**
   * Optional: reads the live Yjs content of an open referencing file. When supplied (with
   * {@link documentRepo}), the SCAN reads that live content — exactly what the editor shows —
   * instead of the possibly-stale file store, so a reference the user just typed but has not saved
   * is still found and rewritten. Mirrors the symbol-rename scan (see {@link resolveFileContent}).
   */
  collaborativeContentReader?: CollaborativeContentReader;
  /** Optional logger for live-read fallbacks. */
  logger?: Logger;
  /**
   * Optional: supplies the project's main file, whose `:imagesdir:` (and any set above an include)
   * reaches the files it includes, so an image reference in an included file resolves as rendered.
   */
  projectRepo?: Pick<ProjectRepository, 'findById'>;
  /** Optional: supplies the project's render options, the defaults a document can override. */
  renderConfigRepo?: Pick<ProjectRenderConfigRepository, 'findByProjectId'>;
  /**
   * Optional: the attributes a saved render configuration sets, as the renderer receives them (lowercase
   * name → value, without the soft-default `@`). Without it only the `imagesdir` option counts.
   */
  renderAttributes?: RenderAttributesOf;
}

/**
 * Turns a saved render configuration into the attributes it sets.
 *
 * @param config - The saved render configuration.
 * @returns Lowercase attribute name → value, without the soft-default `@`.
 */
export type RenderAttributesOf = (config: RenderConfigData) => ReadonlyMap<string, string>;

/** A reference edit located by offset within its file, with the literal text it replaces. */
interface ReferenceEdit {
  from: number;
  to: number;
  find: string;
  replacement: string;
}

/** Collapse edits to a unique find→replace map (a reference macro may appear more than once). */
function toReplacements(edits: ReferenceEdit[]): ContentReplacement[] {
  return dedupeReplacements(edits.map((edit) => ({ find: edit.find, replace: edit.replacement })));
}

/** A reference that names a file: everything but an attribute reference. */
type PathReference = Reference & { kind: 'xref' | 'include' | 'image' };

/** No attributes of the document's own, so only Asciidoctor's built-in character attributes apply. */
const NO_DOCUMENT_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

/** An attribute reference, which makes a target a template the rewrite cannot keep. */
const ATTRIBUTE_REFERENCE = /\{[A-Za-z0-9][\w-]*\}/;

/**
 * The attributes every document starts from before its own lines and its includers: the project's
 * render options, which conditional regions, include targets and image targets read. They reach the
 * renderer as defaults a document's own entries replace.
 */
async function projectAttributeSeed(
  deps: ReferenceRewriteDeps,
  projectId: ProjectId,
): Promise<ReadonlyMap<string, string>> {
  const config = await deps.renderConfigRepo?.findByProjectId(projectId);
  if (config === null || config === undefined) return NO_DOCUMENT_ATTRIBUTES;
  if (deps.renderAttributes !== undefined) return deps.renderAttributes(config.config);
  const imagesdir = config.config.imagesdir;
  if (typeof imagesdir !== 'string' || imagesdir.trim() === '') return NO_DOCUMENT_ATTRIBUTES;
  return new Map([['imagesdir', imagesdir.trim()]]);
}

/** Split a reference target into its path part and optional `#fragment` (xref only). */
function splitTarget(reference: Reference): { pathPart: string; fragment?: string } {
  if (reference.kind === 'include' || reference.kind === 'image') {
    return { pathPart: reference.target };
  }
  // xref: `path.adoc#frag`, `#frag` (same file), or a bare `id` (same file).
  const hashIndex = reference.target.indexOf('#');
  const left = hashIndex === -1 ? reference.target : reference.target.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? undefined : reference.target.slice(hashIndex + 1);
  // Only a target that looks like a path (has an extension or a directory separator) is a
  // cross-file reference; a bare `<<intro>>` is a same-file anchor and must be left alone.
  if (left === '' || (!left.includes('/') && !left.includes('.'))) return { pathPart: '' };
  return { pathPart: left, fragment };
}

/**
 * How many lines of included files the scope walks of one rewrite read, plus included events they
 * replay, between them. The walks run on the request's thread, so this caps how long one rename can
 * hold it (about a tenth of a second). Ample for a large book, whose parts are read once and mostly hold
 * text rather than attribute entries; past it, includes stop applying and the rename warns instead.
 */
const REWRITE_INCLUDED_WORK = 1_000_000;

/**
 * Whether some `imagesdir` could point an image target at a file the rename changes. Used when the walk
 * could not follow an include above the macro: what that include sets is unknown, so any folder may sit
 * in front of the target, and `..` segments may climb out of it.
 */
function anyFolderReaches(target: string, pathChanges: ReadonlyMap<string, string>): boolean {
  if (readsAsUri(target)) return false;
  // Whatever comes before the last `..` climbs into the unknown folder; only what follows it is known.
  const segments = target.split('/');
  const tail = segments.slice(segments.lastIndexOf('..') + 1).filter((segment) => segment !== '' && segment !== '.').join('/');
  if (tail === '') return false;
  return [...pathChanges.keys()].some((path) => path === tail || path.endsWith(`/${tail}`));
}

/**
 * Whether a rewritten image target still names, in every render, the file that render read before the
 * rename (at its new path when the rename moved it). Renders that resolve the macro against different
 * `imagesdir` values can disagree, and a target that follows the rename in one must not break the other.
 * A render whose old target names no file in the project showed no picture, so it has nothing to lose.
 */
function everyRenderFollows(
  before: string,
  after: string,
  scopes: readonly ReadonlyMap<string, string>[],
  pathChanges: ReadonlyMap<string, string>,
  filePaths: ReadonlySet<string>,
): boolean {
  return scopes.every((scope) => {
    const was = resolveImageTarget(before, scope);
    if (!was.ok || (!filePaths.has(was.path) && !pathChanges.has(was.path))) return true;
    const now = resolveImageTarget(after, scope);
    return now.ok && now.path === (pathChanges.get(was.path) ?? was.path);
  });
}

/**
 * Rewrite `include::`/`image::`/`xref:` targets across the project after one or
 * more files change path, so the references keep resolving. Only
 * targets that resolve (sandbox-confined) to a changed path are touched. An include or xref target is
 * relative to the referencing file; an image target is relative to the project root plus the
 * `:imagesdir:` in effect at the macro, as Asciidoctor resolves it: the project's render option, then
 * what the main file and the includers set above the include, then the file's own lines above the
 * macro. A reference that cannot be safely rewritten is reported as a warning rather than silently
 * broken.
 *
 * @param deps - Injected repositories and file store.
 * @param projectId - The project whose files are scanned.
 * @param pathChanges - Map of old → new project-relative (no leading slash) paths.
 * @returns The number of files rewritten and any unresolved-reference warnings.
 */
export async function rewriteReferencesForPathChanges(
  deps: ReferenceRewriteDeps,
  projectId: ProjectId,
  pathChanges: Map<string, string>,
): Promise<{ rewrittenFiles: number; warnings: string[] }> {
  if (pathChanges.size === 0) return { rewrittenFiles: 0, warnings: [] };

  const nodes = await deps.fileNodeRepo.findByProjectId(projectId);
  const documents = nodes.filter((node) => node.type.value === 'file' && isAsciiDocumentFileName(node.name));
  let rewrittenFiles = 0;
  const warnings: string[] = [];
  const filePaths = new Set(nodes.filter((node) => node.type.value === 'file').map((node) => stripLeadingSlash(node.path.value)));

  // Read each file's CURRENT content for the scan: live Yjs content for a file open in a collab
  // room (so an unsaved reference is still found), else the file store. Built once, reused per file.
  const contentDeps = liveContentDeps({
    fileStore: deps.fileStore,
    ...(deps.documentRepo && { documentRepo: deps.documentRepo }),
    ...(deps.collaborativeContentReader && { collaborativeContentReader: deps.collaborativeContentReader }),
    ...(deps.logger && { logger: deps.logger }),
  });

  const scanned = [];
  for (const node of documents) {
    const resolved = await resolveFileContent(contentDeps, projectId, node);
    if (resolved) scanned.push({ node, ...resolved });
  }

  // What each document inherits from the main file and its includers, so an `:imagesdir:` set above an
  // include applies to the images in the included file, as it does when the project is rendered. The
  // HTML and PDF renders take different `ifdef::backend-…[]` branches, and an image either of them shows
  // is kept up to date, so both are asked.
  const project = await deps.projectRepo?.findById(projectId);
  const projectSeed = await projectAttributeSeed(deps, projectId);
  const documentsScanned = scanned.map(({ node, content }) => ({ fileId: node.id.value, path: stripLeadingSlash(node.path.value), content }));
  const mainFileId = project?.mainFileNodeId?.value ?? null;
  const renders = [RENDER_INTRINSIC_ATTRIBUTES, PDF_RENDER_INTRINSIC_ATTRIBUTES]
    .map((intrinsics) => projectInheritedScopes(documentsScanned, mainFileId, projectSeed, intrinsics));
  // Each included part is parsed once for the whole rewrite, and all the walks share one work budget,
  // so a project that includes large parts many times cannot hold the request for long.
  const parsedParts = new IncludedPartsCache(REWRITE_INCLUDED_WORK);

  for (const { node, content, original, document } of scanned) {
    const fromPath = stripLeadingSlash(node.path.value);

    const references = extractReferences(node.id.value, content)
      .filter((reference): reference is PathReference => reference.kind !== 'attributeRef');
    // Only an image target resolves against the attributes in effect at it.
    const images = references.filter((reference) => reference.kind === 'image');
    const positionsPerRender = renders.map((inherited) =>
      resolveRenderedPositionsAt(content, images.map((reference) => reference.range.from), {
        projectDefaults: projectSeed,
        inherited: inherited.attributes.get(node.id.value) ?? NO_DOCUMENT_ATTRIBUTES,
        inheritedUnsets: inherited.unsets.get(node.id.value),
        includes: { ...inherited.includesOf(node.id.value), parsedParts },
      }));
    // The scopes of the renders that show each image, which needs the render to reach this document
    // from the main file and its regions to keep the macro; every render's, for one that none shows.
    const reached = renders.map((inherited) => mainFileId === null || inherited.attributes.has(node.id.value));
    const scopesOf = new Map(images.map((reference, index) => {
      const atImage = positionsPerRender.map((positions) => positions[index]);
      const shown = atImage.filter(({ rendered }, render) => rendered && reached[render]);
      const considered = shown.length > 0 ? shown : atImage;
      return [reference, { scopes: considered.map(({ scope }) => scope), complete: considered.every(({ complete }) => complete) }];
    }));

    const edits: ReferenceEdit[] = [];
    for (const reference of references) {
      const { pathPart, fragment } = splitTarget(reference);
      if (pathPart === '') continue;
      // A target with `{attr}` references is templated; we can't rewrite it to a literal
      // relative path without losing the variable, so leave it untouched on move/rename. The
      // built-in character attributes (`{startsb}`) are no variable: they only spell a character.
      const spelled = substitutePathAttributes(pathPart, NO_DOCUMENT_ATTRIBUTES);
      if (ATTRIBUTE_REFERENCE.test(spelled)) continue;

      // An image resolves from the project root plus the `:imagesdir:` in effect at the macro; an
      // include or xref from the referencing file's folder.
      // The HTML render's scope, unless only the PDF render's points the image at a changed file.
      const { scopes, complete } = scopesOf.get(reference) ?? { scopes: [projectSeed], complete: true };
      // Below an include the walk could not follow, the folder the image resolves against is unknown:
      // warn about any image some folder could point at a changed file, and touch none.
      if (!complete) {
        if (anyFolderReaches(spelled, pathChanges)) {
          warnings.push(`${fromPath} still refers to "${pathPart}": it includes too much to work out which images folder applies there.`);
        }
        continue;
      }
      const scope = scopes.find((candidate) => {
        const target = resolveImageTarget(spelled, candidate);
        return target.ok && pathChanges.has(target.path);
      }) ?? scopes[0];
      const resolveTarget = (target: string) => {
        if (reference.kind === 'image') return resolveImageTarget(target, scope);
        // An include Asciidoctor reads as a URL (`ch:one.adoc`) names no file; a cross reference is a path.
        if (reference.kind === 'include' && readsAsUri(target)) return URI_TARGET;
        return resolveSandboxedPath(fromPath, target);
      };
      const resolved = resolveTarget(spelled);
      if (!resolved.ok) continue; // out-of-sandbox / unresolvable: not ours to touch
      const newRelative = pathChanges.get(resolved.path);
      if (newRelative === undefined) continue; // does not point at a changed file

      const slice = content.slice(reference.range.from, reference.range.to);
      const unescaped = reference.kind === 'image'
        ? imageTargetFor(newRelative, scope)
        : relativeProjectPath(fromPath, newRelative);
      if (unescaped === null) {
        warnings.push(`${fromPath} still refers to "${pathPart}": its images folder is outside the project.`);
        continue;
      }
      // Escape what this kind of reference cannot hold (`[` ends every macro target, `#` starts an
      // xref's anchor), so every reader takes the new target back as the new file.
      const written = referenceTargetFor(unescaped, referenceFormOf(reference.kind, slice.trimStart()));
      if (!written.ok) {
        warnings.push(`${fromPath} still refers to "${pathPart}": ${written.reason}.`);
        continue;
      }
      const newTarget = written.target;
      // Refuse to write a target that would not resolve back to the new location.
      const verification = resolveTarget(newTarget);
      if (!verification.ok || verification.path !== newRelative) {
        warnings.push(`${fromPath} still refers to "${pathPart}": no reference written there resolves to the new location.`);
        continue;
      }
      if (reference.kind === 'image' && !everyRenderFollows(spelled, newTarget, scopes, pathChanges, filePaths)) {
        warnings.push(`${fromPath} still refers to "${pathPart}": the HTML and PDF renders read it from different folders, and no one target follows the rename in both.`);
        continue;
      }

      const oldRaw = fragment === undefined ? pathPart : `${pathPart}#${fragment}`;
      const newRaw = fragment === undefined ? newTarget : `${newTarget}#${fragment}`;
      // A function, so a `$` in a name is never read as a replacement pattern.
      const replacedSlice = slice.replace(oldRaw, () => newRaw);
      if (replacedSlice !== slice) {
        edits.push({ from: reference.range.from, to: reference.range.to, find: slice, replacement: replacedSlice });
      }
    }

    if (edits.length === 0) continue;

    // Source-of-truth routing: if the referencing file is a collaborative Document it may be open
    // for live editing, where the Yjs document — not the file store — is authoritative. Writing the
    // file store directly would be invisible to editors AND overwritten by the next Yjs writeback,
    // silently reverting the rewrite. Apply the edit through the collab editor instead; the file
    // store is then persisted by the collab server's normal writeback. Files without a Document
    // (never opened collaboratively) keep the direct file-store path. The Document was already
    // resolved by the content scan above (resolveFileContent), so no second lookup is needed.
    if (document && deps.collaborativeContentEditor) {
      const applied = await deps.collaborativeContentEditor.applyReplacements(
        projectId,
        document.yjsStateId,
        toReplacements(edits),
      );
      if (!applied.success) {
        // Do NOT fall back to a file-store write: if the room is live, the stale Y.Text would
        // overwrite it on the next writeback. Leave the reference untouched and warn instead.
        warnings.push(`Could not apply collaborative reference rewrite in ${fromPath}: ${applied.error.message}`);
        continue;
      }
      if (applied.value === 0) {
        // Transport succeeded but no occurrence matched the live Y.Text: it diverged from the
        // content we scanned. Report it rather than counting a rewrite that did not take effect.
        warnings.push(`No references rewritten in ${fromPath}: the live document diverged from the scan`);
        continue;
      }
      rewrittenFiles += 1;
      continue;
    }

    // Apply right-to-left so earlier offsets stay valid as later slices are spliced in.
    edits.sort((a, b) => b.from - a.from);
    let next = content;
    for (const edit of edits) next = next.slice(0, edit.from) + edit.replacement + next.slice(edit.to);
    await deps.fileStore.write(projectId, node.path, Buffer.from(restoreLineEndings(next, original), 'utf8'));
    rewrittenFiles += 1;
  }

  return { rewrittenFiles, warnings };
}

/**
 * Walk the descendants of a moved/renamed folder and build the old → new
 * project-relative path map for every FILE beneath it, so references to any of
 * them can be rewritten. Reads current (pre-cascade) paths from the repository.
 *
 * @param fileNodeRepo - Repository to enumerate descendants.
 * @param folderId - The folder being moved/renamed.
 * @param oldPrefix - The folder's current path with a trailing slash (e.g. `/a/`).
 * @param newPrefix - The folder's destination path with a trailing slash (e.g. `/b/`).
 * @returns Map of old → new project-relative (no leading slash) file paths.
 */
export async function collectFolderFilePathChanges(
  fileNodeRepo: FileNodeRepository,
  folderId: FileNodeId,
  oldPrefix: string,
  newPrefix: string,
): Promise<Map<string, string>> {
  const changes = new Map<string, string>();
  const walk = async (parentId: FileNodeId): Promise<void> => {
    for (const child of await fileNodeRepo.findByParentId(parentId)) {
      if (child.type.value === 'file') {
        const oldPath = child.path.value;
        const newPath = newPrefix + oldPath.slice(oldPrefix.length);
        changes.set(stripLeadingSlash(oldPath), stripLeadingSlash(newPath));
      } else {
        await walk(child.id);
      }
    }
  };
  await walk(folderId);
  return changes;
}

/**
 * Clear the project's configured main file when `predicate` matches the current
 * main file (a deleted / renamed-to-non-adoc main file must not be left
 * dangling). Resolution then falls back to current-file-only.
 *
 * @param projectRepo - Repository to load/persist the project.
 * @param projectId - The project to inspect.
 * @param predicate - True when the current main file should be cleared.
 * @returns True when the configuration was cleared, false otherwise.
 */
export async function clearMainFileIfMatches(
  projectRepo: ProjectRepository,
  projectId: ProjectId,
  predicate: (mainFileNodeId: FileNodeId) => boolean,
): Promise<boolean> {
  const project = await projectRepo.findById(projectId);
  if (!project || project.mainFileNodeId === null) return false;
  if (!predicate(project.mainFileNodeId)) return false;
  project.setMainFile(null);
  await projectRepo.save(project);
  return true;
}
