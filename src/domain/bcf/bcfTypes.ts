/** BCF issues (buildingSMART BCF-XML) as the viewer keeps them: plain data, no reading or writing. */

/**
 * BCF issues (buildingSMART BCF-XML): a project's topics with their comments and viewpoints, read
 * from a `.bcf` archive of version 3.0 or 2.1 and written as 3.0. What the viewer does not use is
 * kept: other files of the archive go back out as they came in.
 */

export type Vec3 = [number, number, number];

export interface BcfComponent {
  ifcGuid?: string;
  originatingSystem?: string;
  authoringToolId?: string;
}

export interface BcfVisibility {
  defaultVisibility: boolean;
  exceptions: BcfComponent[];
  spacesVisible: boolean;
  spaceBoundariesVisible: boolean;
  openingsVisible: boolean;
}

export interface BcfCamera {
  kind: 'perspective' | 'orthogonal';
  viewPoint: Vec3;
  direction: Vec3;
  up: Vec3;
  /** Perspective: the vertical field of view, degrees. */
  fieldOfView?: number;
  /** Orthogonal: the view's visible height, metres. */
  viewToWorldScale?: number;
  /** Width over height. */
  aspectRatio: number;
}

export interface BcfColoring {
  /** RRGGBB or RRGGBBAA, hex. */
  color: string;
  components: BcfComponent[];
}

export interface BcfBitmap {
  format: 'png' | 'jpg';
  reference: string;
  location: Vec3;
  normal: Vec3;
  up: Vec3;
  height: number;
}

export interface BcfViewpoint {
  /** Lowercase. */
  guid: string;
  index?: number;
  camera: BcfCamera | null;
  selection: BcfComponent[];
  visibility: BcfVisibility | null;
  coloring: BcfColoring[];
  lines: { start: Vec3; end: Vec3 }[];
  clippingPlanes: { location: Vec3; direction: Vec3 }[];
  bitmaps: BcfBitmap[];
  snapshot?: { bytes: Uint8Array; format: 'png' | 'jpg' };
}

export interface BcfComment {
  guid: string;
  /** ISO 8601. */
  date: string;
  author: string;
  comment?: string;
  viewpointGuid?: string;
  modifiedDate?: string;
  modifiedAuthor?: string;
}

export interface BcfFile {
  ifcProject?: string;
  ifcSpatialStructureElement?: string;
  isExternal: boolean;
  filename?: string;
  date?: string;
  reference?: string;
}

export interface BcfDocumentReference {
  guid: string;
  documentGuid?: string;
  url?: string;
  description?: string;
}

export interface BcfTopic {
  /** Lowercase; the topic's folder in the archive. */
  guid: string;
  topicType: string;
  topicStatus: string;
  serverAssignedId?: string;
  referenceLinks: string[];
  title: string;
  priority?: string;
  index?: number;
  labels: string[];
  creationDate: string;
  creationAuthor: string;
  modifiedDate?: string;
  modifiedAuthor?: string;
  dueDate?: string;
  assignedTo?: string;
  stage?: string;
  description?: string;
  bimSnippet?: { snippetType: string; isExternal: boolean; reference: string; referenceSchema: string };
  documentReferences: BcfDocumentReference[];
  relatedTopics: string[];
  comments: BcfComment[];
  viewpoints: BcfViewpoint[];
  files: BcfFile[];
}

export interface BcfExtensions {
  topicTypes: string[];
  topicStatuses: string[];
  priorities: string[];
  topicLabels: string[];
  users: string[];
  snippetTypes: string[];
  stages: string[];
}

export interface BcfProject {
  /** As read; always written as 3.0. */
  version: string;
  project?: { projectId: string; name?: string };
  extensions: BcfExtensions;
  topics: BcfTopic[];
  /** Files of the archive the viewer does not read, by path: documents, snippets, bitmaps. */
  otherFiles: Map<string, Uint8Array>;
}
