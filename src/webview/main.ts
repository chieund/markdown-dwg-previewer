import { computeBounds } from '../shared/bounds';
import type { DxfEntity, Point2D } from '../shared/types';
import { Bounds, DxfPage, SVG_NS, ViewportView, renderEntity } from './renderer';
import {
  BUTTON_STEP,
  ViewBox,
  applyViewBox,
  attachPanZoom,
  clientToViewBox,
  fitBounds,
  getViewBox,
  unitsPerPixel,
  zoomCentre,
} from './panZoom';
import { toPngBase64, toStandaloneSvg } from './export';
import { carryOverView, countVisibleObjects, initialHiddenLayers } from './sceneState';
import { LayerIndex } from './layerIndex';
import { ObjectIndex } from './objectIndex';
import { pickObject } from './pick';
import { buildInspector } from './inspector';
import { SearchControl, buildSearchControl } from './searchPanel';
import type { SearchHit } from './search';
import { TakeoffPanel, buildTakeoffPanel } from './takeoffPanel';
import { EMPTY_TAKEOFF, measureSelection, takeOff } from '../shared/takeoff';
import { Unit, convertArea, convertLength, defaultUnit, formatArea, formatCount, formatLength, knownUnits } from './units';
import { UTF8_BOM } from './table';
import { SHOW_DRAWN_WAIT_MS, type AgentResult, type DrawingDiff, type DrawingKey, type ObjectInfo } from '../shared/types';
import {
  AgentRequest,
  AgentScene,
  AgentState,
  NOT_LOADED_MESSAGE,
  ShowPlan,
  parseAgentMessage,
  planShow,
  planSnapshot,
  regionViewBox,
  waitUntilDrawn,
} from './agent';
import { renderDiff } from './diffView';
import { legibleColor } from './contrast';
import { measureRuler, snapPoint } from './measureTool';
import { LazyModel3d, loadModel3dScript } from './model3dLazy';
import type { Model3dDataMessage, Model3dErrorMessage, Model3dOpenMessage, Model3dPayload, SiblingModel3d } from '../shared/types3d';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

const vscodeApi = acquireVsCodeApi();
const root = document.getElementById('root') as HTMLDivElement;

interface Scene {
  pages: DxfPage[];
  hiddenLayers: Set<string>;
  pageIndex: number;
  skippedEntityTypes: string[];
  /** `$INSUNITS` of the drawing, if it declares one. */
  insunits?: number;
}

let scene: Scene | null = null;
let canvasHost: HTMLElement | null = null;
/**
 * Column beside the canvas for the Quantities panel — docked rather than
 * floating, so it never covers the drawing: the canvas narrows and the drawing
 * fits what is left. While it is open the inspector sits at its top; otherwise
 * the inspector floats over the canvas, so clicking an object does not make
 * the drawing jump sideways.
 */
let sidebar: HTMLElement | null = null;
let layerSlot: HTMLElement | null = null;
let activeSvg: SVGSVGElement | null = null;
let disposeActivePanZoom: (() => void) | null = null;
/** Incremented on each renderCanvas call; stale rAF chains check this and bail. */
let renderGeneration = 0;
/** True while a page's later batches wait for animation frames: its elements are not all drawn yet. */
let batchesPending = false;
/** Agent shows waiting for the batches to finish (see waitUntilDrawn); each re-checks batchesPending. */
const drawnWaiters = new Set<() => void>();
function notifyDrawn(): void {
  for (const wake of [...drawnWaiters]) wake();
}
function onDrawn(wake: () => void): () => void {
  drawnWaiters.add(wake);
  return () => drawnWaiters.delete(wake);
}
/** Dispose function for the document-level click listener on the layer panel. */
let disposeLayerOutsideClick: (() => void) | null = null;
/** The fitted view of the current page — zoom is reported relative to it. */
let fittedView: ViewBox | null = null;
/** Last known cursor position in drawing coordinates, for the status bar. */
let cursorPoint: { x: number; y: number } | null = null;
let statusBar: HTMLElement | null = null;
let visibleEntityCount = 0;
/** What the status bar reports: objects, the unit of the layer panel and Quantities. */
let visibleObjectCount = 0;
let pageSelect: HTMLSelectElement | null = null;
/** Elements of the page on screen by layer, so a layer toggle never re-renders. */
let layerIndex = new LayerIndex<SVGElement>();
let emptyState: HTMLElement | null = null;

/** Top-level objects of the whole drawing, for search and the inspector. */
let objects: ObjectInfo[] = [];
/** Drawn elements of the page on screen, by object. */
let objectIndex = new ObjectIndex<SVGElement>();
/** Selected objects (indices into `objects`), highlighted on the canvas. */
let selection: number[] = [];
/** The drawing's content group, dimmed while something is selected. */
let contentGroup: SVGGElement | null = null;
/** Group above the content that holds highlighted copies of the selection. */
let highlightGroup: SVGGElement | null = null;
let inspector: HTMLElement | null = null;
/** The ruler: on while the Measure button is pressed in; `points` are in drawing coordinates. */
let measuring: { points: Point2D[]; hover?: Point2D } | null = null;
let measureGroup: SVGGElement | null = null;
let measureButton: HTMLButtonElement | null = null;
/** How near a corner a click must be to lock onto it. */
const SNAP_RADIUS_PX = 10;
const HOVER_SNAP_LIMIT = 200_000;
let searchControl: SearchControl | null = null;
let takeoffPanel: TakeoffPanel | null = null;
/** Unit the quantities panel and the status bar show; from the drawing, then the user. */
let outputUnit: Unit | undefined;
/** What the user said a drawing that declares no unit is drawn in. */
let assumedUnits: number | undefined;

/** The drawing's unit as an `$INSUNITS` code: the file's own, else the user's word for it. */
function drawingUnits(): number | undefined {
  return knownUnits(scene?.insunits) ?? assumedUnits;
}

/** A selection of a whole layer can hold tens of thousands of elements; copying them all would stall. */
const MAX_HIGHLIGHTED_ELEMENTS = 20_000;
/** A press that moves less than this is a click, not the start of a pan. */
const CLICK_SLOP_PX = 4;
/** How far from a thin line a click still picks it. */
const PICK_RADIUS_PX = 4;


const EMPTY_VIEW: ViewBox = { x: -50, y: -50, w: 100, h: 100 };

/**
 * Draws a page into the host element.
 *
 * For large drawings (>3000 entities), rendering is batched across animation
 * frames to avoid freezing the UI. Smaller drawings render synchronously.
 *
 * A generation token ensures that if renderCanvas is called again (e.g. layer
 * toggle) before the previous batch completes, the stale chain bails out
 * immediately instead of burning CPU appending to a detached DOM tree.
 */
