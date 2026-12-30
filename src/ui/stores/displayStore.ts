import { createStore } from './createStore';
import type { ModelId } from '../../domain/models/ModelRecord';
import {
  SHOW_ALL,
  sameTarget,
  withoutModel,
  type DisplayRule,
  type DisplayTarget
} from '../viewer/displayRule';
import type {
  ColorByMode,
  ColorLegendItem,
  ColorSchemeResult
} from '../viewer/colorByProperty';

export type ColorOverrideKind =
  | 'compare'
  | 'clash'
  | 'plugin'
  | 'selection-set'
  | 'qto-qa'
  | 'schedule-4d'
  | 'budget-item'
  | null;

export interface DisplayState {
  displayRule: DisplayRule;
  colorByMode: ColorByMode;
  colorByPropName: string;
  colorLegend: ColorLegendItem[];
  availableColorProps: string[];
  compareColorScheme: ColorSchemeResult | null;
  colorOverrideMode: ColorOverrideKind;
}

interface SavedColorState {
  mode: ColorByMode;
  propName: string;
  bcfColors: Map<ModelId, Map<number, number>>;
}

function initialDisplayState(): DisplayState {
  return {
    displayRule: SHOW_ALL,
    colorByMode: 'none',
    colorByPropName: 'Name',
    colorLegend: [],
    availableColorProps: [],
    compareColorScheme: null,
    colorOverrideMode: null
  };
}

function cloneColorMaps(
  source: ReadonlyMap<ModelId, Map<number, number>>
): Map<ModelId, Map<number, number>> {
  return new Map([...source.entries()].map(([id, map]) => [id, new Map(map)]));
}

/**
 * Visibility rules, ghost mode, property coloring, and compare/clash/BCF color overrides (U0).
 */
export function createDisplayStore() {
  const store = createStore<DisplayState>(initialDisplayState);
  let prevColorState: SavedColorState | null = null;
  let activeColorsByModel = new Map<ModelId, Map<number, number>>();
  let bcfColorsByModel = new Map<ModelId, Map<number, number>>();

  return {
    ...store,

    getActiveColorsByModel(): Map<ModelId, Map<number, number>> {
      return activeColorsByModel;
    },

    setActiveColorsByModel(next: Map<ModelId, Map<number, number>>): void {
      activeColorsByModel = next;
    },

    getBcfColorsByModel(): Map<ModelId, Map<number, number>> {
      return bcfColorsByModel;
    },

    setBcfColorsByModel(next: Map<ModelId, Map<number, number>>): void {
      bcfColorsByModel = next;
    },

    clearBcfColors(): void {
      bcfColorsByModel.clear();
    },

    setDisplayRule(updater: DisplayRule | ((prev: DisplayRule) => DisplayRule)): void {
      store.setState((prev) => ({
        ...prev,
        displayRule: typeof updater === 'function' ? updater(prev.displayRule) : updater
      }));
    },

    isolate(target: DisplayTarget): void {
      store.setState((prev) => ({
        ...prev,
        displayRule: { ...prev.displayRule, isolate: target }
      }));
    },

    hide(target: DisplayTarget): void {
      store.setState((prev) => {
        if (prev.displayRule.hidden.some((h) => sameTarget(h, target))) {
          return prev;
        }
        return {
          ...prev,
          displayRule: {
            ...prev.displayRule,
            hidden: [...prev.displayRule.hidden, target]
          }
        };
      });
    },

    toggleGhost(): void {
      store.setState((prev) => ({
        ...prev,
        displayRule: { ...prev.displayRule, ghost: !prev.displayRule.ghost }
      }));
    },

    showAll(): void {
      store.setState((prev) => ({
        ...prev,
        displayRule: { ...SHOW_ALL, ghost: prev.displayRule.ghost }
      }));
    },

    setColorLegend(colorLegend: ColorLegendItem[]): void {
      if (colorLegend.length === 0 && store.getState().colorLegend.length === 0) return;
      store.setState({ colorLegend });
    },

    setAvailableColorProps(availableColorProps: string[]): void {
      store.setState({ availableColorProps });
    },

    setColorByPropName(colorByPropName: string): void {
      store.setState({ colorByPropName });
    },

    changeColorByMode(nextMode: ColorByMode): void {
      bcfColorsByModel.clear();
      prevColorState = null;
      store.setState({
        compareColorScheme: null,
        colorOverrideMode: null,
        colorByMode: nextMode
      });
    },

    applyColorOverride(
      scheme: ColorSchemeResult,
      kind: Exclude<ColorOverrideKind, null> = 'compare'
    ): void {
      const current = store.getState();
      if (prevColorState === null) {
        prevColorState = {
          mode: current.colorByMode,
          propName: current.colorByPropName,
          bcfColors: cloneColorMaps(bcfColorsByModel)
        };
      }
      store.setState({
        compareColorScheme: scheme,
        colorOverrideMode: kind
      });
    },

    clearColorOverride(): void {
      const saved = prevColorState;
      prevColorState = null;
      if (saved) {
        bcfColorsByModel = saved.bcfColors;
        store.setState({
          compareColorScheme: null,
          colorOverrideMode: null,
          colorByPropName: saved.propName,
          colorByMode: saved.mode
        });
      } else {
        store.setState({
          compareColorScheme: null,
          colorOverrideMode: null
        });
      }
    },

    applyBcfColors(colorsByModel: Map<ModelId, Map<number, number>>): void {
      bcfColorsByModel = colorsByModel;
      activeColorsByModel = colorsByModel;
      prevColorState = null;
      store.setState({
        compareColorScheme: null,
        colorOverrideMode: null,
        colorByMode: 'none',
        colorLegend: []
      });
    },

    forgetModel(modelId: ModelId): void {
      activeColorsByModel.delete(modelId);
      bcfColorsByModel.delete(modelId);
      store.setState((prev) => ({
        ...prev,
        displayRule: withoutModel(prev.displayRule, modelId)
      }));
    },

    resetForEmptyScene(): void {
      prevColorState = null;
      activeColorsByModel.clear();
      bcfColorsByModel.clear();
      store.setState({
        colorByMode: 'none',
        colorLegend: [],
        compareColorScheme: null,
        colorOverrideMode: null
      });
    },

    clearAll(): void {
      prevColorState = null;
      activeColorsByModel.clear();
      bcfColorsByModel.clear();
      store.reset();
    }
  };
}

export type DisplayStore = ReturnType<typeof createDisplayStore>;

export const displayStore = createDisplayStore();
