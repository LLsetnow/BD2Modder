import { variantAnimation } from './playback-assets.js';

function contains(polygon, { x, y }) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let positive = false, negative = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    positive ||= cross > 0;
    negative ||= cross < 0;
  }
  return !(positive && negative);
}

function overlaps(a, b) {
  if (a.length < 3 || b.length < 3) return false;
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i], q = polygon[(i + 1) % polygon.length];
      const project = point => point.x * (p.y - q.y) + point.y * (q.x - p.x);
      const left = a.map(project), right = b.map(project);
      if (Math.max(...left) < Math.min(...right) || Math.max(...right) < Math.min(...left)) return false;
    }
  }
  return true;
}

export class DatingPlayback {
  constructor(preview, audio, options) {
    this.preview = preview;
    this.audio = audio;
    this.options = options;
    this.hidden = new Map();
    this.clicks = new Map();
    this.positions = new Map();
    this.elapsed = 0;
    this.tool = 0;
  }

  load(scene, groupId) {
    this.clear();
    this.scene = scene;
    this.enterGroup(groupId, true);
  }

  clear() {
    this.cancel();
    this.audio.stopEffects();
    this.positions.clear();
    this.scene = null;
    this.group = null;
    this.tool = 0;
    this.elapsed = 0;
    this.reactionEntry = null;
  }

  chooseGroup(id) { return this.scene?.groups.find(group => group.id === id); }

  enterGroup(id, initial = false, motion = '') {
    const group = this.chooseGroup(id) || this.scene?.groups.find(group => {
      const name = this.preview.animation?.replace(/_v[23]$/i, '');
      return group.animation === name;
    }) || this.scene?.groups[0];
    if (!group) return false;
    this.cancel();
    this.hidden.clear(); this.clicks.clear(); this.positions.clear();
    this.reactionEntry = null;
    this.audio.stopEffects();
    this.group = group;
    this.gauge = group.gauge?.StartScore || 0;
    if (!group.keepTool || !group.tools?.some(tool => tool.id === this.tool)) this.tool = group.tools?.[0]?.id ?? 0;
    this.selectTool(this.tool);
    const idle = this.animation(group.animation);
    const transition = !initial && this.animation(motion || group.switchAnimation);
    if (transition && this.preview.playOnce(transition, idle)) return true;
    if (idle && this.preview.data.findAnimation(idle)) this.preview.setAnimation(idle, false);
    this.preview.setPlaying(true);
    return true;
  }

  selectTool(id) {
    const tool = this.group?.tools?.find(tool => tool.id === id);
    if (!tool) return;
    this.cancel();
    this.positions.clear();
    this.tool = id;
    if (tool.skin && this.preview.data.findSkin(tool.skin)) {
      this.preview.skeleton.setSkinByName(tool.skin);
      this.preview.skeleton.setSlotsToSetupPose();
    }
    this.preview.invalidate();
  }

  animation(name) { return variantAnimation(this.preview.data, name, this.options.version()); }

  reaction(name, track = 1, loop = false) {
    const animation = this.animation(name);
    if (!animation || !this.preview.data.findAnimation(animation)) return;
    this.preview.animationState.clearTrack(track);
    this.preview.skeleton.setToSetupPose();
    const entry = this.preview.animationState.setAnimation(track, animation, loop);
    entry.mixDuration = 0;
    this.preview.setPlaying(true);
    if (track === 1) this.reactionEntry = entry;
  }

  addScore(delta) {
    const config = this.group?.gauge;
    if (!config?.IsOn || !Number.isFinite(delta) || delta === 0) return;
    const before = this.gauge;
    this.gauge = Math.min(config.MinMaxScore.y, Math.max(config.MinMaxScore.x, before + delta));
    for (const motion of config.MotionNameByScoreList || []) {
      if ((before < motion.Score && this.gauge >= motion.Score && motion.IsCanPlayWhenIncreaseScore) ||
          (before > motion.Score && this.gauge <= motion.Score && motion.IsCanPlayWhenDecreaseScore)) {
        this.reaction(motion.MixAnimationName);
        this.soundEvents([motion.VoiceSoundEventName, motion.SFXSoundEventName]);
      }
    }
  }

