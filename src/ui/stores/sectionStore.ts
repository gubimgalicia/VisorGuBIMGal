import { createStore } from './createStore';
import { NO_SECTION, type SectionState } from '../viewer/section';

export type HeightPickTarget = 'top' | 'bottom' | null;

export interface PickedHeightEvent {
  target: 'top' | 'bottom';
  z: number;
  seq: number;
}

export interface SectionStoreState {
  section: SectionState;
  isPickingFace: boolean;
  heightPick: HeightPickTarget;
  pickedHeight: PickedHeightEvent | null;
}

function initialSectionStoreState(): SectionStoreState {
  return {
    section: NO_SECTION,
    isPickingFace: false,
    heightPick: null,
    pickedHeight: null
  };
}

/**
 * Shared 3D section-cut & 2D plan height-pick state (U0).
 * Shared between the 3D viewport dock and `SectionDxfPanel`.
 */
export function createSectionStore() {
  const store = createStore<SectionStoreState>(initialSectionStoreState);

  return {
    ...store,

    setSection(updater: SectionState | ((prev: SectionState) => SectionState)): void {
      store.setState((prev) => ({
        ...prev,
        section: typeof updater === 'function' ? updater(prev.section) : updater
      }));
    },

    resetSection(): void {
      store.setState({ section: NO_SECTION });
    },

    setPickingFace(isPickingFace: boolean): void {
      store.setState((prev) => ({
        ...prev,
        isPickingFace,
        heightPick: isPickingFace ? null : prev.heightPick
      }));
    },

    setHeightPick(heightPick: HeightPickTarget): void {
      store.setState((prev) => ({
        ...prev,
        heightPick,
        isPickingFace: heightPick ? false : prev.isPickingFace
      }));
    },

    recordPickedHeight(target: 'top' | 'bottom', z: number, seq = Date.now()): void {
      store.setState({
        pickedHeight: { target, z, seq },
        heightPick: null
      });
    },

    clearPickModes(): void {
      store.setState({ isPickingFace: false, heightPick: null });
    }
  };
}

export type SectionStore = ReturnType<typeof createSectionStore>;

export const sectionStore = createSectionStore();
