# Plugin API (`VisorPlugin`)

VisorGuBIMGal provides a typed, CSP-safe extension API so teams can build custom workflows (spreadsheet links, ERP/4D/5D overlays, custom checkers, exporters) without modifying or polluting the core viewer repository.

## Ways to Load Plugins

1. **Runtime drop-in folder (`plugin/`) — no rebuild required**
   - Place self-contained ES module files (`.mjs` / `.js`) alongside a `manifest.json` in:
     - `plugin/` at the repository root during Vite dev/build (everything inside `plugin/` except `.gitkeep` is ignored by `.gitignore`), or
     - `<app-dir>/plugin/` next to `VisorGuBIMGal.exe` in Desktop builds.
   - Example `plugin/manifest.json`:
     ```json
     {
       "plugins": [
         { "entry": "./my-extension.plugin.mjs", "enabled": true }
       ]
     }
     ```
   - Only strictly relative same-origin paths (`./...`) are loaded, keeping the strict `script-src 'self'` Content Security Policy intact.

2. **Build-time local plugins (`src/plugins/local/`) — gitignored**
   - Place `*.plugin.ts` / `*.plugin.tsx` / `*.plugin.mjs` files in `src/plugins/local/`.
   - Vite discovers them automatically via `import.meta.glob` while `.gitignore` guarantees private code is never committed to the public repository.

## Minimal Plugin Example

```js
export default {
  id: 'example.hello',
  name: 'Hello Extension',
  version: '1.0.0',
  description: 'Sample right-drawer panel and property augmentation',
  panel: {
    tabLabel: 'Example',
    mount(container, ctx) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary';
      btn.textContent = 'Count models';
      btn.onclick = () => {
        ctx.setStatusMessage(`Loaded models: ${ctx.getModels().length}`);
      };
      container.appendChild(btn);
      return () => {
        container.innerHTML = '';
      };
    }
  },
  augmentElement(element) {
    return element;
  }
};
```

## Available `PluginContext` Capabilities

- **Scene & Selection**: `getModels()`, `getSpatialTrees()`, `subscribeModels(fn)`, `getSelectedElement()`, `subscribeSelection(fn)`, `getElementDetails(ref)`, `selectElement(ref, zoom?)`
- **Visual Overrides**: `applyColorScheme(scheme)`, `clearColorScheme()`, `isolate(target)`, `hide(target)`, `notifyPropertiesChanged()`, `setStatusMessage(text)`
- **Files & Cloud Workbooks (Desktop)**: `pickFile(options)`, `fetchExternalFile(source, options?)` (see below), `saveFile(options)`
- **Scoped Persistence**: `storage.get(key)`, `storage.set(key, value)`, `storage.remove(key)`
- **Zero-Dependency Utilities (`ctx.utils`)**: `readZip`, `parseXml`, `listWorkbookSheets`, `readXlsxRowsByColumnLetters`, `readXlsxTable`, `excelSerialToIsoDate`, `hexToRgbaU32`, `extractSpatialElements`

## External Files (Desktop): What a Plugin May Open

The desktop shell only lets the page read files the user chose:

- `pickFile(options)` opens the native dialog. The result carries a `grantId`: an opaque id, kept across sessions, that stands for that file. The page never learns the file's path.
- `fetchExternalFile(grantId)` opens that file again later. The exact path of a file the user picked before is also accepted. Any other local path is refused, without the host touching it.
- `fetchExternalFile('https://…')` opens a Microsoft 365 workbook. Only `https` URLs on `*.sharepoint.com`, `onedrive.live.com` and `d.docs.live.net` are accepted. The first time each URL is requested in a session, the user is asked to allow it. A synced OneDrive / SharePoint folder on the PC is used when it holds the file; otherwise Excel saves a read-only snapshot with macros forced off and workbook events disabled.
