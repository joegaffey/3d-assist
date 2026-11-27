import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (selector, root = document) => root.querySelector(selector);

const dom = {
  canvas: $('#viewport'),
  labels: $('#labels'),
  stage: $('#stage'),
  hint: $('#stage-hint'),
  loading: $('#loading'),
  loadingLabel: $('#loading-label'),
  stageEmpty: $('#stage-empty'),
  modelSelect: $('#model-select'),
  reloadModel: $('#reload-model'),
  uploadModel: $('#upload-model'),
  modelFile: $('#model-file'),
  emptyUpload: $('#empty-upload'),
  dropOverlay: $('#drop-overlay'),
  fitView: $('#fit-view'),
  pickMode: $('#pick-mode'),
  toggleWireframe: $('#toggle-wireframe'),
  inspectReadout: $('#inspect-readout'),
  blenderStatus: $('#blender-status'),
  blenderLabel: $('#blender-label'),
  filterTabs: $('#filter-tabs'),
  commentList: $('#comment-list'),
  commentSummary: $('#comment-summary'),
  notesActivity: $('#notes-activity'),
  partsPanel: $('#parts-panel'),
  partsSummary: $('#parts-summary'),
  partsList: $('#parts-list'),
  showAllParts: $('#show-all-parts'),
  stageFlash: $('#stage-flash'),
  modelPicker: $('.model-picker'),
  modelMeta: $('#model-meta'),
  composer: $('#composer'),
  composerClose: $('#composer-close'),
  composerCancel: $('#composer-cancel'),
  composerSubmit: $('#composer-submit'),
  anchorObject: $('#anchor-object'),
  noteText: $('#note-text'),
  kindPicker: $('#kind-picker'),
  includeShot: $('#include-shot'),
  shotState: $('#shot-state'),
  shotPreview: $('#shot-preview'),
  lightbox: $('#lightbox'),
  lightboxImg: $('#lightbox-img'),
  lightboxClose: $('#lightbox-close'),
  toast: $('#toast'),
};

const MAX_MODEL_BYTES = 256 * 1024 * 1024;

const state = {
  models: [],
  comments: [],
  agent: { status: {} },
  activeModel: null,
  loadedModel: null,
  filter: 'open',
  selectedId: null,
  editingId: null,
  editDraft: '',
  pending: null,
  pinObjects: [],
  loadingToken: 0,
  flight: null,
  hasFramed: false,
  uploading: false,
  pickMode: 'surface',
  wireframe: false,
  wireframeLines: [],
  modelRadius: 0,
  selectedPart: null,
  partVisibility: new Map(),
  commentsLoaded: false,
  flashIds: new Set(),
  flashTimer: null,
  notesActivityTimer: null,
  modelFlashTimer: null,
  toastTimer: null,
  hintTimer: null,
};

const renderer = new THREE.WebGLRenderer({
  canvas: dom.canvas,
  antialias: true,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0e14);
scene.fog = new THREE.Fog(0x0a0e14, 22, 68);

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 800);
camera.position.set(5.5, 3.8, 6.5);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.screenSpacePanning = true;
controls.minDistance = 0.25;
controls.maxDistance = 250;
controls.target.set(0, 1, 0);
controls.addEventListener('start', () => {
  state.flight = null;
});

const labelRenderer = new CSS2DRenderer({ element: dom.labels });
labelRenderer.sortObjects = true;

const environment = new RoomEnvironment();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(environment, 0.04).texture;
scene.environmentIntensity = 0.42;
environment.dispose();
pmrem.dispose();

const hemi = new THREE.HemisphereLight(0xd8e8ff, 0x2a2118, 0.48);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff2e0, 2.05);
keyLight.position.set(6, 9, 5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.left = -9;
keyLight.shadow.camera.right = 9;
keyLight.shadow.camera.top = 9;
keyLight.shadow.camera.bottom = -9;
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 35;
keyLight.shadow.bias = -0.0006;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x9fc2ff, 0.55);
fillLight.position.set(-6, 3.5, 4);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xffb35c, 0.8);
rimLight.position.set(-1, 4, -7);
scene.add(rimLight);

const grid = new THREE.GridHelper(30, 60, 0x39465a, 0x1b2431);
grid.material.transparent = true;
grid.material.opacity = 0.46;
grid.material.depthWrite = false;
grid.position.y = -0.002;
scene.add(grid);

const pinGroup = new THREE.Group();
pinGroup.name = 'review-pins';
scene.add(pinGroup);

const partHighlight = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({
    color: 0x6ee7c8,
    transparent: true,
    opacity: 0.9,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  }),
);
partHighlight.matrixAutoUpdate = false;
partHighlight.frustumCulled = false;
partHighlight.visible = false;
partHighlight.renderOrder = 9;
scene.add(partHighlight);

const hoverGroup = new THREE.Group();
hoverGroup.name = 'inspect-hover';
scene.add(hoverGroup);

const hoverFaceGeometry = new THREE.BufferGeometry();
hoverFaceGeometry.setAttribute(
  'position',
  new THREE.BufferAttribute(new Float32Array(9), 3),
);
const hoverFace = new THREE.Mesh(
  hoverFaceGeometry,
  new THREE.MeshBasicMaterial({
    color: 0xffb35c,
    transparent: true,
    opacity: 0.3,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  }),
);
hoverFace.visible = false;
hoverFace.frustumCulled = false;
hoverFace.renderOrder = 6;
hoverGroup.add(hoverFace);

const hoverEdgeGeometry = new THREE.BufferGeometry();
hoverEdgeGeometry.setAttribute(
  'position',
  new THREE.BufferAttribute(new Float32Array(9), 3),
);
const hoverEdge = new THREE.LineLoop(
  hoverEdgeGeometry,
  new THREE.LineBasicMaterial({
    color: 0xffd7a0,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  }),
);
hoverEdge.visible = false;
hoverEdge.frustumCulled = false;
hoverEdge.renderOrder = 7;
hoverGroup.add(hoverEdge);

const hoverVertex = new THREE.Mesh(
  new THREE.SphereGeometry(1, 18, 12),
  new THREE.MeshBasicMaterial({
    color: 0xffb35c,
    transparent: true,
    opacity: 0.96,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  }),
);
hoverVertex.visible = false;
hoverVertex.frustumCulled = false;
hoverVertex.renderOrder = 8;
hoverGroup.add(hoverVertex);

const loader = new GLTFLoader();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

let modelScene = null;
let pickables = [];
let commentTimer = null;
let modelTimer = null;
let agentTimer = null;
let pendingAgentEvent = null;
let events = null;
let hoverRaf = 0;
const hoverClient = { x: 0, y: 0 };

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function vecArray(vector) {
  return [round(vector.x), round(vector.y), round(vector.z)];
}

function currentCamera() {
  return {
    position: vecArray(camera.position),
    target: vecArray(controls.target),
    fov: round(camera.fov, 2),
  };
}