  points() {
    const list = this.scene?.points || [];
    const exclusive = list.find(point => point.hidden?.exclusive && point.hidden.points.some(key => this.hidden.has(key)));
    return list.filter(point => point.group === this.group?.id && point.tool === this.tool &&
      this.preview.skeleton?.findBone(point.bone)?.active && (!exclusive || exclusive.hidden.points.includes(point.key)) &&
      (!list.some(parent => parent.hidden?.points?.includes(point.key)) || this.hidden.has(point.key)) &&
      (!point.gauge?.IsOn || (Math.round(this.gauge) >= point.gauge.InteractableMinMaxRange.x &&
        Math.round(this.gauge) <= point.gauge.InteractableMinMaxRange.y)));
  }

  world(event) {
    const bounds = this.preview.canvas.getBoundingClientRect();
    return this.preview.worldAt(event.clientX - bounds.left, event.clientY - bounds.top);
  }

  polygon(region) {
    const bone = this.preview.skeleton.findBone(region.bone);
    return bone ? (region.corners || []).map(([x, y]) => bone.localToWorld({ x, y })) : [];
  }

  marker(point, polygon = this.polygon(point)) {
    if (!polygon.length) return null;
    const center = polygon.reduce((sum, vertex) => ({ x: sum.x + vertex.x, y: sum.y + vertex.y }), { x: 0, y: 0 });
    return this.preview.screenAt(center.x / polygon.length, center.y / polygon.length);
  }

  hit(event) {
    const world = this.world(event);
    const bounds = this.preview.canvas.getBoundingClientRect();
    let nearest = null, distance = Infinity, target = null;
    for (const point of this.points()) {
      const polygon = this.polygon(point);
      const marker = this.marker(point, polygon);
      if (!marker) continue;
      const offset = Math.hypot(marker.x + bounds.left - event.clientX, marker.y + bounds.top - event.clientY);
      if (offset <= (point.drag ? 18 : 13) && offset < distance) { nearest = point; distance = offset; }
      if (!target && contains(polygon, world)) target = point;
    }
    return nearest || target;
  }

  pointerDown(event) {
    if (!this.group || this.press || this.switching) return false;
    const point = this.hit(event);
    if (!point) return false;
    this.press = { point, id: event.pointerId, start: this.elapsed,
      screen: { x: event.clientX, y: event.clientY }, destination: -1, held: false, completed: false };
    this.preview.setPlaying(true);
    if (!point.drag) this.click(point);
    return true;
  }

  click(point) {
    if (this.previousPoint !== point.key) this.clicks.delete(this.previousPoint);
    this.previousPoint = point.key;
    const last = this.clicks.get(point.key);
    const count = last && this.elapsed - last.at <= point.clickReset ? last.count : 0;
    const options = point.animations || [];
    const index = point.random ? Math.floor(Math.random() * options.length) : Math.max(0, Math.min(count, options.length - 1));
    this.clicks.set(point.key, { at: this.elapsed, count: count + 1 });
    if (point.gauge?.IsOn && point.gauge.Scores.length) this.addScore(point.gauge.Scores[Math.min(count, point.gauge.Scores.length - 1)]);
    if (point.nextGroup && !point.hold?.mode && count + 1 >= Math.max(1, point.clickMax)) {
      void this.advance(point, 0);
    } else {
      this.reaction(options[index]);
      this.sound(point, 'click', index);
    }
    this.reveal(point);
  }

  reveal(point) {
    const until = this.elapsed + (this.reactionEntry?.animation?.duration || 0);
    for (const key of point.hidden?.points || []) this.hidden.set(key, until + (point.hidden.duration || 0));
    const parent = this.scene?.points.find(entry => entry.hidden?.points?.includes(point.key));
    if (parent) for (const key of parent.hidden.points) {
      this.hidden.set(key, until + (point.hidden?.closeParent ? 0 : parent.hidden.duration));
    }
  }

