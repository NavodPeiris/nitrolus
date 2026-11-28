/**
 * The names a scene-kit page and its host agree on. Set once per page by the
 * injected runtime (`install(names)`), and by the validator and prompts on
 * the server, so a product can keep its own names.
 */
export type KitNames = {
  /** The page's kit API, `window.<global>` (e.g. `Kit.present(stage)`). */
  global: string;
  /** The runtime prefix: the scene block `#<prefix>-scenes`, the 3D opt-in
   * `<meta name="<prefix>-kit">` and the theme variables `--<prefix>-*`. */
  prefix: string;
  /** The message namespace shared with the viewer (`<namespace>:playback`). */
  namespace: string;
  /** The theme layer's API, `window.<themeGlobal>` (`color`, `onThemeChange`). */
  themeGlobal: string;
};

export const DEFAULT_KIT_NAMES: KitNames = { global: 'Kit', prefix: 'nl', namespace: 'nitrolus-artifact', themeGlobal: 'Artifact' };

/** The id of a page's scene script. */
export const scenesId = (names: Pick<KitNames, 'prefix'>) => `${names.prefix}-scenes`;