async function request(url, options = {}) {
  const init = { cache: 'no-store', ...options };
  if (init.body != null && !init.headers) {
    init.headers = { 'content-type': 'application/json' };
  }
  const response = await fetch(url, init);
  const type = response.headers.get('content-type') || '';
  let payload = null;
  try {
    payload = type.includes('application/json') ? await response.json() : await response.text();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && payload.error
        ? payload.error
        : `Request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatTime(value, short = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (short) {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return entities[character];
  });
}

function openNumbers() {
  const ordered = [...state.comments].sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  const numbers = new Map();
  let number = 0;
  for (const comment of ordered) {
    if (!comment.resolved) numbers.set(comment.id, ++number);
  }
  return numbers;
}

function setLoading(visible, label = 'Loading model…') {
  dom.loading.hidden = !visible;
  dom.loadingLabel.textContent = label;
}

function setStageEmpty(visible) {
  dom.stageEmpty.hidden = !visible;
}

function dismissHint() {
  dom.hint.classList.add('is-hidden');
}

function showToast(message, isError = false) {
  clearTimeout(state.toastTimer);
  dom.toast.textContent = message;
  dom.toast.classList.toggle('is-error', isError);
  dom.toast.hidden = false;
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, isError ? 5200 : 3000);
}

function setBlender(health) {
  const online = Boolean(health && health.online);
  dom.blenderStatus.classList.toggle('status-online', online);
  dom.blenderStatus.classList.toggle('status-offline', !online);
  dom.blenderLabel.textContent = online ? 'Blender online' : 'Blender offline';
  if (health) {
    dom.blenderStatus.title = `Blender MCP ${health.host}:${health.port} — ${
      online ? 'connected' : 'not reachable'
    }`;
  }
}

async function refreshHealth() {
  try {
    const health = await request('/api/health');
    setBlender(health.blender);
  } catch {
    setBlender({ online: false });
  }
}

function disposeMaterial(material) {
  if (!material) return;
  for (const value of Object.values(material)) {
    if (value && value.isTexture) value.dispose();
  }
  material.dispose();
}

function disposeModel() {
  if (!modelScene) return;
  scene.remove(modelScene);
  modelScene.traverse((object) => {
    if (object.geometry) object.geometry.dispose();
    if (Array.isArray(object.material)) object.material.forEach(disposeMaterial);
    else if (object.material) disposeMaterial(object.material);
  });
  modelScene = null;
  pickables = [];
  state.loadedModel = null;
  state.wireframeLines = [];
  state.modelRadius = 0;
  partHighlight.visible = false;
  partHighlight.geometry.dispose();
  partHighlight.geometry = new THREE.BufferGeometry();
  dom.partsPanel.hidden = true;
  clearHover();
  renderPins();
}

function clearModel() {
  disposeModel();
  state.selectedPart = null;
  state.partVisibility.clear();
  dom.stageEmpty.hidden = false;
  dom.modelMeta.textContent = '';
}

function updateModelMeta(entry) {
  if (!entry) {
    dom.modelMeta.textContent = state.models.length ? '' : 'No models in models/';
    return;
  }
  dom.modelMeta.textContent = `${entry.name} · ${formatBytes(entry.size)} · ${formatTime(
    entry.modified,
    true,
  )}`;
}

function updateModelSelect() {
  const current = state.activeModel;
  dom.modelSelect.innerHTML = '';
  if (!state.models.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No models';
    dom.modelSelect.append(option);
    dom.modelSelect.disabled = true;
    return;
  }
  dom.modelSelect.disabled = false;
  for (const model of state.models) {
    const option = document.createElement('option');
    option.value = model.name;
    option.textContent = model.name;
    dom.modelSelect.append(option);
  }
  const selected = state.models.some((model) => model.name === current)
    ? current
    : state.models[0].name;
  dom.modelSelect.value = selected;
}

function flyTo(position, target, duration = 620) {
  state.flight = {
    fromPosition: camera.position.clone(),
    toPosition: position.clone(),
    fromTarget: controls.target.clone(),
    toTarget: target.clone(),
    start: performance.now(),
    duration,
  };
  state.hasFramed = true;
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function updateFlight(now) {
  const flight = state.flight;
  if (!flight) return;
  const progress = Math.min(1, (now - flight.start) / flight.duration);
  const eased = easeInOutCubic(progress);
  camera.position.lerpVectors(flight.fromPosition, flight.toPosition, eased);
  controls.target.lerpVectors(flight.fromTarget, flight.toTarget, eased);
  if (progress >= 1) state.flight = null;
}

function modelBounds() {
  if (!modelScene) return null;
  const box = new THREE.Box3().setFromObject(modelScene);
  if (box.isEmpty()) return null;
  return box;
}

function fitView(animated = true) {
  const box = modelBounds();
  if (!box) {
    const target = new THREE.Vector3(0, 1, 0);
    const position = new THREE.Vector3(5.5, 3.8, 6.5);
    if (animated) flyTo(position, target);
    else {
      camera.position.copy(position);
      controls.target.copy(target);
    }
    return;
  }
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.5 || 1;
  state.modelRadius = radius;
  const vertical = THREE.MathUtils.degToRad(camera.fov) / 2;
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  const distance = (radius / Math.sin(Math.min(vertical, horizontal))) * 1.12;
  const direction = new THREE.Vector3(0.82, 0.55, 1).normalize();
  const position = center.clone().add(direction.multiplyScalar(distance));
  controls.minDistance = Math.max(radius * 0.04, 0.05);
  controls.maxDistance = Math.max(radius * 45, 40);
  camera.near = Math.max(distance / 2000, 0.005);
  camera.far = Math.max(distance * 60, 120);
  camera.updateProjectionMatrix();
  grid.position.y = box.min.y - 0.002;
  if (animated) flyTo(position, center);
  else {
    camera.position.copy(position);
    controls.target.copy(center);
  }
}

function applyCamera(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.position) || !Array.isArray(snapshot.target)) return;
  const position = new THREE.Vector3().fromArray(snapshot.position);
  const target = new THREE.Vector3().fromArray(snapshot.target);
  if (Number.isFinite(Number(snapshot.fov))) {
    camera.fov = Number(snapshot.fov);
    camera.updateProjectionMatrix();
  }
  flyTo(position, target, 680);
}

function captureScreenshot() {
  if (!dom.canvas.width || !dom.canvas.height) return null;
  try {
    renderer.render(scene, camera);
    return dom.canvas.toDataURL('image/jpeg', 0.86);
  } catch {
    return null;
  }
}

function renderPins() {
  for (const object of state.pinObjects) {
    pinGroup.remove(object);
    if (object.element && object.element.parentNode) object.element.remove();
  }
  state.pinObjects = [];
  if (!modelScene) return;

  const numbers = openNumbers();
  for (const comment of state.comments) {
    if (comment.resolved || !Array.isArray(comment.point)) continue;
    if (comment.model && comment.model !== state.loadedModel) continue;
    const number = numbers.get(comment.id);
    if (!number) continue;

    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'pin';
    element.textContent = String(number);
    element.title = comment.text || `Note ${number}`;
    element.setAttribute('aria-label', `Open note ${number}: ${comment.text || ''}`);
    element.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusComment(comment.id);
    });

    const object = new CSS2DObject(element);
    object.position.fromArray(comment.point);
    pinGroup.add(object);
    state.pinObjects.push(object);
  }

  if (state.pending) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'pin pin-pending';
    element.textContent = '+';
    element.title = 'New note anchor';
    element.setAttribute('aria-label', 'New note anchor');
    element.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      dom.noteText.focus();
    });
    const object = new CSS2DObject(element);
    object.position.fromArray(state.pending.point);
    pinGroup.add(object);
    state.pinObjects.push(object);
  }
}

function partLabel(mesh, index = 0) {
  return mesh.name || (mesh.parent && mesh.parent.name) || `Mesh ${index + 1}`;
}

function partMeshes() {
  return pickables.map((mesh, index) => ({ mesh, name: partLabel(mesh, index) }));
}

function updatePartHighlight() {
  const part = partMeshes().find((item) => item.name === state.selectedPart);
  if (!part || !part.mesh.visible) {
    partHighlight.visible = false;
    return;
  }
  partHighlight.geometry.dispose();
  partHighlight.geometry = new THREE.WireframeGeometry(part.mesh.geometry);
  partHighlight.matrix.copy(part.mesh.matrixWorld);
  partHighlight.updateMatrixWorld(true);
  partHighlight.visible = true;
}

function renderParts() {
  if (!modelScene || !pickables.length) {
    dom.partsPanel.hidden = true;
    dom.partsList.innerHTML = '';
    dom.partsSummary.textContent = '';
    return;
  }

  dom.partsPanel.hidden = false;
  const parts = partMeshes();
  const hidden = parts.filter((part) => !part.mesh.visible).length;
  dom.partsSummary.textContent = `${parts.length} part${parts.length === 1 ? '' : 's'}${
    hidden ? ` · ${hidden} hidden` : ''
  }`;
  dom.showAllParts.disabled = hidden === 0;

  dom.partsList.innerHTML = parts
    .map(({ mesh, name }) => {
      const visible = mesh.visible;
      const selected = state.selectedPart === name;
      const safe = escapeHtml(name);
      const eye = visible
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
             <path d="M2.4 12s3.6-6.4 9.6-6.4S21.6 12 21.6 12s-3.6 6.4-9.6 6.4S2.4 12 2.4 12Z" />
             <circle cx="12" cy="12" r="2.6" />
           </svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
             <path d="M2.4 12s3.6-6.4 9.6-6.4S21.6 12 21.6 12s-3.6 6.4-9.6 6.4S2.4 12 2.4 12Z" />
             <circle cx="12" cy="12" r="2.6" />
             <path d="M4 4l16 16" />
           </svg>`;
      return `<div class="part-row${selected ? ' is-selected' : ''}${
        visible ? '' : ' is-hidden'
      }" data-name="${safe}">
        <button type="button" class="part-select" data-action="select" title="Select ${safe}">
          <span class="part-dot" aria-hidden="true"></span>
          <span class="part-name">${safe}</span>
        </button>
        <button type="button" class="part-eye${visible ? '' : ' is-hidden'}" data-action="visibility"
          aria-pressed="${visible ? 'false' : 'true'}"
          aria-label="${visible ? 'Hide' : 'Show'} ${safe}"
          title="${visible ? 'Hide' : 'Show'} ${safe}">${eye}</button>
      </div>`;
    })
    .join('');
}

