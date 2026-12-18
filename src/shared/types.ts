/**
 * Shared types between extension host and webview.
 *
 * This is the wire format transmitted via postMessage. Both sides import from
 * here — changing a field in one place will cause a compile error in the other,
 * preventing silent runtime mismatches.
 */

import type { Model3dPayload } from './types3d';

export interface Point2D {
  x: number;
  y: number;
}

interface EntityBase {
  layer: string;
  color: string;
  /** Index into `ParsedDxf.objects`: the top-level object (e.g. the outermost INSERT) this was drawn for. */
  obj?: number;
  linetype?: string;
  lineweight?: number;
}

export interface LineEntity extends EntityBase {
  type: 'LINE';
  start: Point2D;
  end: Point2D;
}

export interface CircleEntity extends EntityBase {
  type: 'CIRCLE';
  center: Point2D;
  radius: number;
}

export interface ArcEntity extends EntityBase {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
}

export interface PolylineEntity extends EntityBase {
  type: 'POLYLINE';
  points: Point2D[];
  closed: boolean;
  filled?: boolean;
}

export interface PointEntity extends EntityBase {
  type: 'POINT';
  position: Point2D;
}

export interface HatchEntity extends EntityBase {
  type: 'HATCH';
  loops: Point2D[][];
  solid: boolean;
  patternAngle: number;
  patternSpacing: number;
}

export interface TextEntity extends EntityBase {
  type: 'TEXT';
  position: Point2D;
  text: string;
  height: number;
  rotation: number;
  hAlign?: 'left' | 'center' | 'right';
  vAlign?: 'baseline' | 'bottom' | 'middle' | 'top';
  fontFamily?: string;
}

export interface DimensionEntity extends EntityBase {
  type: 'DIMENSION';
  textPosition: Point2D;
  text: string;
  height: number;
  linePoint1?: Point2D;
  linePoint2?: Point2D;
}

export type DxfEntity =
  | LineEntity
  | CircleEntity
  | ArcEntity
  | PolylineEntity
  | PointEntity
  | HatchEntity
  | TextEntity
  | DimensionEntity;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LayerInfo {
  name: string;
  color: string;
  /**
   * Objects with something drawn on this layer — a door drawn on DOORS with
   * its swing on SWING counts once on each. The same unit as the status bar
   * and the Quantities panel, so the numbers on screen agree.
   */
  objectCount: number;
  /** Switched off in the CAD file itself; the viewer starts with it hidden. */
  off?: boolean;
}

export interface ViewportView {
  rect: { x: number; y: number; width: number; height: number };
  entities: DxfEntity[];
}

export interface DxfPage {
  name: string;
  entities: DxfEntity[];
  bounds: Bounds | null;
  layers: LayerInfo[];
  viewports?: ViewportView[];
}

export interface Attribute {
  tag: string;
  value: string;
  /** An invisible attribute: not drawn, but still part of the block's data. */
  hidden?: boolean;
}

/**
 * One top-level entity of the file, as the user thinks of it: a door block is
 * one object however many lines it expands to. Search and the inspector work
 * on these; drawn entities point back at them through `obj`.
 */
export interface ObjectInfo {
  /** DXF entity type: INSERT, LINE, TEXT … */
  type: string;
  layer: string;
  handle?: string;
  /** Index of the page the object sits on. */
  page: number;
  /** INSERT only. */
  block?: string;
  position?: Point2D;
  /** Degrees. */
  rotation?: number;
  scale?: { x: number; y: number };
  attributes?: Attribute[];
  /** TEXT, MTEXT and DIMENSION: the text as displayed. */
  text?: string;
  /**
   * What the object measures, in drawing units — an INSERT carries the totals
   * of the geometry it expands to. Zero values are left out.
   *
   * `hatchArea` is kept apart from `area`: a hatch normally fills a closed
   * polyline that `area` already counts, and adding them would count the floor
   * twice.
   */
  length?: number;
  area?: number;
  hatchArea?: number;
  /**
   * The share of those totals drawn on layers other than `layer`, by layer — a
   * block whose door swing sits on its own layer. Already included in the
   * totals; kept so switching that layer off takes its share out of a takeoff.
   * Left out when everything is on the object's own layer.
   */
  parts?: Record<string, LayerMeasure>;
  /** Nothing was drawn for it (invisible, unsupported, or cut off by the entity limit). */
  empty?: true;
}

