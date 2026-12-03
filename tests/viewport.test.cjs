'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

function makePage(width, height, fillRgba) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = typeof fillRgba === 'function' ? fillRgba((i / 4) % width, Math.floor((i / 4) / width)) : fillRgba;
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = a;
  }
  return { width, height, pixels };
}

function quad(minX, minY, maxX, maxY, page, tint = [1, 1, 1], region = 'part') {
  return {
    region,
    page,
    vertices: [minX, minY, maxX, minY, maxX, maxY, minX, maxY],
    triangles: [0, 1, 2, 2, 3, 0],
    uvs: [0, 1, 1, 1, 1, 0, 0, 0],
    tint
  };
}

test('fitBoundsFromDraws ignores large black backgrounds (texture or tint) while keeping character parts', async () => {
  const { fitBoundsFromDraws } = await import('../renderer/viewport-math.mjs');
  const pages = new Map([
    ['black.png', makePage(16, 16, [0, 0, 0, 255])],
    ['white.png', makePage(16, 16, [255, 255, 255, 255])],
    ['char.png', makePage(16, 16, [220, 180, 170, 255])],
    ['shaded_dark.png', makePage(16, 16, (x, y) => (x + y > 16 ? [140, 130, 150, 255] : [18, 18, 22, 255]))]
  ]);

  // 1. Huge black texture background behind a character + small black pupil
  const draws1 = [
    quad(-2000, -1500, 2000, 1500, 'black.png', [1, 1, 1], 'bg_black'),
    quad(-200, -400, 200, 400, 'char.png', [1, 1, 1], 'body'),
    quad(-10, 250, 10, 270, 'black.png', [1, 1, 1], 'pupil')
  ];
  assert.deepEqual(fitBoundsFromDraws(draws1, pages), { x: -200, y: -400, width: 400, height: 800 });

  // 2. Huge white texture tinted black via slot/attachment color
  const draws2 = [
    quad(-1920, -1080, 1920, 1080, 'white.png', [0, 0, 0], 'screen_fade'),
    quad(-150, 0, 150, 900, 'char.png', [1, 1, 1], 'character')
  ];
  assert.deepEqual(fitBoundsFromDraws(draws2, pages), { x: -150, y: 0, width: 300, height: 900 });

  // 3. Widescreen 16:9 black backdrop behind a taller portrait character
  const draws3 = [
    quad(-1000, -500, 1000, 500, 'black.png', [1, 1, 1], 'wide_black_bg'),
    quad(-250, -600, 250, 600, 'char.png', [1, 1, 1], 'tall_character')
  ];
  assert.deepEqual(fitBoundsFromDraws(draws3, pages), { x: -250, y: -600, width: 500, height: 1200 });

  // 4. Shaded dark hair/clothing extending beyond body is NOT treated as a black background
  const draws4 = [
    quad(-200, -400, 200, 400, 'char.png', [1, 1, 1], 'body'),
    quad(-350, -500, 350, 500, 'shaded_dark.png', [1, 1, 1], 'dark_cloak')
  ];
  assert.deepEqual(fitBoundsFromDraws(draws4, pages), { x: -350, y: -500, width: 700, height: 1000 });

  // 5. All-black skeleton falls back to full bounds
  const draws5 = [quad(-500, -500, 500, 500, 'black.png', [1, 1, 1], 'silhouette')];
  assert.deepEqual(fitBoundsFromDraws(draws5, pages), { x: -500, y: -500, width: 1000, height: 1000 });
});

test('expandBoundsWithFitPoints includes nearby interaction points and ignores distant outliers', async () => {
  const { expandBoundsWithFitPoints } = await import('../renderer/viewport-math.mjs');
  const subject = { x: -100, y: -200, width: 200, height: 400 };
  const points = [
    { x: 0, y: 0 },
    { x: 120, y: 210 },      // slightly outside subject, within margin -> included
    { x: -1800, y: 900 },    // far left outlier -> ignored
    { x: 2200, y: 400 },     // far right outlier -> ignored
    { x: 50, y: -2600 },     // far bottom outlier -> ignored
    { x: NaN, y: Infinity }  // non-finite -> ignored
  ];
  assert.deepEqual(expandBoundsWithFitPoints(subject, points), { x: -100, y: -200, width: 220, height: 410 });
});

