'use strict';

const byId = (id) => document.getElementById(id);
const canvas = byId('sky');
const footprintCanvas = byId('viewport-footprint');
const viewportCenter = byId('viewport-center');
const overviewTitle = byId('overview-title');
const overviewImage = byId('overview-image');
const loading = byId('loading');
const error = byId('load-error');
const instrument = byId('instrument');
const grid = byId('grid');
const ecliptic = byId('ecliptic');
const reticle = byId('reticle');
const zoomIn = byId('zoom-in');
const zoomOut = byId('zoom-out');
const fullscreen = byId('fullscreen');
const cursorLock = byId('cursor-lock');
const cursorStatus = byId('cursor-status');
const layer = byId('layer');
const detail = byId('detail');
const credit = byId('map-credit');
const regionSelect = byId('regions');
const units = byId('temperature-units');
const meanTemperature = 2.72548;
const maxDeviation = 300;
const regions = {
  cold: {
    longitude: 209, latitude: -57, radius: 5, field: 42,
    description: 'CMB Cold Spot · 209°, −57° Galactic. An unusually broad cool region in the CMB.',
    source: 'https://doi.org/10.1051/0004-6361/201321534',
  },
  galactic: {
    longitude: 0, latitude: 0, radius: 4, field: 58,
    description: 'Galactic Center · 0°, 0° Galactic. The Milky Way is prominent in the frequency maps.',
    source: 'https://astrog80.astro.cf.ac.uk/Planck/Planckoscope/download/index.html',
  },
  north: {
    longitude: 0, latitude: 90, radius: 4, field: 46,
    description: 'North Galactic Pole · +90° latitude, perpendicular to the Milky Way’s plane.',
    source: 'https://planck.ipac.caltech.edu/image/planck13-002a',
  },
  south: {
    longitude: 0, latitude: -90, radius: 4, field: 46,
    description: 'South Galactic Pole · −90° latitude, perpendicular to the Milky Way’s plane.',
    source: 'https://planck.ipac.caltech.edu/image/planck13-002a',
  },
};
const defaultView = { longitude: 0, latitude: 0, field: 100 };
const view = { ...defaultView };
const limits = { minField: 12, maxField: 125 };
const radians = Math.PI / 180;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const wrap = (longitude) => ((longitude % 360) + 360) % 360;
let renderer;
let skyImage;
let activeLayer = 'cmb';
let layerRequest = 0;
let frame = 0;

const vertexSource = `#version 300 es
layout(location = 0) in vec2 point;
out vec2 screenPoint;
void main() {
  screenPoint = point;
  gl_Position = vec4(point, 0.0, 1.0);
}`;

