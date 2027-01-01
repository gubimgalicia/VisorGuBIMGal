import type {
  IssueElementMeta,
  ConstructabilityIssue,
  ConstructabilityIssueCode
} from '../../domain/schedule4d/constructabilityTypes';
import type { ModelId } from '../../domain/models/ModelRecord';
import { formatNumber, t } from '../i18n';
import type { BcfTopic, BcfViewpoint } from './bcf';
import type { DisplayTarget } from './displayRule';

/** Packed RGBA colors (`0xRRGGBBAA`) used when inspecting a 4D constructability issue in 3D. */
export const ISSUE_PRIMARY_RGBA = 0xf59e0bff; // amber (installing element)
export const ISSUE_OBSTACLE_RGBA = 0xef4444ff; // red (obstructing / colliding element)
export const ISSUE_WORKSPACE_RGBA = 0xf97316ff; // orange (concurrent task element)

/** Passes closer than the clearance, without touching. */
export function isClearanceIssue(issue: ConstructabilityIssue): boolean {
  return issue.gapM !== undefined && !(issue.penetrationM && issue.penetrationM > 0);
}

const clearanceKey = (issue: ConstructabilityIssue): string =>
  issue.category === 'swept'
    ? 'constructability.issues.sweptClearance'
    : 'constructability.issues.equipmentClearance';

/** Millimetres to show: what is under one must not read as "0 mm". */
function millimetres(metres: number | undefined): number | string {
  const mm = (metres ?? 0) * 1000;
  return mm > 0 && mm < 1 ? '<1' : Math.round(mm);
}

export function formatConstructabilityIssueTitle(issue: ConstructabilityIssue): string {
  const pct = issue.t !== undefined ? Math.round(issue.t * 100) : 0;
  const penMm = millimetres(issue.penetrationM);
  const gapMm = millimetres(issue.gapM);
  // Metres to the decimetre, kilograms to the unit.
  const digits = { maximumFractionDigits: issue.code === 'crane-overload' ? 0 : 1 };
  const measured = formatNumber(issue.measuredM ?? 0, digits);
  const limit = formatNumber(issue.limitM ?? 0, digits);
  const eqName = issue.equipmentName ?? '';
  const obsName = issue.obstacleElement?.name ?? '';
  const secStep = issue.secondaryStepName ?? '';

  const keyMap: Record<ConstructabilityIssueCode, string> = {
    'no-crane-configured': 'constructability.issues.noCrane',
    'no-pump-configured': 'constructability.issues.noPump',
    'assigned-equipment-unavailable': 'constructability.issues.assignedUnavailable',
    'crane-out-of-reach': 'constructability.issues.craneOutOfReach',
    'crane-too-close': 'constructability.issues.craneTooClose',
    'crane-height-exceeded': 'constructability.issues.craneHeightExceeded',
    'crane-boom-too-short': 'constructability.issues.craneBoomTooShort',
    'crane-overload': 'constructability.issues.craneOverload',
    'crane-boom-collision': 'constructability.issues.craneBoomCollision',
    'crane-hoist-collision': 'constructability.issues.craneHoistCollision',
    'pump-out-of-reach': 'constructability.issues.pumpOutOfReach',
    'pump-too-close': 'constructability.issues.pumpTooClose',
    'pump-height-exceeded': 'constructability.issues.pumpHeightExceeded',
    'pump-boom-collision': 'constructability.issues.pumpBoomCollision',
    'swept-path-collision': 'constructability.issues.sweptPathCollision',
    'rotation-collision': 'constructability.issues.rotationCollision',
    'missing-support': 'constructability.issues.missingSupport',
    'single-end-support': 'constructability.issues.singleEndSupport',
    'overhead-obstruction': 'constructability.issues.overheadObstruction',
    'concurrent-workspace-clash': 'constructability.issues.concurrentWorkspace',
    'overhead-work-hazard': 'constructability.issues.overheadWorkHazard'
  };

  return t((isClearanceIssue(issue) ? clearanceKey(issue) : keyMap[issue.code]) as Parameters<typeof t>[0], {
    elem: issue.primaryElement.name,
    obstacle: obsName,
    equipment: eqName,
    measured,
    limit,
    pct,
    penMm,
    gapMm,
    step: issue.stepName,
    otherStep: secStep,
    count: issuePrimaryElements(issue).length,
    otherCount: issueObstacleElements(issue).length
  });
}

