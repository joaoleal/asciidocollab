import { resolveRenderAttributes, safeNormalizeRenderConfig, stripSoftDefault } from '@asciidocollab/shared';
import type { RenderConfigData } from '@asciidocollab/domain';


/**
 * The attributes a saved render configuration hands the renderer, so the server decides conditional
 * regions and resolves image targets with the same values the preview renders with.
 *
 * @param config - The saved render configuration.
 * @returns Lowercase attribute name → value, without the soft-default `@`. A configuration the current
 *   schema rejects still sets its `imagesdir`, as the image resolution always read it.
 */
export function renderAttributesOf(config: RenderConfigData): ReadonlyMap<string, string> {
  const parsed = safeNormalizeRenderConfig(config);
  if (!parsed.success) {
    const imagesdir = config.imagesdir;
    return typeof imagesdir === 'string' && imagesdir.trim() !== '' ? new Map([['imagesdir', imagesdir.trim()]]) : new Map();
  }
  const { attributes } = resolveRenderAttributes(parsed.data);
  return new Map(Object.entries(attributes).map(([name, value]) => [name, stripSoftDefault(value)]));
}
