import { assetUrl, describePlayback, readAssetJson, readSkillAudio, variantAnimation } from './playback-assets.js';
import { PlaybackAudio } from './playback-audio.js';
import { DatingPlayback } from './dating-playback.js';
import { createSkillTimeline } from './skill-timeline.ts';

const modes = { standing: '立绘互动', skill: '技能时间轴', dating: '约会互动', animation: '动画预览' };
const byId = id => document.getElementById(id);

export class Playback {
  constructor(preview, preferences, callbacks) {
    this.preview = preview;
    this.preferences = preferences;
    this.callbacks = callbacks;
    this.audio = new PlaybackAudio();
    this.dating = new DatingPlayback(preview, this.audio, {
      version: () => this.version, voiceEnabled: () => this.voice, language: () => this.language,
      changeGroup: callbacks.changeGroup, warn: message => this.hint(message)
    });
    this.skill = createSkillTimeline({
      backgroundEnabled: () => this.preferences.playbackBackground !== false,
      version: () => this.version, invalidate: () => preview.invalidate(),
      warn: message => this.hint(message), loadAsset: (...args) => preview.loadTimelineAsset(...args)
    });
    this.request = 0;
    this.enabled = false;
    byId('playback-toggle').onclick = () => callbacks.guard(() => this.toggle());
    byId('playback-library').onclick = () => callbacks.guard(callbacks.chooseLibrary);
    byId('playback-version').onchange = event => {
      this.preferences.playbackVersion = event.target.value;
      callbacks.persist();
      if (this.enabled && this.description?.mode !== 'skill') this.chooseAnimation(this.preview.animation);
      this.preview.invalidate();
    };
    byId('playback-voice').onchange = event => {
      this.preferences.playbackVoice = event.target.checked;
      callbacks.persist();
      if (!this.voice) this.audio.stopEffects();
      this.preview.invalidate();
    };
    byId('playback-language').onchange = event => {
      this.preferences.playbackLanguage = event.target.value;
      callbacks.persist();
      this.lastVoice = null;
      this.audio.stopEffects();
      if (this.enabled && this.skillClips) void this.audio.loadTimeline(this.skillClips, this.language);
    };
    byId('playback-background').onchange = event => {
      this.preferences.playbackBackground = event.target.checked;
      callbacks.persist();
      this.showBackground();
      this.preview.invalidate();
    };
    byId('dating-tool-select').onchange = event => {
      this.dating.selectTool(Number(event.target.value));
      callbacks.syncAnimation();
    };
    byId('standing-background').onerror = () => { byId('standing-background').hidden = true; };
    this.refreshControls();
  }

  get version() { return ['v1', 'v2', 'v3'].includes(this.preferences.playbackVersion) ? this.preferences.playbackVersion : 'v3'; }
  get voice() { return this.preferences.playbackVoice !== false; }
  get language() { return this.preferences.playbackLanguage === 'ko-KR' ? 'ko-KR' : 'ja-JP'; }

  hint(message) { byId('playback-hint').textContent = message; }

  clear() {
    this.request++;
    this.audio.reset();
    this.dating.clear();
    this.preview.poseFrame = null;
    this.preview.fitPoints = null;
    this.preview.setTimeline(null);
    this.skill.dispose();
    this.voiceClips = null;
    this.lastVoice = null;
    this.skillClips = null;
    this.description = null;
    this.descriptor = null;
    this.showBackground();
    this.refreshControls();
  }

  async load(descriptor, motion) {
    this.descriptor = descriptor;
    this.savedAnimation = this.preview.animation;
    this.description = describePlayback(descriptor, null);
    this.refreshControls();
    if (this.enabled) await this.activate(motion);
  }

  async toggle() {
    if (!this.descriptor) return;
    this.enabled = !this.enabled;
    this.preview.playbackMode = this.enabled;
    if (this.enabled) {
      this.callbacks.showScene();
      this.savedAnimation = this.preview.animation;
      await this.activate();
    } else {
      const descriptor = this.descriptor;
      const saved = this.savedAnimation;
      let targetAnimation = this.preview.animation ?? saved ?? '';
      let targetTime = this.preview.time || 0;
      if (this.preview.timeline) {
        const timelinePose = this.skill.activePose?.(this.preview.time);
        targetAnimation = timelinePose ? timelinePose.animation : (saved || '');
        targetTime = timelinePose ? timelinePose.time : 0;
      } else {
        const tracks = this.preview.animationState?.tracks || [];
        for (let i = tracks.length - 1; i >= 0; i--) {
          const entry = tracks[i];
          const name = entry?.animation?.name;
          if (name && this.preview.data?.findAnimation(name)) {
            targetAnimation = name;
            targetTime = typeof entry.getAnimationTime === 'function' ? entry.getAnimationTime() : (entry.trackTime || 0);
            break;
          }
        }
      }
      this.clear();
      this.descriptor = descriptor;
      this.description = describePlayback(descriptor, null);
      this.preview.setPlaying(false);
      this.preview.setAnimation(targetAnimation, false);
      this.preview.seek(targetTime);
      this.hint('');
      this.refreshControls();
    }
    this.callbacks.syncAnimation();
  }

