import { createMemo, createSignal, For, Match, Show, Switch, type Component, type JSX } from 'solid-js';
import { parametricConceptsOf } from '../../../domain/cost/parametricPrices';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { t } from '../../i18n';
import { MenuItem, ToolMenu } from '../gantt/ToolMenu';
import { Box, FileText, Flag, FolderTree, Globe, Ruler, Settings2, ShieldCheck, Sliders, Sparkles } from '../icons';
import { BudgetAssistantDialog } from './BudgetAssistantDialog';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { CarbonFootprintDialog } from './CarbonFootprintDialog';
import { MaintenanceManualDialog } from './MaintenanceManualDialog';
import { ParametricPriceDialog } from './ParametricPriceDialog';
import { PlanMeasureDialog } from './PlanMeasureDialog';
import { PriceBanksPanel } from './PriceBanksPanel';
import { QualityControlDialog } from './QualityControlDialog';
import { SafetyHealthDialog } from './SafetyHealthDialog';
import { SpecificationsDialog } from './SpecificationsDialog';
import { WasteManagementDialog } from './WasteManagementDialog';

type Tool = 'banks' | 'parametric' | 'planMeasure' | 'specs' | 'waste' | 'carbon' | 'quality' | 'safety' | 'maintenance' | 'assistant';
const ENTRIES: ReadonlyArray<{ id: Tool; testid: string; icon: () => JSX.Element }> = [
  { id: 'banks', testid: 'price-banks-open', icon: () => <FolderTree size={14} /> },
  { id: 'parametric', testid: 'parametric-open', icon: () => <Sliders size={14} /> },
  { id: 'planMeasure', testid: 'plan-measure-open', icon: () => <Ruler size={14} /> },
  { id: 'specs', testid: 'specs-open', icon: () => <FileText size={14} /> },
  { id: 'waste', testid: 'waste-open', icon: () => <Box size={14} /> },
  { id: 'carbon', testid: 'carbon-open', icon: () => <Globe size={14} /> },
  { id: 'quality', testid: 'quality-open', icon: () => <ShieldCheck size={14} /> },
  { id: 'safety', testid: 'safety-open', icon: () => <Flag size={14} /> },
  { id: 'maintenance', testid: 'maintenance-open', icon: () => <Settings2 size={14} /> },
  { id: 'assistant', testid: 'assistant-open', icon: () => <Sparkles size={14} /> }
];
/** What a price bank has use for: it is no work. */
const OF_BANKS: readonly Tool[] = ['banks', 'parametric', 'specs'];
const fallbackFilePort = new WebFilePort();

/** What is done with a budget besides writing it, by name, and the dialog of the one that is open. */
export const BudgetToolsMenu: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  selectedItemId: string | null;
}> = (props) => {
  const [open, setOpen] = createSignal<Tool | null>(null);
  let rootRef!: HTMLDivElement;
  const hasParametric = createMemo(() => parametricConceptsOf(props.read.budget).length > 0);
  const isBank = () => props.read.budget.kind === 'priceBank';
  const shown = () => ENTRIES.filter(({ id }) => (id !== 'parametric' || hasParametric()) && (!isBank() || OF_BANKS.includes(id)));
  const isOpen = (id: Tool) => open() === id && shown().some((entry) => entry.id === id);
  const saveFile = (options: SaveFileOptions) => (props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options));
  const close = () => setOpen(null);
  const choose = (id: Tool) => {
    // The line of the menu is hidden by then: on closing, the focus comes back to the button.
    rootRef.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
    setOpen(id);
  };
  return (
    <div ref={rootRef}>
      <ToolMenu label={t('cost.toolsMenu')} testid="budget-tools" icon={<Settings2 size={12} />}>
        <For each={shown()}>
          {({ id, testid, icon }) => (
            <MenuItem label={t(`costTools.${id}.openBtn`)} title={t(`costTools.${id}.openTitle`)} testid={testid} icon={icon()} onSelect={() => choose(id)} />
          )}
        </For>
      </ToolMenu>
      <Show when={open()}>
        <Switch>
          <Match when={isOpen('banks')}>
            <PriceBanksPanel store={props.store} read={props.read} onClose={close} />
          </Match>
          <Match when={isOpen('parametric')}>
            <ParametricPriceDialog store={props.store} targetRead={props.read} onClose={close} />
          </Match>
          <Match when={isOpen('planMeasure')}>
            <PlanMeasureDialog store={props.store} read={props.read} selectedItemId={props.selectedItemId} onClose={close} />
          </Match>
          <Match when={isOpen('specs')}>
            <SpecificationsDialog read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('waste')}>
            <WasteManagementDialog store={props.store} read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('carbon')}>
            <CarbonFootprintDialog store={props.store} tools={props.tools} read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('quality')}>
            <QualityControlDialog store={props.store} tools={props.tools} read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('safety')}>
            <SafetyHealthDialog store={props.store} read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('maintenance')}>
            <MaintenanceManualDialog store={props.store} tools={props.tools} read={props.read} budgetName={props.budgetName} onSaveFile={saveFile} onClose={close} />
          </Match>
          <Match when={isOpen('assistant')}>
            <BudgetAssistantDialog store={props.store} read={props.read} onClose={close} />
          </Match>
        </Switch>
      </Show>
    </div>
  );
};