function selectPart(name) {
  state.selectedPart = state.selectedPart === name ? null : name;
  renderParts();
  updatePartHighlight();
}

function setPartVisible(name, visible, { announce = true } = {}) {
  state.partVisibility.set(name, visible);
  for (const part of partMeshes()) {
    if (part.name === name) part.mesh.visible = visible;
  }
  updatePartHighlight();
  renderParts();
  if (announce) showToast(`${name} ${visible ? 'shown' : 'hidden'}`);
}

function showAllParts() {
  for (const part of partMeshes()) {
    part.mesh.visible = true;
    state.partVisibility.set(part.name, true);
  }
  updatePartHighlight();
  renderParts();
  showToast('All parts shown');
}

function applyPartVisibility() {
  const names = new Set();
  for (const part of partMeshes()) {
    names.add(part.name);
    part.mesh.visible = state.partVisibility.get(part.name) !== false;
  }
  if (state.selectedPart && !names.has(state.selectedPart)) state.selectedPart = null;
  renderParts();
  updatePartHighlight();
}

function raycastAt(clientX, clientY) {
  const rect = dom.canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return [];
  pointer.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointer, camera);
  return raycaster.intersectObjects(
    pickables.filter((mesh) => mesh.visible),
    false,
  );
}

function resolveHit(hit) {
  const mesh = hit.object;
  const attribute = mesh.geometry.getAttribute('position');
  const face = hit.face;
  const indices = face ? [face.a, face.b, face.c] : [0, 1, 2];
  const points = indices.map((index) =>
    new THREE.Vector3().fromBufferAttribute(attribute, index).applyMatrix4(mesh.matrixWorld),
  );

  const barycentric = new THREE.Vector3();
  const hasBarycentric =
    points.length === 3 &&
    THREE.Triangle.getBarycoord(hit.point, points[0], points[1], points[2], barycentric) !==
      null;

  let vertexIndex = null;
  let vertexPoint = null;
  if (state.pickMode === 'vertex' && points.length === 3) {
    let best = Infinity;
    for (let index = 0; index < points.length; index += 1) {
      const distance = points[index].distanceToSquared(hit.point);
      if (distance < best) {
        best = distance;
        vertexIndex = indices[index];
        vertexPoint = points[index];
      }
    }
  }

  const objectName = mesh.name || (mesh.parent && mesh.parent.name) || 'Model surface';
  const pick =
    state.pickMode === 'surface'
      ? null
      : {
          type: state.pickMode,
          faceIndex: Number.isInteger(hit.faceIndex) ? hit.faceIndex : null,
          vertexIndex: state.pickMode === 'vertex' ? vertexIndex : null,
          vertexIndices: indices.every(Number.isInteger) ? indices : null,
          triangle: points.length === 3 ? points.map(vecArray) : null,
          barycentric:
            state.pickMode === 'face' && hasBarycentric
              ? [round(barycentric.x), round(barycentric.y), round(barycentric.z)]
              : null,
        };

  return {
    hit,
    objectName,
    point: state.pickMode === 'vertex' && vertexPoint ? vertexPoint : hit.point,
    pick,
    points,
    indices,
    vertexIndex,
    vertexPoint,
  };
}