  async activate(motion) {
    const descriptor = this.descriptor;
    if (!descriptor) return;
    const request = ++this.request;
    this.preview.playbackMode = this.enabled;
    this.preview.setPlaying(false);
    this.preview.setTimeline(null);
    this.skill.dispose();
    this.audio.reset();
    this.dating.clear();
    this.preview.poseFrame = null;
    this.preview.fitPoints = null;
    this.skillClips = null;
    this.voiceClips = null;
    this.refreshControls();
    this.hint('读取播放配置…');
    try {
      const catalog = descriptor.assetLibrary ? await readAssetJson('modpreview.json') : null;
      if (request !== this.request) return;
      this.description = describePlayback(descriptor, catalog);
      const { mode, skillId, datingId, standingId, revision } = this.description;
      if (mode === 'standing') {
        const voices = catalog ? await readAssetJson('audio/char/index.json') : null;
        if (request !== this.request) return;
        this.voiceClips = voices?.characters?.[standingId]?.voices;
        this.preview.setAnimation(this.resolve(this.preview.animation || 'idle'), false);
        this.hint(this.standingMotion() ? '点击角色播放互动动作与语音。' : '此立绘可通过点击播放已收录的角色语音。');
      } else if (mode === 'skill' && Number.isSafeInteger(revision) && revision > 0) {
        const timeline = await readAssetJson(`spine/cutscenes/timelines/${skillId}.r${revision}.json`);
        if (request !== this.request) return;
        const ready = await this.skill.load(skillId, timeline, {
          skeleton: this.preview.skeleton, spineRuntime: this.preview.spine,
          sceneRenderer: this.preview.renderer, config: { premultipliedAlpha: true }
        });
        if (request !== this.request) return;
        if (ready) {
          this.preview.setTimeline(this.skill);
          this.hint(this.skill.missingTracks ? `技能时间轴 · 缺少 ${this.skill.missingTracks} 段动画` : '使用技能时间轴播放，拖动进度条可定位。');
          void readSkillAudio(skillId, timeline, this.preview.data.version).then(clips => {
            if (request !== this.request) return;
            this.skillClips = clips;
            if (clips.length) return this.audio.loadTimeline(clips, this.language);
          }).catch(console.warn);
        } else this.hint('此素材的技能时间轴不可用，可播放单条动画。');
      } else if (mode === 'dating' && catalog) {
        const config = await readAssetJson(`audio/dating/${datingId}.json`);
        if (request !== this.request) return;
        if (config?.sceneId === datingId && Array.isArray(config.scene?.groups) && Array.isArray(config.scene?.points)) {
          this.dating.load(config.scene, descriptor.scene?.groupId);
          if (motion) this.dating.enterGroup(descriptor.scene?.groupId, false, motion);
          this.preview.fitPoints = () => this.dating.points().flatMap(point => this.dating.polygon(point));
          if (!this.preview.bounds) this.preview.fit();
          this.preview.poseFrame = delta => this.dating.update(delta);
          this.hint('点击或拖动标记互动。');
        } else this.hint('素材库没有此场景的约会互动配置。');
      } else {
        if (this.preview.animation) this.preview.setAnimation(this.resolve(this.preview.animation), false);
        this.hint(catalog ? '选择并播放动画。' : '选择素材库以加载语音、背景和互动配置。');
      }
    } catch (error) {
      if (request !== this.request) return;
      this.hint('播放配置读取失败：' + error.message);
    }
    this.showBackground();
    this.refreshControls();
    this.callbacks.syncAnimation();
  }

