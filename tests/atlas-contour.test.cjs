'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

function makeCanvas(width, height, drawPixel) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = drawPixel(x, y);
      const i = (y * width + x) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = a;
    }
  }
  return { width, height, pixels };
}

test('hitTestAtlasRegion selects overlapping mesh parts accurately and ignores empty background corners', async () => {
  const { hitTestAtlasRegion, regionKey } = await import('../renderer/atlas-contour.mjs');

  // 100x100 atlas:
  // - foot occupies diagonal band x+y between 60 and 120 inside [0,0,100,100]
  // - purple_blob occupies top-left triangle x+y <= 35 inside [0,0,40,40]
  const page = makeCanvas(100, 100, (x, y) => {
    if (x + y <= 35) return [120, 60, 180, 255];
    if (x + y >= 65 && x + y <= 135 && x >= 15 && y >= 15 && x <= 85 && y <= 85) return [220, 180, 170, 255];
    return [0, 0, 0, 0];
  });

  const regions = [
    { page: 'p.png', name: 'purple_blob', x: 0, y: 0, width: 40, height: 40 },
    { page: 'p.png', name: 'foot', x: 0, y: 0, width: 100, height: 100 }
  ];

  // UV meshes: purple_blob covers (0,0)-(0.4,0)-(0,0.4); foot covers (0.15,0.85)-(0.85,0.15)-(0.85,0.85)-(0.15,0.15)...
  const regionMeshes = new Map([
    [regionKey('p.png', 'purple_blob'), [{
      uvs: new Float32Array([0, 0, 0.4, 0, 0, 0.4]),
      triangles: new Uint16Array([0, 1, 2]),
      uvBounds: { minU: 0, minV: 0, maxU: 0.4, maxV: 0.4 }
    }]],
    [regionKey('p.png', 'foot'), [{
      uvs: new Float32Array([0.15, 0.5, 0.5, 0.15, 0.85, 0.5, 0.5, 0.85]),
      triangles: new Uint16Array([0, 1, 2, 2, 3, 0]),
      uvBounds: { minU: 0.15, minV: 0.15, maxU: 0.85, maxV: 0.85 }
    }]]
  ]);

  // Clicking on the purple blob (even though foot's rect is listed later and covers [0..100,0..100]) picks purple_blob
  assert.equal(hitTestAtlasRegion(regions, 'p.png', 10, 10, page, regionMeshes), 'purple_blob');
  // Clicking on the foot picks foot
  assert.equal(hitTestAtlasRegion(regions, 'p.png', 50, 50, page, regionMeshes), 'foot');
  // Clicking on transparent corner outside both meshes picks nothing
  assert.equal(hitTestAtlasRegion(regions, 'p.png', 95, 5, page, regionMeshes), null);
});

test('extractRegionContour traces object silhouette inside UV mesh and excludes overlapping neighbor pixels', async () => {
  const { extractRegionContour } = await import('../renderer/atlas-contour.mjs');

  const page = makeCanvas(100, 100, (x, y) => {
    // Neighbor pixel at top-left (5, 5)
    if (x < 15 && y < 15) return [120, 60, 180, 255];
    // Circle of radius 20 centered at (50, 50) with an inner hole of radius 6
    const d = Math.hypot(x - 50, y - 50);
    if (d <= 20 && d >= 7) return [220, 180, 170, 255];
    return [0, 0, 0, 0];
  });

  const footRegion = { page: 'p.png', name: 'ring', x: 0, y: 0, width: 100, height: 100 };
  const footMeshes = [{
    uvs: new Float32Array([0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]),
    triangles: new Uint16Array([0, 1, 2, 2, 3, 0]),
    uvBounds: { minU: 0.25, minV: 0.25, maxU: 0.75, maxV: 0.75 }
  }];

  const contour = extractRegionContour(footRegion, page, footMeshes);
  // Expect 2 closed loops: outer circle (~radius 20) and inner hole (~radius 7), excluding (5, 5) neighbor
  assert.equal(contour.polygons.length, 2);
  for (const poly of contour.polygons) {
    assert.ok(poly.length >= 4);
    for (const pt of poly) {
      assert.ok(pt.x >= 28 && pt.x <= 73, `unexpected x=${pt.x}`);
      assert.ok(pt.y >= 28 && pt.y <= 73, `unexpected y=${pt.y}`);
    }
  }
  assert.match(contour.svgPath, /^M[\d.]+ [\d.]+/);
});

test('mapContourToWorld maps atlas contour through Spine triangles and meshBoundaryEdges extracts outer edges', async () => {
  const { mapContourToWorld, meshBoundaryEdges } = await import('../renderer/atlas-contour.mjs');

  const draw = {
    vertices: new Float32Array([-100, -100, 100, -100, 100, 100, -100, 100]),
    triangles: [0, 1, 2, 2, 3, 0],
    uvs: [0, 1, 1, 1, 1, 0, 0, 0]
  };
  const page = { width: 100, height: 100 };
  const contour = [[
    { x: 25, y: 25 },
    { x: 75, y: 25 },
    { x: 75, y: 75 },
    { x: 25, y: 75 }
  ]];
  const mapped = mapContourToWorld(contour, draw, page);
  assert.equal(mapped.length, 1);
  assert.ok(Math.abs(mapped[0][0].x - (-50)) < 1e-4);
  assert.ok(Math.abs(mapped[0][0].y - 50) < 1e-4);
  assert.ok(Math.abs(mapped[0][2].x - 50) < 1e-4);
  assert.ok(Math.abs(mapped[0][2].y - (-50)) < 1e-4);

  const boundary = meshBoundaryEdges(draw.triangles);
  assert.equal(boundary.length, 4);
  // Diagonal edge (0, 2) appears twice so it is excluded from boundary edges
  assert.equal(boundary.some(([a, b]) => (a === 0 && b === 2) || (a === 2 && b === 0)), false);
});
