import type { Component, JSX } from 'solid-js';
import type { CameraPose, ViewPreset } from '../../domain/kernel/RendererPort';
import { computeViewCubeTransform } from '../../infrastructure/renderer/Camera';
import { t } from '../i18n';

export { computeViewCubeTransform };

export interface ViewCubeProps {
  pose: CameraPose | null;
  onSelectPreset: (preset: ViewPreset) => void;
}

const CUBE_HALF = 24; // half of 48px cube size

const faceStyle = (transform: string, bg: string): JSX.CSSProperties => ({
  position: 'absolute',
  width: `${CUBE_HALF * 2}px`,
  height: `${CUBE_HALF * 2}px`,
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'center',
  'font-size': '9px',
  'font-weight': 700,
  'letter-spacing': '0.03em',
  color: '#e2e8f0',
  background: bg,
  border: '1px solid rgba(56, 189, 248, 0.45)',
  'backface-visibility': 'hidden',
  cursor: 'pointer',
  'user-select': 'none',
  transform,
  padding: 0
});

const pillStyle: JSX.CSSProperties = {
  'font-size': '9px',
  'font-weight': 600,
  padding: '2px 5px',
  'border-radius': '3px',
  background: 'rgba(30, 41, 59, 0.85)',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  color: '#cbd5e1',
  cursor: 'pointer'
};

export const ViewCube: Component<ViewCubeProps> = (props) => {
  const cubeTransform = () => computeViewCubeTransform(props.pose);

  return (
    <div
      class="view-cube-widget"
      aria-label={t('viewCube.ariaLabel')}
      style={{
        position: 'absolute',
        top: '12px',
        right: '12px',
        'z-index': 12,
        display: 'flex',
        'flex-direction': 'column',
        'align-items': 'center',
        gap: '6px',
        padding: '8px',
        'border-radius': '8px',
        background: 'rgba(15, 23, 42, 0.78)',
        'backdrop-filter': 'blur(8px)',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        'box-shadow': '0 4px 12px rgba(0, 0, 0, 0.3)'
      }}
    >
      <div
        style={{
          width: `${CUBE_HALF * 2}px`,
          height: `${CUBE_HALF * 2}px`,
          perspective: '220px',
          margin: '4px'
        }}
      >
        <div
          class="view-cube-3d"
          style={{
            width: '100%',
            height: '100%',
            position: 'relative',
            'transform-style': 'preserve-3d',
            transform: cubeTransform(),
            transition: 'transform 60ms linear'
          }}
        >
          <button
            type="button"
            class="view-cube-face view-cube-face-front"
            style={faceStyle(`translateZ(${CUBE_HALF}px)`, 'rgba(30, 58, 138, 0.82)')}
            onClick={() => props.onSelectPreset('front')}
            title={t('viewCube.titleSouth')}
          >
            {t('viewCube.faceSouthLabel')}
          </button>
          <button
            type="button"
            class="view-cube-face view-cube-face-back"
            style={faceStyle(`rotateY(180deg) translateZ(${CUBE_HALF}px)`, 'rgba(30, 41, 59, 0.88)')}
            onClick={() => props.onSelectPreset('back')}
            title={t('viewCube.titleNorth')}
          >
            {t('viewCube.faceNorthLabel')}
          </button>
          <button
            type="button"
            class="view-cube-face view-cube-face-right"
            style={faceStyle(`rotateY(90deg) translateZ(${CUBE_HALF}px)`, 'rgba(15, 118, 110, 0.82)')}
            onClick={() => props.onSelectPreset('right')}
            title={t('viewCube.titleEast')}
          >
            {t('viewCube.faceEastLabel')}
          </button>
          <button
            type="button"
            class="view-cube-face view-cube-face-left"
            style={faceStyle(`rotateY(-90deg) translateZ(${CUBE_HALF}px)`, 'rgba(30, 41, 59, 0.88)')}
            onClick={() => props.onSelectPreset('left')}
            title={t('viewCube.titleWest')}
          >
            {t('viewCube.faceWestLabel')}
          </button>
          <button
            type="button"
            class="view-cube-face view-cube-face-top"
            style={faceStyle(`rotateX(90deg) translateZ(${CUBE_HALF}px)`, 'rgba(3, 105, 161, 0.88)')}
            onClick={() => props.onSelectPreset('top')}
            title={t('viewCube.titleTop')}
          >
            {t('viewCube.faceTopLabel')}
          </button>
          <button
            type="button"
            class="view-cube-face view-cube-face-bottom"
            style={faceStyle(`rotateX(-90deg) translateZ(${CUBE_HALF}px)`, 'rgba(15, 23, 42, 0.92)')}
            onClick={() => props.onSelectPreset('bottom')}
            title={t('viewCube.titleBottom')}
          >
            {t('viewCube.faceBottomLabel')}
          </button>
        </div>
      </div>

      <div
        class="view-cube-presets"
        style={{
          display: 'grid',
          'grid-template-columns': 'repeat(4, auto)',
          gap: '3px'
        }}
      >
        <button type="button" class="vc-btn-iso" style={pillStyle} onClick={() => props.onSelectPreset('iso')} title={t('viewCube.titleIso')}>
          {t('viewCube.pillIso')}
        </button>
        <button type="button" class="vc-btn-top" style={pillStyle} onClick={() => props.onSelectPreset('top')} title={t('viewCube.titleTop')}>
          {t('viewCube.pillTop')}
        </button>
        <button type="button" class="vc-btn-front" style={pillStyle} onClick={() => props.onSelectPreset('front')} title={t('viewCube.titleSouth')}>
          {t('viewCube.pillFront')}
        </button>
        <button type="button" class="vc-btn-right" style={pillStyle} onClick={() => props.onSelectPreset('right')} title={t('viewCube.titleEast')}>
          {t('viewCube.pillRight')}
        </button>
        <button type="button" class="vc-btn-bottom" style={pillStyle} onClick={() => props.onSelectPreset('bottom')} title={t('viewCube.titleBottom')}>
          {t('viewCube.pillBottom')}
        </button>
        <button type="button" class="vc-btn-back" style={pillStyle} onClick={() => props.onSelectPreset('back')} title={t('viewCube.titleNorth')}>
          {t('viewCube.pillBack')}
        </button>
        <button type="button" class="vc-btn-left" style={pillStyle} onClick={() => props.onSelectPreset('left')} title={t('viewCube.titleWest')}>
          {t('viewCube.pillLeft')}
        </button>
      </div>
    </div>
  );
};