  refreshControls() {
    const current = Boolean(this.descriptor);
    const options = current && this.enabled;
    const mode = this.description?.mode;
    const group = options ? this.dating.group : null;
    const toggle = byId('playback-toggle');
    toggle.disabled = !current;
    toggle.setAttribute('aria-pressed', String(options));
    toggle.textContent = options ? '返回编辑' : '播放模式';
    byId('playback-options').hidden = !options;
    byId('playback-mode').textContent = modes[mode] || '';
    byId('playback-library').title = this.descriptor?.assetLibrary || '选择 Brown Dust 2 素材库';
    byId('playback-version').value = this.version;
    byId('playback-voice').checked = this.voice;
    byId('playback-language').value = this.language;
    byId('playback-background').checked = this.preferences.playbackBackground !== false;
    byId('playback-background').disabled = !(this.description?.background || this.preview.timeline);
    byId('animation-select').disabled = !current || Boolean(options && this.preview.timeline);
    byId('skin-select').disabled = !current || Boolean(options && this.preview.timeline);
    const tool = byId('dating-tool-select');
    tool.closest('label').hidden = !group || group.tools?.length < 2;
    tool.replaceChildren(...(group?.tools || []).map(item => new Option(`道具 ${item.id}`, item.id)));
    tool.value = String(this.dating.tool);
    if (!group?.gauge?.IsOn) byId('dating-gauge').hidden = true;
    const caption = byId('scene-instructions');
    caption.textContent = options && mode === 'dating' ? '点击或拖动互动标记' : options && mode === 'standing' ? '点击角色互动' : options ? '使用下方时间轴' : '点击定位部件';
    byId('scene-viewport').dataset.playingMode = options ? mode || '' : '';
  }

  showBackground() {
    const layer = byId('standing-background');
    const path = this.enabled && this.preferences.playbackBackground !== false && this.description?.background;
    if (!path) { layer.hidden = true; layer.removeAttribute('src'); return; }
    if (layer.getAttribute('src') !== assetUrl(path)) layer.src = assetUrl(path);
    layer.hidden = layer.complete && !layer.naturalWidth;
  }

  resolve(name) { return this.enabled ? variantAnimation(this.preview.data, name, this.version) : name; }

  chooseAnimation(name) {
    if (this.preview.timeline) return;
    this.audio.stopEffects();
    this.preview.setAnimation(this.resolve(name), false);
    const nameInScene = this.preview.animation.replace(/_v[23]$/i, '');
    const group = this.enabled && this.dating.scene?.groups.find(group => group.animation === nameInScene);
    if (group) this.dating.enterGroup(group.id, true);
    this.callbacks.syncAnimation();
  }

  standingMotion() {
    const names = this.preview.data?.animations.map(animation => animation.name) || [];
    return names.find(name => /^(motion|touch|tap)\d*(?:_v[23])?$/i.test(name));
  }

  sceneClick(x, y) {
    if (!this.enabled || this.description?.mode !== 'standing' || !this.preview.pick(x, y)) return;
    const idle = this.preview.data.animations.find(animation => /^idle\d*(?:_v[23])?$/i.test(animation.name))?.name;
    this.preview.playOnce(this.resolve(this.standingMotion()), this.resolve(idle));
    if (!this.voice) return;
    const fallback = this.language === 'ja-JP' ? 'ko-KR' : 'ja-JP';
    const choices = this.voiceClips?.[this.language]?.length ? this.voiceClips[this.language] : this.voiceClips?.[fallback];
    if (!choices?.length) return;
    const available = choices.length > 1 ? choices.filter(clip => clip.file !== this.lastVoice) : choices;
    const clip = available[Math.floor(Math.random() * available.length)];
    if (clip?.file) { this.lastVoice = clip.file; void this.audio.play([{ path: 'audio/char/' + clip.file }]); }
  }

  setPlaying(value) {
    if (value && this.enabled && this.preview.timeline) void this.audio.startContext();
    if (!value) { this.audio.resetTimeline(); this.audio.stopEffects(); }
    this.preview.setPlaying(value);
  }

  onFrame(frame) {
    if (!this.enabled) return;
    if (this.preview.timeline) this.audio.syncTimeline(frame, this.voice);
    if (this.description?.mode === 'standing' && byId('animation-select').value !== this.preview.animation) {
      byId('animation-select').value = this.preview.animation;
    }
    if (this.dating.group) this.drawInteractionPoints();
  }

  drawInteractionPoints() {
    const context = this.preview.overlay.getContext('2d');
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    context.save();
    context.lineWidth = 2;
    context.strokeStyle = accent;
    context.fillStyle = accent;
    for (const point of this.dating.points()) {
      const screen = this.dating.marker(point);
      if (!screen) continue;
      context.beginPath();
      context.arc(screen.x, screen.y, point.drag ? 10 : 7, 0, Math.PI * 2);
      context.stroke();
      context.beginPath();
      context.arc(screen.x, screen.y, 2.5, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
    const gauge = byId('dating-gauge');
    gauge.hidden = !this.dating.group.gauge?.IsOn;
    if (!gauge.hidden) {
      const value = `${Math.round(this.dating.gauge)} / ${this.dating.group.gauge.MinMaxScore.y}`;
      if (gauge.textContent !== value) gauge.textContent = value;
    }
  }
}
