'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { read } = require('./project.cjs');

const prefabSuffix = '.prefab.json';
const resourceName = /^[a-z0-9][a-z0-9_-]{0,127}$/i;

async function readScene(file) {
  const bytes = await read(file);
  let source;
  try {
    source = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('Spine 场景配置无法解析：' + path.basename(file));
  }
  if (typeof source?.sceneId !== 'string' || !resourceName.test(source.sceneId) || !Array.isArray(source.groups) ||
      !source.spineGroups || !Array.isArray(source.skeletonReferences)) {
    throw Error('Spine 场景缺少骨骼或姿势组配置：' + path.basename(file));
  }
  const references = new Set(source.skeletonReferences.map(reference => {
    const label = Array.isArray(reference) ? reference[0] : '';
    return /^SkeletonGraphic \(([a-z0-9_-]+)\)$/i.exec(label)?.[1];
  }));
  const groups = [];
  for (const group of source.groups) {
    const id = group?.InteractionPointGroupId;
    const skeleton = source.spineGroups[id];
    if (skeleton === undefined) continue;
    if (!Number.isSafeInteger(id) || id < 1 || groups.some(group => group.id === id) ||
        typeof skeleton !== 'string' || !resourceName.test(skeleton) || !references.has(skeleton) ||
        typeof group.GroupDefaultSpineMotionName !== 'string') {
      throw Error('Spine 场景包含无效的姿势组：' + path.basename(file));
    }
    groups.push({ id, skeleton, animation: group.GroupDefaultSpineMotionName });
  }
  if (!groups.length) throw Error('Spine 场景中没有可用的姿势组：' + path.basename(file));
  return { id: source.sceneId, file, groups };
}

async function findSpineScene(input) {
  const selected = path.resolve(input);
  if (selected.toLowerCase().endsWith(prefabSuffix)) {
    const scene = await readScene(selected);
    return { ...scene, group: scene.groups[0] };
  }

  const entries = await fs.readdir(selected, { withFileTypes: true });
  if (!entries.some(entry => entry.isFile() && /\.atlas$/i.test(entry.name))) {
    const prefabs = entries.filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(prefabSuffix));
    if (prefabs.length > 1) throw Error('此文件夹包含多个场景，请选择要打开的 .prefab.json。');
    if (prefabs.length === 1) return findSpineScene(path.join(selected, prefabs[0].name));
    return null;
  }

  const name = path.basename(selected);
  const prefix = name.replace(/_\d+$/, '');
  if (prefix === name) return null;
  const file = path.join(path.dirname(selected), prefix + prefabSuffix);
  let scene;
  try {
    scene = await readScene(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const group = scene.groups.find(group => group.skeleton === name);
  return group ? { ...scene, group } : null;
}

module.exports = { findSpineScene };