export function formatConstructabilityMarkerPill(issue: ConstructabilityIssue): string {
  if (issue.penetrationM && issue.penetrationM > 0) {
    const mm = Math.round(issue.penetrationM * 1000);
    if (issue.t !== undefined) {
      return t('constructability.markerCollisionAt', { mm, pct: Math.round(issue.t * 100) });
    }
    return t('constructability.markerCollision', { mm });
  }
  if (isClearanceIssue(issue)) {
    return t('constructability.markerClearance', { mm: millimetres(issue.gapM) });
  }
  if (issue.code === 'crane-out-of-reach' || issue.code === 'pump-out-of-reach') {
    return t('constructability.markerOutOfReach', {
      measured: formatNumber(issue.measuredM ?? 0, { maximumFractionDigits: 1 }),
      limit: formatNumber(issue.limitM ?? 0, { maximumFractionDigits: 1 })
    });
  }
  if (issue.code === 'missing-support' || issue.code === 'single-end-support') {
    return t('constructability.markerNoSupport');
  }
  if (issue.code === 'overhead-obstruction') {
    return t('constructability.markerOverhead');
  }
  if (issue.category === 'workspace') {
    return t('constructability.markerWorkspace');
  }
  return t('constructability.markerIssue');
}

export const issuePrimaryElements = (issue: ConstructabilityIssue): readonly IssueElementMeta[] =>
  issue.primaryElements ?? [issue.primaryElement];

export const issueObstacleElements = (issue: ConstructabilityIssue): readonly IssueElementMeta[] =>
  issue.obstacleElements ?? (issue.obstacleElement ? [issue.obstacleElement] : []);

/** Colour of the obstacles of an issue, or of the elements of the other task. */
export const issueObstacleRgba = (issue: ConstructabilityIssue): number =>
  issue.category === 'workspace' ? ISSUE_WORKSPACE_RGBA : ISSUE_OBSTACLE_RGBA;

/** Builds a DisplayTarget isolating the issue's primary & obstacle elements with highlight colors. */
export function buildConstructabilityIssueIsolation(
  issue: ConstructabilityIssue,
  label: string
): {
  displayTarget: DisplayTarget;
  colorsByModel: Map<ModelId, Map<number, number>>;
} {
  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const paint = (elements: readonly IssueElementMeta[], rgba: number) => {
    for (const { ref } of elements) {
      let colors = colorsByModel.get(ref.modelId);
      if (!colors) colorsByModel.set(ref.modelId, (colors = new Map<number, number>()));
      colors.set(ref.expressId, rgba);
    }
  };
  paint(issuePrimaryElements(issue), ISSUE_PRIMARY_RGBA);
  paint(issueObstacleElements(issue), issueObstacleRgba(issue));
  const matches: Record<ModelId, number[]> = {};
  for (const [modelId, colors] of colorsByModel) matches[modelId] = [...colors.keys()];

  return {
    displayTarget: { by: 'search', label, matches },
    colorsByModel
  };
}

/** Creates a BCF 3.0 topic for a 4D installation constructability issue. */
export function buildConstructabilityBcfTopic(
  issue: ConstructabilityIssue,
  viewpoint: BcfViewpoint | null,
  guid: string,
  index: number,
  labels: { title: string; description: string; author?: string }
): BcfTopic {
  return {
    guid,
    topicType: 'Constructability4D',
    topicStatus: 'Open',
    referenceLinks: [],
    title: labels.title,
    priority: issue.severity === 'error' ? 'High' : 'Normal',
    index,
    labels: ['4D', issue.category, issue.method],
    creationDate: new Date().toISOString(),
    creationAuthor: labels.author ?? 'guBIM',
    description: labels.description,
    documentReferences: [],
    relatedTopics: [],
    comments: [],
    viewpoints: viewpoint ? [viewpoint] : [],
    files: []
  };
}
