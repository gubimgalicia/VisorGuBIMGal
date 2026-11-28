import { render } from 'solid-js/web';
import 'leaflet/dist/leaflet.css';
import App from './App';
import './ui/styles/index.css';

const root = document.getElementById('root');
if (root) {
  render(() => <App />, root);
}