function clearHover() {
  hoverFace.visible = false;
  hoverEdge.visible = false;
  hoverVertex.visible = false;
  dom.inspectReadout.hidden = true;
  dom.inspectReadout.textContent = '';
}

function applyHover(target) {
  if (state.pickMode === 'face' && target.points.length === 3) {
    const positions = hoverFaceGeometry.getAttribute('position');
    const edges = hoverEdgeGeometry.getAttribute('position');
    target.points.forEach((point, index) => {
      positions.setXYZ(index, point.x, point.y, point.z);
      edges.setXYZ(index, point.x, point.y, point.z);
    });
    positions.needsUpdate = true;
    edges.needsUpdate = true;
    hoverFace.visible = true;
    hoverEdge.visible = true;
    hoverVertex.visible = false;
  } else if (state.pickMode === 'vertex' && target.vertexPoint) {
    hoverVertex.position.copy(target.vertexPoint);
    hoverVertex.scale.setScalar(Math.max(state.modelRadius * 0.007, 0.0025));
    hoverVertex.visible = true;
    hoverFace.visible = false;
    hoverEdge.visible = false;
  } else {
    clearHover();
    return;
  }

  const label = [target.objectName];
  if (target.pick && target.pick.type === 'face') {
    label.push(`triangle ${target.pick.faceIndex}`);
    if (target.pick.vertexIndices) {
      label.push(`vertices ${target.pick.vertexIndices.join(', ')}`);
    }
  } else if (target.pick && target.pick.type === 'vertex') {
    label.push(`vertex ${target.pick.vertexIndex}`);
    if (Number.isInteger(target.pick.faceIndex)) {
      label.push(`triangle ${target.pick.faceIndex}`);
    }
  }
  dom.inspectReadout.textContent = label.join(' · ');
  dom.inspectReadout.hidden = false;
}

function updateHover() {
  if (!modelScene || state.pickMode === 'surface' || !pickables.length) {
    clearHover();
    return;
  }
  const hits = raycastAt(hoverClient.x, hoverClient.y);
  if (!hits.length) {
    clearHover();
    return;
  }
  applyHover(resolveHit(hits[0]));
}

function queueHover(clientX, clientY) {
  hoverClient.x = clientX;
  hoverClient.y = clientY;
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    updateHover();
  });
}

const PICK_HINTS = {
  surface: 'Click the model to leave a note',
  face: 'Click a triangle to target that face',
  vertex: 'Click near a vertex to snap to it',
};

