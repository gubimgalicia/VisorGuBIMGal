import type { CameraProjection } from '../kernel/RendererPort';
import type { ElementRef, ModelId } from '../models/ModelRecord';
import type { DisplayRule } from '../display/displayTypes';
import type { SectionState } from '../section/sectionTypes';

export interface SavedView {
  id: string;
  name: string;
  camera: {
    target: [number, number, number];
    distance: number;
    azimuth: number;
    elevation: number;
    projection?: CameraProjection;
  };
  hiddenModelIds: ModelId[];
  displayRule: DisplayRule;
  section: SectionState;
  selectedRef: ElementRef | null;
}
