export const MIN_VIEW_ZOOM = 0.05;
export const MAX_VIEW_ZOOM = 50;

export function zoomAroundPoint({ zoom, pan }, nextZoom, offset = { x: 0, y: 0 }, minZoom = MIN_VIEW_ZOOM, maxZoom = MAX_VIEW_ZOOM) {
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(nextZoom)) {
    return { zoom, pan: { x: pan?.x || 0, y: pan?.y || 0 } };
  }
  const clamped = Math.max(minZoom, Math.min(maxZoom, nextZoom));
  const ratio = clamped / zoom;
  const ox = Number.isFinite(offset?.x) ? offset.x : 0;
  const oy = Number.isFinite(offset?.y) ? offset.y : 0;
  return {
    zoom: clamped,
    pan: {
      x: ox - (ox - (pan?.x || 0)) * ratio,
      y: oy - (oy - (pan?.y || 0)) * ratio
    }
  };
}

export function wheelZoomFactor(event) {
  const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 300 : 1;
  const dy = (event.deltaY || 0) * unit;
  if (!Number.isFinite(dy) || dy === 0) return 1;
  return Math.pow(1.12, -Math.max(-3, Math.min(3, dy / 100)));
}

export function verticesBounds(vertices) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < vertices.length; i += 2) {
    const x = vertices[i], y = vertices[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  const width = maxX - minX, height = maxY - minY;
  return { minX, minY, maxX, maxY, width, height, area: width * height };
}

function unionBoxes(items) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const item of items) {
    const b = item.box;
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) return null;
  const width = maxX - minX, height = maxY - minY;
  return { minX, minY, maxX, maxY, width, height, area: width * height };
}

const GRID_WEIGHTS = (() => {
  const pts = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4 - i; j++) {
      const u = (i + 0.25) / 4.5;
      const v = (j + 0.25) / 4.5;
      pts.push([u, v, 1 - u - v]);
    }
  }
  return pts;
})();

const MESH_WEIGHTS = [
  [1 / 3, 1 / 3, 1 / 3],
  [0.6, 0.2, 0.2],
  [0.2, 0.6, 0.2],
  [0.2, 0.2, 0.6]
];

export function isBlackDraw(draw, page) {
  const tint = draw.tint || [1, 1, 1];
  const rMul = Math.max(0, Math.min(1, tint[0]));
  const gMul = Math.max(0, Math.min(1, tint[1]));
  const bMul = Math.max(0, Math.min(1, tint[2]));
  if (Math.max(rMul, gMul, bMul) <= 0.10) return true;
  if (!page?.pixels || !page.width || !page.height || !draw.triangles?.length || !draw.uvs?.length) return false;

  const triCount = Math.floor(draw.triangles.length / 3);
  if (!triCount) return false;
  const weights = triCount <= 8 ? GRID_WEIGHTS : MESH_WEIGHTS;
  const step = triCount <= 60 ? 1 : Math.floor(triCount / 60);
  const { pixels, width, height } = page;
  const { triangles, uvs } = draw;
  const samples = [];

  for (let t = 0; t < triCount; t += step) {
    const base = t * 3;
    const ia = triangles[base] * 2, ib = triangles[base + 1] * 2, ic = triangles[base + 2] * 2;
    for (const [u, v, w] of weights) {
      const tx = uvs[ia] * u + uvs[ib] * v + uvs[ic] * w;
      const ty = uvs[ia + 1] * u + uvs[ib + 1] * v + uvs[ic + 1] * w;
      const px = Math.max(0, Math.min(width - 1, Math.floor(tx * width)));
      const py = Math.max(0, Math.min(height - 1, Math.floor(ty * height)));
      const offset = (py * width + px) * 4;
      if (pixels[offset + 3] <= 12) continue;
      samples.push(Math.max(pixels[offset] * rMul, pixels[offset + 1] * gMul, pixels[offset + 2] * bMul) / 255);
    }
  }
  if (!samples.length) return false;
  samples.sort((a, b) => a - b);
  const avg = samples.reduce((sum, val) => sum + val, 0) / samples.length;
  const p90 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))];
  return avg <= 0.10 && p90 <= 0.16;
}

export function fitBoundsFromDraws(draws, pages) {
  const items = [];
  for (const draw of draws) {
    const box = verticesBounds(draw.vertices);
    if (!box) continue;
    const page = pages?.get ? pages.get(draw.page) : pages?.[draw.page];
    items.push({ box, isBlack: isBlackDraw(draw, page) });
  }
  if (!items.length) return null;

  const nonBlack = items.filter(d => !d.isBlack);
  const blacks = items.filter(d => d.isBlack);
  if (!nonBlack.length || !blacks.length) {
    const all = unionBoxes(items);
    return { x: all.minX, y: all.minY, width: Math.max(all.width, 1), height: Math.max(all.height, 1) };
  }

  const rest = unionBoxes(nonBlack);
  const kept = items.filter(d => {
    if (!d.isBlack) return true;
    const b = d.box;
    const coversBothAxes = b.width >= rest.width * 0.85 && b.height >= rest.height * 0.85;
    const largeAndExpands = b.area >= rest.area * 0.5 && (b.width > rest.width * 1.15 || b.height > rest.height * 1.15);
    return !(coversBothAxes || largeAndExpands);
  });
  const result = unionBoxes(kept.length ? kept : items);
  return { x: result.minX, y: result.minY, width: Math.max(result.width, 1), height: Math.max(result.height, 1) };
}

export function expandBoundsWithFitPoints(bounds, points) {
  if (!bounds) return null;
  if (!points?.length) return bounds;
  const padX = Math.max(bounds.width * 0.35, 20);
  const padY = Math.max(bounds.height * 0.35, 20);
  const minAllowedX = bounds.x - padX;
  const maxAllowedX = bounds.x + bounds.width + padX;
  const minAllowedY = bounds.y - padY;
  const maxAllowedY = bounds.y + bounds.height + padY;

  let x = bounds.x, y = bounds.y;
  let right = bounds.x + bounds.width, top = bounds.y + bounds.height;
  for (const point of points) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    if (point.x < minAllowedX || point.x > maxAllowedX || point.y < minAllowedY || point.y > maxAllowedY) continue;
    x = Math.min(x, point.x);
    y = Math.min(y, point.y);
    right = Math.max(right, point.x);
    top = Math.max(top, point.y);
  }
  return { x, y, width: Math.max(right - x, 1), height: Math.max(top - y, 1) };
}