function renderCanvas(host: HTMLElement, page: DxfPage, hiddenLayers: Set<string>, keepView: boolean) {
  const previousView = keepView && activeSvg ? getViewBox(activeSvg) : null;
  const thisGeneration = ++renderGeneration;
  batchesPending = false;

  disposeActivePanZoom?.();
  disposeActivePanZoom = null;
  host.innerHTML = '';

  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.style.display = 'block';
  svg.style.cursor = 'grab';

  const flipGroup = document.createElementNS(SVG_NS, 'g');
  flipGroup.setAttribute('transform', 'scale(1,-1)');

  const styleGroup = document.createElementNS(SVG_NS, 'g');

  const index = new LayerIndex<SVGElement>();
  layerIndex = index;
  const objIndex = new ObjectIndex<SVGElement>();
  objectIndex = objIndex;

  // Viewport content sits behind the sheet
  for (const view of page.viewports ?? []) {
    const el = renderViewport(view, hiddenLayers, index, objIndex);
    if (el) styleGroup.appendChild(el);
  }

  // Every entity is drawn, hidden layers included: switching a layer back on
  // then only flips its elements' display instead of rendering the page again.
  const entities = page.entities;
  // Register every entity's geometry now, so zooming to a selection is right
  // even before the later batches have drawn their elements.
  for (const entity of entities) objIndex.add(entity, null);
  const draw = (target: Node, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const entity = entities[i];
      const el = renderEntity(entity);
      index.add(entity.layer, el, hiddenLayers);
      if (el) {
        objIndex.attach(entity.obj, el);
        target.appendChild(el);
      }
    }
  };

  const BATCH_SIZE = 3000;
  draw(styleGroup, 0, Math.min(BATCH_SIZE, entities.length));

  if (entities.length > BATCH_SIZE) {
    // Large drawing: render the rest progressively so the UI stays responsive
    let offset = BATCH_SIZE;
    batchesPending = true;
    const renderNextBatch = () => {
      // Bail if a newer renderCanvas call has started
      if (renderGeneration !== thisGeneration) return;
      const end = Math.min(offset + BATCH_SIZE, entities.length);
      const fragment = document.createDocumentFragment();
      draw(fragment, offset, end);
      styleGroup.appendChild(fragment);
      offset = end;
      if (offset < entities.length) requestAnimationFrame(renderNextBatch);
      else {
        batchesPending = false;
        // The selection may include elements drawn only now
        if (selection.length) refreshHighlight();
        notifyDrawn();
      }
    };
    requestAnimationFrame(renderNextBatch);
  }

  flipGroup.appendChild(styleGroup);
  const overlay = document.createElementNS(SVG_NS, 'g');
  overlay.setAttribute('class', 'dwg-highlight');
  flipGroup.appendChild(overlay);
  const ruler = document.createElementNS(SVG_NS, 'g');
  ruler.setAttribute('class', 'dwg-ruler');
  flipGroup.appendChild(ruler);
  contentGroup = styleGroup;
  highlightGroup = overlay;
  measureGroup = ruler;
  // A new page or a reload: the old points mean nothing on it
  if (measuring) measuring = { points: [] };
  svg.style.cursor = measuring ? 'crosshair' : 'grab';
  svg.appendChild(flipGroup);
  host.appendChild(svg);
  activeSvg = svg;

  const fitted = page.bounds ? fitBounds(page.bounds) : EMPTY_VIEW;
  fittedView = fitted;

  applyViewBox(svg, previousView ?? fitted);
  disposeActivePanZoom = attachPanZoom(svg, () => applyViewBox(svg, fitted), updateStatusBar);

  svg.addEventListener('mousemove', (event) => {
    const point = clientToViewBox(svg, event.clientX, event.clientY);
    // The scene is drawn through a scale(1,-1) flip, so undo it for display.
    cursorPoint = { x: point.x, y: -point.y };
    if (measuring && measuring.points.length > 0) {
      // Following the cursor must stay smooth: on a huge sheet only the click itself snaps
      measuring.hover = page.entities.length > HOVER_SNAP_LIMIT ? cursorPoint : snapToDrawing(svg, page, cursorPoint).point;
      drawRuler();
    }
    updateStatusBar();
  });
  svg.addEventListener('mouseleave', () => {
    cursorPoint = null;
    if (measuring) {
      measuring.hover = undefined;
      drawRuler();
    }
    updateStatusBar();
  });

  // A click (a press that did not turn into a pan) picks the object under it.
  let pressed: { x: number; y: number } | null = null;
  svg.addEventListener('mousedown', (event) => {
    // A click that only closes the open Layers panel must not also select
    const closingPanel = !!document.querySelector('.dwg-layers .dwg-layer-panel:not([hidden])');
    pressed = event.button === 0 && !closingPanel ? { x: event.clientX, y: event.clientY } : null;
  });
  svg.addEventListener('click', (event) => {
    if (!pressed) return;
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    pressed = null;
    if (moved > CLICK_SLOP_PX) return;
    if (measuring) {
      const at = clientToViewBox(svg, event.clientX, event.clientY);
      const { point } = snapToDrawing(svg, page, { x: at.x, y: -at.y });
      // A third click starts the next measurement
      // Each click adds a corner; the same corner twice (a double-click) adds one
      const last = measuring.points[measuring.points.length - 1];
      if (!last || last.x !== point.x || last.y !== point.y) measuring.points.push(point);
      drawRuler();
      updateStatusBar();
      return;
    }
    const picked = pickAt(svg, event.clientX, event.clientY);
    if (picked === undefined) clearSelection();
    else if (event.shiftKey) {
      // Shift+click builds a multi-selection to measure, without the inspector
      // taking over from the quantities panel.
      select(toggleInSelection(picked), { zoom: false, inspect: false });
    } else select([picked], { zoom: false, inspect: true });
  });

  emptyState = null;
  refreshVisibleCount(page, hiddenLayers);
  // A redraw that replaced a page still drawing may have finished at once.
  notifyDrawn();
}

/**
 * Applies the hidden-layer set to the page already on screen. Batches still
 * waiting for an animation frame read the same set when they draw, so they
 * arrive with the right visibility.
 */
function applyLayerVisibility(): void {
  if (!scene || !canvasHost) return;
  layerIndex.apply(scene.hiddenLayers);
  refreshVisibleCount(scene.pages[scene.pageIndex], scene.hiddenLayers);
  if (selection.length) refreshHighlight();
  // The panel measures what the screen shows, so hidden layers leave the totals.
  takeoffPanel?.refresh();
}

function refreshVisibleCount(page: DxfPage, hiddenLayers: Set<string>): void {
  const visibleOnPage = page.entities.filter((e) => !hiddenLayers.has(e.layer)).length;
  visibleEntityCount = visibleOnPage + countVisibleViewportEntities(page, hiddenLayers);
  visibleObjectCount = countVisibleObjects(page, hiddenLayers);

  // Nothing on screen must never be a bare rectangle — say why it is empty.
  emptyState?.remove();
  emptyState = null;
  if (visibleEntityCount === 0 && canvasHost) {
    emptyState = buildEmptyState(page, hiddenLayers);
    canvasHost.appendChild(emptyState);
  }
  updateStatusBar();
}

function countVisibleViewportEntities(page: DxfPage, hiddenLayers: Set<string>): number {
  return (page.viewports ?? []).reduce(
    (total, view) => total + view.entities.filter((e) => !hiddenLayers.has(e.layer)).length,
    0
  );
}

/**
 * Explains an empty canvas.
 *
 * A drawing can come up blank for two very different reasons, and the fix
 * differs: either the user switched every layer off, or the sheet genuinely
 * holds nothing a 2D viewer can draw — which is what happens with 3D models.
 * Showing a bare rectangle for either one reads as a broken extension.
 */
