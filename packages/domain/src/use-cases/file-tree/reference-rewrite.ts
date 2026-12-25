import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { FilePath } from '../../value-objects/files/file-path';
import { FileNode } from '../../entities/file-node';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectRepository } from '../../ports/project/project.repository';
import { ProjectRenderConfigRepository } from '../../ports/project/project-render-config.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { CollaborativeContentEditor } from '../../ports/storage/collaborative-content-editor';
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
  substitutePathAttributes,
} from '@asciidocollab/asciidoc-core';
import { imageTargetFor, resolveImageTarget } from '../../services/asciidoc-path';
import { projectInheritedScopes } from '../content/project-inherited-attributes';
import { projectRenderOptions, type RenderAttributesOf } from '../content/project-render-options';
import { resolveFileContent, liveContentDeps } from '../content/live-content';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import { resolveSandboxedPath, type SandboxedPathResult } from '../../value-objects/files/sandboxed-path';
import { relativeProjectPath } from '../../value-objects/files/relative-project-path';
import { rangeOfName } from '../content/name-range';
import { rewriteFile, type RewriteFileDeps } from '../content/rewrite-file';
import { FoundPlaces, PlacedEdit } from '../content/same-text-places';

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

export type { RenderAttributesOf } from '../content/project-render-options';

/** A reference that names a file: everything but an attribute reference. */
type PathReference = Reference & { kind: 'xref' | 'include' | 'image' };

/** No attributes of the document's own, so only Asciidoctor's built-in character attributes apply. */
const NO_DOCUMENT_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

/** An attribute reference, which makes a target a template the rewrite cannot keep. */
const ATTRIBUTE_REFERENCE = /\{[A-Za-z0-9][\w-]*\}/;

/** The path in a reference's target, without the `#fragment` of a cross reference; `''` when it names no file. */
function pathPartOf(reference: Reference): string {
  if (reference.kind === 'include' || reference.kind === 'image') return reference.target;
  // xref: `path.adoc#frag`, `#frag` (same file), or a bare `id` (same file).
  const hashIndex = reference.target.indexOf('#');
  const path = hashIndex === -1 ? reference.target : reference.target.slice(0, hashIndex);
  // Only a target that looks like a path (has an extension or a directory separator) is a
  // cross-file reference; a bare `<<intro>>` is a same-file anchor and must be left alone.
  return path.includes('/') || path.includes('.') ? path : '';
}

/**
 * How many lines of included files the scope walks of one rewrite read, plus included events they
 * replay, between them. The walks run on the request's thread, so this caps how long one rename can
 * hold it (about a tenth of a second, and again each time someone types in a file before it is rewritten). Ample for a large book, whose parts are read once and mostly hold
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

/** A reference that was left as it was, now pointing nowhere. */
export interface ReferenceWarning {
  /** Project-relative path of the file that holds the reference. */
  readonly path: string;
  /** Why it was left, one sentence that names the file. */
  readonly message: string;
}