function setPickMode(mode) {
  if (!PICK_HINTS[mode]) return;
  state.pickMode = mode;
  for (const button of dom.pickMode.querySelectorAll('button')) {
    const active = button.dataset.pick === mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  clearHover();
  dom.hint.textContent = PICK_HINTS[mode];
  dom.hint.classList.remove('is-hidden');
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(dismissHint, 3500);
}

function buildWireframe() {
  if (!modelScene) return;
  for (const mesh of pickables) {
    if (mesh.userData.__wireframe) continue;
    const lines = new THREE.LineSegments(
      new THREE.WireframeGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({
        color: 0x8fd8ff,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
    );
    lines.name = '__wireframe';
    lines.renderOrder = 2;
    lines.visible = state.wireframe;
    mesh.add(lines);
    mesh.userData.__wireframe = lines;
    state.wireframeLines.push(lines);
  }
}

function setWireframe(enabled) {
  state.wireframe = Boolean(enabled);
  dom.toggleWireframe.classList.toggle('is-active', state.wireframe);
  dom.toggleWireframe.setAttribute('aria-pressed', String(state.wireframe));
  if (state.wireframe) buildWireframe();
  for (const lines of state.wireframeLines) lines.visible = state.wireframe;
}

function agentBadge(comment) {
  const info = state.agent && state.agent.status ? state.agent.status[comment.id] : null;
  if (!info) return '';
  const labels = {
    working: 'Agent working',
    done: 'Handled',
    blocked: 'Blocked',
    skipped: 'Skipped',
  };
  const label = labels[info.status] || info.status;
  const title = [
    info.owner ? `owner: ${info.owner}` : null,
    info.summary || null,
    info.completedAt ? `completed: ${formatTime(info.completedAt)}` : null,
    info.expiresAt ? `lease ends: ${formatTime(info.expiresAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return `<span class="agent-badge agent-${escapeHtml(info.status)}"${
    title ? ` title="${escapeHtml(title)}"` : ''
  }>${escapeHtml(label)}</span>`;
}

function commentCard(comment, number) {
  const kind = ['feedback', 'instruction', 'note'].includes(comment.kind)
    ? comment.kind
    : 'feedback';
  const label = kind === 'instruction' ? 'Instruction' : kind === 'note' ? 'Note' : 'Feedback';
  const object = comment.objectName
    ? `<div class="comment-object" title="${escapeHtml(comment.objectName)}">${escapeHtml(
        comment.objectName,
      )}</div>`
    : '';
  const point = Array.isArray(comment.point)
    ? `<div class="comment-coords">${comment.point.map((n) => Number(n).toFixed(2)).join(', ')}</div>`
    : '';
  const pick = comment.pick;
  const target =
    pick && pick.type === 'face'
      ? `triangle ${pick.faceIndex}${
          pick.vertexIndices ? ` · v ${pick.vertexIndices.join(', ')}` : ''
        }`
      : pick && pick.type === 'vertex'
        ? `vertex ${pick.vertexIndex}${
            Number.isInteger(pick.faceIndex) ? ` · tri ${pick.faceIndex}` : ''
          }`
        : '';
  const targetLine = target ? `<div class="comment-target">${escapeHtml(target)}</div>` : '';
  const shot = comment.screenshotUrl
    ? `<button type="button" class="comment-shot" data-action="shot" title="Open screenshot">
         <img src="${escapeHtml(comment.screenshotUrl)}" alt="Screenshot for note ${number ?? 'resolved'}" loading="lazy" />
       </button>`
    : '';
  const cameraAction = comment.camera
    ? '<button type="button" class="mini-btn" data-action="camera">View</button>'
    : '';
  const undoable = Boolean(
    state.agent && state.agent.status && state.agent.status[comment.id]?.undoable,
  );
  const editing = state.editingId === comment.id;
  const editButton =
    !comment.resolved && !editing
      ? '<button type="button" class="mini-btn" data-action="edit">Edit</button>'
      : '';
  const textBlock = editing
    ? `<textarea class="comment-edit-input" data-edit-id="${escapeHtml(
        comment.id,
      )}" rows="4" maxlength="4000">${escapeHtml(state.editDraft)}</textarea>`
    : `<p class="comment-text">${escapeHtml(comment.text)}</p>`;
  const actions = editing
    ? `<button type="button" class="mini-btn undo" data-action="save-edit">Save</button>
       <button type="button" class="mini-btn" data-action="cancel-edit">Cancel</button>`
    : `${cameraAction}
       ${
         undoable
           ? '<button type="button" class="mini-btn undo" data-action="undo">Undo</button>'
           : ''
       }
       ${editButton}
       <button type="button" class="mini-btn resolve" data-action="resolve">${
         comment.resolved ? 'Reopen' : 'Resolve'
       }</button>
       <span class="spacer"></span>
       <button type="button" class="mini-btn danger" data-action="delete">Delete</button>`;
  const labelNumber = comment.resolved ? '✓' : number ?? '·';

  return `
    <article class="comment-card${comment.resolved ? ' is-resolved' : ''}${
      state.selectedId === comment.id ? ' is-selected' : ''
    }${state.flashIds.has(comment.id) ? ' is-flash' : ''}${
      editing ? ' is-editing' : ''
    }" data-id="${escapeHtml(comment.id)}">
      <div class="comment-number">${labelNumber}</div>
      <div class="comment-body">
        <div class="comment-topline">
          <span class="kind-badge kind-${kind}">${label}</span>
          ${agentBadge(comment)}
          <span class="comment-time" title="${escapeHtml(comment.createdAt)}">${formatTime(
            comment.createdAt,
            true,
          )}</span>
        </div>
        ${object}
        ${textBlock}
        ${shot}
        ${point}
        ${targetLine}
        <div class="comment-actions">${actions}</div>
      </div>
    </article>
  `;
}

function visibleComments() {
  const ordered = [...state.comments].sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  if (state.filter === 'resolved') return ordered.filter((comment) => comment.resolved);
  if (state.filter === 'all') return ordered;
  return ordered.filter((comment) => !comment.resolved);
}

function renderComments() {
  const numbers = openNumbers();
  const open = state.comments.filter((comment) => !comment.resolved).length;
  const resolved = state.comments.length - open;
  dom.commentSummary.textContent = `${open} open · ${resolved} resolved`;

  for (const button of dom.filterTabs.querySelectorAll('button')) {
    button.classList.toggle('is-active', button.dataset.filter === state.filter);
  }

  const comments = visibleComments();
  if (!comments.length) {
    dom.commentList.innerHTML = `
      <div class="list-empty">
        <strong>${state.comments.length ? 'Nothing here' : 'No notes yet'}</strong>
        ${
          state.comments.length
            ? `There are no ${state.filter === 'open' ? 'open' : state.filter} notes.`
            : 'Click the model to add the first note.'
        }
      </div>
    `;
    return;
  }

  dom.commentList.innerHTML = comments
    .map((comment) => commentCard(comment, numbers.get(comment.id)))
    .join('');
}

function commentSignature(comment) {
  return `${comment.resolved}|${comment.updatedAt}|${comment.text}|${comment.kind}`;
}

function showNotesActivity(label) {
  dom.notesActivity.textContent = label;
  dom.notesActivity.hidden = false;
  clearTimeout(state.notesActivityTimer);
  state.notesActivityTimer = setTimeout(() => {
    dom.notesActivity.hidden = true;
  }, 4500);
}

function scheduleCommentFlashClear() {
  clearTimeout(state.flashTimer);
  state.flashTimer = setTimeout(() => {
    state.flashIds.clear();
    for (const card of dom.commentList.querySelectorAll('.comment-card.is-flash')) {
      card.classList.remove('is-flash');
    }
  }, 1800);
}

async function refreshComments({ source = 'local' } = {}) {
  const previous = new Map(state.comments.map((comment) => [comment.id, comment]));
  const firstLoad = !state.commentsLoaded;
  const [data, agentData] = await Promise.all([
    request('/api/comments'),
    request('/api/agent/state').catch(() => null),
  ]);
  if (agentData) state.agent = agentData;
  const comments = Array.isArray(data.comments) ? data.comments : [];
  const next = new Map(comments.map((comment) => [comment.id, comment]));

  const added = [];
  const changed = [];
  const removed = [];
  if (!firstLoad) {
    for (const [id, comment] of next) {
      const before = previous.get(id);
      if (!before) added.push(id);
      else if (commentSignature(before) !== commentSignature(comment)) changed.push(id);
    }
    for (const id of previous.keys()) {
      if (!next.has(id)) removed.push(id);
    }
  }

  state.comments = comments;
  state.commentsLoaded = true;
  if (state.editingId) {
    const editing = comments.find((comment) => comment.id === state.editingId);
    if (!editing || editing.resolved) {
      state.editingId = null;
      state.editDraft = '';
    }
  }
  if (added.length || changed.length || removed.length) {
    state.flashIds = new Set([...added, ...changed]);
  }
  renderComments();
  renderPins();

  if (!added.length && !changed.length && !removed.length) return;
  scheduleCommentFlashClear();

  if (source !== 'sse') return;
  if (added.length) {
    showNotesActivity(added.length === 1 ? 'New note' : `${added.length} new notes`);
    showToast(added.length === 1 ? 'New note added' : `${added.length} new notes added`);
    requestAnimationFrame(() => {
      const id = added[added.length - 1];
      const card = dom.commentList.querySelector(
        `.comment-card[data-id="${CSS.escape(id)}"]`,
      );
      if (card) card.scrollIntoView({ block: 'nearest' });
    });
  } else if (changed.length) {
    showNotesActivity('Note updated');
    showToast(changed.length === 1 ? 'Note updated' : 'Notes updated');
  } else {
    showNotesActivity('Note removed');
    showToast(removed.length === 1 ? 'Note removed' : 'Notes removed');
  }
}

function queueComments() {
  clearTimeout(commentTimer);
  commentTimer = setTimeout(() => {
    refreshComments({ source: 'sse' }).catch(() => {});
  }, 120);
}

async function persistActiveModel(name) {
  try {
    await request('/api/active-model', {
      method: 'POST',
      body: JSON.stringify({ model: name }),
    });
  } catch {
    showToast('Could not save the active model', true);
  }
}

function loadModel(name, { fit = false } = {}) {
  const entry = state.models.find((model) => model.name === name);
  if (!entry) return Promise.resolve(false);
  const token = ++state.loadingToken;
  const previous = state.loadedModel;
  setLoading(true, `Loading ${name}…`);

  return new Promise((resolve) => {
    loader.load(
      `${entry.url}?v=${Math.round(entry.modified)}`,
      (gltf) => {
        if (token !== state.loadingToken) {
          gltf.scene.traverse((object) => {
            if (object.geometry) object.geometry.dispose();
            if (Array.isArray(object.material)) object.material.forEach(disposeMaterial);
            else if (object.material) disposeMaterial(object.material);
          });
          resolve(false);
          return;
        }

        disposeModel();
        const root = gltf.scene;
        root.traverse((object) => {
          if (object.isMesh) {
            object.castShadow = true;
            object.receiveShadow = true;
            if (object.material) {
              const materials = Array.isArray(object.material) ? object.material : [object.material];
              for (const material of materials) {
                if (material.isMeshStandardMaterial && material.envMapIntensity !== undefined) {
                  material.envMapIntensity = 0.85;
                }
              }
            }
          }
        });
        scene.add(root);
        modelScene = root;
        pickables = [];
        root.traverse((object) => {
          if (object.isMesh) pickables.push(object);
        });
        state.loadedModel = name;
        state.activeModel = name;
        setStageEmpty(false);
        updateModelMeta(entry);
        const bounds = modelBounds();
        if (bounds) {
          const size = bounds.getSize(new THREE.Vector3());
          state.modelRadius = Math.max(size.x, size.y, size.z) * 0.5 || 1;
        }
        if (previous !== name) {
          state.selectedPart = null;
          state.partVisibility.clear();
        }
        applyPartVisibility();
        renderPins();
        if (state.wireframe) setWireframe(true);
        if (fit || previous !== name || !state.hasFramed) fitView(true);
        setLoading(false);
        if (previous && previous !== name) state.selectedId = null;
        resolve(true);
      },
      undefined,
      (error) => {
        if (token !== state.loadingToken) {
          resolve(false);
          return;
        }
        console.error('[3d-assist] model load failed', error);
        setLoading(false);
        showToast(`Could not load ${name}`, true);
        if (!modelScene) setStageEmpty(true);
        resolve(false);
      },
    );
  });
}

async function switchModel(name, { fit = true, persist = true } = {}) {
  if (!name || !state.models.some((model) => model.name === name)) return false;
  state.activeModel = name;
  dom.modelSelect.value = name;
  if (persist) await persistActiveModel(name);
  return loadModel(name, { fit });
}

async function uploadModel(file) {
  if (!file) return;
  const name = file.name || 'model.glb';
  if (!/\.(glb|gltf)$/i.test(name)) {
    showToast('Choose a .glb or .gltf file', true);
    return;
  }
  if (!file.size) {
    showToast('That file is empty', true);
    return;
  }
  if (file.size > MAX_MODEL_BYTES) {
    showToast('Model is larger than 256 MB', true);
    return;
  }
  if (state.uploading) {
    showToast('An upload is already in progress', true);
    return;
  }

  const existing = state.models.some((model) => model.name === name);
  if (existing && !window.confirm(`Replace ${name}?`)) return;
  const query = new URLSearchParams({ name });
  if (existing) query.set('overwrite', '1');

  state.uploading = true;
  dom.uploadModel.disabled = true;
  setLoading(true, `Uploading ${name}…`);
  showToast(`Uploading ${name}…`);
  try {
    const result = await request(`/api/models?${query.toString()}`, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    await refreshModels();
    const uploaded = result?.model;
    if (!uploaded) throw new Error('The server did not return the uploaded model');
    if (state.loadedModel !== uploaded.name) {
      await switchModel(uploaded.name, { fit: true });
    } else {
      state.activeModel = uploaded.name;
      dom.modelSelect.value = uploaded.name;
      updateModelMeta(uploaded);
    }
    dismissHint();
    flashModelUpdate();
    showToast(`Loaded ${uploaded.name}`);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.uploading = false;
    dom.uploadModel.disabled = false;
    setLoading(false);
  }
}

function flashModelUpdate() {
  dom.stageFlash.classList.remove('is-active');
  void dom.stageFlash.offsetWidth;
  dom.stageFlash.classList.add('is-active');
  dom.modelPicker.classList.remove('is-updated');
  void dom.modelPicker.offsetWidth;
  dom.modelPicker.classList.add('is-updated');
  clearTimeout(state.modelFlashTimer);
  state.modelFlashTimer = setTimeout(() => {
    dom.stageFlash.classList.remove('is-active');
    dom.modelPicker.classList.remove('is-updated');
  }, 1400);
}

function announceModelUpdate(name) {
  flashModelUpdate();
  showToast(`Model updated: ${name}`);
}

async function refreshModels({ source = 'local' } = {}) {
  const previous = new Map(state.models.map((model) => [model.name, model]));
  const data = await request('/api/models');
  const models = Array.isArray(data.models) ? data.models : [];
  const loadedBefore = state.loadedModel;
  state.models = models;

  if (!models.length) {
    state.activeModel = null;
    clearModel();
    updateModelSelect();
    updateModelMeta(null);
    renderPins();
    return;
  }

  const next = models.some((model) => model.name === state.activeModel)
    ? state.activeModel
    : models[0].name;
  const entry = models.find((model) => model.name === next);
  const previousEntry = previous.get(loadedBefore);
  const fileChanged =
    loadedBefore === next &&
    previousEntry &&
    (previousEntry.modified !== entry.modified ||
      previousEntry.size !== entry.size);
  const changed =
    loadedBefore !== next || !previousEntry || fileChanged;
  const listChanged =
    models.length !== previous.size ||
    models.some((model) => {
      const before = previous.get(model.name);
      return (
        !before ||
        before.modified !== model.modified ||
        before.size !== model.size
      );
    });

  if (next !== state.activeModel) {
    state.activeModel = next;
    await persistActiveModel(next);
  }
  updateModelSelect();
  updateModelMeta(entry);

  if (changed && loadedBefore === next) {
    await loadModel(next, { fit: false });
    if (source === 'sse' && fileChanged) announceModelUpdate(next);
  } else if (loadedBefore !== next) {
    await loadModel(next, { fit: true });
    if (source === 'sse') {
      flashModelUpdate();
      showToast(`Switched to ${next}`);
    }
  } else if (source === 'sse' && listChanged) {
    flashModelUpdate();
    showToast('Model list updated');
  }
}

function queueModels() {
  clearTimeout(modelTimer);
  modelTimer = setTimeout(() => {
    refreshModels({ source: 'sse' }).catch(() => {});
  }, 160);
}

function setKind(kind) {
  if (state.pending) state.pending.kind = kind;
  for (const button of dom.kindPicker.querySelectorAll('button')) {
    const active = button.dataset.kind === kind;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-checked', String(active));
  }
}

function syncShotPreview() {
  const enabled = dom.includeShot.checked;
  const shot = state.pending && state.pending.screenshot;
  dom.shotPreview.hidden = !(enabled && shot);
  dom.shotState.textContent = !enabled ? 'Not attached' : shot ? 'Captured' : 'Unavailable';
}

function closeComposer() {
  state.pending = null;
  dom.composer.hidden = true;
  dom.noteText.value = '';
  dom.shotPreview.hidden = true;
  dom.shotPreview.removeAttribute('src');
  renderPins();
}

function beginNote(point, objectName, pick = null) {
  const wasOpen = !dom.composer.hidden;
  dismissHint();
  state.pending = {
    point: vecArray(point),
    objectName: objectName || null,
    pick,
    camera: currentCamera(),
    screenshot: captureScreenshot(),
    kind: wasOpen && state.pending ? state.pending.kind : 'feedback',
  };
  if (!wasOpen) {
    dom.noteText.value = '';
    setKind('feedback');
  }
  const target =
    pick && pick.type === 'face'
      ? ` · triangle ${pick.faceIndex}`
      : pick && pick.type === 'vertex'
        ? ` · vertex ${pick.vertexIndex}`
        : '';
  dom.anchorObject.textContent = `${state.pending.objectName || 'Model surface'}${target}`;
  dom.shotPreview.src = state.pending.screenshot || '';
  dom.composer.hidden = false;
  syncShotPreview();
  renderPins();
  requestAnimationFrame(() => dom.noteText.focus());
}

async function submitNote(event) {
  event.preventDefault();
  if (!state.pending) return;
  const text = dom.noteText.value.trim();
  if (!text) {
    dom.noteText.focus();
    return;
  }
  const body = {
    text,
    kind: state.pending.kind || 'feedback',
    point: state.pending.point,
    objectName: state.pending.objectName,
    pick: state.pending.pick,
    camera: state.pending.camera,
    model: state.loadedModel,
    screenshot: dom.includeShot.checked ? state.pending.screenshot : null,
  };
  dom.composerSubmit.disabled = true;
  dom.composerSubmit.textContent = 'Adding…';
  try {
    await request('/api/comments', { method: 'POST', body: JSON.stringify(body) });
    closeComposer();
    await refreshComments();
    showToast('Note added');
  } catch (error) {
    showToast(error.message, true);
  } finally {
    dom.composerSubmit.disabled = false;
    dom.composerSubmit.textContent = 'Add note';
  }
}

async function toggleResolved(id) {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment) return;
  try {
    await request(`/api/comments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved: !comment.resolved }),
    });
    await refreshComments();
    showToast(comment.resolved ? 'Note reopened' : 'Note resolved');
  } catch (error) {
    showToast(error.message, true);
  }
}

function startCommentEdit(id) {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment || comment.resolved) return;
  state.editingId = id;
  state.editDraft = comment.text;
  renderComments();
  requestAnimationFrame(() => {
    const input = dom.commentList.querySelector(
      `.comment-edit-input[data-edit-id="${CSS.escape(id)}"]`,
    );
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

function cancelCommentEdit() {
  state.editingId = null;
  state.editDraft = '';
  renderComments();
}

async function saveCommentEdit(id) {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment) return;
  const text = state.editDraft.trim();
  if (!text) {
    showToast('Note text cannot be empty', true);
    return;
  }
  if (text === comment.text) {
    cancelCommentEdit();
    return;
  }
  try {
    await request(`/api/comments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ text }),
    });
    state.editingId = null;
    state.editDraft = '';
    await refreshComments();
    showToast('Note updated — queued for agent review');
  } catch (error) {
    showToast(error.message, true);
  }
}