test('zoomAroundPoint preserves cursor anchor in both Spine scene camera and atlas coordinates', async () => {
  const { zoomAroundPoint, wheelZoomFactor } = await import('../renderer/viewport-math.mjs');

  // Verify Spine scene world point under cursor (ox, oy) remains identical after zooming
  const bounds = { x: -200, y: -300, width: 400, height: 600 };
  const width = 1000, height = 800;
  const baseScale = Math.min(width / bounds.width, height / bounds.height) * 0.88;
  const cursor = { x: 240, y: -150 };
  const initial = { zoom: 1.4, pan: { x: 45, y: -30 } };

  const worldAt = state => {
    const scale = baseScale * state.zoom;
    const cx = bounds.x + bounds.width / 2 - state.pan.x / scale;
    const cy = bounds.y + bounds.height / 2 + state.pan.y / scale;
    return { x: cx + cursor.x / scale, y: cy - cursor.y / scale };
  };

  const before = worldAt(initial);
  const zoomedIn = zoomAroundPoint(initial, initial.zoom * 1.25, cursor);
  const afterIn = worldAt(zoomedIn);
  assert.ok(Math.abs(afterIn.x - before.x) < 1e-9);
  assert.ok(Math.abs(afterIn.y - before.y) < 1e-9);

  // Also verify atlas local coordinate under cursor remains identical
  const atlasAt = state => ({
    x: (cursor.x - state.pan.x) / state.zoom,
    y: (cursor.y - state.pan.y) / state.zoom
  });
  const atlasBefore = atlasAt(initial);
  const zoomedOut = zoomAroundPoint(zoomedIn, 0.2, cursor);
  const atlasAfter = atlasAt(zoomedOut);
  assert.ok(Math.abs(atlasAfter.x - atlasBefore.x) < 1e-9);
  assert.ok(Math.abs(atlasAfter.y - atlasBefore.y) < 1e-9);

  // Wheel factor direction & zero delta
  assert.ok(wheelZoomFactor({ deltaY: -100, deltaMode: 0 }) > 1);
  assert.ok(wheelZoomFactor({ deltaY: 100, deltaMode: 0 }) < 1);
  assert.equal(wheelZoomFactor({ deltaY: 0, deltaMode: 0 }), 1);
  assert.ok(wheelZoomFactor({ deltaY: -3, deltaMode: 1 }) > wheelZoomFactor({ deltaY: -3, deltaMode: 0 }));
});

