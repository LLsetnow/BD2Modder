export function regionKey(page, name) {
  return JSON.stringify([page, name]);
}

export function collectRegionMeshes(skeletonData) {
  const result = new Map();
  if (!skeletonData?.skins) return result;
  const seen = new Map();
  for (const skin of skeletonData.skins) {
    const entries = typeof skin.getAttachments === 'function' ? skin.getAttachments() : [];
    for (const entry of entries) {
      const att = entry?.attachment;
      if (!att?.triangles?.length || !att?.uvs?.length || !att?.region?.page) continue;
      const key = regionKey(att.region.page.name, att.region.name);
      const sig = `${att.uvs.length}:${att.triangles.length}:${att.uvs[0]}:${att.uvs[1]}`;
      if (!seen.has(key)) seen.set(key, new Set());
      if (seen.get(key).has(sig)) continue;
      seen.get(key).add(sig);

      const uvs = Float32Array.from(att.uvs);
      const triangles = Uint16Array.from(att.triangles);
      let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
      for (let i = 0; i < uvs.length; i += 2) {
        const u = uvs[i], v = uvs[i + 1];
        if (u < minU) minU = u;
        if (v < minV) minV = v;
        if (u > maxU) maxU = u;
        if (v > maxV) maxV = v;
      }
      if (!result.has(key)) result.set(key, []);
      result.get(key).push({ uvs, triangles, uvBounds: { minU, minV, maxU, maxV } });
    }
  }
  return result;
}

function barycentric(px, py, ax, ay, bx, by, cx, cy) {
  const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(det) < 1e-10) return null;
  const u = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
  const v = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
  return [u, v, 1 - u - v];
}

export function pointInMeshList(u, v, meshList, tol = 1e-4) {
  if (!meshList?.length) return false;
  for (const mesh of meshList) {
    const b = mesh.uvBounds;
    if (u < b.minU - tol || u > b.maxU + tol || v < b.minV - tol || v > b.maxV + tol) continue;
    const { uvs, triangles } = mesh;
    for (let i = 0; i < triangles.length; i += 3) {
      const ia = triangles[i] * 2, ib = triangles[i + 1] * 2, ic = triangles[i + 2] * 2;
      const w = barycentric(u, v, uvs[ia], uvs[ia + 1], uvs[ib], uvs[ib + 1], uvs[ic], uvs[ic + 1]);
      if (w && w[0] >= -tol && w[1] >= -tol && w[2] >= -tol) return true;
    }
  }
  return false;
}

function alphaAt(page, x, y) {
  const px = Math.max(0, Math.min(page.width - 1, Math.floor(x)));
  const py = Math.max(0, Math.min(page.height - 1, Math.floor(y)));
  return page.pixels[(py * page.width + px) * 4 + 3];
}

const NEAR_OFFSETS = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
  [-2, 0], [2, 0], [0, -2], [0, 2]
];

function hasOpaqueNearby(page, x, y, region, meshes) {
  for (const [dx, dy] of NEAR_OFFSETS) {
    const nx = x + dx, ny = y + dy;
    if (nx < region.x || nx >= region.x + region.width || ny < region.y || ny >= region.y + region.height) continue;
    if (alphaAt(page, nx, ny) <= 8) continue;
    if (!meshes?.length || pointInMeshList(nx / page.width, ny / page.height, meshes, 2e-3)) return true;
  }
  return false;
}

export function hitTestAtlasRegion(regions, pageName, x, y, page, regionMeshes) {
  if (!Array.isArray(regions) || !pageName) return null;
  const candidates = [];
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (r.page === pageName && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
      candidates.push(r);
    }
  }
  if (!candidates.length) return null;
  if (!page?.pixels || !page.width || !page.height) return candidates[0].name;

  const u = x / page.width, v = y / page.height;
  const opaque = alphaAt(page, x, y) > 8;
  let best = null;
  let bestTier = 0;
  let bestArea = Infinity;

  for (const r of candidates) {
    const meshes = regionMeshes?.get(regionKey(pageName, r.name));
    const hasMesh = Boolean(meshes?.length);
    const inMesh = hasMesh ? pointInMeshList(u, v, meshes) : true;
    const area = r.width * r.height;

    let tier = 0;
    if (hasMesh && inMesh && opaque) tier = 5;
    else if (!hasMesh && opaque) tier = 4;
    else if (hasMesh && hasOpaqueNearby(page, x, y, r, meshes)) tier = 3;
    else if (!hasMesh && hasOpaqueNearby(page, x, y, r, null)) tier = 2;
    else if (hasMesh && inMesh) tier = 1;

    if (tier > bestTier || (tier === bestTier && tier > 0 && area < bestArea)) {
      bestTier = tier;
      bestArea = area;
      best = r.name;
    }
  }
  return bestTier > 0 ? best : null;
}

function perpDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(lenSq);
}