async function undoComment(id) {
  const info = state.agent && state.agent.status ? state.agent.status[id] : null;
  if (!info || !info.undoable) return;
  if (
    !window.confirm(
      'Undo this note\'s model change? Any later agent changes to the same model will also be reverted.',
    )
  ) {
    return;
  }
  try {
    const result = await request(`/api/agent/comments/${encodeURIComponent(id)}/undo`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    });
    await refreshComments();
    showToast(
      `Reverted ${result.reverted.length} note${result.reverted.length === 1 ? '' : 's'}`,
    );
  } catch (error) {
    showToast(error.message, true);
  }
}

async function removeComment(id) {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment) return;
  if (!window.confirm('Delete this note and its screenshot?')) return;
  try {
    await request(`/api/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (state.selectedId === id) state.selectedId = null;
    await refreshComments();
    showToast('Note deleted');
  } catch (error) {
    showToast(error.message, true);
  }
}

function focusPoint(point) {
  const target = new THREE.Vector3().fromArray(point);
  const direction = camera.position.clone().sub(controls.target).normalize();
  const distance = Math.max(camera.position.distanceTo(controls.target), 1.5);
  flyTo(target.clone().add(direction.multiplyScalar(distance)), target, 560);
}

async function focusComment(id) {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment) return;
  if (
    comment.model &&
    comment.model !== state.loadedModel &&
    state.models.some((model) => model.name === comment.model)
  ) {
    await switchModel(comment.model, { fit: false });
  }
  state.selectedId = id;
  renderComments();
  renderPins();
  if (comment.camera) applyCamera(comment.camera);
  else if (Array.isArray(comment.point)) focusPoint(comment.point);
}

function openLightbox(url) {
  dom.lightboxImg.src = url;
  dom.lightbox.hidden = false;
}

function closeLightbox() {
  dom.lightbox.hidden = true;
  dom.lightboxImg.removeAttribute('src');
}

function bindUi() {
  dom.modelSelect.addEventListener('change', () => {
    if (dom.modelSelect.value) switchModel(dom.modelSelect.value, { fit: true });
  });

  dom.reloadModel.addEventListener('click', async () => {
    if (!state.loadedModel) {
      await refreshModels();
      return;
    }
    const name = state.loadedModel;
    await refreshModels();
    if (state.loadedModel === name) {
      await loadModel(name, { fit: false });
      flashModelUpdate();
      showToast('Model reloaded');
    }
  });

  dom.uploadModel.addEventListener('click', () => dom.modelFile.click());
  dom.emptyUpload.addEventListener('click', () => dom.modelFile.click());
  dom.modelFile.addEventListener('change', () => {
    const file = dom.modelFile.files && dom.modelFile.files[0];
    dom.modelFile.value = '';
    if (file) uploadModel(file);
  });

  let dragDepth = 0;
  const hasFiles = (event) =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const showDrop = (visible) => {
    dom.dropOverlay.hidden = !visible;
  };
  dom.stage.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    showDrop(true);
  });
  dom.stage.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showDrop(true);
  });
  dom.stage.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) showDrop(false);
  });
  dom.stage.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    showDrop(false);
    const file = event.dataTransfer?.files && event.dataTransfer.files[0];
    if (file) uploadModel(file);
  });
  window.addEventListener('dragover', (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    showDrop(false);
  });

  dom.fitView.addEventListener('click', () => fitView(true));

  dom.partsList.addEventListener('click', (event) => {
    const row = event.target.closest('.part-row');
    if (!row) return;
    const name = row.dataset.name;
    if (event.target.closest('[data-action="visibility"]')) {
      const part = partMeshes().find((item) => item.name === name);
      if (part) setPartVisible(name, !part.mesh.visible);
      return;
    }
    selectPart(name);
  });
  dom.showAllParts.addEventListener('click', showAllParts);

  dom.pickMode.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-pick]');
    if (button) setPickMode(button.dataset.pick);
  });
  dom.toggleWireframe.addEventListener('click', () => setWireframe(!state.wireframe));

  dom.filterTabs.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    renderComments();
  });

  dom.commentList.addEventListener('click', (event) => {
    const card = event.target.closest('.comment-card');
    if (!card) return;
    const id = card.dataset.id;
    if (event.target.closest('textarea, input, select')) return;
    const action = event.target.closest('button[data-action]')?.dataset.action;
    if (action === 'edit') {
      startCommentEdit(id);
      return;
    }
    if (action === 'save-edit') {
      saveCommentEdit(id);
      return;
    }
    if (action === 'cancel-edit') {
      cancelCommentEdit();
      return;
    }
    if (action === 'shot') {
      const comment = state.comments.find((item) => item.id === id);
      if (comment && comment.screenshotUrl) openLightbox(comment.screenshotUrl);
      return;
    }
    if (action === 'resolve') {
      toggleResolved(id);
      return;
    }
    if (action === 'delete') {
      removeComment(id);
      return;
    }
    if (action === 'undo') {
      undoComment(id);
      return;
    }
    focusComment(id);
  });

  dom.composer.addEventListener('submit', submitNote);
  dom.composerClose.addEventListener('click', closeComposer);
  dom.composerCancel.addEventListener('click', closeComposer);

  dom.kindPicker.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-kind]');
    if (button) setKind(button.dataset.kind);
  });

  dom.includeShot.addEventListener('change', syncShotPreview);

  dom.commentList.addEventListener('input', (event) => {
    const input = event.target.closest('.comment-edit-input');
    if (input) state.editDraft = input.value;
  });

  dom.lightbox.addEventListener('click', (event) => {
    if (event.target === dom.lightbox) closeLightbox();
  });
  dom.lightboxClose.addEventListener('click', closeLightbox);

  let pointerStart = null;
  dom.canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    clearHover();
    pointerStart = { x: event.clientX, y: event.clientY };
  });
  dom.canvas.addEventListener('pointermove', (event) => {
    if (event.buttons !== 0) {
      clearHover();
      return;
    }
    queueHover(event.clientX, event.clientY);
  });
  dom.canvas.addEventListener('pointerleave', clearHover);
  dom.canvas.addEventListener('pointerup', (event) => {
    if (!pointerStart || event.button !== 0) return;
    const distance = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y);
    pointerStart = null;
    if (distance > 5 || !modelScene) return;
    const hits = raycastAt(event.clientX, event.clientY);
    if (!hits.length) {
      dismissHint();
      return;
    }
    const target = resolveHit(hits[0]);
    beginNote(target.point, target.objectName, target.pick);
  });

  document.addEventListener('keydown', (event) => {
    const typing =
      event.target &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) ||
        event.target.isContentEditable);
    if (event.key === 'Escape') {
      if (!dom.lightbox.hidden) {
        closeLightbox();
        return;
      }
      if (!dom.composer.hidden) {
        event.preventDefault();
        closeComposer();
        return;
      }
    }
    if (!typing && (event.key === 'f' || event.key === 'F')) {
      fitView(true);
    }
    if (!typing && (event.key === 'w' || event.key === 'W')) {
      setWireframe(!state.wireframe);
    }
    if (!typing && event.key === '1') setPickMode('surface');
    if (!typing && event.key === '2') setPickMode('face');
    if (!typing && event.key === '3') setPickMode('vertex');
  });

  state.hintTimer = setTimeout(dismissHint, 9000);
}

function announceAgentEvent(payload) {
  if (!payload) return;
  const numbers = openNumbers();
  const number = numbers.get(payload.commentId);
  const label = number ? `note ${number}` : 'a note';
  if (payload.action === 'claimed') {
    showNotesActivity('Agent working');
    showToast(`Agent is working on ${label}`);
  } else if (payload.action === 'completed') {
    if (payload.status === 'done') {
      showNotesActivity('Agent done');
      showToast(`Agent finished ${label}`);
    } else if (payload.status === 'blocked') {
      showNotesActivity('Agent blocked');
      showToast(`Agent marked ${label} as blocked`, true);
    } else {
      showNotesActivity('Agent skipped');
      showToast(`Agent skipped ${label}`);
    }
  } else if (payload.action === 'released') {
    showNotesActivity('Agent released');
    showToast(`Agent released ${label}`);
  } else if (payload.action === 'undone') {
    const count = Array.isArray(payload.reverted) ? payload.reverted.length : 1;
    showNotesActivity('Undone');
    showToast(`Reverted ${count} note${count === 1 ? '' : 's'}`);
  }
}

async function refreshAgentState(payload = null) {
  const data = await request('/api/agent/state');
  state.agent = data;
  renderComments();
  announceAgentEvent(payload);
}

function queueAgent(event) {
  pendingAgentEvent = event;
  clearTimeout(agentTimer);
  agentTimer = setTimeout(() => {
    let payload = null;
    try {
      payload = pendingAgentEvent ? JSON.parse(pendingAgentEvent.data) : null;
    } catch {
      payload = null;
    }
    pendingAgentEvent = null;
    refreshAgentState(payload).catch(() => {});
  }, 120);
}

function connectEvents() {
  if (events) events.close();
  events = new EventSource('/api/events');
  events.addEventListener('open', () => {});
  events.addEventListener('error', () => {});
  events.addEventListener('comments', queueComments);
  events.addEventListener('models', queueModels);
  events.addEventListener('agent', queueAgent);
}

function resize() {
  const width = dom.stage.clientWidth;
  const height = dom.stage.clientHeight;
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  labelRenderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

const resizeObserver = new ResizeObserver(resize);
resizeObserver.observe(dom.stage);

function animate(now = performance.now()) {
  requestAnimationFrame(animate);
  updateFlight(now);
  controls.update();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
}

async function init() {
  bindUi();
  resize();
  animate();

  try {
    const data = await request('/api/state');
    state.models = Array.isArray(data.models) ? data.models : [];
    state.comments = Array.isArray(data.comments) ? data.comments : [];
    state.commentsLoaded = true;
    state.agent = data.agent ?? { status: {} };
    state.activeModel = data.activeModel ?? null;
    updateModelSelect();
    renderComments();

    if (state.models.length) {
      const name = state.models.some((model) => model.name === state.activeModel)
        ? state.activeModel
        : state.models[0].name;
      state.activeModel = name;
      dom.modelSelect.value = name;
      updateModelMeta(state.models.find((model) => model.name === name));
      await loadModel(name, { fit: true });
      if (data.activeModel !== name) await persistActiveModel(name);
    } else {
      setStageEmpty(true);
      updateModelMeta(null);
      showToast('Add a GLB to models/ and reload', false);
    }
  } catch (error) {
    console.error('[3d-assist] initial load failed', error);
    setStageEmpty(true);
    showToast('Could not reach the feedback server', true);
  }

  connectEvents();
  refreshHealth();
  setInterval(refreshHealth, 5000);
  setInterval(() => {
    if (state.agent && state.agent.working) {
      refreshAgentState().catch(() => {});
    }
  }, 15000);
}

init();
