/** Browser-safe helpers for stored OpenUI pages. */

export const openuiRuntimeVersion = (version: number) => `openui:${version}`;
export const isOpenUIRuntime = (runtimeVersion: string | undefined) => !!runtimeVersion && /^openui:\d+$/.test(runtimeVersion);
export const OPENUI_PROGRAM_ELEMENT_ID = 'openui-program';

/** The program in a stored page. A bare program (older storage) is
 * returned as it is; bad JSON gives an empty program. */
export function programFromDocument(html: string): string {
  const match = new RegExp(`<script type="application/json" id="${OPENUI_PROGRAM_ELEMENT_ID}">([\\s\\S]*?)</script>`).exec(html);
  if (!match) return html;
  try {
    const value = JSON.parse(match[1]);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