/** What one layer's share of an object measures, in drawing units. */
export interface LayerMeasure {
  length?: number;
  area?: number;
  hatchArea?: number;
}

/** One dimension drawn on a page, top-level or inside an INSERT. */
export interface DimensionInfo {
  /** The top-level object it belongs to: the INSERT, for a nested dimension. */
  obj: number;
  /** The text as drawn, same as ObjectInfo.text for a top-level dimension. */
  text: string;
  /** The dimension's own layer, which `obj` hides for a nested one. */
  layer: string;
  /** World position of the dimension text, else of its anchor point; left out when it has neither. */
  position?: Point2D;
  /** Group 42, when present; differs from `text` when the text is overridden. */
  measurement?: number;
}

export interface ParsedDxf {
  pages: DxfPage[];
  objects: ObjectInfo[];
  /** Every dimension drawn on a page, for reading sizes; left out when there are none. */
  dimensions?: DimensionInfo[];
  skippedEntityTypes: string[];
  /** 3D content the file also holds (3DFACE, MESH, 3D polylines), for the 3D view. */
  model3d?: Model3dPayload;
  /** Problems worth telling the user about, e.g. a drawing cut short at the entity limit. */
  warnings?: string[];
  /**
   * `$INSUNITS`: what one drawing unit is worth, as the DXF reference numbers
   * them (4 = mm, 5 = cm, 6 = m, 1 = inch, 2 = foot …). Left out when the file
   * declares none, which is the normal case for R12 and for many drawings.
   */
  units?: number;
}

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface DiffChange {
  kind: ChangeKind;
  /** e.g. `Changed · TEXT "LIVING ROOM" → "LOUNGE"`. */
  label: string;
  /** Covers both the old and the new shape. */
  bounds: Bounds | null;
}

/**
 * One page of a comparison. Entities of added, removed and changed objects
 * carry `obj` = the index of their entry in `changes`, so the view can
 * highlight a change; unchanged entities carry none.
 */
export interface DiffPage {
  name: string;
  bounds: Bounds | null;
  unchanged: DxfEntity[];
  added: DxfEntity[];
  removed: DxfEntity[];
  changedOld: DxfEntity[];
  changedNew: DxfEntity[];
  changes: DiffChange[];
  /** The newer side's viewports, shown as context; their content is not compared. */
  viewports?: ViewportView[];
}

export interface DrawingDiff {
  oldLabel: string;
  newLabel: string;
  pages: DiffPage[];
  /** False when handles did not line up and objects were matched by their content. */
  handleMatching: boolean;
  warnings?: string[];
}

/** Identifies one version of a drawing file: a changed mtime or size means a different drawing. */
export interface DrawingKey {
  path: string;
  mtimeMs: number;
  size: number;
}

/** What the AI asks the preview to show: highlight objects, switch page or layers, fit the view. */
/**
 * How long the preview holds an agent's show while it is still drawing a large drawing in batches,
 * before refusing with "still drawing". The host waits this much longer for a show's answer.
 */
export const SHOW_DRAWN_WAIT_MS = 20_000;

export interface ShowRequest {
  objects?: number[];
  page?: number;
  layers?: { show?: string[]; hide?: string[]; only?: string[] };
  fit?: boolean;
}

/** A picture of part of one page: a region, or the area around an object. */
export interface SnapshotRequest {
  page: number;
  region?: Bounds;
  around?: number;
  margin?: number;
}

/** Host → webview: highlight, switch page or layers, zoom. `key` names the drawing version the ids refer to. */
export type AgentShowMessage = { type: 'AGENT_SHOW'; requestId: string; key: DrawingKey } & ShowRequest;

/** Host → webview: render part of a page as a PNG. The region is already resolved by the host. */
export type AgentSnapshotMessage = { type: 'AGENT_SNAPSHOT'; requestId: string; key: DrawingKey } & SnapshotRequest;

/** Webview → host: what became of an agent request; `png` is base64, snapshots only. */
export type AgentResult = { type: 'AGENT_RESULT'; requestId: string; ok: boolean; message: string; png?: string };