/**
 * Rewrite `include::`/`image::`/`xref:` targets across the project after one or
 * more files change path, so the references keep resolving. Only
 * targets that resolve (sandbox-confined) to a changed path are touched. An include or xref target is
 * relative to the referencing file; an image target is relative to the project root plus the
 * `:imagesdir:` in effect at the macro, as Asciidoctor resolves it: the project's render option, then
 * what the main file and the includers set above the include, then the file's own lines above the
 * macro. In a file that itself changed its path, an include or xref still means what it meant where the
 * file was. A reference that cannot be safely rewritten is reported as a warning rather than silently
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
): Promise<{ rewrittenFiles: number; warnings: ReferenceWarning[] }> {
  if (pathChanges.size === 0) return { rewrittenFiles: 0, warnings: [] };

  const nodes = await deps.fileNodeRepo.findByProjectId(projectId);
  const documents = nodes.filter((node) => node.type.value === 'file' && isAsciiDocumentFileName(node.name));
  let rewrittenFiles = 0;
  const warnings: ReferenceWarning[] = [];
  const previousPaths = new Map([...pathChanges].map(([before, after]) => [after, before]));
  const filePaths = new Set(nodes.filter((node) => node.type.value === 'file').map((node) => stripLeadingSlash(node.path.value)));

  // Read each file's CURRENT content for the scan: live Yjs content for a file open in a collab
  // room (so an unsaved reference is still found), else the file store. Built once, reused per file.
  const contentDeps: RewriteFileDeps = {
    ...liveContentDeps({
      fileStore: deps.fileStore,
      ...(deps.documentRepo && { documentRepo: deps.documentRepo }),
      ...(deps.collaborativeContentReader && { collaborativeContentReader: deps.collaborativeContentReader }),
      ...(deps.logger && { logger: deps.logger }),
    }),
    ...(deps.collaborativeContentEditor && { collaborativeContentEditor: deps.collaborativeContentEditor }),
  };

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
  const projectSeed = await projectRenderOptions(deps.renderConfigRepo, deps.renderAttributes, projectId);
  const documentsScanned = scanned.map(({ node, content }) => ({ fileId: node.id.value, path: stripLeadingSlash(node.path.value), content }));
  const mainFileId = project?.mainFileNodeId?.value ?? null;
  const renders = [RENDER_INTRINSIC_ATTRIBUTES, PDF_RENDER_INTRINSIC_ATTRIBUTES]
    .map((intrinsics) => projectInheritedScopes(documentsScanned, mainFileId, projectSeed, intrinsics));
  // Each included part is parsed once for the whole rewrite, and all the first walks share one work budget,
  // so a project that includes large parts many times cannot hold the request for long.
  const parsedParts = new IncludedPartsCache(REWRITE_INCLUDED_WORK);

  for (const { node, ...file } of scanned) {
    const fromPath = stripLeadingSlash(node.path.value);
    const previousPath = previousPaths.get(fromPath) ?? fromPath;

    // The references to change in a text of this file, and those that can not be.
    const scan = (content: string, includedParts: IncludedPartsCache): FoundPlaces & { left: ReferenceWarning[] } => {
      const left: ReferenceWarning[] = [];
      const references = extractReferences(node.id.value, content)
        .filter((reference): reference is PathReference => reference.kind !== 'attributeRef');
      // Only an image target resolves against the attributes in effect at it.
      const images = references.filter((reference) => reference.kind === 'image');
      const positionsPerRender = renders.map((inherited) =>
        resolveRenderedPositionsAt(content, images.map((reference) => reference.range.from), {
          projectDefaults: projectSeed,
          inherited: inherited.attributes.get(node.id.value) ?? NO_DOCUMENT_ATTRIBUTES,
          inheritedUnsets: inherited.unsets.get(node.id.value),
          includes: { ...inherited.includesOf(node.id.value), parsedParts: includedParts },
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

      const edits: PlacedEdit[] = [];
      for (const reference of references) {
        const pathPart = pathPartOf(reference);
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
            left.push({ path: fromPath, message: `${fromPath} still refers to "${pathPart}": it includes too much to work out which images folder applies there.` });
          }
          continue;
        }
        const scope = scopes.find((candidate) => {
          const target = resolveImageTarget(spelled, candidate);
          return target.ok && pathChanges.has(target.path);
        }) ?? scopes[0];
        const resolveTarget = (target: string, from = fromPath) => {
          if (reference.kind === 'image') return resolveImageTarget(target, scope);
          // An include Asciidoctor reads as a URL (`ch:one.adoc`) names no file; a cross reference is a path.
          if (reference.kind === 'include' && readsAsUri(target)) return URI_TARGET;
          return resolveSandboxedPath(from, target);
        };
        const now = resolveTarget(spelled);
        // In a file that moved, the target was written for the folder it was in; one that named nothing
        // there is read where the file is now.
        const meant = resolveTarget(spelled, previousPath);
        const resolved = meant.ok && (pathChanges.has(meant.path) || filePaths.has(meant.path)) ? meant : now;
        if (!resolved.ok) continue; // out-of-sandbox / unresolvable: not ours to touch
        const newRelative = pathChanges.get(resolved.path);
        if (newRelative === undefined) continue; // does not point at a changed file
        if (now.ok && now.path === newRelative) continue; // moved along with the file that names it

        const slice = content.slice(reference.range.from, reference.range.to);
        const unescaped = reference.kind === 'image'
          ? imageTargetFor(newRelative, scope)
          : relativeProjectPath(fromPath, newRelative);
        if (unescaped === null) {
          left.push({ path: fromPath, message: `${fromPath} still refers to "${pathPart}": its images folder is outside the project.` });
          continue;
        }
        // Escape what this kind of reference cannot hold (`[` ends every macro target, `#` starts an
        // xref's anchor), so every reader takes the new target back as the new file.
        const written = referenceTargetFor(unescaped, referenceFormOf(reference.kind, slice.trimStart()));
        if (!written.ok) {
          left.push({ path: fromPath, message: `${fromPath} still refers to "${pathPart}": ${written.reason}.` });
          continue;
        }
        const newTarget = written.target;
        // Refuse to write a target that would not resolve back to the new location.
        const verification = resolveTarget(newTarget);
        if (!verification.ok || verification.path !== newRelative) {
          left.push({ path: fromPath, message: `${fromPath} still refers to "${pathPart}": no reference written there resolves to the new location.` });
          continue;
        }
        if (reference.kind === 'image' && !everyRenderFollows(spelled, newTarget, scopes, pathChanges, filePaths)) {
          left.push({ path: fromPath, message: `${fromPath} still refers to "${pathPart}": the HTML and PDF renders read it from different folders, and no one target follows the rename in both.` });
          continue;
        }

        const place = rangeOfName(content, reference.range, pathPart);
        if (place !== null && newTarget !== pathPart) edits.push({ ...place, insert: newTarget, place: reference.range });
      }
      // The same target below another `:imagesdir:` names another image.
      const changed = new Set(edits.map(({ place }) => place.from));
      const others = images.map(({ range }) => range).filter(({ from }) => !changed.has(from));
      return { edits, others, left };
    };

    let latest = scan(file.content, parsedParts);
    if (latest.edits.length === 0) {
      warnings.push(...latest.left);
      continue;
    }
    // A file that is a collaborative document is changed through its live text and saved by the
    // collaboration server; any other is written directly.
    const outcome = await rewriteFile(contentDeps, projectId, {
      node,
      scanned: file,
      places: latest,
      scan: (content) => {
        // Work of its own: someone typing in this file must not use up what the files below need.
        latest = scan(content, new IncludedPartsCache(REWRITE_INCLUDED_WORK));
        return latest;
      },
    });
    warnings.push(...latest.left);
    if (outcome.kind === 'left') {
      warnings.push({ path: fromPath, message: `Could not rewrite the references in ${fromPath}: ${outcome.reason}.` });
      continue;
    }
    // A reference that someone removed meanwhile gets no warning, as a warning is taken for one still at the old path.
    if (outcome.typedIn > 0) warnings.push({ path: fromPath, message: `${fromPath} may still refer to the old path: someone was typing in a reference to it.` });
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
async function collectFolderFilePathChanges(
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
  projectRepo: Pick<ProjectRepository, 'findById' | 'save'>,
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
