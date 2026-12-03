'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { inside } = require('./project.cjs');

const types = new Map([
  ['.json', 'application/json'], ['.atlas', 'text/plain'], ['.skel', 'application/octet-stream'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg']
]);
const assetPath = /^(?:modpreview\.json|audio\/(?:char|cutscene|dating)\/.+|ui\/novel_background\/.+|backgrounds\/cutscene\/.+|spine\/cutscenes\/timelines\/.+|cutscene-assets\/.+)$/;

async function libraryDirectory(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory.trim())) return null;
  try {
    const root = await fs.realpath(directory.trim());
    return (await fs.stat(path.join(root, 'modpreview.json'))).isFile() ? root : null;
  } catch { return null; }
}

async function detectAssetLibrary(preferred, projectRoot) {
  const explicit = await libraryDirectory(preferred);
  if (explicit) return explicit;
  if (process.env.APPDATA) {
    try {
      const saved = await fs.readFile(path.join(process.env.APPDATA, 'LLsetnow', 'BD2AssetLibrary', 'root.txt'), 'utf8');
      const shared = await libraryDirectory(saved);
      if (shared) return shared;
    } catch {}
  }
  if (projectRoot) {
    for (let directory = projectRoot; ; directory = path.dirname(directory)) {
      const root = await libraryDirectory(directory);
      if (root) return root;
      if (directory === path.dirname(directory)) break;
    }
  }
  return null;
}

async function serveLibrary(root, pathname) {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Access-Control-Allow-Origin': 'bdapp://editor' } });
  if (!root) return notFound();
  try {
    const relative = decodeURIComponent(pathname.slice(1));
    const type = types.get(path.extname(relative).toLowerCase());
    if (!type || !assetPath.test(relative) || /[\\:\x00-\x1f]/.test(relative) ||
        relative.split('/').some(part => !part || part === '..' || part === '.')) return notFound();
    let sourceRoot = root;
    let sourceName = relative;
    let file;
    try {
      file = await fs.realpath(path.resolve(sourceRoot, sourceName));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // Some older timelines and their auxiliary skeletons ship with the local Preview checkout.
      const timelineId = /^spine\/cutscenes\/timelines\/(\d+)\.r\d+\.json$/.exec(relative)?.[1];
      const auxiliary = /^cutscene-assets\/\d+\/[\w-]+\/[\w. -]+$/.test(relative);
      if (!timelineId && !auxiliary) return notFound();
      const preview = path.join(root, '..', 'BD2ModPreview');
      sourceRoot = await fs.realpath(path.join(preview, timelineId ? 'src/data/cutscenes' : 'public'));
      sourceName = timelineId ? timelineId + '.json' : relative;
      file = await fs.realpath(path.resolve(sourceRoot, sourceName));
    }
    if (!inside(sourceRoot, file)) return notFound();
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return notFound();
    return new Response(await fs.readFile(file), { headers: {
      'Content-Type': type, 'Access-Control-Allow-Origin': 'bdapp://editor', 'X-Content-Type-Options': 'nosniff'
    } });
  } catch { return notFound(); }
}

module.exports = { libraryDirectory, detectAssetLibrary, serveLibrary };