  restrictDrag(world, point, bone) {
    const zone = point.zone;
    const zoneBone = zone && this.preview.skeleton.findBone(zone.bone);
    if (zoneBone && zone.corners?.length >= 4) {
      const local = zoneBone.worldToLocal({ ...world });
      const [a, b, , d] = zone.corners;
      const ux = d[0] - a[0], uy = d[1] - a[1], vx = b[0] - a[0], vy = b[1] - a[1];
      const det = ux * vy - uy * vx;
      if (Math.abs(det) > 1e-6) {
        const clamp = value => Math.max(0, Math.min(1, value));
        const x = local.x - a[0], y = local.y - a[1];
        const u = clamp((x * vy - y * vx) / det), v = clamp((y * ux - x * uy) / det);
        return zoneBone.localToWorld({ x: a[0] + u * ux + v * vx, y: a[1] + u * uy + v * vy });
      }
    }
    if (!(point.radius > 0)) return world;
    const origin = { x: bone.data.x, y: bone.data.y };
    const center = bone.parent ? bone.parent.localToWorld(origin) : origin;
    const dx = world.x - center.x, dy = world.y - center.y;
    const ratio = Math.min(1, point.radius / (Math.hypot(dx, dy) || 1));
    return { x: center.x + dx * ratio, y: center.y + dy * ratio };
  }

  pointerMove(event) {
    const press = this.press;
    if (!press || press.id !== event.pointerId || !press.point.drag || press.completed) return;
    const point = press.point;
    const bone = this.preview.skeleton.findBone(point.bone);
    if (!bone) return;
    if (!press.moved) {
      if (Math.hypot(event.clientX - press.screen.x, event.clientY - press.screen.y) < 5) return;
      press.moved = true;
      this.reaction(point.animations?.[0]);
      this.sound(point, 'click', 0);
    }
    const world = this.restrictDrag(this.world(event), point, bone);
    const current = bone.parent ? bone.parent.worldToLocal({ ...world }) : world;
    this.positions.set(point.bone, current);
    this.preview.invalidate();
  }

  pointerUp(event, cancelled = false) {
    if (this.press?.id !== event.pointerId) return;
    const { point, completed, destination, moved, start } = this.press;
    if (!completed && point.hold?.mode && !cancelled) this.finishHold(this.elapsed - start >= point.hold.time && (!point.drag || destination >= 0));
    if (!completed && point.drag && destination >= 0 && !point.hold?.mode && !cancelled) void this.advance(point, destination);
    this.cancel(cancelled);
    if (!completed && moved && !point.hold?.mode && destination < 0 && !cancelled) {
      this.reaction(point.animations?.[1]);
      this.sound(point, 'click', 1);
    }
  }

  cancel(forceReset = true) {
    const press = this.press;
    this.press = null;
    if (press && (forceReset || press.point.resetOnRelease !== false)) this.positions.delete(press.point.bone);
    if (press?.held) this.audio.stopEffects();
    if (press) this.preview.animationState?.clearTrack(2);
  }

  async advance(point, destination) {
    if (this.switching) return;
    if (point.hidden?.closeParent) for (const entry of this.scene.points) {
      if (entry.hidden?.points?.includes(point.key)) for (const key of entry.hidden.points) this.hidden.delete(key);
    }
    const motion = point.motions?.[destination] || point.motions?.[0];
    this.sound(point, 'motion', destination);
    if (!point.nextGroup) {
      const idle = this.animation(this.group?.animation);
      if (motion) this.preview.playOnce(this.animation(motion), idle);
      return;
    }
    this.switching = true;
    try { await this.options.changeGroup(point.nextGroup, motion); }
    catch (error) { this.options.warn(error.message); }
    finally { this.switching = false; }
  }

  finishHold(success) {
    const press = this.press;
    if (!press || press.completed) return;
    press.completed = true;
    const { point } = press;
    if (point.drag && point.resetOnRelease !== false) this.positions.delete(point.bone);
    const index = Math.max(0, press.destination);
    if (press.held) this.audio.stopEffects();
    press.held = false;
    this.preview.animationState.clearTrack(2);
    this.reaction(point.hold[success ? 'success' : 'fail']?.[index]);
    this.addScore(success ? point.gauge?.LongPressSuccessScore : point.gauge?.LongPressFailScore);
    this.sound(point, success ? 'success' : 'fail', index);
    this.reveal(point);
    if (success && point.nextGroup) void this.advance(point, index);
  }

