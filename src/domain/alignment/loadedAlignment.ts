import type { ModelId } from '../models/ModelRecord';
import type { AlignmentWarning, HorizontalAlignment } from './landXml';

export type AlignmentSource = 'landxml' | 'ifc';

export interface LoadedAlignmentEntry {
  id: string;
  fileName: string;
  alignment: HorizontalAlignment;
  visible: boolean;
  warnings: AlignmentWarning[];
  /** Origin of the alignment: external LandXML file or embedded IFC 4.3 `IfcAlignment`. */
  source?: AlignmentSource;
  /** Owning model ID when `source === 'ifc'`. */
  modelId?: ModelId;
  /** IFC `IfcAlignment` expressId when `source === 'ifc'`. */
  expressId?: number;
}