function rdpOpen(points, epsilon) {
  if (points.length <= 2) return points;
  let maxDist = 0, index = 0;
  const start = points[0], end = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistance(points[i], start, end);
    if (d > maxDist) { maxDist = d; index = i; }
  }
  if (maxDist <= epsilon) return [start, end];
  const left = rdpOpen(points.slice(0, index + 1), epsilon);
  const right = rdpOpen(points.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
}

function simplifyClosedLoop(points, epsilon) {
  if (points.length <= 4) return points;
  let far = 1, maxD = -1;
  const p0 = points[0];
  for (let i = 1; i < points.length; i++) {
    const d = (points[i].x - p0.x) ** 2 + (points[i].y - p0.y) ** 2;
    if (d > maxD) { maxD = d; far = i; }
  }
  const part1 = rdpOpen(points.slice(0, far + 1), epsilon);
  const part2 = rdpOpen([...points.slice(far), p0], epsilon);
  const combined = [...part1.slice(0, -1), ...part2.slice(0, -1)];
  return combined.length >= 3 ? combined : points;
}

function rasterizeMeshGrid(meshes, region, page, step, gw, gh) {
  const mask = new Uint8Array(gw * gh);
  const invStep = 1 / step;
  for (const mesh of meshes) {
    const { uvs, triangles } = mesh;
    for (let i = 0; i < triangles.length; i += 3) {
      const ia = triangles[i] * 2, ib = triangles[i + 1] * 2, ic = triangles[i + 2] * 2;
      const ax = (uvs[ia] * page.width - region.x) * invStep;
      const ay = (uvs[ia + 1] * page.height - region.y) * invStep;
      const bx = (uvs[ib] * page.width - region.x) * invStep;
      const by = (uvs[ib + 1] * page.height - region.y) * invStep;
      const cx = (uvs[ic] * page.width - region.x) * invStep;
      const cy = (uvs[ic + 1] * page.height - region.y) * invStep;
      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 0.5));
      const maxX = Math.min(gw - 1, Math.ceil(Math.max(ax, bx, cx) + 0.5));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy) - 0.5));
      const maxY = Math.min(gh - 1, Math.ceil(Math.max(ay, by, cy) + 0.5));
      for (let gy = minY; gy <= maxY; gy++) {
        for (let gx = minX; gx <= maxX; gx++) {
          if (mask[gy * gw + gx]) continue;
          const w = barycentric(gx + 0.5, gy + 0.5, ax, ay, bx, by, cx, cy);
          if (w && w[0] >= -1e-3 && w[1] >= -1e-3 && w[2] >= -1e-3) mask[gy * gw + gx] = 1;
        }
      }
    }
  }
  return mask;
}

function cellOpaque(page, region, gx, gy, step) {
  const x0 = region.x + gx * step;
  const y0 = region.y + gy * step;
  if (step === 1) return alphaAt(page, x0, y0) > 8;
  const x1 = Math.min(region.x + region.width - 1, x0 + step - 1);
  const y1 = Math.min(region.y + region.height - 1, y0 + step - 1);
  const xm = (x0 + x1) >> 1, ym = (y0 + y1) >> 1;
  return alphaAt(page, xm, ym) > 8 ||
    alphaAt(page, x0, y0) > 8 ||
    alphaAt(page, x1, y0) > 8 ||
    alphaAt(page, x0, y1) > 8 ||
    alphaAt(page, x1, y1) > 8;
}

