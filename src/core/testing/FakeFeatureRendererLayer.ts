import type { PaintOverrides } from '../paintExpressions';
import type {
  FeatureRendererLayer,
  FocusItemDraft
} from '../RendererHandles';

/**
 * Spy implementation of `FeatureRendererLayer`. Records every
 * `setData` / `setStyle` / `setFocusItems` / `setAttribution` call
 * so aggregator tests can assert the exact push sequence + payload.
 */
export class FakeFeatureRendererLayer implements FeatureRendererLayer {
  readonly id: string;
  readonly kind = 'feature-collection' as const;

  readonly visibleLog: boolean[] = [];
  readonly opacityLog: number[] = [];
  readonly moveAboveLog: Array<unknown> = [];
  removeCount = 0;

  readonly dataLog: GeoJSON.FeatureCollection[] = [];
  readonly styleLog: PaintOverrides[] = [];
  readonly focusItemsLog: Array<readonly FocusItemDraft[]> = [];
  readonly attributionLog: Array<string | undefined> = [];

  constructor(id: string) {
    this.id = id;
  }

  setVisible(v: boolean): void {
    this.visibleLog.push(v);
  }
  setOpacity(o: number): void {
    this.opacityLog.push(o);
  }
  moveAbove(below?: unknown): void {
    this.moveAboveLog.push(below);
  }
  remove(): void {
    this.removeCount++;
  }
  setData(fc: GeoJSON.FeatureCollection): void {
    this.dataLog.push(fc);
  }
  setStyle(o: PaintOverrides): void {
    this.styleLog.push(o);
  }
  setFocusItems(items: readonly FocusItemDraft[]): void {
    this.focusItemsLog.push(items);
  }
  setAttribution(a: string | undefined): void {
    this.attributionLog.push(a);
  }
}