function buildEmptyState(page: DxfPage, hiddenLayers: Set<string>): HTMLElement {
  const totalOnPage = countVisibleObjects(page, new Set());

  const box = document.createElement('div');
  box.className = 'dwg-empty';

  const title = document.createElement('div');
  title.className = 'dwg-empty-title';
  const detail = document.createElement('div');
  detail.className = 'dwg-empty-detail';
  box.append(title, detail);

  if (totalOnPage > 0) {
    const hiddenCount = page.layers.filter((l) => hiddenLayers.has(l.name)).length;
    title.textContent = 'Every layer on this sheet is hidden';
    detail.textContent =
      `${hiddenCount} of ${page.layers.length} layers are switched off, ` +
      `which hides all ${formatCount(totalOnPage)} objects here.`;

    const action = document.createElement('button');
    action.className = 'dwg-empty-action';
    action.textContent = 'Show all layers';
    action.addEventListener('click', () => {
      for (const layer of page.layers) hiddenLayers.delete(layer.name);
      refreshLayerControl();
      applyLayerVisibility();
    });
    box.appendChild(action);
    return box;
  }

  title.textContent = 'Nothing to draw on this sheet';
  const skipped = scene?.skippedEntityTypes ?? [];
  detail.textContent = skipped.length
    ? `This sheet holds no 2D geometry this viewer can draw. It uses: ${skipped.join(', ')}.`
    : 'This sheet holds no 2D geometry. Drawings built from 3D solids, meshes or ' +
      'surfaces have nothing for a 2D viewer to show. Open View → Output and pick ' +
      '"DWG Previewer" to see what was read from the file.';

  // The same file may hold the 3D content the 2D pipeline skipped — offer it.
  if (dxfModel3d?.meshes.length) {
    const action = document.createElement('button');
    action.className = 'dwg-empty-action';
    action.textContent = 'Open 3D view';
    action.addEventListener('click', open3dView);
    box.appendChild(action);
  }

  // Or the drawing may be a stub with the real model beside it.
  if (siblingModel3d) {
    const action = document.createElement('button');
    action.className = 'dwg-empty-action';
    action.textContent = `Open "${siblingModel3d.name}"`;
    action.addEventListener('click', () => {
      if (!siblingModel3d) return;
      vscodeApi.postMessage({ type: 'OPEN_3D_SIBLING', path: siblingModel3d.path });
    });
    box.appendChild(action);
  }

  const elsewhere = scene?.pages.findIndex(
    (candidate, index) => index !== scene!.pageIndex && candidate.entities.length > 0
  );
  if (elsewhere !== undefined && elsewhere >= 0) {
    const action = document.createElement('button');
    action.className = 'dwg-empty-action';
    action.textContent = `Open "${scene!.pages[elsewhere].name}" instead`;
    action.addEventListener('click', () => goToPage(elsewhere));
    box.appendChild(action);
  }

  return box;
}

function goToPage(index: number): void {
  if (!scene) return;
  clearSelection();
  scene.pageIndex = index;
  if (pageSelect) pageSelect.value = String(index);
  refreshLayerControl();
  redraw(false);
  takeoffPanel?.refresh();
}

/** The object under a click: measured in drawing coordinates, within a few pixels of tolerance. */
/** A point in drawing coordinates, pulled onto a nearby corner of what is visible. */
function snapToDrawing(svg: SVGSVGElement, page: DxfPage, point: Point2D): { point: Point2D; snapped: boolean } {
  return snapPoint(page.entities, scene?.hiddenLayers ?? new Set(), point, SNAP_RADIUS_PX * unitsPerPixel(svg));
}

/**
 * Draws the ruler: its corners, the path through them and on to the cursor,
 * and from three corners on the closed shape whose area is reported.
 */
function drawRuler(): void {
  if (!measureGroup) return;
  measureGroup.textContent = '';
  if (!measuring || measuring.points.length === 0) return;
  const points = measuring.points;
  const add = (tag: string, className: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.setAttribute('class', className);
    el.setAttribute('vector-effect', 'non-scaling-stroke');
    measureGroup!.appendChild(el);
  };
  const list = (ps: Point2D[]) => ps.map((p) => `${p.x},${p.y}`).join(' ');
  if (points.length >= 3) add('polygon', 'dwg-ruler-area', { points: list(points) });
  const path = measuring.hover ? [...points, measuring.hover] : points;
  if (path.length >= 2) add('polyline', 'dwg-ruler-line', { points: list(path) });
  // A zero-length round-capped stroke is a dot that keeps its size at any zoom
  for (const p of points) add('line', 'dwg-ruler-end', { x1: String(p.x), y1: String(p.y), x2: String(p.x), y2: String(p.y) });
}

function setMeasuring(on: boolean): void {
  measuring = on ? { points: [] } : null;
  measureButton?.classList.toggle('dwg-active', on);
  measureButton?.setAttribute('aria-pressed', String(on));
  if (activeSvg) activeSvg.style.cursor = on ? 'crosshair' : 'grab';
  if (on) clearSelection();
  drawRuler();
  updateStatusBar();
}

function buildMeasureButton(): HTMLElement {
  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  button.textContent = 'Measure';
  button.title = 'Measure distances and areas: click points (they lock onto corners). Esc to start over.';
  button.setAttribute('aria-pressed', String(!!measuring));
  button.classList.toggle('dwg-active', !!measuring);
  button.addEventListener('click', () => setMeasuring(!measuring));
  measureButton = button;
  return button;
}

function buildAiButton(): HTMLElement {
  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  button.textContent = 'Ask AI';
  button.title = 'Connect an AI agent (Claude Code, Copilot…) so it can read this drawing';
  button.addEventListener('click', () => vscodeApi.postMessage({ type: 'CONNECT_AI' }));
  return button;
}

function pickAt(svg: SVGSVGElement, clientX: number, clientY: number): number | undefined {
  if (!scene) return undefined;
  const point = clientToViewBox(svg, clientX, clientY);
  const pixel = unitsPerPixel(svg);
  // The scene is drawn through a scale(1,-1) flip
  return pickObject(scene.pages[scene.pageIndex], { x: point.x, y: -point.y }, PICK_RADIUS_PX * pixel, scene.hiddenLayers);
}

/** Adds an object to the selection, or takes it out again if it is already in. */
function toggleInSelection(obj: number): number[] {
  return selection.includes(obj) ? selection.filter((picked) => picked !== obj) : [...selection, obj];
}

/** Selects objects: dims the rest, highlights them, and optionally zooms to them and opens the inspector. */
function select(objs: number[], options: { zoom: boolean; inspect: boolean }): void {
  selection = objs;
  refreshHighlight();
  takeoffPanel?.syncSelection();

  if (options.zoom && activeSvg && fittedView) {
    const bounds = objectIndex.boundsOf(objs);
    if (bounds) {
      const view = fitBounds(bounds);
      // A lone label or point would fill the screen; keep some context around it.
      const minWidth = fittedView.w * 0.08;
      if (view.w < minWidth) {
        const grow = minWidth / view.w;
        view.x -= (view.w * (grow - 1)) / 2;
        view.y -= (view.h * (grow - 1)) / 2;
        view.w *= grow;
        view.h *= grow;
      }
      applyViewBox(activeSvg, view);
    }
  }

  inspector?.remove();
  inspector = null;
  if (options.inspect && objs.length === 1 && canvasHost) {
    const info = objects[objs[0]];
    if (info) {
      const layer = scene?.pages[scene.pageIndex].layers.find((l) => l.name === info.layer);
      inspector = buildInspector(info, layer?.color, clearSelection);
      placeInspector();
    }
  }
  // The status bar carries what the selection measures, so it follows a plain
  // click and a shift+click just as it follows a zoom.
  updateStatusBar();
}