test('SpinePreview preserves zoom and pan across animation/skin switches and pose reloads', async () => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const { SpinePreview } = await import('../renderer/spine-preview.js');
  const spine = await import('@esotericsoftware/spine-core');

  const fakeCanvas = {
    clientWidth: 800,
    clientHeight: 600,
    parentElement: {},
    addEventListener() {},
    getContext() {
      return {
        getExtension() { return null; },
        getParameter() { return 'MockGL'; }
      };
    }
  };

  const preview = new SpinePreview(fakeCanvas, {}, () => {}, err => { throw err; });
  preview.spine = spine;
  preview.pages = new Map([
    ['page.png', makePage(16, 16, [200, 180, 160, 255])],
    ['bg.png', makePage(16, 16, [0, 0, 0, 255])]
  ]);

  const atlas = new spine.TextureAtlas(
    'page.png\nsize:16,16\nfilter:Linear,Linear\nbody\nbounds:0,0,16,16\n\n' +
    'bg.png\nsize:16,16\nfilter:Linear,Linear\nbg\nbounds:0,0,16,16\n'
  );
  for (const page of atlas.pages) {
    page.setTexture({ getImage: () => ({ width: 16, height: 16 }), setFilters() {}, setWraps() {}, dispose() {} });
  }

  const skeletonJson = {
    skeleton: { spine: '4.1.24' },
    bones: [{ name: 'root' }],
    slots: [
      { name: 'bg', bone: 'root', attachment: 'bg' },
      { name: 'body', bone: 'root', attachment: 'body' }
    ],
    skins: [
      {
        name: 'default',
        attachments: {
          bg: { bg: { width: 4000, height: 3000 } },
          body: { body: { width: 200, height: 400 } }
        }
      },
      {
        name: 'alt',
        attachments: {
          bg: { bg: { width: 4000, height: 3000 } },
          body: { body: { width: 220, height: 420 } }
        }
      }
    ],
    animations: {
      idle: {},
      action: {}
    }
  };
  const data = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas)).readSkeletonData(skeletonJson);
  preview.data = data;
  preview.skeleton = new spine.Skeleton(data);
  preview.animationState = new spine.AnimationState(new spine.AnimationStateData(data));
  preview.setAnimation('idle');
  preview.fit();

  // Fit ignored the 4000x3000 black bg and fitted to the 200x400 body
  assert.ok(Math.abs(preview.bounds.x - (-100)) < 1e-3);
  assert.ok(Math.abs(preview.bounds.y - (-200)) < 1e-3);
  assert.ok(Math.abs(preview.bounds.width - 200) < 1e-3);
  assert.ok(Math.abs(preview.bounds.height - 400) < 1e-3);

  // Zoom in at an off-center cursor point and pan
  preview.setZoom(2.5, { x: 80, y: -40 });
  const savedZoom = preview.zoom;
  const savedPan = { ...preview.pan };
  const savedBounds = { ...preview.bounds };

  // Switching animation preserves zoom, pan, and bounds
  preview.setAnimation('action');
  assert.equal(preview.zoom, savedZoom);
  assert.deepEqual(preview.pan, savedPan);
  assert.deepEqual(preview.bounds, savedBounds);

  // Switching skin preserves zoom, pan, and bounds
  preview.setSkin('alt');
  assert.equal(preview.zoom, savedZoom);
  assert.deepEqual(preview.pan, savedPan);
  assert.deepEqual(preview.bounds, savedBounds);

  // Entering and exiting playback timeline preserves zoom, pan, and bounds
  preview.setTimeline({ duration: 2, draw() { return false; } });
  assert.equal(preview.zoom, savedZoom);
  assert.deepEqual(preview.pan, savedPan);
  assert.deepEqual(preview.bounds, savedBounds);
  preview.setTimeline(null);
  assert.equal(preview.zoom, savedZoom);
  assert.deepEqual(preview.pan, savedPan);
  assert.deepEqual(preview.bounds, savedBounds);

  // Switching pose to a slightly shifted skeleton preserves world camera scale & position
  const captured = preview.captureView();
  const skeleton2 = {
    ...skeletonJson,
    skins: [
      {
        name: 'default',
        attachments: {
          bg: { bg: { width: 4000, height: 3000 } },
          body: { body: { x: 40, y: 20, width: 200, height: 400 } }
        }
      }
    ]
  };
  preview.data = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas)).readSkeletonData(skeleton2);
  preview.skeleton = new spine.Skeleton(preview.data);
  preview.animationState = new spine.AnimationState(new spine.AnimationStateData(preview.data));
  preview.setAnimation('idle');
  preview.restoreView(captured);
  const restored = preview.captureView();
  assert.ok(Math.abs(restored.scale - captured.scale) < 1e-9);
  assert.ok(Math.abs(restored.camX - captured.camX) < 1e-9);
  assert.ok(Math.abs(restored.camY - captured.camY) < 1e-9);
});

