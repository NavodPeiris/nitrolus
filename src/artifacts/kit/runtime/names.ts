/** The page's names, set by `install` before anything renders. */
import { DEFAULT_KIT_NAMES, type KitNames } from '../core/names.js';

export const names: KitNames = { ...DEFAULT_KIT_NAMES };

export function setNames(given: Partial<KitNames> | undefined) {
  for (const key of Object.keys(names) as (keyof KitNames)[]) {
    const value = given?.[key];
    if (typeof value === 'string' && /^[A-Za-z_$][\w$-]*$/.test(value)) names[key] = value;
  }
}

/** A theme variable, e.g. `themeVar('chart-1')` is `var(--nl-chart-1)`. */
export const themeVar = (token: string) => `var(--${names.prefix}-${token})`;
/** A theme token's name, e.g. `--nl-text`. */
export const themeToken = (token: string) => `--${names.prefix}-${token}`;