function clearSelection(): void {
  if (!selection.length && !inspector) return;
  selection = [];
  refreshHighlight();
  takeoffPanel?.syncSelection();
  inspector?.remove();
  inspector = null;
  updateStatusBar();
}

/**
 * Redraws the highlight copies for the current selection.
 *
 * Copies of elements on a hidden layer are skipped, so toggling a layer off
 * takes its highlight with it. Copies of viewport content go into a group
 * clipped like the original, or a line that only touches the window would be
 * highlighted all the way across the sheet. Strokes are made non-scaling and
 * at least 2px — a solid hatch has no stroke of its own, and a stroke in
 * drawing units can cover half the screen.
 */
function refreshHighlight(): void {
  if (!highlightGroup || !contentGroup) return;
  highlightGroup.textContent = '';
  contentGroup.classList.toggle('dwg-dimmed', selection.length > 0);

  const clipped = new Map<string, SVGGElement>();
  const elements = objectIndex.elementsOf(selection).slice(0, MAX_HIGHLIGHTED_ELEMENTS);
  for (const element of elements) {
    if (element.style.display === 'none') continue;

    const copy = element.cloneNode(true) as SVGElement;
    // Pattern definitions would duplicate ids; the highlight paints its own fill
    copy.querySelectorAll('defs').forEach((defs) => defs.remove());
    for (const part of [copy, ...Array.from(copy.querySelectorAll<SVGElement>('*'))]) {
      part.setAttribute('vector-effect', 'non-scaling-stroke');
      const width = Number(part.getAttribute('stroke-width') ?? 0);
      part.setAttribute('stroke-width', String(Math.max(2, Number.isFinite(width) ? width : 0)));
    }

    const clip = element.parentElement?.closest('[clip-path]')?.getAttribute('clip-path');
    let target: SVGGElement = highlightGroup;
    if (clip) {
      let group = clipped.get(clip);
      if (!group) {
        group = document.createElementNS(SVG_NS, 'g');
        group.setAttribute('clip-path', clip);
        highlightGroup.appendChild(group);
        clipped.set(clip, group);
      }
      target = group;
    }
    target.appendChild(copy);
  }
}

function selectSearchHit(hit: SearchHit): void {
  if (!scene) return;
  if (hit.page !== scene.pageIndex && scene.pages[hit.page]) goToPage(hit.page);
  // Text and attribute hits are single objects worth describing; a whole layer is not.
  select(hit.objects, { zoom: true, inspect: hit.kind === 'text' || hit.kind === 'attribute' || hit.objects.length === 1 });
}

function buildZoomControls(): HTMLElement {
  const group = document.createElement('div');
  group.className = 'dwg-zoom';

  const add = (label: string, title: string, run: () => void) => {
    const button = document.createElement('button');
    button.className = 'dwg-zoom-button';
    button.textContent = label;
    button.title = title;
    button.addEventListener('click', run);
    group.appendChild(button);
  };

  // A smaller viewBox means a closer view, so zooming in divides.
  add('−', 'Zoom out', () => {
    if (!activeSvg) return;
    zoomCentre(activeSvg, BUTTON_STEP);
    updateStatusBar();
  });
  add('+', 'Zoom in', () => {
    if (!activeSvg) return;
    zoomCentre(activeSvg, 1 / BUTTON_STEP);
    updateStatusBar();
  });
  add('Fit', 'Fit the drawing to the view — the same as double-clicking it', () => {
    if (!activeSvg || !fittedView) return;
    applyViewBox(activeSvg, fittedView);
    updateStatusBar();
  });

  return group;
}

function buildStatusBar(): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'dwg-statusbar';
  statusBar = bar;
  return bar;
}

/** Drawing units span a huge range, so the precision follows the magnitude. */
function formatCoord(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 10000) return value.toFixed(0);
  if (magnitude >= 1) return value.toFixed(2);
  return value.toFixed(4);
}

function updateStatusBar(): void {
  if (!statusBar) return;

  const span = (text: string, className = '') => {
    const el = document.createElement('span');
    if (className) el.className = className;
    el.textContent = text;
    return el;
  };

  statusBar.textContent = '';
  statusBar.appendChild(
    span(cursorPoint ? `X ${formatCoord(cursorPoint.x)}   Y ${formatCoord(cursorPoint.y)}` : 'X —   Y —')
  );

  if (activeSvg && fittedView) {
    // 100% is the whole drawing on screen, which is the only reference a
    // viewer has without knowing the paper size it will be printed at.
    const zoom = (fittedView.w / getViewBox(activeSvg).w) * 100;
    statusBar.appendChild(span(`Zoom ${zoom >= 10 ? zoom.toFixed(0) : zoom.toFixed(1)}%`));
  }

  statusBar.appendChild(span(`${formatCount(visibleObjectCount)} objects`));

  // What the current selection measures, so a number on screen can always be
  // traced back to the objects it came from.
  if (selection.length > 0) {
    const totals = measureSelection(objects, selection, scene?.hiddenLayers);
    const unit = outputUnit;
    const insunits = drawingUnits();
    const parts = [`${selection.length} selected`];
    const length = convertLength(totals.length, insunits, unit);
    const area = convertArea(totals.area, insunits, unit);
    if (length > 0) parts.push(`length ${formatLength(length, unit)}`);
    if (area > 0) parts.push(`area ${formatArea(area, unit)}`);
    statusBar.appendChild(span(parts.join(' · '), 'dwg-status-selection'));
  }

  if (measuring) {
    const insunits = drawingUnits();
    // A zero leg is an answer (the points are level), not a missing value
    const show = (value: number) => (value === 0 ? '0' : formatLength(convertLength(value, insunits, outputUnit), outputUnit));
    const ruler = measureRuler(measuring.points, measuring.hover);
    let text = 'Measure: click the first point';
    if (ruler?.kind === 'distance') {
      text = `Distance ${show(ruler.distance)} · ΔX ${show(ruler.dx)} · ΔY ${show(ruler.dy)}`;
    } else if (ruler?.kind === 'shape') {
      const area = convertArea(ruler.area, insunits, outputUnit);
      text = `${ruler.corners} points · length ${show(ruler.length)} · closed ${show(ruler.perimeter)} · area ${area === 0 ? '0' : formatArea(area, outputUnit)}`;
    }
    statusBar.appendChild(span(text, 'dwg-status-selection'));
  }

  statusBar.appendChild(span('', 'dwg-status-spacer'));
  statusBar.appendChild(
    span(
      measuring
        ? 'Click points (they lock onto corners) · 3+ points give an area · Backspace = undo · Esc = start over'
        : 'Scroll = zoom · Drag = pan · Double-click = fit',
      'dwg-status-hint'
    )
  );
}

let clipCounter = 0;

