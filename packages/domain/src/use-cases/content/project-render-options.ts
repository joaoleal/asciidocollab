import { ProjectId } from '../../value-objects/ids/project-id';
import { ProjectRenderConfigRepository } from '../../ports/project/project-render-config.repository';
import type { RenderConfigData } from '../../entities/project-render-config';

/**
 * Turns a saved render configuration into the attributes it sets.
 *
 * @param config - The saved render configuration.
 * @returns Lowercase attribute name → value, without the soft-default `@`.
 */
export type RenderAttributesOf = (config: RenderConfigData) => ReadonlyMap<string, string>;

/** No render options: a project without a saved configuration. */
const NO_RENDER_OPTIONS: ReadonlyMap<string, string> = new Map();

/**
 * The attributes the project's render options set, which every document starts from before its own
 * lines and its includers, and which conditional regions, include targets and image targets read. They
 * reach the renderer as defaults a document's own entries replace.
 *
 * @param renderConfigRepo - Supplies the saved configuration; without it there are no options.
 * @param renderAttributes - Turns the configuration into attributes as the renderer receives them;
 *   without it only the `imagesdir` option counts.
 * @param projectId - The project whose options to read.
 * @returns Lowercase attribute name → value; empty when the project has none.
 */
export async function projectRenderOptions(
  renderConfigRepo: Pick<ProjectRenderConfigRepository, 'findByProjectId'> | undefined,
  renderAttributes: RenderAttributesOf | undefined,
  projectId: ProjectId,
): Promise<ReadonlyMap<string, string>> {
  const config = await renderConfigRepo?.findByProjectId(projectId);
  if (config === null || config === undefined) return NO_RENDER_OPTIONS;
  if (renderAttributes !== undefined) return renderAttributes(config.config);
  const imagesdir = config.config.imagesdir;
  if (typeof imagesdir !== 'string' || imagesdir.trim() === '') return NO_RENDER_OPTIONS;
  return new Map([['imagesdir', imagesdir.trim()]]);
}
