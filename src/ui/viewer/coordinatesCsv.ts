import type { ElementRef } from '../../domain/models/ModelRecord';
import { formatFixed, t } from '../i18n';
import { escapeCsvCell } from './csvExport';
import { isCoordinateKind, type Measurement } from './measure';

/** What the CSV says about the element a point is on. */
export interface CoordinateElementInfo {
  fileName?: string;
  ifcType?: string;
  name?: string;
  globalId?: string;
}

const line = (cells: ReadonlyArray<string | number>) => cells.map(escapeCsvCell).join(',');

/** The measurements that hold coordinates to export: points and edge chains. */
export function coordinateMeasurements(measurements: readonly Measurement[]): Measurement[] {
  return measurements.filter((m) => isCoordinateKind(m.kind) && m.points.length > 0);
}

/**
 * The points of coordinate measurements and edge chains as a UTF-8 CSV document (with BOM), one
 * row per point, in the order marked, then along each chain. X, Y and Z are absolute model
 * coordinates in metres, with a dot and three decimals, so CAD and survey tools read them as
 * they are.
 */
export function buildCoordinatesCsv(
  measurements: readonly Measurement[],
  describe: (ref: ElementRef) => CoordinateElementInfo | undefined = () => undefined
): string {
  const lines = [
    line([
      t('measure.coordCsv.colMeasurement'),
      t('measure.coordCsv.colKind'),
      t('measure.coordCsv.colPoint'),
      'X',
      'Y',
      'Z',
      t('measure.coordCsv.colSnap'),
      t('measure.coordCsv.colModel'),
      t('measure.coordCsv.colClass'),
      t('measure.coordCsv.colName'),
      'GlobalId'
    ])
  ];
  for (const measurement of coordinateMeasurements(measurements)) {
    const kind = measurement.kind === 'chain' ? t('measure.kinds.chainLabel') : t('measure.kinds.coordinateLabel');
    measurement.points.forEach((point, index) => {
      const source = measurement.sources?.[index];
      const info = source?.ref ? describe(source.ref) : undefined;
      lines.push(
        line([
          measurement.id,
          kind,
          index + 1,
          formatFixed(point[0], 3),
          formatFixed(point[1], 3),
          formatFixed(point[2], 3),
          source ? t(`measure.snapKinds.${source.snap}`) : '',
          info?.fileName ?? '',
          info?.ifcType ?? '',
          info?.name ?? '',
          info?.globalId ?? ''
        ])
      );
    });
  }
  return `﻿${lines.join('\r\n')}`;
}
