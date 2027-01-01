/**
 * Where the planner opens: docked under the 3D model or in its own window. The last choice is a
 * preference of this computer. No SolidJS (`test/t223-gantt-place-test.mjs`).
 */
export interface GanttPlace {
  where: 'docked' | 'window';
  /** Height of the docked planner in px; null until the user changes it. */
  height: number | null;
  /** The docked planner covers the model. */
  maximised: boolean;
  /** Where the budget opens. */
  budget: 'docked' | 'window';
}

/** Under this only the tabs and the bars of the planner are left. */
export const MIN_DOCK_HEIGHT = 245;
/** What is left to the viewer: enough for a 3D view above the GIS map. */
export const MIN_VIEWER_HEIGHT = 240;

const KEY = 'gubim-gantt-place';

export function cleanPlace(raw: unknown): GanttPlace {
  const saved = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof GanttPlace, unknown>>;
  const { height } = saved;
  return {
    where: saved.where === 'window' ? 'window' : 'docked',
    height: typeof height === 'number' && height >= MIN_DOCK_HEIGHT ? Math.round(height) : null,
    maximised: saved.maximised === true,
    budget: saved.budget === 'window' ? 'window' : 'docked'
  };
}

/** `available`: the height that the viewer and the planner share. */
export function clampDockHeight(height: number, available: number): number {
  return Math.round(Math.max(MIN_DOCK_HEIGHT, Math.min(height, available - MIN_VIEWER_HEIGHT)));
}

/** Under the model, the bars of the budget would leave less than some four rows of its table: they take more lines in a narrow window. */
export const tooSmallToDock = (width: number, height: number): boolean => height < (width < 1000 ? 720 : 560);

/** Storage may be blocked: the choice then lasts until the page closes. */
export function loadPlace(): GanttPlace {
  try {
    return cleanPlace(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return cleanPlace(null);
  }
}

export function savePlace(place: GanttPlace): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // See `loadPlace`.
  }
}
