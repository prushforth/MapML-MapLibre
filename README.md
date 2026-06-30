# MapML-MapLibre

MapML custom-element polyfill rendered with [MapLibre GL JS](https://maplibre.org/).

Companion to [MapML.js](https://github.com/Maps4HTML/MapML.js) (the Leaflet-based
reference implementation). This project targets Mercator and Globe projections
only; non-Mercator MapML layers should rely on `rel="alternate"` to provide a
Mercator equivalent.

See `plan-portMapMlJsToMapLibre.prompt.md` (in the parent workspace) for the
porting plan and architectural decisions.

## Status

**Scaffold only.** No functionality is implemented yet.

## Develop

```sh
npm install
npm run dev        # demo at http://localhost:5173/demo/
npm run typecheck
npm run build
```

## Layout

```
src/
  index.ts                 # entry, registers custom elements
  core/
    projection.ts          # MapML projection identifiers (OSMTILE, GLOBE)
  elements/
    mapml-viewer.ts        # <mapml-viewer> custom element
  renderer/
    MapRenderer.ts         # renderer-agnostic interface
    MapLibreRenderer.ts    # MapLibre implementation
  types/
    vite-env.d.ts          # Vite ambient types
demo/
  index.html               # local development demo
```

## License

MIT
