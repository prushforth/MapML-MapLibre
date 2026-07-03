import { MapmlViewer } from './elements/mapml-viewer';
import { MapLayer } from './elements/map-layer';
import { MapExtent } from './elements/map-extent';
import { MapFeature } from './elements/map-feature';
import { MapInput } from './elements/map-input';
import { MapLink } from './elements/map-link';
import { MapMeta } from './elements/map-meta';
import { MapCaption } from './elements/map-caption';

export {
  MapmlViewer,
  MapLayer,
  MapExtent,
  MapFeature,
  MapInput,
  MapLink,
  MapMeta,
  MapCaption
};
export type { LayerExtent } from './elements/map-layer';
export type {
  MapmlCoord,
  EnvelopeCorner,
  MapmlExtent,
  PcrsBounds,
  MapmlCS
} from './core/crs';
export type { MapmlProjection, UnsupportedMapmlProjection } from './core/projection';
export {
  MAPML_PROJECTIONS,
  MAPML_RENDERER_UNSUPPORTED_PROJECTIONS,
  isMapmlProjection,
  isUnsupportedMapmlProjection
} from './core/projection';
export type {
  MapRenderer,
  RendererInitOptions,
  RasterTileLayerOptions,
  FeatureCollectionLayerOptions
} from './renderer/MapRenderer';
export { MapLibreRenderer } from './renderer/MapLibreRenderer';
export type { MapInputDef, TemplateEvaluationResult } from './core/template';
export { evaluateTileTemplate } from './core/template';
export type {
  FeatureCS,
  FeatureShape,
  FeaturePointShape,
  FeatureLineStringShape,
  FeaturePolygonShape
} from './core/feature';
export {
  parseCoordinatesText,
  parseGeometryCS,
  shapesFromGeometry,
  shapesToGeoJson,
  shapesToPcrsBounds
} from './core/feature';
export type { ExtentMeta, MapMetaName, ZoomMeta } from './core/mapMeta';
export {
  MAP_META_NAMES,
  isMapMetaName,
  parseExtentMeta,
  parseMetaContent,
  parseZoomMeta
} from './core/mapMeta';

if (typeof customElements !== 'undefined') {
  const define = (name: string, ctor: CustomElementConstructor): void => {
    if (!customElements.get(name)) customElements.define(name, ctor);
  };
  define('mapml-viewer', MapmlViewer);
  define('map-layer', MapLayer);
  define('map-extent', MapExtent);
  define('map-feature', MapFeature);
  define('map-input', MapInput);
  define('map-link', MapLink);
  define('map-meta', MapMeta);
  define('map-caption', MapCaption);
}
