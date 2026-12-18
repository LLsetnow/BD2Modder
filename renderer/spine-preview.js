import * as spine41 from '@esotericsoftware/spine-webgl';
import * as spine42 from 'spine-webgl-42';
import { fixAtlasRotations, fixQuadRotations, regionRect } from './spine-compat.mjs';
import { assetUrl } from './playback-assets.js';
import { expandBoundsWithFitPoints, fitBoundsFromDraws, zoomAroundPoint } from './viewport-math.mjs';
import { collectRegionMeshes, extractRegionContour, mapContourToWorld, meshBoundaryEdges, regionKey } from './atlas-contour.mjs';

function readVarint(bytes, cursor) {
  let value = 0, shift = 0;
  while (cursor.offset < bytes.length && shift < 35) {
    const byte = bytes[cursor.offset++]; value |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) return value >>> 0;
    shift += 7;
  }
  throw Error('Spine 骨骼文件头无效。');
}

function readBinarySpineVersion(bytes) {
  // Spine binary starts with an 8-byte hash, followed by a length-prefixed version string.
  const cursor = { offset: 8 }, decoder = new TextDecoder();
  const encodedLength = readVarint(bytes, cursor);
  if (encodedLength < 2) throw Error('Spine 骨骼文件头缺少版本号。');
  const length = encodedLength - 1; // Spine strings reserve one byte for null.
  if (length > bytes.length - cursor.offset) throw Error('Spine 骨骼文件头不完整。');
  return decoder.decode(bytes.subarray(cursor.offset, cursor.offset + length));
}

function runtimeFor(version) {
  if (/^4\.1\./.test(version)) return spine41;
  if (/^4\.2\./.test(version)) return spine42;
  throw Error('当前支持 Spine 4.1 和 4.2，骨骼文件版本为 ' + (version || '未知') + '。');
}