function renderViewport(
  view: ViewportView,
  hiddenLayers: Set<string>,
  index: LayerIndex<SVGElement>,
  objIndex: ObjectIndex<SVGElement>
): SVGElement | null {
  if (view.entities.length === 0) return null;

  const group = document.createElementNS(SVG_NS, 'g');
  const id = `dwg-viewport-${clipCounter++}`;

  const defs = document.createElementNS(SVG_NS, 'defs');
  const clipPath = document.createElementNS(SVG_NS, 'clipPath');
  clipPath.setAttribute('id', id);

  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('x', String(view.rect.x));
  rect.setAttribute('y', String(view.rect.y));
  rect.setAttribute('width', String(view.rect.width));
  rect.setAttribute('height', String(view.rect.height));

  clipPath.appendChild(rect);
  defs.appendChild(clipPath);
  group.appendChild(defs);

  const content = document.createElementNS(SVG_NS, 'g');
  content.setAttribute('clip-path', `url(#${id})`);
  for (const entity of view.entities) {
    const el = renderEntity(entity);
    index.add(entity.layer, el, hiddenLayers);
    objIndex.add(entity, el);
    if (el) content.appendChild(el);
  }
  group.appendChild(content);

  return group;
}

function redraw(keepView: boolean) {
  if (!scene || !canvasHost) return;
  const page = scene.pages[scene.pageIndex];
  try {
    renderCanvas(canvasHost, page, scene.hiddenLayers, keepView);
  } catch (err) {
    showError(`Error rendering "${page.name}":\n${describe(err)}`);
  }
}

function buildPageSelect(scene: Scene): HTMLElement | null {
  if (scene.pages.length < 2) return null;

  const select = document.createElement('select');
  select.className = 'dwg-page-select';
  scene.pages.forEach((page, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = page.name;
    select.appendChild(option);
  });
  select.value = String(scene.pageIndex);
  select.addEventListener('change', () => goToPage(Number(select.value)));
  pageSelect = select;
  return select;
}

function refreshLayerControl() {
  if (!layerSlot || !scene) return;
  // Remove previous document-level listener before rebuilding
  disposeLayerOutsideClick?.();
  disposeLayerOutsideClick = null;
  layerSlot.innerHTML = '';
  const control = buildLayerControl(scene);
  if (control) layerSlot.appendChild(control);
}

function buildLayerControl(scene: Scene): HTMLElement | null {
  // AutoCAD's own bookkeeping layers (`*LayerNameForDynamicConstraint`) go below the drafter's
  const internal = (name: string) => (name.startsWith('*') ? 1 : 0);
  const layers = [...scene.pages[scene.pageIndex].layers].sort((a, b) => internal(a.name) - internal(b.name));
  if (layers.length === 0) return null;

  const wrapper = document.createElement('div');
  wrapper.className = 'dwg-layers';

  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  wrapper.appendChild(button);

  const panel = document.createElement('div');
  panel.className = 'dwg-layer-panel';
  panel.hidden = true;
  wrapper.appendChild(panel);

  const updateButton = () => {
    const hidden = layers.filter((l) => scene.hiddenLayers.has(l.name)).length;
    button.textContent = `Layers ${layers.length - hidden}/${layers.length}`;
  };

  // A real drawing can carry over a hundred layers, so the list needs a way in
  // other than scrolling it.
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'dwg-layer-filter';
  filter.placeholder = `Filter ${layers.length} layers…`;
  panel.appendChild(filter);

  const actions = document.createElement('div');
  actions.className = 'dwg-layer-actions';
  const checkboxes = new Map<string, HTMLInputElement>();
  const rows = new Map<string, HTMLElement>();
  let matching = layers;

  const syncCheckboxes = () => {
    for (const [name, box] of checkboxes) box.checked = !scene.hiddenLayers.has(name);
  };

  /** Show/Hide All act on what the filter has narrowed the list down to. */
  const setAll = (visible: boolean) => {
    for (const layer of matching) {
      if (visible) scene.hiddenLayers.delete(layer.name);
      else scene.hiddenLayers.add(layer.name);
    }
    syncCheckboxes();
    updateButton();
    applyLayerVisibility();
  };

  const isolate = (name: string) => {
    for (const layer of layers) scene.hiddenLayers.add(layer.name);
    scene.hiddenLayers.delete(name);
    syncCheckboxes();
    updateButton();
    applyLayerVisibility();
  };

  for (const [label, visible] of [
    ['Show All', true],
    ['Hide All', false],
  ] as const) {
    const action = document.createElement('button');
    action.className = 'dwg-layer-action';
    action.textContent = label;
    action.addEventListener('click', () => setAll(visible));
    actions.appendChild(action);
  }
  panel.appendChild(actions);

  for (const layer of layers) {
    const row = document.createElement('div');
    row.className = 'dwg-layer-row';

    const label = document.createElement('label');
    label.className = 'dwg-layer-label';

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !scene.hiddenLayers.has(layer.name);
    box.addEventListener('change', () => {
      if (box.checked) scene.hiddenLayers.delete(layer.name);
      else scene.hiddenLayers.add(layer.name);
      updateButton();
      applyLayerVisibility();
    });
    checkboxes.set(layer.name, box);

    const swatch = document.createElement('span');
    swatch.className = 'dwg-layer-swatch';
    swatch.style.background = layer.color;

    const name = document.createElement('span');
    name.className = 'dwg-layer-name';
    name.textContent = layer.name;
    name.title = layer.name;

    label.append(box, swatch, name);

    const count = document.createElement('span');
    count.className = 'dwg-layer-count';
    count.textContent = formatCount(layer.objectCount);

    const only = document.createElement('button');
    only.className = 'dwg-layer-isolate';
    only.textContent = 'only';
    only.title = `Show only "${layer.name}"`;
    only.addEventListener('click', () => isolate(layer.name));

    row.append(label, count, only);
    rows.set(layer.name, row);
    panel.appendChild(row);
  }

  const noMatch = document.createElement('div');
  noMatch.className = 'dwg-layer-nomatch';
  noMatch.textContent = 'No layer matches that name';
  noMatch.hidden = true;
  panel.appendChild(noMatch);

  filter.addEventListener('input', () => {
    const query = filter.value.trim().toLowerCase();
    matching = query ? layers.filter((l) => l.name.toLowerCase().includes(query)) : layers;
    const visible = new Set(matching.map((l) => l.name));
    for (const [name, row] of rows) row.hidden = !visible.has(name);
    noMatch.hidden = matching.length > 0;
  });

  button.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
  });
  const outsideClickHandler = (event: MouseEvent) => {
    if (!panel.hidden && !wrapper.contains(event.target as Node)) panel.hidden = true;
  };
  document.addEventListener('click', outsideClickHandler);
  disposeLayerOutsideClick = () => document.removeEventListener('click', outsideClickHandler);

  updateButton();
  return wrapper;
}

/** The quantities of what is on screen, hidden layers left out. */
function currentTakeoff() {
  if (!scene) return EMPTY_TAKEOFF;
  return takeOff(objects, scene.pageIndex, scene.hiddenLayers);
}

/**
 * Opens the quantities panel, or closes it if it is already open. The inspector
 * can stay open beside it — clicking an object while measuring describes it to
 * the left of the panel rather than on top of it.
 */