// Trace directed grid boundary edges keeping filled cells on the right.
function traceGridLoops(grid, gw, gh) {
  const stride = gw + 1;
  const edges = new Map();
  const addEdge = (x0, y0, x1, y1, dir) => {
    const key = y0 * stride + x0;
    if (!edges.has(key)) edges.set(key, []);
    edges.get(key).push({ x0, y0, x1, y1, dir, used: false });
  };

  // Directions: 0=right(+x), 1=down(+y), 2=left(-x), 3=up(-y)
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      if (!grid[gy * gw + gx]) continue;
      if (gy === 0 || !grid[(gy - 1) * gw + gx]) addEdge(gx, gy, gx + 1, gy, 0);
      if (gx === gw - 1 || !grid[gy * gw + gx + 1]) addEdge(gx + 1, gy, gx + 1, gy + 1, 1);
      if (gy === gh - 1 || !grid[(gy + 1) * gw + gx]) addEdge(gx + 1, gy + 1, gx, gy + 1, 2);
      if (gx === 0 || !grid[gy * gw + gx - 1]) addEdge(gx, gy + 1, gx, gy, 3);
    }
  }

  const loops = [];
  for (const bucket of edges.values()) {
    for (const startEdge of bucket) {
      if (startEdge.used) continue;
      const loop = [];
      let curr = startEdge;
      while (curr && !curr.used) {
        curr.used = true;
        loop.push({ x: curr.x0, y: curr.y0 });
        const nextKey = curr.y1 * stride + curr.x1;
        const candidates = edges.get(nextKey);
        if (!candidates) break;
        let next = null;
        // Prefer clockwise-tightest turn (left turn in screen coords: (dir + 3) % 4 -> dir -> (dir + 1) % 4)
        const preferred = [(curr.dir + 3) & 3, curr.dir, (curr.dir + 1) & 3, (curr.dir + 2) & 3];
        for (const d of preferred) {
          next = candidates.find(e => !e.used && e.dir === d);
          if (next) break;
        }
        curr = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
  }
  return loops;
}

export function polygonsToSvgPath(polygons) {
  return polygons
    .filter(pts => pts.length >= 3)
    .map(pts => 'M' + pts.map(p => `${Number(p.x.toFixed(1))} ${Number(p.y.toFixed(1))}`).join('L') + 'Z')
    .join(' ');
}

export function extractRegionContour(region, page, meshes) {
  const rectPoly = [
    { x: region.x, y: region.y },
    { x: region.x + region.width, y: region.y },
    { x: region.x + region.width, y: region.y + region.height },
    { x: region.x, y: region.y + region.height }
  ];
  if (!page?.pixels || !page.width || !page.height) {
    return { polygons: [rectPoly], svgPath: polygonsToSvgPath([rectPoly]) };
  }

  const step = Math.max(1, Math.ceil(Math.max(region.width, region.height) / 300));
  const gw = Math.max(1, Math.ceil(region.width / step));
  const gh = Math.max(1, Math.ceil(region.height / step));
  const meshGrid = meshes?.length ? rasterizeMeshGrid(meshes, region, page, step, gw, gh) : null;
  const grid = new Uint8Array(gw * gh);
  let filled = 0;

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const idx = gy * gw + gx;
      if (meshGrid && !meshGrid[idx]) continue;
      if (cellOpaque(page, region, gx, gy, step)) {
        grid[idx] = 1;
        filled++;
      }
    }
  }

  // If no opaque pixels matched (e.g. blank region), trace the mesh silhouette if available.
  const sourceGrid = filled > 0 ? grid : (meshGrid || null);
  if (!sourceGrid) return { polygons: [rectPoly], svgPath: polygonsToSvgPath([rectPoly]) };

  const rawLoops = traceGridLoops(sourceGrid, gw, gh);
  if (!rawLoops.length) return { polygons: [rectPoly], svgPath: polygonsToSvgPath([rectPoly]) };

  const epsilon = Math.max(0.8, step * 0.65);
  const polygons = rawLoops.map(loop => {
    const scaled = loop.map(p => ({
      x: region.x + Math.min(region.width, p.x * step),
      y: region.y + Math.min(region.height, p.y * step)
    }));
    return simplifyClosedLoop(scaled, epsilon);
  });
  return { polygons, svgPath: polygonsToSvgPath(polygons) };
}

export function mapContourToWorld(polygons, draw, page) {
  if (!polygons?.length || !page?.width || !page?.height || !draw?.triangles?.length || !draw?.uvs?.length || !draw?.vertices?.length) return null;
  const { triangles, uvs, vertices } = draw;
  const triCount = Math.floor(triangles.length / 3);
  if (!triCount) return null;

  const mapped = [];
  for (const loop of polygons) {
    if (loop.length < 3) continue;
    const outLoop = [];
    let valid = true;
    for (const pt of loop) {
      const u = pt.x / page.width;
      const v = pt.y / page.height;
      let bestW = null;
      let bestTri = -1;
      let bestMinBary = -Infinity;
      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const a = triangles[base], b = triangles[base + 1], c = triangles[base + 2];
        const ia = a * 2, ib = b * 2, ic = c * 2;
        const w = barycentric(u, v, uvs[ia], uvs[ia + 1], uvs[ib], uvs[ib + 1], uvs[ic], uvs[ic + 1]);
        if (!w) continue;
        const minB = Math.min(w[0], w[1], w[2]);
        if (minB >= -1e-3) {
          bestW = w;
          bestTri = base;
          bestMinBary = minB;
          break;
        }
        if (minB > bestMinBary) {
          bestMinBary = minB;
          bestW = w;
          bestTri = base;
        }
      }
      if (!bestW || bestTri < 0 || bestMinBary < -0.25) {
        valid = false;
        break;
      }
      const a = triangles[bestTri] * 2, b = triangles[bestTri + 1] * 2, c = triangles[bestTri + 2] * 2;
      outLoop.push({
        x: vertices[a] * bestW[0] + vertices[b] * bestW[1] + vertices[c] * bestW[2],
        y: vertices[a + 1] * bestW[0] + vertices[b + 1] * bestW[1] + vertices[c + 1] * bestW[2]
      });
    }
    if (valid && outLoop.length >= 3) mapped.push(outLoop);
  }
  return mapped.length ? mapped : null;
}

export function meshBoundaryEdges(triangles) {
  const counts = new Map();
  for (let i = 0; i < triangles.length; i += 3) {
    const tri = [triangles[i], triangles[i + 1], triangles[i + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const existing = counts.get(key);
      if (existing) existing.count++;
      else counts.set(key, { a, b, count: 1 });
    }
  }
  const edges = [];
  for (const entry of counts.values()) {
    if (entry.count === 1) edges.push([entry.a, entry.b]);
  }
  return edges;
}