const projectionSource = `#version 300 es
precision highp float;
in vec2 screenPoint;
out vec4 color;
uniform sampler2D panorama;
uniform int face;
uniform float polarBlend;
const float PI = 3.141592653589793;

void main() {
  float s = screenPoint.x;
  float t = screenPoint.y;
  // Directions use the same face orientation as a WebGL cube texture.
  vec3 ray;
  switch (face) {
    case 0: ray = vec3(1.0, -t, -s); break;
    case 1: ray = vec3(-1.0, -t, s); break;
    case 2: ray = vec3(s, 1.0, t); break;
    case 3: ray = vec3(s, -1.0, -t); break;
    case 4: ray = vec3(s, -t, 1.0); break;
    default: ray = vec3(-s, -t, -1.0);
  }
  float longitude = atan(ray.y, ray.x);
  float latitude = atan(ray.z, length(ray.xy));
  vec2 uv = vec2(0.5 - longitude / (2.0 * PI), 0.5 - latitude / PI);
  vec4 sampleColor = textureLod(panorama, uv, 0.0);
  // All longitudes meet at a pole. Blend only inside the outermost source row.
  float poleDistance = min(uv.y, 1.0 - uv.y);
  if (poleDistance < polarBlend) {
    float edge = uv.y < 0.5 ? 0.0 : 1.0;
    vec4 poleColor = vec4(0.0);
    for (int index = 0; index < 32; index++) {
      poleColor += textureLod(panorama, vec2((float(index) + 0.5) / 32.0, edge), 0.0);
    }
    sampleColor = mix(poleColor / 32.0, sampleColor, poleDistance / polarBlend);
  }
  color = sampleColor;
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 screenPoint;
out vec4 color;
uniform samplerCube sky;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform vec2 extent;
uniform bool showGrid;
uniform bool showEcliptic;
uniform bool showRegion;
uniform vec3 regionDirection;
uniform float regionRadius;
float lineAlpha(float distanceToLine, float width) {
  float pixel = max(fwidth(distanceToLine), 0.00001);
  return 1.0 - smoothstep(pixel * 0.2 * width, pixel * 1.5 * width, abs(distanceToLine));
}

void main() {
  // The camera is at the origin. Each ray intersects the unit sky sphere
  // at its normalized direction, keeping the sky independent of zoom.
  vec3 direction = normalize(forward + right * screenPoint.x * extent.x
                                    + up * screenPoint.y * extent.y);
  vec3 tint = texture(sky, direction).rgb;
  if (showGrid) {
    float longitude = atan(direction.y, direction.x);
    float latitude = asin(clamp(direction.z, -1.0, 1.0));
    float meridian = sin(longitude * 6.0);
    float parallel = sin(latitude * 6.0);
    float lines = max(lineAlpha(meridian, 1.0), lineAlpha(parallel, 1.0)) * 0.32;
    lines = max(lines, lineAlpha(direction.z, 1.0) * 0.64);
    tint = mix(tint, vec3(0.05, 0.12, 0.19), lines);
  }
  if (showEcliptic) {
    // North ecliptic pole in Galactic Cartesian coordinates (J2000).
    vec3 pole = vec3(-0.09648, 0.86229, 0.49715);
    tint = mix(tint, vec3(1.0, 0.73, 0.35), lineAlpha(dot(direction, pole), 1.0) * 0.94);
  }
  if (showRegion) {
    float ring = dot(direction, regionDirection) - regionRadius;
    tint = mix(tint, vec3(0.045, 0.08, 0.12), lineAlpha(ring, 3.0) * 0.85);
    tint = mix(tint, vec3(0.84, 1.0, 0.96), lineAlpha(ring, 1.3) * 0.95);
  }
  color = vec4(tint, 1.0);
}`;

function createScreenPrograms(gl, ...fragmentSources) {
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  function link(source) {
    const program = gl.createProgram();
    const fragment = compile(gl.FRAGMENT_SHADER, source);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program));
    }
    return program;
  }
  const programs = fragmentSources.map(link);
  gl.deleteShader(vertex);

  const triangle = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return programs;
}

function uploadCamera(gl, uniforms, camera) {
  gl.uniform3fv(uniforms.forward, camera.forward);
  gl.uniform3fv(uniforms.right, camera.right);
  gl.uniform3fv(uniforms.up, camera.up);
  gl.uniform2fv(uniforms.extent, camera.extent);
}

const footprintSource = `#version 300 es
precision highp float;
in vec2 screenPoint;
out vec4 color;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform vec2 extent;
const float PI = 3.141592653589793;

void main() {
  // The Planck panorama has longitude increasing to the left and north up.
  float longitude = -screenPoint.x * PI;
  float latitude = screenPoint.y * PI * 0.5;
  vec3 ray = vec3(cos(latitude) * cos(longitude), cos(latitude) * sin(longitude), sin(latitude));

  // A direction projects into the main canvas exactly when its forward
  // depth is positive and both projected coordinates are within its extents.
  float depth = dot(ray, forward);
  vec2 margin = depth * extent - abs(vec2(dot(ray, right), dot(ray, up)));
  float edge = min(margin.x, margin.y);
  float pixel = max(fwidth(edge), 0.000001);
  float inside = smoothstep(-pixel * 0.5, pixel * 0.5, edge);
  float stroke = 1.0 - smoothstep(pixel * 0.35, pixel * 1.15, abs(edge));
  float halo = 1.0 - smoothstep(pixel * 0.95, pixel * 1.85, abs(edge));
  vec4 shade = vec4(0.0, 0.0, 0.0, (1.0 - inside) * 0.52);
  color = mix(mix(shade, vec4(0.0, 0.0, 0.0, 0.95), halo),
              vec4(1.0), stroke);
}`;

