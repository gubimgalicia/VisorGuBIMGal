import type { KernelDiagnostic } from '../kernel/KernelPort';

export type ModelId = string;

export interface CoordinateReference {
  crsId?: string;                 // e.g. "EPSG:25829" or "EPSG:3857"
  source: 'ifc-map-conversion' | 'ifc-site' | 'user-defined' | 'unknown';
  localToMap?: number[];          // 4x4 column-major, model metres to map metres. See docs/05 section 2
  verticalDatum?: string;
  confidence: 'verified' | 'user-supplied' | 'unknown';   // 'verified' needs an exact CRS match
  latLng?: [number, number];      // Decimal degrees [lat, lng]
  crsName?: string;               // IfcProjectedCRS fields, as written in the file
  mapProjection?: string;
  mapZone?: string;
  mapUnit?: string;
  geodeticDatum?: string;
  trueNorth?: number;             // Degrees counter-clockwise from project +Y. Display only, never part of localToMap
  siteElevation?: number;         // IfcSite.RefElevation in metres. Used only when the user asks for it
}

export interface ModelBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

/** What the user decided about a model's georeference. Kept when the model is loaded again. */
export interface GeoreferenceSettings {
  /** Off: the model stays at its own coordinates, as if it shared the scene's origin. */
  enabled: boolean;
  /** The CRS picked for a model whose file declares none. */
  crsId?: string;
  /** Raises the model to `IfcSite.RefElevation`, when its map conversion has no height. */
  useSiteElevation?: boolean;
}

export type PlacementStatus =
  | 'reference'                   // Its own coordinates are the scene's
  | 'placed'
  | 'off'
  | 'none'                        // No georeference
  | 'crs-mismatch'
  | 'scale-mismatch';

export interface ModelGeoreference {
  settings: GeoreferenceSettings;
  status: PlacementStatus;
  /** The file has map coordinates but no CRS: the user picks one. */
  asksCrs: boolean;
  /** Metres. Present when the file seems to leave its height only in `IfcSite`. */
  siteElevation?: number;
}

export interface ModelRecord {
  id: ModelId;
  fileName: string;
  fileSize: number;
  schema?: string;
  status: 'queued' | 'parsing' | 'rendering' | 'ready' | 'error';
  visible: boolean;
  color?: string;
  units: 'm' | 'mm' | 'unknown';
  elementCount: number;
  meshCount: number;
  /** In the scene's coordinates: a placed model has the reference model's `localToMap`. */
  coordinateReference?: CoordinateReference;
  georeference?: ModelGeoreference;
  errorMessage?: string;
  bounds?: ModelBounds;
  /** From opening the model and from its geometry stream, in that order. */
  diagnostics?: KernelDiagnostic[];
}

export interface ElementRef {
  modelId: ModelId;
  expressId: number;
  globalId?: string;
}

export type PropertyScalar = string | number | boolean | null;

/** JSON-safe encoding of one EXPRESS attribute value. */
export type AttributeValue =
  | PropertyScalar
  | { ref: number }
  | { enum: string }
  | { type: string; value: AttributeValue }
  | AttributeValue[];

export type PropertyValue =
  | { kind: 'single'; value: PropertyScalar }
  | { kind: 'enumerated'; values: PropertyScalar[] }
  | { kind: 'list'; values: PropertyScalar[] }
  | { kind: 'bounded'; lower?: PropertyScalar; upper?: PropertyScalar; setPoint?: PropertyScalar }
  | { kind: 'table'; defining: PropertyScalar[]; defined: PropertyScalar[] }
  | { kind: 'complex'; properties: PropertyItem[] };

export interface PropertyItem {
  name: string;
  value: PropertyScalar;          // Raw when single, never converted to SI. Otherwise for display: see `structured`
  type?: string;
  kind: 'property' | 'quantity';
  unit?: string;                  // Effective unit of `value`, when one is known
  structured?: PropertyValue;     // Present exactly when the value is not single
  methodOfMeasurement?: string;   // IfcElementQuantity.MethodOfMeasurement
}

export interface MaterialLayer {
  name?: string;
  thickness?: number;             // Metres
}

export interface MaterialProfile {
  name?: string;
  material?: string;
  profile?: string;
}

export interface MaterialConstituent {
  name?: string;
  material?: string;
  fraction?: number;
}

export interface MaterialInfo {
  kind: 'material' | 'layer-set' | 'profile-set' | 'constituent-set' | 'list';
  name?: string;
  layers?: MaterialLayer[];
  profiles?: MaterialProfile[];
  constituents?: MaterialConstituent[];
  source: 'instance' | 'type';    // An instance assignment wins over its type's
}

export interface TypeObjectRef {
  expressId: number;
  type: string;
  name?: string;
  globalId?: string;
}

export interface PropertySetItem {
  name: string;
  globalId?: string;
  properties: PropertyItem[];
}

export interface SelectedElementDetails {
  modelId: ModelId;
  modelName: string;
  expressId: number;
  globalId?: string;
  type: string;
  name?: string;
  attributes: Record<string, AttributeValue>;
  propertySets: PropertySetItem[];
  typeObject?: TypeObjectRef;
  materials?: MaterialInfo[];
}