function toggleTakeoffPanel(): void {
  // Open means on screen: a panel no longer in the page is opened afresh.
  if (takeoffPanel?.element.isConnected) {
    closeTakeoffPanel();
    return;
  }
  takeoffPanel = null;
  if (!sidebar) return;
  try {
    openTakeoffPanel(sidebar);
  } catch (err) {
    // A button that does nothing is the worst outcome; say what went wrong.
    // TypeScript cannot see openTakeoffPanel setting it before the throw
    (takeoffPanel as TakeoffPanel | null)?.element.remove();
    takeoffPanel = null;
    console.error(err);
    showToolbarNotice(`Quantities failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function openTakeoffPanel(host: HTMLElement): void {
  takeoffPanel = buildTakeoffPanel({
    pageName: () => scene?.pages[scene.pageIndex].name ?? '',
    declaredUnits: knownUnits(scene?.insunits),
    drawingUnits,
    onDrawingUnitsChange: (insunits) => {
      assumedUnits = insunits;
      // Millimetres convert to metres, inches to feet — as a declared unit would.
      outputUnit = defaultUnit(insunits);
      updateStatusBar();
    },
    unit: () => outputUnit,
    onUnitChange: (unit) => {
      outputUnit = unit;
      updateStatusBar();
    },
    compute: currentTakeoff,
    // Selecting from the panel zooms in; there is nothing to describe, since a
    // layer or a block is not one object.
    onSelect: (objs) => select(objs, { zoom: true, inspect: false }),
    selection: () => selection,
    layerColor: (name) => scene?.pages[scene.pageIndex].layers.find((layer) => layer.name === name)?.color,
    onClose: closeTakeoffPanel,
    onCopy: copyToClipboard,
    // The BOM travels with the text: Excel reads a CSV without it as ANSI and
    // turns every accented layer name into mojibake.
    onExportCsv: (text) => vscodeApi.postMessage({ type: 'EXPORT', format: 'csv', data: UTF8_BOM + text }),
  });
  host.appendChild(takeoffPanel.element);
  placeInspector();
}

function closeTakeoffPanel(): void {
  takeoffPanel?.element.remove();
  takeoffPanel = null;
  placeInspector();
}

/** Over the canvas, or above the Quantities panel while that is open. */
function placeInspector(): void {
  if (!inspector) return;
  if (takeoffPanel?.element.isConnected && sidebar) sidebar.prepend(inspector);
  else canvasHost?.appendChild(inspector);
}

/**
 * Puts text on the clipboard. The webview may be denied it — then the host
 * writes it, which always works.
 */
async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    vscodeApi.postMessage({ type: 'COPY', text });
  }
}

function buildTakeoffButton(): HTMLElement {
  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  button.textContent = 'Quantities';
  button.title = 'Count blocks and measure length and area on this sheet';
  button.addEventListener('click', toggleTakeoffPanel);
  return button;
}

function buildExportControls(): HTMLElement {
  const group = document.createElement('div');
  group.className = 'dwg-export';

  const exportAs = async (format: 'svg' | 'png') => {
    if (!activeSvg) return;
    try {
      const data = format === 'svg' ? toStandaloneSvg(activeSvg) : await toPngBase64(activeSvg);
      vscodeApi.postMessage({ type: 'EXPORT', format, data });
    } catch (err) {
      vscodeApi.postMessage({ type: 'EXPORT_FAILED', message: describe(err) });
    }
  };

  for (const format of ['svg', 'png'] as const) {
    const button = document.createElement('button');
    button.className = 'dwg-export-button';
    button.textContent = format.toUpperCase();
    button.title = `Save current view as ${format.toUpperCase()}`;
    button.addEventListener('click', () => void exportAs(format));
    group.appendChild(button);
  }

  return group;
}

function buildBanner(text: string): HTMLElement {
  const banner = document.createElement('span');
  banner.className = 'dwg-banner';

  const label = document.createElement('span');
  label.className = 'dwg-banner-text';
  label.textContent = text;
  label.title = text;
  banner.appendChild(label);

  const dismiss = document.createElement('button');
  dismiss.className = 'dwg-banner-dismiss';
  dismiss.textContent = '×';
  dismiss.title = 'Dismiss';
  dismiss.setAttribute('aria-label', 'Dismiss notice');
  dismiss.addEventListener('click', () => banner.remove());
  banner.appendChild(dismiss);

  return banner;
}

function buildSkippedBanner(skippedEntityTypes: string[]): HTMLElement | null {
  if (skippedEntityTypes.length === 0) return null;
  return buildBanner(`Not supported: ${skippedEntityTypes.join(', ')}`);
}

function renderScene(
  pages: DxfPage[],
  skippedEntityTypes: string[],
  warnings: string[] = [],
  drawingObjects: ObjectInfo[] = [],
  insunits?: number
) {
  // Colours are fixed once here, so the canvas, the layer list and exports agree
  for (const page of pages) {
    for (const layer of page.layers) layer.color = legibleColor(layer.color);
    for (const entity of page.entities) entity.color = legibleColor(entity.color);
    for (const view of page.viewports ?? []) for (const entity of view.entities) entity.color = legibleColor(entity.color);
  }
  objects = drawingObjects;
  selection = [];
  inspector = null;
  takeoffPanel = null;
  // A reload (the file was saved again) keeps the user's page, layers, zoom and units.
  const previous = scene;
  if (!previous || previous.insunits !== insunits) {
    assumedUnits = undefined;
    outputUnit = defaultUnit(insunits);
  }
  const previousView = activeSvg ? getViewBox(activeSvg) : null;
  const carried = previous
    ? carryOverView({ pageName: previous.pages[previous.pageIndex]?.name, hiddenLayers: previous.hiddenLayers }, pages)
    : { pageIndex: 0, hiddenLayers: initialHiddenLayers(pages), keepView: false };

  scene = { pages, hiddenLayers: carried.hiddenLayers, pageIndex: carried.pageIndex, skippedEntityTypes, insunits };
  activeSvg = null;
  pageSelect = null;
  statusBar = null;
  cursorPoint = null;
  fittedView = null;
  root.innerHTML = '';

  const toolbar = document.createElement('div');
  toolbar.className = 'dwg-toolbar';

  layerSlot = document.createElement('div');
  layerSlot.className = 'dwg-layer-slot';

  searchControl = buildSearchControl({
    objects,
    pageNames: pages.map((page) => page.name),
    onSelect: selectSearchHit,
  });

  for (const control of [
    buildPageSelect(scene),
    layerSlot,
    searchControl.element,
    buildTakeoffButton(),
    buildMeasureButton(),
    buildZoomControls(),
    buildExportControls(),
    buildAiButton(),
    buildSkippedBanner(skippedEntityTypes),
    ...warnings.map(buildBanner),
  ]) {
    if (control) toolbar.appendChild(control);
  }
  toolbarEl = toolbar;

  canvasHost = document.createElement('div');
  canvasHost.className = 'dwg-canvas';
  sidebar = document.createElement('aside');
  sidebar.className = 'dwg-sidebar';
  const workspace = document.createElement('div');
  workspace.className = 'dwg-workspace';
  workspace.append(canvasHost, sidebar);

  root.appendChild(toolbar);
  root.appendChild(workspace);
  root.appendChild(buildStatusBar());
  refreshLayerControl();
  redraw(false);
  if (carried.keepView && previousView && activeSvg) {
    applyViewBox(activeSvg, previousView);
    updateStatusBar();
  }
}

let toolbarEl: HTMLElement | null = null;

/** Only readable while this script first runs; the 3D bundle sits beside it. */
const scriptUrl = (document.currentScript as HTMLScriptElement | null)?.src ?? '';
const model3d = new LazyModel3d(() => loadModel3dScript(scriptUrl), show3dFailure);

/** A 3D view that cannot open leaves the drawing on screen, when there is one. */
function show3dFailure(message: string): void {
  if (scene && !model3d.activeFormat()) {
    showToolbarNotice(message);
    return;
  }
  drawingKey = undefined;
  model3d.close();
  showError(message);
}

/** 3D content parsed out of the current DXF file, if it has any. */
let dxfModel3d: Model3dPayload | null = null;
/** A 3D model beside an empty drawing, offered when the sheet draws nothing. */
let siblingModel3d: SiblingModel3d | null = null;
/** The 2D warnings, kept so the toggle back to the sheet can re-show them. */
let warnings2d: string[] = [];

/**
 * Offers the file's 3D content as a toolbar toggle. A drawing can hold both a
 * 2D sheet and 3D solids; each side gets a button back to the other.
 */
function add3dToggle(payload: Model3dPayload): void {
  dxfModel3d = payload;
  if (!toolbarEl || !payload.meshes.length) return;
  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  button.textContent = '3D';
  button.title = 'Show this file in a 3D view';
  button.addEventListener('click', open3dView);
  toolbarEl.appendChild(button);
}

/** Shows the current file's own 3D content, with a way back to the sheet. */
function open3dView(): void {
  if (!dxfModel3d) return;
  model3d.showData(
    root,
    {
      type: 'MODEL3D_DATA',
      name: scene?.pages[scene.pageIndex]?.name ?? 'drawing',
      meshes: dxfModel3d.meshes,
      skippedEntityTypes: dxfModel3d.skippedEntityTypes,
      truncated: dxfModel3d.truncated,
    },
    backTo2d
  );
}

/** Back from the 3D view: the scene is still in memory, so redraw the sheet. */
function backTo2d(): void {
  if (!scene) return;
  model3d.close();
  renderScene(scene.pages, scene.skippedEntityTypes, warnings2d, objects, scene.insunits);
  if (dxfModel3d) add3dToggle(dxfModel3d);
  if (siblingModel3d) addSibling3dButton(siblingModel3d);
}

/**
 * Offers the 3D model beside an empty drawing. The host resolves the file and,
 * for IFC/STEP, confirms the engine download — the button just asks.
 */
function addSibling3dButton(sibling: SiblingModel3d): void {
  if (!toolbarEl) return;
  const button = document.createElement('button');
  button.className = 'dwg-layer-button';
  const ext = sibling.name.split('.').pop() ?? sibling.format;
  button.textContent = `Open 3D model (.${ext})`;
  button.title = `This drawing has no geometry of its own, but "${sibling.name}" sits beside it`;
  button.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'OPEN_3D_SIBLING', path: sibling.path });
  });
  toolbarEl.appendChild(button);
}

/**
 * A reload that fails — typically the file read mid-save — must not replace a
 * drawing the user is looking at with an error page; the next save will fix it.
 */
function showReloadError(message: string) {
  showToolbarNotice(`Reload failed — showing the previous version. ${message.split('\n')[0]}`);
}

/** One dismissible notice on the toolbar, replacing the previous one. */
function showToolbarNotice(text: string) {
  if (!toolbarEl) return;
  toolbarEl.querySelector('.dwg-reload-error')?.remove();
  const banner = buildBanner(text);
  banner.classList.add('dwg-reload-error');
  toolbarEl.appendChild(banner);
}

function describe(err: unknown): string {
  return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

function showError(message: string) {
  scene = null;
  batchesPending = false;
  notifyDrawn();
  toolbarEl = null;
  root.innerHTML = '';
  const pre = document.createElement('pre');
  pre.className = 'dwg-error';
  pre.textContent = message;
  root.appendChild(pre);
}

/** The version of the drawing on screen, as the host sent it; the agent's ids are only good for this one. */
let drawingKey: DrawingKey | undefined;

function reply(result: AgentResult): void {
  vscodeApi.postMessage(result);
}

function agentState(): AgentState {
  return { loaded: scene !== null, rendering: batchesPending, drawingKey };
}

function agentScene(): (AgentScene & { pageBounds: (Bounds | null)[] }) | null {
  if (!scene) return null;
  return {
    pageNames: scene.pages.map((page) => page.name),
    pageIndex: scene.pageIndex,
    layersOfPage: scene.pages.map((page) => page.layers.map((layer) => layer.name)),
    hidden: scene.hiddenLayers,
    objectPages: objects.map((obj) => obj.page),
    objectLayers: objects.map((obj) => obj.layer),
    pageBounds: scene.pages.map((page) => page.bounds),
  };
}

/** Carries out a ShowPlan on the page; the plan has already been checked against the drawing. */
function applyShowPlan(plan: Extract<ShowPlan, { ok: true }>): void {
  if (!scene) return;
  if (plan.page !== undefined && plan.page !== scene.pageIndex) goToPage(plan.page);
  if (plan.hiddenLayers) {
    // In place: batches still waiting for a frame hold this very set.
    scene.hiddenLayers.clear();
    for (const name of plan.hiddenLayers) scene.hiddenLayers.add(name);
    applyLayerVisibility();
    refreshLayerControl();
  }
  if (plan.highlight) {
    select(plan.highlight, { zoom: true, inspect: plan.highlight.length === 1 });
  } else if (plan.fit) {
    clearSelection();
    if (activeSvg && fittedView) applyViewBox(activeSvg, fittedView);
    updateStatusBar();
  }
}

async function handleAgentShow(req: Extract<AgentRequest, { kind: 'show' }>): Promise<AgentResult> {
  // A large drawing draws in batches; the first show after opening it waits for them (up to 20 s)
  // rather than being refused. After the wait the plan checks the drawing version again.
  await waitUntilDrawn(() => batchesPending, onDrawn, SHOW_DRAWN_WAIT_MS);
  const view = agentScene();
  if (!view) return { type: 'AGENT_RESULT', requestId: req.requestId, ok: false, message: NOT_LOADED_MESSAGE };
  const plan = planShow(agentState(), view, req.key, req.show);
  if (plan.ok) applyShowPlan(plan);
  return { type: 'AGENT_RESULT', requestId: req.requestId, ok: plan.ok, message: plan.message };
}

/** The page drawn off screen, with hidden layers left out; no highlight, no pan and zoom. */
function renderPageOffscreen(page: DxfPage, hiddenLayers: Set<string>, region?: Bounds): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  const flip = document.createElementNS(SVG_NS, 'g');
  flip.setAttribute('transform', 'scale(1,-1)');
  const content = document.createElementNS(SVG_NS, 'g');
  const index = new LayerIndex<SVGElement>();
  const objIndex = new ObjectIndex<SVGElement>();

  // A region of a big drawing needs only what reaches it: drawing and rasterising all of it takes far longer.
  const pad = region ? Math.max(region.maxX - region.minX, region.maxY - region.minY) * 0.05 : 0;
  const reaches = (entity: DxfEntity): boolean => {
    if (!region) return true;
    const box = computeBounds([entity]);
    return (
      !box ||
      (box.maxX >= region.minX - pad && box.minX <= region.maxX + pad && box.maxY >= region.minY - pad && box.minY <= region.maxY + pad)
    );
  };
  const visible = (entity: DxfEntity) => !hiddenLayers.has(entity.layer) && reaches(entity);
  for (const view of page.viewports ?? []) {
    // Never cull viewport content: it is in model coordinates, the region in sheet coordinates.
    const shown = { ...view, entities: view.entities.filter((e) => !hiddenLayers.has(e.layer)) };
    const el = renderViewport(shown, hiddenLayers, index, objIndex);
    if (el) content.appendChild(el);
  }
  for (const entity of page.entities) {
    if (!visible(entity)) continue;
    const el = renderEntity(entity);
    if (el) content.appendChild(el);
  }
  flip.appendChild(content);
  svg.appendChild(flip);
  return svg;
}

const SNAPSHOT_SIZE = { width: 1600, height: 1200 };

async function handleAgentSnapshot(req: Extract<AgentRequest, { kind: 'snapshot' }>): Promise<AgentResult> {
  const view = agentScene();
  if (!view || !scene) return { type: 'AGENT_RESULT', requestId: req.requestId, ok: false, message: NOT_LOADED_MESSAGE };
  const plan = planSnapshot(agentState(), view, req.key, req.snapshot);
  if (!plan.ok) return { type: 'AGENT_RESULT', requestId: req.requestId, ok: false, message: plan.message };

  const svg = renderPageOffscreen(scene.pages[plan.page], scene.hiddenLayers, req.snapshot.region);
  // A region of the drawing's own proportions would be letterboxed by the 4:3 canvas; widen it so the picture is full.
  const box = regionViewBox(plan.bounds);
  const target = SNAPSHOT_SIZE.width / SNAPSHOT_SIZE.height;
  if (box.w / box.h < target) {
    const w = box.h * target;
    box.x -= (w - box.w) / 2;
    box.w = w;
  } else {
    const h = box.w / target;
    box.y -= (h - box.h) / 2;
    box.h = h;
  }
  applyViewBox(svg, box);
  const png = await toPngBase64(svg, SNAPSHOT_SIZE);
  return { type: 'AGENT_RESULT', requestId: req.requestId, ok: true, message: plan.message, png };
}

/** Answers an agent message exactly once, whatever goes wrong. */
async function answerAgent(data: unknown): Promise<void> {
  const parsed = parseAgentMessage(data);
  if (!parsed) return;
  if ('invalid' in parsed) {
    reply({ type: 'AGENT_RESULT', requestId: parsed.invalid.requestId, ok: false, message: parsed.invalid.message });
    return;
  }
  const request = parsed.request;
  let result: AgentResult;
  try {
    result = request.kind === 'show' ? await handleAgentShow(request) : await handleAgentSnapshot(request);
  } catch (err) {
    const what = request.kind === 'show' ? 'Show' : 'Snapshot';
    result = { type: 'AGENT_RESULT', requestId: request.requestId, ok: false, message: `${what} failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  reply(result);
}

window.addEventListener('message', (event) => {
  if (typeof event.data !== 'object' || event.data === null) return;
  if (event.data.type === 'AGENT_SHOW' || event.data.type === 'AGENT_SNAPSHOT') {
    void answerAgent(event.data);
    return;
  }
  const message = event.data as
    | { type: 'DXF_DATA'; pages: DxfPage[]; skippedEntityTypes: string[]; warnings?: string[]; objects?: ObjectInfo[]; units?: number; key?: DrawingKey; model3d?: Model3dPayload; siblingModel3d?: SiblingModel3d }
    | { type: 'DXF_ERROR'; message: string }
    | { type: 'DIFF_DATA'; diff: DrawingDiff }
    | { type: 'DXF_PROGRESS'; stage: string }
    | Model3dOpenMessage
    | Model3dDataMessage
    | Model3dErrorMessage;

  if (message.type === 'DXF_DATA') {
    try {
      // A save must not throw the user out of the 3D view they are in
      const shown3d = model3d.activeFormat();
      model3d.close();
      renderScene(message.pages, message.skippedEntityTypes, message.warnings, message.objects, message.units);
      // Only a drawing that rendered has a key the agent may use
      drawingKey = message.key;
      warnings2d = message.warnings ?? [];
      siblingModel3d = message.siblingModel3d ?? null;
      // 3D content parsed out of the same file: a toggle over the 2D view offers it
      if (message.model3d) add3dToggle(message.model3d);
      else dxfModel3d = null;
      // An empty drawing with a real 3D model beside it points at that model
      if (siblingModel3d) addSibling3dButton(siblingModel3d);
      if (shown3d === 'dxf3d') open3dView();
      else if (shown3d && siblingModel3d) vscodeApi.postMessage({ type: 'OPEN_3D_SIBLING', path: siblingModel3d.path });
    } catch (err) {
      showError(`Error rendering drawing:\n${describe(err)}`);
    }
  } else if (message.type === 'MODEL3D_OPEN') {
    drawingKey = undefined;
    // Opened from a drawing, the model offers the way back to it
    model3d.showOpen(root, message, scene ? backTo2d : undefined);
  } else if (message.type === 'MODEL3D_DATA') {
    drawingKey = undefined;
    model3d.showData(root, message);
  } else if (message.type === 'MODEL3D_ERROR') {
    // E.g. the engine download was declined
    show3dFailure(message.message);
  } else if (message.type === 'DIFF_DATA') {
    // The same bundle serves the comparison panel
    try {
      renderDiff(root, message.diff);
    } catch (err) {
      showError(`Error rendering comparison:\n${describe(err)}`);
    }
  } else if (message.type === 'DXF_ERROR') {
    if (scene) showReloadError(message.message);
    else showError(message.message);
  } else if (message.type === 'DXF_PROGRESS') {
    // While a drawing is on screen, a reload works in the background.
    if (!scene) showProgress(message.stage);
  }
});

window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && searchControl) {
    event.preventDefault();
    searchControl.open();
  } else if (event.key === 'Backspace' && measuring?.points.length && !(event.target instanceof HTMLInputElement)) {
    measuring.points.pop();
    drawRuler();
    updateStatusBar();
  } else if (event.key === 'Escape') {
    // Innermost first: the search, then the selection and its inspector, then the panel
    if (searchControl?.isOpen()) searchControl.close();
    // A measurement in progress is cleared first, then the tool is left
    else if (measuring) setMeasuring(measuring.points.length > 0);
    else if (selection.length || inspector) clearSelection();
    else if (takeoffPanel) closeTakeoffPanel();
  }
});

showLoading();
vscodeApi.postMessage({ type: 'READY' });

function showLoading() {
  root.innerHTML = '';
  const spinner = document.createElement('div');
  spinner.className = 'dwg-loading';
  spinner.innerHTML = `
    <div class="dwg-spinner"></div>
    <span class="dwg-loading-text">Loading drawing…</span>
  `;
  root.appendChild(spinner);
}

function showProgress(stage: string) {
  const textEl = root.querySelector('.dwg-loading-text');
  if (!textEl) {
    showLoading();
    const newTextEl = root.querySelector('.dwg-loading-text');
    if (newTextEl) newTextEl.textContent = stageLabel(stage);
    return;
  }
  textEl.textContent = stageLabel(stage);
}

function stageLabel(stage: string): string {
  switch (stage) {
    case 'reading': return 'Reading DWG file…';
    case 'converting': return 'Converting DWG → DXF…';
    case 'parsing': return 'Parsing drawing data…';
    default: return 'Processing…';
  }
}