  update(delta) {
    this.elapsed += delta;
    for (const [key, until] of this.hidden) if (until <= this.elapsed) {
      this.hidden.delete(key);
      this.clicks.delete(key);
      if (this.scene?.points.some(point => point.hidden?.reset && point.hidden.points.includes(key))) this.positions.clear();
    }
    if (this.reactionEntry?.isComplete()) {
      if (this.preview.animationState.getCurrent(1) === this.reactionEntry) this.preview.animationState.clearTrack(1);
      this.reactionEntry = null;
    }
    const config = this.group?.gauge;
    if (config?.IsOn && this.gauge >= config.AutoDecreaseScoreMinMaxLimit.x && this.gauge <= config.AutoDecreaseScoreMinMaxLimit.y) {
      this.addScore((config.AutoDecreaseScorePerSecond || 0) * delta);
    }
    for (const [key, position] of this.positions) {
      const bone = this.preview.skeleton.findBone(key);
      if (bone) { bone.x = position.x; bone.y = position.y; }
    }
    if (this.positions.size) {
      const skeleton = this.preview.skeleton;
      if (this.preview.spine.Physics) skeleton.updateWorldTransform(this.preview.spine.Physics.pose);
      else skeleton.updateWorldTransform();
    }
    const press = this.press;
    if (!press || press.completed) return;
    const { point } = press;
    if (point.drag && press.moved) {
      const shape = this.polygon({ bone: point.bone, corners: point.collider });
      const index = (point.destinations || []).findIndex(region => region && overlaps(shape, this.polygon(region)));
      if (index !== press.destination) {
        press.destination = index;
        press.start = this.elapsed;
        if (press.held) { press.held = false; this.preview.animationState.clearTrack(2); this.audio.stopEffects(); }
      }
      if (index < 0) return;
      if (!point.hold?.mode) { press.completed = true; void this.advance(point, index); return; }
    }
    if (!point.hold?.mode || (point.drag && press.destination < 0)) return;
    const index = Math.max(0, press.destination);
    if (!press.held && !this.reactionEntry) {
      press.held = true;
      this.reaction(point.hold.loop?.[index], 2, true);
      this.sound(point, 'loop', index);
    }
    if (this.elapsed - press.start >= point.hold.time && (point.hold.mode === 1 || point.drag)) this.finishHold(true);
  }

  sound(point, action, index) {
    const row = this.scene?.audio?.points?.[`${point.group}:${point.id}`];
    if (!row) return;
    const prefix = action === 'click' ? 'sound' : action === 'motion' ? 'soundMotion' :
      'longPress' + action[0].toUpperCase() + action.slice(1);
    const sound = kind => {
      const names = row[prefix + kind + 'Name'];
      if (action !== 'click' && action !== 'motion' && row[`isLongPress${kind}AutoIndex`]) {
        return names?.[0] && names[0] + '_' + String(index + 1).padStart(2, '0');
      }
      return names?.[index];
    };
    this.soundEvents([sound('Voice'), sound('FX')], action === 'loop');
  }

  soundEvents(events, looping = false) {
    const config = this.scene?.audio?.events;
    const files = events.flatMap((name, index) => {
      if (!name || (index === 0 && !this.options.voiceEnabled())) return [];
      const voiceSuffix = this.options.language() === 'ja-JP' ? '_JP' : '_KR';
      const fallbackSuffix = voiceSuffix === '_JP' ? '_KR' : '_JP';
      const event = index === 0
        ? config?.['event:/Voices/' + name + voiceSuffix] ?? config?.[name] ?? config?.['event:/Voices/' + name + fallbackSuffix]
        : config?.[name];
      return /^[a-f0-9]{16,64}$/i.test(event?.file || '') ?
        [{ path: 'audio/dating/' + event.file + '.ogg', loop: looping && event.loop }] : [];
    });
    if (files.length) void this.audio.play(files);
  }
}
