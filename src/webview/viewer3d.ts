import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ViewPreset = 'iso' | 'top' | 'front' | 'right';

export interface Viewer3dStats {
  objects: number;
  triangles: number;
}

export type CameraDirection = THREE.Vector3;

/**
 * The 3D canvas: an orbitable three.js scene holding one model at a time.
 *
 * Renders on demand — the animation loop stops once the camera settles, so an
 * idle preview costs nothing. Colors track the 2D viewer: the same dark canvas
 * and theme-aware accents read as one extension.
 */
export class Viewer3d {
  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  /** Group the model goes into; the grid lives outside it, so a fit ignores it. */
  private readonly content = new THREE.Group();
  private grid: THREE.GridHelper | null = null;
  private raf = 0;
  private needsRender = true;
  private disposed = false;
  private radius = 1;

  constructor(host: HTMLElement) {
    this.host = host;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio ?? 1, 2));
    // The 2D canvas color (styles.ts) — the 3D view is the same sheet, not a widget of its own.
    this.renderer.setClearColor(new THREE.Color('#1e1e1e'));
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(this.content);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    this.camera.position.set(3, 2.5, 3);

    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x3a4048, 1.6);
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(1.5, 2, 1);
    const fill = new THREE.DirectionalLight(0xffffff, 0.7);
    fill.position.set(-1.5, 0.8, -1.2);
    this.scene.add(hemisphere, key, fill);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.zoomSpeed = 1.2;
    this.controls.addEventListener('change', () => this.wake());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    this.wake();
  }

  /** Replaces the model. The scene is left as the caller built it — no relighting, no reframing. */
  setModel(root: THREE.Object3D): void {
    this.clearModel();
    this.content.add(root);
    this.reground();
    this.fit();
  }

  private clearModel(): void {
    for (const child of [...this.content.children]) {
      this.content.remove(child);
      child.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
    }
  }

  /** Sizes the ground grid to the model, under it, so every model gets a floor that fits. */
  private reground(): void {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.dispose();
      this.grid = null;
    }
    const box = new THREE.Box3().setFromObject(this.content);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(span) || span <= 0) return;
    this.radius = Math.max(span / 2, 1e-4);
    const grid = new THREE.GridHelper(span * 2, 20, 0x4a4a4a, 0x333333);
    const material = grid.material as THREE.Material;
    material.transparent = true;
    material.opacity = 0.5;
    grid.position.set(box.getCenter(new THREE.Vector3()).x, box.min.y, box.getCenter(new THREE.Vector3()).z);
    this.scene.add(grid);
    this.grid = grid;
  }

  /** Moves the camera to frame the whole model from the current direction. */
  fit(): void {
    const box = new THREE.Box3().setFromObject(this.content);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 1e-4);
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 0.8, 1);
    direction.normalize();
    this.camera.position.copy(center).addScaledVector(direction, radius * 2.6);
    this.camera.near = radius / 100;
    this.camera.far = radius * 40;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.wake();
  }

  /** Snaps the camera to a named direction, keeping distance to the model centre. */
  setView(preset: ViewPreset): void {
    const box = new THREE.Box3().setFromObject(this.content);
    const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const distance = this.camera.position.distanceTo(this.controls.target) || this.radius * 2.6;
    const offsets: Record<ViewPreset, [number, number, number]> = {
      iso: [1, 0.8, 1],
      top: [0, 1, 0.0001],
      front: [0, 0, 1],
      right: [1, 0, 0],
    };
    const [x, y, z] = offsets[preset];
    this.camera.position.copy(center).add(new THREE.Vector3(x, y, z).normalize().multiplyScalar(distance));
    this.controls.target.copy(center);
    this.controls.update();
    this.wake();
  }

  private setWireframe(on: boolean, root: THREE.Object3D = this.content): void {
    root.traverse((node) => {
      const mesh = node as THREE.Mesh;
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!material) return;
      for (const m of Array.isArray(material) ? material : [material]) {
        if ('wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = on;
      }
    });
    this.wake();
  }

  toggleWireframe(): boolean {
    const anySolid = this.anySolidMaterial();
    const on = !anySolid;
    this.setWireframe(on);
    return on;
  }

  /** Whether any mesh material currently draws faces — the wireframe toggle flips that. */
  private anySolidMaterial(): boolean {
    let solid = false;
    this.content.traverse((node) => {
      const mesh = node as THREE.Mesh;
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!mesh.geometry || !material) return;
      for (const m of Array.isArray(material) ? material : [material]) {
        if ('wireframe' in m && !(m as THREE.MeshStandardMaterial).wireframe) solid = true;
      }
    });
    return solid;
  }

  setGround(visible: boolean): void {
    if (this.grid) this.grid.visible = visible;
    this.wake();
  }

  stats(): Viewer3dStats {
    let objects = 0;
    let triangles = 0;
    this.content.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.geometry || !(mesh as unknown instanceof THREE.Mesh)) return;
      objects++;
      const geometry = mesh.geometry as THREE.BufferGeometry;
      if (geometry.index) triangles += geometry.index.count / 3;
      else if (geometry.getAttribute('position')) triangles += geometry.getAttribute('position').count / 3;
    });
    return { objects, triangles: Math.round(triangles) };
  }

  private resize(): void {
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.wake();
  }

  /** Restarts the animation loop; it stops itself once the camera settles. */
  private wake(): void {
    this.needsRender = true;
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (): void => {
    this.raf = 0;
    if (this.disposed) return;
    const moving = this.controls.update();
    if (this.needsRender || moving) {
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
    }
    if (moving) this.raf = requestAnimationFrame(this.tick);
  };

  dispose(): void {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.clearModel();
    this.grid?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
