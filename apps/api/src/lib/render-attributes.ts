import { resolveRenderAttributes, safeNormalizeRenderConfig, stripSoftDefault } from '@asciidocollab/shared';
import type { RenderConfigData } from '@asciidocollab/domain';

/** Nothing set, for a configuration that no longer passes the current schema. */
const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

/**
 * The attributes a saved render configuration hands the renderer, so the server decides conditional
 * regions and resolves image targets with the same values the preview renders with.
 *
 * @param config - The saved render configuration.
 * @returns Lowercase attribute name → value, without the soft-default `@`; empty for a configuration
 *   the current schema rejects.
 */
export function renderAttributesOf(config: RenderConfigData): ReadonlyMap<string, string> {
  const parsed = safeNormalizeRenderConfig(config);
  if (!parsed.success) return NO_ATTRIBUTES;
  const { attributes } = resolveRenderAttributes(parsed.data);
  return new Map(Object.entries(attributes).map(([name, value]) => [name, stripSoftDefault(value)]));
}