test('returning from playback mode preserves current animation and timestamp (both normal and skill timeline)', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const esbuild = require('esbuild');
  const spine = await import('@esotericsoftware/spine-core');

  const timelineSource = fs.readFileSync(path.join(__dirname, '../renderer/skill-timeline.ts'), 'utf8');
  const compiled = esbuild.buildSync({
    stdin: {
      contents: timelineSource,
      resolveDir: path.join(__dirname, '../renderer'),
      loader: 'ts'
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
  });
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', compiled.outputFiles[0].text)(mod.exports, require, mod);
  const { createSkillTimeline } = mod.exports;

  const atlas = new spine.TextureAtlas('page.png\nsize:16,16\nfilter:Linear,Linear\nbody\nbounds:0,0,16,16\n');
  for (const page of atlas.pages) page.setTexture({ getImage: () => ({ width: 16, height: 16 }), setFilters() {}, setWraps() {}, dispose() {} });
  const data = new spine.SkeletonJson(new spine.AtlasAttachmentLoader(atlas)).readSkeletonData({
    skeleton: { spine: '4.1.24' },
    bones: [{ name: 'root' }],
    slots: [{ name: 'body', bone: 'root', attachment: 'body' }],
    skins: [{ name: 'default', attachments: { body: { body: { width: 100, height: 100 } } } }],
    animations: {
      intro: { bones: { root: { translate: [{}, { time: 2, x: 10 }] } } },
      loop_part: { bones: { root: { translate: [{}, { time: 2, x: 20 }] } } }
    }
  });
  const skeleton = new spine.Skeleton(data);
  const tl = createSkillTimeline({
    backgroundEnabled: () => false,
    version: () => 'v1',
    invalidate() {},
    warn() {},
    loadAsset: async () => { throw Error('unexpected'); }
  });
  const ok = await tl.load('0001', {
    duration: 5,
    nodes: [{ path: 'char', asset: '', scale: { x: 1, y: 1 }, size: { x: 1, y: 1 } }],
    curves: [],
    tracks: [{
      node: 0,
      trackIndex: 0,
      clips: [
        { name: 'intro', start: 0, duration: 1.5, clipIn: 0, speed: 1 },
        { name: 'loop_part', start: 1.5, duration: 3, clipIn: 0.25, speed: 1, loop: true }
      ]
    }]
  }, { skeleton, spineRuntime: spine, sceneRenderer: { context: {} }, config: { premultipliedAlpha: true } });
  assert.equal(ok, true);
  assert.deepEqual(tl.activePose(0.8), { animation: 'intro', time: 0.8 });
  const mid = tl.activePose(2.5);
  assert.equal(mid.animation, 'loop_part');
  assert.ok(Math.abs(mid.time - 1.25) < 1e-6);

  const elements = new Map();
  const stubEl = () => ({ dataset: {}, closest: () => ({ hidden: false }), setAttribute() {}, getAttribute: () => null, replaceChildren() {}, removeAttribute() {} });
  globalThis.document = { getElementById: id => { if (!elements.has(id)) elements.set(id, stubEl()); return elements.get(id); } };
  const { Playback } = await import('../renderer/playback.js');

  const fakePreview = {
    animation: 'idle',
    time: 0,
    timeline: null,
    playbackMode: false,
    data,
    skeleton,
    animationState: { tracks: [] },
    setPlaying() {},
    setTimeline(v) { this.timeline = v; if (!v) this.seek(0); },
    setAnimation(name) { this.animation = name; this.time = 0; },
    seek(t) { this.time = t; },
    invalidate() {}
  };
  const playback = new Playback(fakePreview, {}, {
    guard: fn => fn(),
    persist() {},
    changeGroup() {},
    showScene() {},
    syncAnimation() {},
    chooseLibrary() {}
  });
  playback.descriptor = { skeletonName: 'other.skel', pages: [] };
  playback.enabled = true;
  playback.savedAnimation = 'idle';
  fakePreview.animation = 'loop_part';
  fakePreview.time = 1.35;

  await playback.toggle();
  assert.equal(playback.enabled, false);
  assert.equal(fakePreview.animation, 'loop_part');
  assert.ok(Math.abs(fakePreview.time - 1.35) < 1e-6);

  // Track 1/2 overlay reaction (e.g. dating mix animation) overrides base Track 0 idle
  playback.enabled = true;
  playback.savedAnimation = 'intro';
  fakePreview.animation = 'intro';
  fakePreview.time = 2.0;
  fakePreview.animationState.tracks = [
    { animation: { name: 'intro' }, getAnimationTime: () => 2.0 },
    { animation: { name: 'loop_part' }, getAnimationTime: () => 0.72 }
  ];
  await playback.toggle();
  assert.equal(playback.enabled, false);
  assert.equal(fakePreview.animation, 'loop_part');
  assert.ok(Math.abs(fakePreview.time - 0.72) < 1e-6);
  fakePreview.animationState.tracks = [];

  playback.enabled = true;
  playback.savedAnimation = 'idle';
  playback.skill = tl;
  fakePreview.timeline = tl;
  fakePreview.time = 2.5;
  await playback.toggle();
  assert.equal(playback.enabled, false);
  assert.equal(fakePreview.animation, 'loop_part');
  assert.ok(Math.abs(fakePreview.time - 1.25) < 1e-6);
});
