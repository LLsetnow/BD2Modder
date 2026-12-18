const cleanName = path => path.split(/[\\/]/).at(-1)?.replace(/\.(skel|json)$/i, '').toLowerCase() || '';

export const assetUrl = path => 'bdasset://library/' + path.split('/').map(encodeURIComponent).join('/');

export async function readAssetJson(path) {
  const response = await fetch(assetUrl(path));
  if (response.status === 404) return null;
  if (!response.ok) throw Error(`读取素材失败（${response.status}）：${path}`);
  return response.json();
}

export function variantAnimation(data, name, version) {
  if (!name || !data) return name;
  const base = name.replace(/_v[23]$/i, '');
  const candidate = version === 'v1' ? base : `${base}_${version}`;
  return [candidate, name, base, base + '_v2', base + '_v3'].find(value => data.findAnimation(value)) || name;
}

export function describePlayback(descriptor, catalog) {
  const map = catalog?.illustrationBackgrounds;
  const filename = cleanName(descriptor.skeletonName);
  const candidates = [filename, ...String(descriptor.root || '').split(/[\\/]/).reverse().map(cleanName)];
  const name = candidates.find(name => /^(?:char\d{6}|illust_char\d{6}_\d+|cutscene_char\d+(?:_[a-z])?|illust_dating\d+(?:_\d+)?)$/.test(name)) || filename;
  const skillId = descriptor.rigs?.length > 1 && descriptor.rigs[0].skeletonName !== descriptor.skeletonName ? undefined : /^cutscene_char(\d+)(?:_[a-z])?$/.exec(name)?.[1];
  const datingId = descriptor.scene?.id || /^(illust_dating\d+)(?:_\d+)?$/.exec(name)?.[1];
  const illustration = /^char\d{6}$/.test(name) ? map?.skeletons?.[name] : name;
  const standingId = /^char\d{6}$/.test(name) ? name
    : Object.keys(map?.skeletons || {}).find(key => map.skeletons[key] === illustration);
  const background = map?.backgrounds?.[illustration];
  return {
    mode: skillId ? 'skill' : datingId ? 'dating' : standingId ? 'standing' : 'animation',
    skillId, datingId, standingId,
    background: /^novel_background_\d+$/.test(background || '') ? 'ui/novel_background/' + background + '.png' : null,
    revision: catalog?.cutsceneRevisions?.[skillId]
  };
}

export async function readSkillAudio(id, scene, version) {
  const signature = JSON.stringify([scene.duration, scene.tracks.map(track => [
    scene.nodes[track.node]?.path, track.trackIndex ?? 0,
    track.clips.map(clip => [clip.name, clip.start, clip.duration, clip.clipIn, clip.speed])
  ])]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  const expected = [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
  const variants = version?.startsWith('4.2') ? ['spine-4.2/', ''] : ['', 'spine-4.2/'];
  for (const variant of variants) {
    const source = await readAssetJson(`audio/cutscene/timelines/${variant}${id}.json`);
    if (source?.cutsceneId === id && source.visualSignature === expected && Array.isArray(source.clips)) return source.clips;
  }
  return [];
}