export class SpinePreview {
  constructor(canvas, overlay, onFrame, onError) {
    this.canvas = canvas; this.overlay = overlay; this.onFrame = onFrame; this.onError = onError;
    this.selected = new Set(); this.pages = new Map(); this.hidden = new Set(); this.textureRequests = new Map(); this.regionMeshes = new Map(); this.regionRects = new Map(); this.contourCache = new Map(); this.zoom = 1; this.pan = { x: 0, y: 0 }; this.time = 0; this.playing = false; this.speed = 1; this.mesh = false; this.outline = true;
    this.gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!this.gl) throw Error('无法初始化 WebGL。请更新显卡驱动，或检查远程桌面是否禁用了图形加速。');
    this.renderer = null;
    const extension = this.gl.getExtension('WEBGL_debug_renderer_info'); this.device = extension ? this.gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : this.gl.getParameter(this.gl.RENDERER);
    this.hardware = !/swiftshader|llvmpipe|software/i.test(this.device);
    this.resizeObserver = new ResizeObserver(() => this.invalidate()); this.resizeObserver.observe(canvas.parentElement);
    canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); this.playing = false; cancelAnimationFrame(this.request); this.onError(Error('显卡上下文丢失，请重新打开 MOD 以恢复预览。')); });
  }
  async load(descriptor, initialAnimation, options = {}) {
    const prevView = options.preserveView && this.bounds ? this.captureView() : null;
    this.timeline = null;
    this.poseFrame = null;
    this.fitPoints = null;
    this.playing = false; this.time = 0; this.data = null; this.skeleton = null; this.bounds = null; this.atlas?.dispose(); this.pages.clear(); this.textureRequests.clear(); this.regionMeshes = new Map(); this.regionRects = new Map(); this.contourCache = new Map();
    this.project = descriptor;
    const isJson = descriptor.skeletonName.toLowerCase().endsWith('.json');
    const bytes = new Uint8Array(descriptor.skeletonBytes);
    const source = isJson ? JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')) : bytes;
    const version = isJson ? source.skeleton?.spine : readBinarySpineVersion(bytes);
    this.spine = runtimeFor(version);
    this.renderer?.dispose(); this.renderer = new this.spine.SceneRenderer(this.canvas, this.gl, true);
    const atlas = new this.spine.TextureAtlas(descriptor.atlasText); this.atlas = atlas;
    fixAtlasRotations(atlas);
    const regions = atlas.regions.map(regionRect);
    for (const r of regions) this.regionRects.set(regionKey(r.page, r.name), r);
    const loader = new this.spine.AtlasAttachmentLoader(atlas);
    const parser = isJson ? new this.spine.SkeletonJson(loader) : new this.spine.SkeletonBinary(loader);
    try {
      this.data = parser.readSkeletonData(source);
    } catch (error) {
      throw Error(`${descriptor.skeletonName}（Spine ${version}）解析失败：${error.message}`, { cause: error });
    }
    if (this.data.version && this.data.version !== version) throw Error('骨骼文件头版本与解析结果不一致：' + version + ' / ' + this.data.version + '。');
    fixQuadRotations(this.data, this.spine.RegionAttachment);
    this.regionMeshes = collectRegionMeshes(this.data);
    await this.refreshTextures(descriptor);
    this.skeleton = new this.spine.Skeleton(this.data); this.animationState = new this.spine.AnimationState(new this.spine.AnimationStateData(this.data));
    let type; try { const config = JSON.parse(descriptor.manifestText); type = (Array.isArray(config) ? config[0] : config).type; } catch {}
    const animation = this.data.animations.find(a => a.name === (initialAnimation || type)) || this.data.animations[0];
    this.setAnimation(animation?.name || '', false);
    if (prevView) this.restoreView(prevView); else this.fit();
    return { animations: this.data.animations.map(a => ({ name: a.name, duration: a.duration })), skins: this.data.skins.map(s => s.name), regions, version: this.data.version, animation: this.animation, device: this.device, hardware: this.hardware };
  }
  async refreshTextures(descriptor, onlyPage) {
    this.hidden = new Set((descriptor.hiddenParts || []).map(r => JSON.stringify([r.page, r.name])));
    const pages = this.atlas.pages.filter(page => !onlyPage || (Array.isArray(onlyPage) ? onlyPage.includes(page.name) : page.name === onlyPage));
    await Promise.all(pages.map(async page => {
      const token = {}; this.textureRequests.set(page.name, token);
      const image = new Image(); image.crossOrigin = 'anonymous'; image.src = `bdasset://${descriptor.id}/${encodeURIComponent(page.name)}?revision=${descriptor.revision}`; await image.decode();
      let sceneImage = image;
      if (descriptor.hiddenParts?.some(r => r.page === page.name)) { sceneImage = new Image(); sceneImage.crossOrigin = 'anonymous'; sceneImage.src = image.src + '&scene=1'; await sceneImage.decode(); }
      if (this.textureRequests.get(page.name) !== token) return;
      if (image.naturalWidth !== page.width || image.naturalHeight !== page.height) throw Error('图集尺寸与 atlas 不一致：' + page.name);
      const limit = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE); if (page.width > limit || page.height > limit) throw Error('图集超过当前显卡支持的最大纹理尺寸：' + limit);
      const old = page.texture;
      this.gl.pixelStorei(this.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !page.pma);
      const texture = new this.spine.GLTexture(this.renderer.context, sceneImage);
      page.setTexture(texture); old?.dispose();
      const sample = document.createElement('canvas'); sample.width = page.width; sample.height = page.height; const ctx = sample.getContext('2d', { willReadFrequently: true }); ctx.drawImage(image, 0, 0);
      this.pages.set(page.name, { image, pixels: ctx.getImageData(0, 0, page.width, page.height).data, width: page.width, height: page.height });
      this.contourCache.clear();
    })); this.invalidate();
  }
  regionContour(regionOrPage, maybeName) {
    const pageName = typeof regionOrPage === 'string' ? regionOrPage : regionOrPage?.page;
    const regionName = typeof regionOrPage === 'string' ? maybeName : regionOrPage?.name;
    if (!pageName || !regionName) return null;
    const key = regionKey(pageName, regionName);
    if (this.contourCache?.has(key)) return this.contourCache.get(key);
    const region = typeof regionOrPage === 'object' && Number.isFinite(regionOrPage.x)
      ? regionOrPage
      : this.regionRects?.get(key);
    if (!region) return null;
    const contour = extractRegionContour(region, this.pages.get(pageName), this.regionMeshes?.get(key));
    this.contourCache?.set(key, contour);
    return contour;
  }
  async loadTimelineAsset(id, key, scale, path) {
    const project = this.project;
    const stem = path?.split('/').pop();
    const rig = project.rigs?.find(item => item.skeletonName === stem + '.skel');
    const folder = `cutscene-assets/${id}/${key}/`;
    const [binary, atlasFile] = rig ? [new Response(rig.skeletonBytes), new Response(rig.atlasText)] : await Promise.all([fetch(assetUrl(folder + 'skeleton.skel')), fetch(assetUrl(folder + 'skeleton.atlas'))]);
    if (!binary.ok || !atlasFile.ok) throw Error('附加骨骼或图集缺失：' + key);
    const bytes = new Uint8Array(await binary.arrayBuffer());
    const runtime = runtimeFor(readBinarySpineVersion(bytes));
    const atlas = new runtime.TextureAtlas(await atlasFile.text());
    const context = this.renderer.context;
    try {
      fixAtlasRotations(atlas);
      const parser = new runtime.SkeletonBinary(new runtime.AtlasAttachmentLoader(atlas));
      if (Number.isFinite(scale)) parser.scale = scale;
      const data = parser.readSkeletonData(bytes);
      const images = await Promise.all(atlas.pages.map(async page => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = rig
          ? `bdasset://${project.id}/${encodeURIComponent(page.name)}?revision=${project.revision}&scene=1`
          : assetUrl(folder + page.name);
        await image.decode();
        return image;
      }));
      if (this.renderer?.context !== context) throw Error('预览已切换。');
      atlas.pages.forEach((page, index) => {
        this.gl.pixelStorei(this.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !page.pma);
        page.setTexture(new runtime.GLTexture(context, images[index]));
      });
      fixQuadRotations(data, runtime.RegionAttachment);
      return { data, runtime, dispose: () => atlas.dispose() };
    } catch (error) {
      atlas.dispose();
      throw error;
    }
  }

  setAnimation(name, fit = false) { if (!this.skeleton) return; this.animation = name; this.time = 0; this.skeleton.setToSetupPose(); this.animationState.clearTracks(); if (name) this.animationState.setAnimation(0, name, true); this.seek(0); if (fit) this.fit(); }
  playOnce(name, idle) {
    if (!name || !this.data.findAnimation(name)) return false;
    this.setAnimation(name, false);
    this.animationState.setAnimation(0, name, false);
    if (idle && this.data.findAnimation(idle)) this.animationState.addAnimation(0, idle, true, 0);
    this.setPlaying(true);
    return true;
  }
  setTimeline(timeline) {
    if (timeline === this.timeline) return;
    this.timeline = timeline;
    this.playing = false; this.time = 0; this.last = 0;
    if (!this.bounds && this.skeleton) this.bounds = this.computeFitBounds();
    if (!timeline) this.seek(0);
    else this.invalidate();
  }
  setSkin(name) { if (!this.skeleton) return; this.skeleton.setSkinByName(name); this.skeleton.setSlotsToSetupPose(); this.seek(this.time); }
  duration() { return this.timeline?.duration || this.data?.animations.find(a => a.name === this.animation)?.duration || 0; }
  seek(time) { this.time = Math.max(0, Math.min(this.duration(), time)); if (!this.timeline) { const entry = this.animationState?.getCurrent(0); if (entry) entry.trackTime = this.time; this.skeleton?.setToSetupPose(); if (this.skeleton) { this.animationState.apply(this.skeleton); if (this.spine.Physics) this.skeleton.updateWorldTransform(this.spine.Physics.reset); else this.skeleton.updateWorldTransform(); } } this.invalidate(); }
  setPlaying(value) { if (value && this.timeline && this.time >= this.duration()) this.seek(0); this.playing = Boolean(value && this.duration()); this.last = 0; this.invalidate(); }
  setZoom(value, offset = { x: 0, y: 0 }) {
    if (!Number.isFinite(value)) return;
    const next = zoomAroundPoint({ zoom: this.zoom, pan: this.pan }, value, offset);
    this.zoom = next.zoom;
    this.pan = next.pan;
    this.invalidate();
  }
  setZoomAt(value, x, y, width, height) {
    if (!Number.isFinite(value) || !this.bounds || !width || !height) return;
    this.setZoom(value, { x: x - width / 2, y: y - height / 2 });
  }
  captureView() {
    if (!this.bounds) return null;
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    const b = this.bounds;
    const baseScale = width > 0 && height > 0 ? Math.min(width / b.width, height / b.height) * .88 : 0;
    const scale = baseScale * this.zoom;
    const camX = scale > 0 ? (this.focus?.x ?? b.x + b.width / 2) - this.pan.x / scale : null;
    const camY = scale > 0 ? (this.focus?.y ?? b.y + b.height / 2) + this.pan.y / scale : null;
    return { bounds: { ...b }, zoom: this.zoom, pan: { ...this.pan }, focus: this.focus ? { ...this.focus } : null, scale, camX, camY };
  }
  restoreView(view) {
    if (!view) { this.fit(); return; }
    const nextBounds = this.computeFitBounds();
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    const baseScale = width > 0 && height > 0 ? Math.min(width / nextBounds.width, height / nextBounds.height) * .88 : 0;
    const pb = view.bounds;
    const overlaps = pb.x <= nextBounds.x + nextBounds.width && pb.x + pb.width >= nextBounds.x && pb.y <= nextBounds.y + nextBounds.height && pb.y + pb.height >= nextBounds.y;
    const scaleRatio = pb.width && pb.height ? Math.max(nextBounds.width / pb.width, pb.height / nextBounds.height, nextBounds.height / pb.height, pb.width / nextBounds.width) : Infinity;
    if (view.scale > 0 && baseScale > 0 && overlaps && scaleRatio <= 5) {
      this.bounds = nextBounds;
      this.focus = null;
      const next = zoomAroundPoint({ zoom: 1, pan: { x: 0, y: 0 } }, view.scale / baseScale);
      this.zoom = next.zoom;
      const actualScale = baseScale * this.zoom;
      this.pan = {
        x: (nextBounds.x + nextBounds.width / 2 - view.camX) * actualScale,
        y: (view.camY - (nextBounds.y + nextBounds.height / 2)) * actualScale
      };
    } else if (baseScale === 0) {
      this.bounds = pb;
      this.focus = view.focus ? { ...view.focus } : null;
      this.zoom = view.zoom;
      this.pan = { ...view.pan };
    } else {
      this.bounds = nextBounds;
      this.focus = null;
      this.zoom = view.zoom;
      this.pan = { ...view.pan };
    }
    this.invalidate();
  }
  computeFitBounds() {
    if (!this.skeleton) return null;
    const fitted = fitBoundsFromDraws(this.geometry(false, true), this.pages);
    let base;
    if (fitted) {
      base = fitted;
    } else {
      const offset = new this.spine.Vector2(), size = new this.spine.Vector2();
      this.skeleton.getBounds(offset, size, []);
      const x = Number.isFinite(offset.x) ? offset.x : 0;
      const y = Number.isFinite(offset.y) ? offset.y : 0;
      base = {
        x,
        y,
        width: Number.isFinite(size.x) ? Math.max(size.x, 1) : 1,
        height: Number.isFinite(size.y) ? Math.max(size.y, 1) : 1
      };
    }
    return expandBoundsWithFitPoints(base, this.fitPoints?.());
  }
  fit() {
    if (!this.skeleton) return;
    this.bounds = this.computeFitBounds();
    this.focus = null;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.invalidate();
  }
  locate(name) { const draws = this.geometry().filter(d => d.region === name); if (!draws.length) return false; const v = draws.flatMap(d => [...d.vertices]), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2); this.focus = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }; this.pan = { x: 0, y: 0 }; this.setZoom(Math.max(this.zoom, 2)); return true; }
  geometry(includeHidden = false, includeTint = false) {
    if (!this.skeleton) return [];
    const output = [], clip = new this.spine.SkeletonClipping(), white = new this.spine.Color(1, 1, 1, 1), black = new this.spine.Color(0, 0, 0, 1);
    for (const slot of this.skeleton.drawOrder) {
      const attachment = slot.getAttachment(); if (attachment instanceof this.spine.ClippingAttachment) { clip.clipStart(slot, attachment); continue; }
      let vertices, triangles, uvs;
      if (slot.bone.active && this.skeleton.color.a * slot.color.a * (attachment?.color?.a ?? 0) > .001 && attachment?.region) {
        if (attachment instanceof this.spine.RegionAttachment) { vertices = new Float32Array(8); attachment.computeWorldVertices(slot, vertices, 0, 2); triangles = [0, 1, 2, 2, 3, 0]; uvs = attachment.uvs; }
        else if (attachment instanceof this.spine.MeshAttachment) { vertices = new Float32Array(attachment.worldVerticesLength); attachment.computeWorldVertices(slot, 0, vertices.length, vertices, 0, 2); triangles = attachment.triangles; uvs = attachment.uvs; }
        if (vertices) {
          if (clip.isClipping()) { clip.clipTriangles(vertices, vertices.length, triangles, triangles.length, uvs, white, black, false); const packed = clip.clippedVertices; vertices = []; uvs = []; for (let i = 0; i < packed.length; i += 8) { vertices.push(packed[i], packed[i + 1]); uvs.push(packed[i + 6], packed[i + 7]); } triangles = [...clip.clippedTriangles]; }
          if (triangles.length && (includeHidden || !this.hidden.has(JSON.stringify([attachment.region.page.name, attachment.region.name])))) {
            const draw = { region: attachment.region.name, page: attachment.region.page.name, vertices, triangles, uvs };
            if (includeTint) draw.tint = [this.skeleton.color.r * slot.color.r * (attachment.color?.r ?? 1), this.skeleton.color.g * slot.color.g * (attachment.color?.g ?? 1), this.skeleton.color.b * slot.color.b * (attachment.color?.b ?? 1)];
            output.push(draw);
          }
        }
      }
      clip.clipEndWithSlot(slot);
    }
    clip.clipEnd(); return output;
  }
  worldAt(x, y) {
    return this.renderer.camera.screenToWorld(new this.spine.Vector3(x, y, 0), this.canvas.clientWidth, this.canvas.clientHeight);
  }
  screenAt(x, y) {
    const point = this.renderer.camera.worldToScreen(new this.spine.Vector3(x, y, 0), this.canvas.clientWidth, this.canvas.clientHeight);
    return { x: point.x, y: this.canvas.clientHeight - point.y - 1 };
  }
  pick(x, y) {
    const world = this.worldAt(x, y);
    for (const draw of this.geometry().reverse()) for (let i = 0; i < draw.triangles.length; i += 3) {
      const a = draw.triangles[i] * 2, b = draw.triangles[i + 1] * 2, c = draw.triangles[i + 2] * 2, v = draw.vertices;
      const det = (v[b + 1] - v[c + 1]) * (v[a] - v[c]) + (v[c] - v[b]) * (v[a + 1] - v[c + 1]); if (Math.abs(det) < 1e-8) continue;
      const u = ((v[b + 1] - v[c + 1]) * (world.x - v[c]) + (v[c] - v[b]) * (world.y - v[c + 1])) / det;
      const w = ((v[c + 1] - v[a + 1]) * (world.x - v[c]) + (v[a] - v[c]) * (world.y - v[c + 1])) / det;
      if (u < 0 || w < 0 || u + w > 1) continue;
      const uv = draw.uvs, tx = uv[a] * u + uv[b] * w + uv[c] * (1 - u - w), ty = uv[a + 1] * u + uv[b + 1] * w + uv[c + 1] * (1 - u - w), page = this.pages.get(draw.page);
      const px = Math.max(0, Math.min(page.width - 1, Math.floor(tx * page.width))), py = Math.max(0, Math.min(page.height - 1, Math.floor(ty * page.height)));
      if (page.pixels[(py * page.width + px) * 4 + 3] > 12) return draw.region;
    }
    return null;
  }
  invalidate() { if (!this.request) this.request = requestAnimationFrame(timestamp => this.render(timestamp)); }
  render(timestamp) {
    this.request = 0;
    try {
      const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
      if (!width || !height || !this.skeleton || !this.bounds) return;
      const delta = this.playing && this.last ? Math.min((timestamp - this.last) / 1000, .1) * this.speed : 0;
      if (this.playing && this.timeline) {
        this.time = Math.min(this.duration(), this.time + delta);
        if (this.time >= this.duration()) this.playing = false;
      } else if (this.playing) {
        this.animationState.update(delta);
        this.animationState.apply(this.skeleton);
        if (this.spine.Physics) { this.skeleton.update(delta); this.skeleton.updateWorldTransform(this.spine.Physics.update); }
        else this.skeleton.updateWorldTransform();
        const entry = this.animationState.getCurrent(0);
        this.animation = entry?.animation.name || '';
        this.time = entry ? entry.getAnimationTime() : 0;
      }
      if (!this.timeline) this.poseFrame?.(delta);
      this.last = timestamp;
      const ratio = window.devicePixelRatio || 1, pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
      if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) { this.canvas.width = pixelWidth; this.canvas.height = pixelHeight; this.overlay.width = pixelWidth; this.overlay.height = pixelHeight; }
      const b = this.timeline ? { x: -800, y: -360, width: 1600, height: 720 } : this.bounds;
      const scale = Math.min(width / b.width, height / b.height) * (this.timeline ? 1 : .88) * this.zoom; this.scale = scale;
      const camera = this.renderer.camera; camera.viewportWidth = width / scale; camera.viewportHeight = height / scale;
      camera.position.x = (this.focus?.x ?? b.x + b.width / 2) - this.pan.x / scale; camera.position.y = (this.focus?.y ?? b.y + b.height / 2) + this.pan.y / scale; camera.zoom = 1; camera.update();
      this.gl.viewport(0, 0, pixelWidth, pixelHeight); this.gl.clearColor(0, 0, 0, 0); this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      if (!this.timeline?.draw(this.time)) {
        this.renderer.begin(); this.renderer.drawSkeleton(this.skeleton, true); this.renderer.end();
      }
      const ctx = this.overlay.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
      if (!this.playbackMode && this.outline && this.selected.size) {
        ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); ctx.lineWidth = 1;
        for (const draw of this.geometry().filter(d => this.selected.has(d.region))) {
          const v = draw.vertices, points = []; for (let i = 0; i < v.length; i += 2) { const point = camera.worldToScreen(new this.spine.Vector3(v[i], v[i + 1], 0), width, height); points.push({ x: point.x, y: height - point.y }); }
          if (!points.length) continue;
          if (this.mesh) { ctx.setLineDash([]); ctx.beginPath(); for (let i = 0; i < draw.triangles.length; i += 3) { const p = draw.triangles.slice(i, i + 3).map(index => points[index]); ctx.moveTo(p[0].x, p[0].y); ctx.lineTo(p[1].x, p[1].y); ctx.lineTo(p[2].x, p[2].y); ctx.closePath(); } ctx.stroke(); }
          else {
            const contour = this.regionContour(draw.page, draw.region);
            const worldLoops = contour && mapContourToWorld(contour.polygons, draw, this.pages.get(draw.page));
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            if (worldLoops) {
              for (const loop of worldLoops) {
                for (let i = 0; i < loop.length; i++) {
                  const pt = camera.worldToScreen(new this.spine.Vector3(loop[i].x, loop[i].y, 0), width, height);
                  const sx = pt.x, sy = height - pt.y;
                  if (i === 0) ctx.moveTo(sx, sy);
                  else ctx.lineTo(sx, sy);
                }
                ctx.closePath();
              }
            } else {
              for (const [a, b] of meshBoundaryEdges(draw.triangles)) {
                ctx.moveTo(points[a].x, points[a].y);
                ctx.lineTo(points[b].x, points[b].y);
              }
            }
            ctx.stroke();
          }
        }
      }
      this.onFrame?.({ time: this.time, duration: this.duration(), zoom: this.zoom, resolution: [pixelWidth, pixelHeight], playing: this.playing, speed: this.speed });
      if (this.playing) this.invalidate();
    } catch (error) { this.playing = false; this.onError(error); }
  }
  resetFocus() { this.focus = null; }
  capture() { this.render(performance.now()); return this.canvas.toDataURL('image/png'); }
  dispose() { cancelAnimationFrame(this.request); this.resizeObserver.disconnect(); this.atlas?.dispose(); this.renderer.dispose(); this.pages.clear(); }
}
