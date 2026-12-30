/** The side panels' tabs and the dock's tool, as a session saves and restores them. */

/** In the order of the rail. */
export const LEFT_TABS = ['models', 'tree', 'search', 'compare', 'clash', 'gis'] as const;

export type LeftTabId = (typeof LEFT_TABS)[number];

export type RightTabId = 'props' | 'qto' | 'schedule4d' | 'dxf' | 'ids' | 'bcf' | `plugin:${string}`;

/** The tool open in the bottom dock. */
export type DockToolId = 'display' | 'section' | 'measure' | 'color' | 'views' | null;