function createFootprintRenderer() {
  const gl = footprintCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) return;
  const [program] = createScreenPrograms(gl, footprintSource);
  const uniforms = Object.fromEntries(
    ['forward', 'right', 'up', 'extent'].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  gl.useProgram(program);
  return (camera) => {
    // The stroke uses framebuffer-pixel widths, so size this overlay in CSS pixels.
    const width = footprintCanvas.clientWidth;
    const height = footprintCanvas.clientHeight;
    if (!width || !height) return;
    if (footprintCanvas.width !== width) footprintCanvas.width = width;
    if (footprintCanvas.height !== height) footprintCanvas.height = height;
    gl.viewport(0, 0, width, height);
    uploadCamera(gl, uniforms, camera);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

function createRenderer() {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('WebGL 2 is unavailable.');
  const [projection, program] = createScreenPrograms(gl, projectionSource, fragmentSource);

  const panorama = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, panorama);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const sky = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, sky);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  const framebuffer = gl.createFramebuffer();
  const faceUniform = gl.getUniformLocation(projection, 'face');
  const polarBlend = gl.getUniformLocation(projection, 'polarBlend');
  gl.useProgram(projection);
  gl.uniform1i(gl.getUniformLocation(projection, 'panorama'), 0);

  let uploadedImage;
  function setImage(image, faceSize) {
    if (image !== uploadedImage) {
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      uploadedImage = image;
    }

    // Project onto a cube before mipmapping. Equirectangular longitude
    // derivatives diverge at the poles and cause long radial smears.
    gl.activeTexture(gl.TEXTURE1);
    for (let face = 0; face < 6; face++) {
      gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, gl.RGBA8,
        faceSize, faceSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    gl.useProgram(projection);
    gl.uniform1f(polarBlend, 1 / image.naturalHeight);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, faceSize, faceSize);
    try {
      for (let face = 0; face < 6; face++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, sky, 0);
        gl.uniform1i(faceUniform, face);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Could not project the sky texture.');
  }

  const uniforms = Object.fromEntries(
    ['forward', 'right', 'up', 'extent', 'showGrid', 'showEcliptic',
      'showRegion', 'regionDirection', 'regionRadius', 'sky'].map(
      (name) => [name, gl.getUniformLocation(program, name)],
    ),
  );
  gl.useProgram(program);
  gl.uniform1i(uniforms.sky, 1);

  function render(camera) {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(canvas.clientWidth * pixelRatio);
    const height = Math.round(canvas.clientHeight * pixelRatio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    gl.useProgram(program);
    gl.viewport(0, 0, width, height);
    uploadCamera(gl, uniforms, camera);
    gl.uniform1i(uniforms.showGrid, grid.checked);
    gl.uniform1i(uniforms.showEcliptic, ecliptic.checked);
    const region = regions[regionSelect.value];
    gl.uniform1i(uniforms.showRegion, Boolean(region));
    if (region) {
      const longitude = region.longitude * radians;
      const latitude = region.latitude * radians;
      gl.uniform3f(uniforms.regionDirection,
        Math.cos(latitude) * Math.cos(longitude),
        Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude));
      gl.uniform1f(uniforms.regionRadius, Math.cos(region.radius * radians));
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return { render, setImage };
}

let renderFootprint = createFootprintRenderer();

function cameraProjection(view, aspect) {
  const longitude = view.longitude * radians;
  const latitude = view.latitude * radians;
  const cosL = Math.cos(longitude);
  const sinL = Math.sin(longitude);
  const cosB = Math.cos(latitude);
  const sinB = Math.sin(latitude);
  const tangent = Math.tan(view.field * radians / 2);
  return {
    forward: [cosB * cosL, cosB * sinL, sinB],
    right: [sinL, -cosL, 0],
    up: [-sinB * cosL, -sinB * sinL, cosB],
    extent: [tangent * Math.min(aspect, 1), tangent / Math.max(aspect, 1)],
  };
}

function draw() {
  frame = 0;
  const aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
  const camera = cameraProjection(view, aspect);
  renderer?.render(camera);
  renderFootprint?.(camera);
  viewportCenter.style.left = `${wrap(180 - view.longitude) / 3.6}%`;
  viewportCenter.style.top = `${50 - view.latitude / 1.8}%`;

  byId('longitude').textContent = `${wrap(Math.round(view.longitude * 10) / 10).toFixed(1)}°`;
  byId('latitude').textContent = `${view.latitude >= 0 ? '+' : ''}${view.latitude.toFixed(1)}°`;
  byId('field').textContent = `${Math.round(view.field)}°`;
  byId('crosshair').hidden = !reticle.checked || !renderer;
  zoomIn.disabled = view.field <= limits.minField;
  zoomOut.disabled = view.field >= limits.maxField;
  cursorLock.disabled = !renderer;
}

function requestDraw() {
  if (!frame) frame = requestAnimationFrame(draw);
}

function rotate(longitude, latitude) {
  view.longitude = wrap(view.longitude + longitude);
  view.latitude = clamp(view.latitude + latitude, -90, 90);
  requestDraw();
}

function zoom(factor) {
  const tangent = Math.tan(view.field * radians / 2) * factor;
  view.field = clamp(2 * Math.atan(tangent) / radians, limits.minField, limits.maxField);
  requestDraw();
}

function reset() {
  Object.assign(view, defaultView);
  requestDraw();
}

const pointers = new Map();
const cursorIsLocked = () => document.pointerLockElement === canvas;

function anglePerPixel() {
  return 2 * Math.tan(view.field * radians / 2)
    / (radians * Math.max(canvas.clientWidth, canvas.clientHeight, 1));
}

function showCursorStatus(message) {
  cursorStatus.textContent = message;
  cursorStatus.hidden = !message;
}

function cursorLockFailed() {
  showCursorStatus('Cursor lock unavailable. Drag to look around.');
}

async function toggleCursorLock() {
  if (cursorIsLocked()) {
    document.exitPointerLock();
    return;
  }
  if (!renderer || cursorLock.hidden) return;
  showCursorStatus('');
  canvas.focus({ preventScroll: true });
  try {
    await canvas.requestPointerLock();
  } catch {
    cursorLockFailed();
  }
}

cursorLock.hidden = typeof canvas.requestPointerLock !== 'function';
cursorLock.addEventListener('click', toggleCursorLock);
document.addEventListener('pointerlockchange', () => {
  const locked = cursorIsLocked();
  cursorLock.setAttribute('aria-pressed', String(locked));
  showCursorStatus(locked ? 'Cursor locked. Esc to release.' : '');
});
document.addEventListener('pointerlockerror', cursorLockFailed);
canvas.addEventListener('mousemove', (event) => {
  if (!renderer || !cursorIsLocked()) return;
  const scale = anglePerPixel();
  rotate(-event.movementX * scale, -event.movementY * scale);
});

function fingerDistance() {
  const [first, second] = pointers.values();
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

canvas.addEventListener('pointerdown', (event) => {
  if (!renderer || cursorIsLocked() || event.button !== 0 || pointers.size >= 2) return;
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, event);
  canvas.classList.add('dragging');
});

canvas.addEventListener('pointermove', (event) => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;

  const oldDistance = pointers.size === 2 ? fingerDistance() : 0;
  pointers.set(event.pointerId, event);
  if (pointers.size === 2) {
    const newDistance = fingerDistance();
    if (oldDistance > 1 && newDistance > 1) zoom(oldDistance / newDistance);
    return;
  }

  const scale = anglePerPixel();
  rotate((event.clientX - previous.clientX) * scale, (event.clientY - previous.clientY) * scale);
});

function releasePointer(event) {
  pointers.delete(event.pointerId);
  if (!pointers.size) canvas.classList.remove('dragging');
}

for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(event, releasePointer);
}

canvas.addEventListener('wheel', (event) => {
  if (!renderer) return;
  event.preventDefault();
  const unit = [1, 16, canvas.clientHeight][event.deltaMode] ?? 1;
  zoom(Math.exp(clamp(event.deltaY * unit, -160, 160) * 0.0025));
}, { passive: false });
canvas.addEventListener('dblclick', () => zoom(0.75));

canvas.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'l' && !event.repeat
    && !event.metaKey && !event.ctrlKey && !event.altKey && !cursorLock.hidden) {
    event.preventDefault();
    toggleCursorLock();
    return;
  }
  const step = view.field / 12;
  const shortcuts = {
    ArrowLeft: () => rotate(step, 0),
    ArrowRight: () => rotate(-step, 0),
    ArrowUp: () => rotate(0, step),
    ArrowDown: () => rotate(0, -step),
    '+': () => zoom(0.8),
    '=': () => zoom(0.8),
    '-': () => zoom(1.25),
    r: reset,
    Home: reset,
  };
  const action = shortcuts[event.key];
  if (typeof action === 'function' && Object.hasOwn(shortcuts, event.key)) {
    event.preventDefault();
    action();
  }
});

