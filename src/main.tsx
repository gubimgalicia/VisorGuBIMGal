import { render } from 'solid-js/web';
import './ui/styles/index.css';

const root = document.getElementById('root');
if (root) {
  const isGanttWindow =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('view') === 'gantt';

  if (isGanttWindow) {
    // Detached 2nd-monitor Gantt planner: avoid initializing WebGPU/WebGL2, WASM kernel, or Leaflet.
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
