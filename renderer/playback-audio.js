import { assetUrl } from './playback-assets.js';

export class PlaybackAudio {
  buffers = new Map();
  effects = new Set();
  timeline = new Set();
  scheduled = new Set();
  clips = [];
  request = 0;
  generation = 0;

  startContext() {
    this.context ??= new AudioContext({ latencyHint: 'interactive' });
    return this.context.resume().catch(console.warn);
  }

  async buffer(file) {
    if (!this.buffers.has(file)) {
      this.context ??= new AudioContext();
      const result = fetch(assetUrl(file)).then(response => {
        if (!response.ok) throw Error('音频不可用：' + file);
        return response.arrayBuffer();
      }).then(bytes => this.context.decodeAudioData(bytes));
      this.buffers.set(file, result);
      result.catch(() => { if (this.buffers.get(file) === result) this.buffers.delete(file); });
      if (this.buffers.size > 48) this.buffers.delete(this.buffers.keys().next().value);
    }
    return this.buffers.get(file);
  }

  source(buffer, volume, nodes, loop = false) {
    const source = this.context.createBufferSource();
    const gain = this.context.createGain();
    source.buffer = buffer;
    source.loop = loop;
    gain.gain.value = volume;
    source.connect(gain).connect(this.context.destination);
    const node = { source, gain };
    nodes.add(node);
    source.onended = () => { nodes.delete(node); source.disconnect(); gain.disconnect(); };
    return node;
  }

  stop(nodes) {
    for (const { source, gain } of nodes) {
      source.onended = null;
      try { source.stop(); } catch {}
      source.disconnect();
      gain.disconnect();
    }
    nodes.clear();
  }

  stopEffects() {
    this.request++;
    this.stop(this.effects);
  }

  async play(files, forceRestart = true) {
    if (forceRestart) this.stopEffects();
    if (!files.length) return;
    const request = this.request;
    const started = this.startContext();
    const buffers = await Promise.allSettled(files.map(file => this.buffer(file.path)));
    await started;
    if (this.request !== request || this.context.state !== 'running') return;
    buffers.forEach((result, index) => {
      if (result.status === 'fulfilled') this.source(result.value, .8, this.effects, files[index].loop).source.start();
    });
  }

  resetTimeline() {
    this.stop(this.timeline);
    this.scheduled.clear();
    this.anchor = null;
  }

  reset() {
    this.stopEffects();
    this.resetTimeline();
    this.generation++;
    this.clips = [];
  }

  async loadTimeline(clips, language) {
    const generation = ++this.generation;
    this.resetTimeline();
    this.clips = [];
    const results = await Promise.allSettled(clips.map(async clip => {
      if (![clip.start, clip.duration, clip.offset, clip.speed, clip.volume].every(Number.isFinite) ||
          clip.start < 0 || clip.duration <= 0 || clip.offset < 0 || clip.speed <= 0) return null;
      const alternate = language === 'ja-JP' ? 'ko-KR' : 'ja-JP';
      const files = clip.kind === 'sfx' ? clip.files?.sfx : clip.files?.[language]?.length ? clip.files[language] : clip.files?.[alternate];
      if (!files?.length) return null;
      const buffer = await this.buffer('audio/cutscene/' + files[Math.floor(Math.random() * files.length)]);
      return { ...clip, buffer };
    }));
    if (generation === this.generation) this.clips = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  }

  syncTimeline({ time, duration, playing, speed }, voiceEnabled) {
    if (!playing || this.context?.state !== 'running' || !this.clips.length) {
      if (this.anchor) this.resetTimeline();
      return;
    }
    const now = this.context.currentTime;
    const expected = this.anchor && this.anchor.time + (now - this.anchor.audioTime) * speed;
    if (!this.anchor || Math.abs(expected - time) > .15 || this.anchor.speed !== speed || voiceEnabled !== this.anchor.voiceEnabled) {
      this.resetTimeline();
      this.anchor = { time, audioTime: now, speed, voiceEnabled };
    }
    for (const clip of this.clips) {
      if (this.scheduled.has(clip) || clip.start > time + .12 * speed || (clip.kind === 'voice' && !voiceEnabled)) continue;
      this.scheduled.add(clip);
      const end = Math.min(duration, clip.start + (clip.buffer.duration - clip.offset) / clip.speed,
        clip.stopMode === 'none' ? Infinity : clip.start + clip.duration);
      const begin = Math.max(clip.start, time);
      if (end <= begin) continue;
      const when = now + (begin - time) / speed;
      const volume = Math.min(1, Math.max(0, clip.volume)) * .8;
      const { source, gain } = this.source(clip.buffer, volume, this.timeline);
      source.playbackRate.value = clip.speed * speed;
      if (clip.fadeIn > 0 && begin < clip.start + clip.fadeIn) {
        gain.gain.setValueAtTime(volume * (begin - clip.start) / clip.fadeIn, when);
        gain.gain.linearRampToValueAtTime(volume, when + Math.min(end - begin, clip.start + clip.fadeIn - begin) / speed);
      }
      if (clip.fadeOut > 0) {
        const fadeStart = Math.max(begin, end - clip.fadeOut);
        gain.gain.setValueAtTime(volume * Math.min(1, (end - begin) / clip.fadeOut), when + (fadeStart - begin) / speed);
        gain.gain.linearRampToValueAtTime(0, when + (end - begin) / speed);
      }
      source.start(when, clip.offset + (begin - clip.start) * clip.speed, (end - begin) * clip.speed);
    }
  }
}
