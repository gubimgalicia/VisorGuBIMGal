/** The side panels' tabs and the dock's tool, as a session saves and restores them. */

export type LeftTabId = 'models' | 'tree' | 'search' | 'compare' | 'clash';

export type RightTabId = 'props' | 'qto' | 'schedule4d' | 'dxf' | 'ids' | 'bcf' | `plugin:${string}`;

/** The tool open in the bottom dock. */
export type DockToolId = 'display' | 'section' | 'measure' | 'color' | 'views' | null;