zoomIn.addEventListener('click', () => zoom(0.8));
zoomOut.addEventListener('click', () => zoom(1.25));
byId('reset').addEventListener('click', reset);
for (const checkbox of [grid, ecliptic, reticle]) {
  checkbox.addEventListener('change', requestDraw);
}

fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await instrument.requestFullscreen();
  } catch (failure) {
    console.warn(failure);
  }
});
document.addEventListener('fullscreenchange', () => {
  const label = document.fullscreenElement ? 'Exit full screen' : 'Enter full screen';
  fullscreen.title = label;
  fullscreen.setAttribute('aria-label', label);
  requestDraw();
});

regionSelect.addEventListener('change', () => {
  const region = regions[regionSelect.value];
  const description = byId('region-description');
  description.hidden = !region;
  if (region) {
    view.longitude = region.longitude;
    view.latitude = region.latitude;
    view.field = region.field;
    description.querySelector('span').textContent = region.description;
    description.querySelector('a').href = region.source;
  }
  requestDraw();
});

function updateLegend(channel) {
  const isCmb = channel === 'cmb';
  const kelvin = units.getAttribute('aria-pressed') === 'true';
  const legend = byId('legend-title');
  legend.textContent = isCmb ? 'CMB temperature' : 'Relative signal';
  legend.parentElement.toggleAttribute('data-frequency', !isCmb);
  units.hidden = !isCmb;
  units.textContent = kelvin ? 'Kelvin' : 'Deviation (µK)';
  const values = !isCmb ? ['Lower', '', 'Higher'] : kelvin
    ? [-maxDeviation, 0, maxDeviation].map((offset) => `${(meanTemperature + offset / 1e6).toFixed(5)} K`)
    : [`−${maxDeviation} µK`, '0 µK', `+${maxDeviation} µK`];
  ['scale-low', 'scale-center', 'scale-high'].forEach((id, index) => {
    byId(id).textContent = values[index];
  });
}

