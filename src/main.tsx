import { render } from 'solid-js/web';
import './ui/styles/index.css';

const root = document.getElementById('root');
if (root) {
  const view = new URLSearchParams(window.location.search).get('view');

  // Windows for a second monitor: avoid initializing WebGPU/WebGL2, WASM kernel, or Leaflet.
  if (view === 'budget') {
    void import('./ui/components/cost/BudgetWindow').then(({ BudgetWindow }) => {
      render(() => <BudgetWindow />, root);
    });
  } else if (view === 'gantt') {
    void import('./ui/components/gantt/GanttPlannerWindow').then(({ GanttPlannerWindow }) => {
      render(() => <GanttPlannerWindow />, root);
    });
  } else {
    void Promise.all([import('leaflet/dist/leaflet.css'), import('./App')]).then(
      ([, { default: App }]) => {
        render(() => <App />, root);
      }
    );
  }
}
