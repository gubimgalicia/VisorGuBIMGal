import { For, Show, type Component } from 'solid-js';
import { FlipVertical2, MousePointerClick } from './icons';
import type { ModelBounds } from '../../domain/models/ModelRecord';
import {
  SECTION_AXES,
  boxCorners,
  planePosition,
  type SectionAxis,
  type SectionState
} from '../viewer/section';
import { formatLength, t } from '../i18n';

interface SectionBarProps {
  section: SectionState;
  bounds: ModelBounds | null;
  onChange: (next: SectionState) => void;
  isPickingFace?: boolean;
  onTogglePickFace?: (active?: boolean) => void;
}

/** Slider steps per axis: fine enough to place a cut within a storey of a large model. */
const STEPS = 1000;

interface SliderProps {
  className: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}

const Slider: Component<SliderProps> = (props) => (
  <input
    type="range"
    class={`section-slider ${props.className}`}
    min={props.min}
    max={props.max}
    step={props.max > props.min ? (props.max - props.min) / STEPS : 'any'}
    value={props.value}
    onInput={(event) => props.onChange(Number(event.currentTarget.value))}
    onChange={(event) => props.onChange(Number(event.currentTarget.value))}
    title={t('section.sliderTitle', { label: props.label, value: formatLength(props.value, 2) })}
  />
);

export const SectionBar: Component<SectionBarProps> = (props) => {
  const update = (patch: Partial<SectionState>) => props.onChange({ ...props.section, ...patch });

  const handleModeChange = (nextMode: SectionState['mode']) => {
    update({ mode: nextMode });
    if (nextMode === 'face' && !props.section.face) {
      props.onTogglePickFace?.(true);
    } else if (nextMode !== 'face' && props.isPickingFace) {
      props.onTogglePickFace?.(false);
    }
  };

  const faceRange = () =>
    props.bounds
      ? Math.max(
          1,
          Math.hypot(
            props.bounds.max.x - props.bounds.min.x,
            props.bounds.max.y - props.bounds.min.y,
            props.bounds.max.z - props.bounds.min.z
          )
        )
      : 20;

  return (
    <div class="section-bar">
      <div class="display-bar-row">
        <span class="display-bar-label">{t('section.title')}</span>
        <select
          class="select section-mode"
          value={props.section.mode}
          disabled={!props.bounds}
          onChange={(event) => handleModeChange(event.currentTarget.value as SectionState['mode'])}
          title={t('section.title')}
        >
          <option value="off">{t('section.modeOff')}</option>
          <option value="plane">{t('section.modePlane')}</option>
          <option value="box">{t('section.modeBox')}</option>
          <option value="face">{t('section.modeFace')}</option>
        </select>
        <Show when={props.bounds}>
          <button
            type="button"
            class={`btn btn-ghost btn-icon section-pick-face-btn ${props.isPickingFace ? 'active' : ''}`}
            aria-pressed={props.isPickingFace ?? false}
            onClick={() => props.onTogglePickFace?.(!props.isPickingFace)}
            title={t('section.pickFaceBtnTitle')}
          >
            <MousePointerClick size={14} />
          </button>
        </Show>
      </div>

      <Show when={props.bounds && props.section.mode === 'face'}>
        <div class="display-bar-row">
          <button
            type="button"
            class={`btn btn-secondary section-pick-face-action ${props.isPickingFace ? 'active' : ''}`}
            style={{ flex: 1, 'justify-content': 'center', padding: '4px 8px', 'font-size': '11px' }}
            onClick={() => props.onTogglePickFace?.(!props.isPickingFace)}
          >
            <MousePointerClick size={13} />
            <span>
              {props.isPickingFace
                ? t('section.pickingFacePrompt')
                : props.section.face
                  ? t('section.pickAnotherFace')
                  : t('section.pickFace')}
            </span>
          </button>
          <Show when={props.section.face}>
            <button
              type="button"
              class={`btn btn-ghost btn-icon section-flip ${props.section.flip ? 'active' : ''}`}
              aria-pressed={props.section.flip}
              onClick={() => update({ flip: !props.section.flip })}
              title={t('section.flipFaceTitle')}
            >
              <FlipVertical2 size={14} />
            </button>
          </Show>
        </div>
        <Show when={props.section.face}>
          <div class="display-bar-row">
            <Slider
              className="section-face-offset"
              label={t('section.faceOffsetLabel')}
              min={-faceRange()}
              max={faceRange()}
              value={props.section.face!.offset}
              onChange={(offset) =>
                update({ face: props.section.face ? { ...props.section.face, offset } : null })
              }
            />
            <span class="section-value tabular-nums">{formatLength(props.section.face!.offset, 2)}</span>
          </div>
        </Show>
      </Show>

      <Show when={props.bounds && props.section.mode === 'plane'}>
        <div class="display-bar-row">
          <select
            class="select section-axis"
            value={props.section.axis}
            onChange={(event) => update({ axis: event.currentTarget.value as SectionAxis, position: null })}
            title={t('section.axisTitle')}
          >
            <For each={SECTION_AXES}>
              {(axis) => (
                <option value={axis}>
                  {t('section.axisOption', { axis: axis.toUpperCase() })}
                </option>
              )}
            </For>
          </select>
          <button
            type="button"
            class={`btn btn-ghost btn-icon section-flip ${props.section.flip ? 'active' : ''}`}
            aria-pressed={props.section.flip}
            onClick={() => update({ flip: !props.section.flip })}
            title={t('section.flipPlaneTitle')}
          >
            <FlipVertical2 size={14} />
          </button>
        </div>
        <div class="display-bar-row">
          <Slider
            className="section-position"
            label={t('section.planeSliderLabel', { axis: props.section.axis.toUpperCase() })}
            min={props.bounds!.min[props.section.axis]}
            max={props.bounds!.max[props.section.axis]}
            value={planePosition(props.section, props.bounds!)}
            onChange={(position) => update({ position })}
          />
          <span class="section-value tabular-nums">{formatLength(planePosition(props.section, props.bounds!), 2)}</span>
        </div>
      </Show>

      <Show when={props.bounds && props.section.mode === 'box'}>
        <For each={SECTION_AXES}>
          {(axis) => {
            const corners = () => boxCorners(props.section, props.bounds!);
            return (
              <div class="display-bar-row">
                <span class="section-axis-label">{axis.toUpperCase()}</span>
                <Slider
                  className={`section-box-min-${axis}`}
                  label={t('section.boxMinLabel', { axis: axis.toUpperCase() })}
                  min={props.bounds!.min[axis]}
                  max={props.bounds!.max[axis]}
                  value={corners().min[axis]}
                  onChange={(value) => {
                    const { min, max } = corners();
                    update({ boxMin: { ...min, [axis]: Math.min(value, max[axis]) }, boxMax: max });
                  }}
                />
                <Slider
                  className={`section-box-max-${axis}`}
                  label={t('section.boxMaxLabel', { axis: axis.toUpperCase() })}
                  min={props.bounds!.min[axis]}
                  max={props.bounds!.max[axis]}
                  value={corners().max[axis]}
                  onChange={(value) => {
                    const { min, max } = corners();
                    update({ boxMin: min, boxMax: { ...max, [axis]: Math.max(value, min[axis]) } });
                  }}
                />
              </div>
            );
          }}
        </For>
      </Show>
    </div>
  );
};