units.addEventListener('click', () => {
  units.setAttribute('aria-pressed', units.getAttribute('aria-pressed') !== 'true');
  updateLegend(activeLayer);
});

function showError(failure) {
  console.error(failure);
  loading.hidden = true;
  error.hidden = false;
  requestDraw();
}

function displayLayer(image, channel) {
  const graphics = renderer ?? createRenderer();
  graphics.setImage(image, Number(detail.value));
  renderer = graphics;
  skyImage = image;
  activeLayer = channel;
  const isCmb = channel === 'cmb';
  const mapName = isCmb ? 'CMB' : `${channel} GHz`;
  overviewTitle.textContent = `Full-sky ${mapName}`;
  overviewImage.alt = `Planck ${mapName} map in equirectangular Galactic coordinates`;
  overviewImage.src = image.src;
  updateLegend(channel);
  credit.href = isCmb
    ? 'https://irsa.ipac.caltech.edu/data/Planck/release_2/all-sky-maps/cmbpreviews/COM_CMB_IQU-smica-field-Int_2048_R2.01_full/index.html'
    : 'https://astrog80.astro.cf.ac.uk/Planck/Planckoscope/download/index.html';
  credit.textContent = isCmb
    ? 'ESA / Planck Collaboration ↗'
    : 'Map by ESA / Planck / C. North ↗';
  error.hidden = true;
  loading.hidden = true;
  requestDraw();
}

async function loadLayer() {
  const request = ++layerRequest;
  const channel = layer.value;
  const image = new Image();
  image.src = channel === 'cmb' ? './assets/planck-smica.webp' : `./assets/planck-${channel}.webp`;
  loading.textContent = channel === 'cmb' ? 'Loading Planck’s CMB map…' : `Loading ${channel} GHz…`;
  loading.hidden = false;
  error.hidden = true;
  try {
    await image.decode();
    if (request === layerRequest) displayLayer(image, channel);
  } catch (failure) {
    if (request !== layerRequest) return;
    layer.value = activeLayer;
    showError(failure);
  }
}

canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  layerRequest++;
  renderer = null;
  if (cursorIsLocked()) document.exitPointerLock();
  pointers.clear();
  canvas.classList.remove('dragging');
  showError(new Error('The graphics context was interrupted.'));
});
canvas.addEventListener('webglcontextrestored', loadLayer);
layer.addEventListener('change', loadLayer);
detail.addEventListener('change', () => {
  if (!renderer || !skyImage) return;
  try {
    renderer.setImage(skyImage, Number(detail.value));
    requestDraw();
  } catch (failure) {
    showError(failure);
  }
});
footprintCanvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  renderFootprint = undefined;
});
footprintCanvas.addEventListener('webglcontextrestored', () => {
  renderFootprint = createFootprintRenderer();
  requestDraw();
});
const viewportSizes = new ResizeObserver(requestDraw);
viewportSizes.observe(canvas);
viewportSizes.observe(footprintCanvas);
loadLayer();
requestDraw();
