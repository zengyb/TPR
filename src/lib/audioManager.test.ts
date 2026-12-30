import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioElementLike,
  buildPreloadPlan,
  createAudioManager,
} from './audioManager';
import { mediaMap, wordAudio, wordImage } from '../data/mediaMap';

class FakeAudio implements AudioElementLike {
  src = '';
  preload = 'auto';
  currentTime = 0;
  duration = 2.0;
  readyState = 4;
  paused = true;
  playsInline = true;
  onplaying: ((ev?: unknown) => void) | null = null;
  onwaiting: ((ev?: unknown) => void) | null = null;
  ontimeupdate: ((ev?: unknown) => void) | null = null;
  onended: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;

  playCalls: Array<{ src: string; currentTime: number }> = [];
  pauseCalls = 0;
  nextPlayRejection: Error | null = null;

  play(): Promise<void> {
    this.paused = false;
    this.playCalls.push({ src: this.src, currentTime: this.currentTime });
    if (this.nextPlayRejection) {
      const err = this.nextPlayRejection;
      this.nextPlayRejection = null;
      this.paused = true;
      return Promise.reject(err);
    }
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
    this.pauseCalls += 1;
  }

  load(): void {
    // no-op
  }
}

const makeAudioBlob = () => new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });

test('wordImage and wordAudio URL-encode spaces in phrase filenames', () => {
  assert.equal(
    wordImage('pull up'),
    'https://tpr.fastpage.top/images/pull%20up.jpg'
  );
  const audios = wordAudio('throw away');
  assert.equal(audios.length, 8);
  assert.equal(audios[0], 'https://tpr.fastpage.top/audio/throw%20away.mp3');
  assert.equal(audios[7], 'https://tpr.fastpage.top/audio/throw%20away7.mp3');
  assert.equal(
    mediaMap['tuck'].audioUrls?.[0],
    'https://tpr.fastpage.top/audio/tuck%20in.mp3'
  );
});

test('buildPreloadPlan prioritizes current front 2 and stages back 6 + neighbor front 2 for idle', () => {
  const current = wordAudio('brush');
  const prev = wordAudio('comb');
  const next = wordAudio('pack');

  const plan = buildPreloadPlan(current, [prev, next]);

  assert.deepEqual(plan.frontImmediate, [current[0], current[1]]);
  assert.deepEqual(plan.idleBackground, [
    ...current.slice(2),
    prev[0],
    prev[1],
    next[0],
    next[1],
  ]);
});

test('play invokes audio.play synchronously on cache miss (preserving mobile gesture context) and activates audio session', async () => {
  const audio = new FakeAudio();
  let sessionActivated = 0;
  let fetchCalled = 0;

  const manager = createAudioManager({
    createAudio: () => audio,
    activateAudioSession: () => {
      sessionActivated += 1;
    },
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response(makeAudioBlob(), { status: 200 });
    },
    createObjectURL: () => 'blob:mock-1',
    revokeObjectURL: () => {},
  });

  const events: string[] = [];
  manager.play('https://tpr.fastpage.top/audio/brush.mp3', {
    onLoading: () => events.push('loading'),
    onPlaying: () => events.push('playing'),
    onEnded: () => events.push('ended'),
    onError: () => events.push('error'),
  });

  // 关键断言：在同步调用栈返回之前就已经调用了 audio.play() 且没有等待 fetch
  assert.equal(sessionActivated, 1);
  assert.equal(audio.playCalls.length, 1);
  assert.equal(audio.playCalls[0].src, 'https://tpr.fastpage.top/audio/brush.mp3');
  assert.equal(fetchCalled, 0);
  assert.deepEqual(events, ['loading']);

  // 模拟浏览器开始真正发声
  audio.onplaying?.();
  assert.deepEqual(events, ['loading', 'playing']);

  // 流式起播成功后才顺手后台缓存
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(fetchCalled, 1);
});

test('play uses preloaded Blob URL synchronously with zero loading delay and reuses singleton <audio>', async () => {
  const audio = new FakeAudio();
  let createdAudios = 0;
  let blobSeq = 0;

  const manager = createAudioManager({
    createAudio: () => {
      createdAudios += 1;
      return audio;
    },
    activateAudioSession: () => {},
    fetchImpl: async () => new Response(makeAudioBlob(), { status: 200 }),
    createObjectURL: () => `blob:mock-${++blobSeq}`,
    revokeObjectURL: () => {},
  });

  const blobUrl = await manager.preload('https://tpr.fastpage.top/audio/brush.mp3', 'high');
  assert.equal(blobUrl, 'blob:mock-1');
  assert.equal(manager.isCached('https://tpr.fastpage.top/audio/brush.mp3'), true);

  const events: string[] = [];
  manager.play('https://tpr.fastpage.top/audio/brush.mp3', {
    onLoading: () => events.push('loading'),
    onPlaying: () => events.push('playing'),
    onProgress: pct => events.push(`progress:${pct}`),
    onEnded: () => events.push('ended'),
  });

  assert.equal(createdAudios, 1);
  assert.equal(audio.playCalls.length, 1);
  assert.equal(audio.playCalls[0].src, 'blob:mock-1');
  assert.deepEqual(events, ['playing']);

  audio.currentTime = 1.0;
  audio.ontimeupdate?.();
  audio.onended?.();
  assert.deepEqual(events, ['playing', 'progress:50', 'ended']);
});

test('single preload failure retries and never permanently locks out subsequent preloads', async () => {
  const audio = new FakeAudio();
  const attempts = new Map<string, number>();
  let blobSeq = 0;

  const manager = createAudioManager({
    createAudio: () => audio,
    activateAudioSession: () => {},
    maxRetries: 1,
    retryBaseDelayMs: 5,
    fetchImpl: async input => {
      const url = String(input);
      const count = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, count);
      if (url.includes('fail.mp3')) {
        throw new Error('network reset');
      }
      if (url.includes('flaky.mp3') && count === 1) {
        return new Response(null, { status: 502 });
      }
      return new Response(makeAudioBlob(), { status: 200 });
    },
    createObjectURL: () => `blob:ok-${++blobSeq}`,
    revokeObjectURL: () => {},
  });

  // 彻底失败的 URL 重试 2 次后返回 null
  const failed = await manager.preload('https://tpr.fastpage.top/audio/fail.mp3', 'high');
  assert.equal(failed, null);
  assert.equal(attempts.get('https://tpr.fastpage.top/audio/fail.mp3'), 2);

  // 后续其他 URL 依然正常预加载并成功重试恢复，不会被“全局锁死”
  const recovered = await manager.preload('https://tpr.fastpage.top/audio/flaky.mp3', 'high');
  assert.equal(recovered, 'blob:ok-1');
  assert.equal(attempts.get('https://tpr.fastpage.top/audio/flaky.mp3'), 2);
});

test('high-priority preload cuts ahead of queued low-priority downloads', async () => {
  const resolvers = new Map<string, () => void>();
  const startedOrder: string[] = [];
  let blobSeq = 0;

  const manager = createAudioManager({
    maxConcurrentDownloads: 1,
    fetchTimeoutMs: 2000,
    createAudio: () => new FakeAudio(),
    activateAudioSession: () => {},
    fetchImpl: async input => {
      const url = String(input);
      startedOrder.push(url);
      await new Promise<void>(resolve => {
        resolvers.set(url, resolve);
      });
      return new Response(makeAudioBlob(), { status: 200 });
    },
    createObjectURL: () => `blob:p-${++blobSeq}`,
    revokeObjectURL: () => {},
  });

  const p1 = manager.preload('https://tpr.fastpage.top/audio/a.mp3', 'low');
  const p2 = manager.preload('https://tpr.fastpage.top/audio/b.mp3', 'low');
  const p3 = manager.preload('https://tpr.fastpage.top/audio/c.mp3', 'high');

  // 等待 a 进入 fetchImpl
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(startedOrder, ['https://tpr.fastpage.top/audio/a.mp3']);

  // 释放 a 后，高优先级的 c 应先于低优先级的 b 出队执行
  resolvers.get('https://tpr.fastpage.top/audio/a.mp3')?.();
  await p1;
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.deepEqual(startedOrder, [
    'https://tpr.fastpage.top/audio/a.mp3',
    'https://tpr.fastpage.top/audio/c.mp3',
  ]);

  resolvers.get('https://tpr.fastpage.top/audio/c.mp3')?.();
  await p3;
  await new Promise(resolve => setTimeout(resolve, 0));

  resolvers.get('https://tpr.fastpage.top/audio/b.mp3')?.();
  await p2;

  assert.deepEqual(startedOrder, [
    'https://tpr.fastpage.top/audio/a.mp3',
    'https://tpr.fastpage.top/audio/c.mp3',
    'https://tpr.fastpage.top/audio/b.mp3',
  ]);
});

test('LRU cache evicts oldest blob URLs and playback error invalidates broken cache entry', async () => {
  const audio = new FakeAudio();
  const revoked: string[] = [];
  let blobSeq = 0;

  const manager = createAudioManager({
    maxCachedBlobs: 2,
    createAudio: () => audio,
    activateAudioSession: () => {},
    fetchImpl: async () => new Response(makeAudioBlob(), { status: 200 }),
    createObjectURL: () => `blob:lru-${++blobSeq}`,
    revokeObjectURL: url => revoked.push(url),
  });

  await manager.preload('https://tpr.fastpage.top/audio/1.mp3', 'high');
  await manager.preload('https://tpr.fastpage.top/audio/2.mp3', 'high');
  await manager.preload('https://tpr.fastpage.top/audio/3.mp3', 'high');

  assert.equal(manager.isCached('https://tpr.fastpage.top/audio/1.mp3'), false);
  assert.equal(manager.isCached('https://tpr.fastpage.top/audio/2.mp3'), true);
  assert.equal(manager.isCached('https://tpr.fastpage.top/audio/3.mp3'), true);
  assert.deepEqual(revoked, ['blob:lru-1']);

  // 播放缓存的 2.mp3 时触发 onerror，应通知 onError 并自动剔除该坏缓存
  let errorCalled = 0;
  manager.play('https://tpr.fastpage.top/audio/2.mp3', {
    onError: () => {
      errorCalled += 1;
    },
  });
  audio.onerror?.();

  assert.equal(errorCalled, 1);
  assert.equal(manager.isCached('https://tpr.fastpage.top/audio/2.mp3'), false);
});

test('stalled streaming playback times out cleanly and notifies onError', async () => {
  const audio = new FakeAudio();
  const manager = createAudioManager({
    streamLoadTimeoutMs: 30,
    createAudio: () => audio,
    activateAudioSession: () => {},
  });

  const events: string[] = [];
  manager.play('https://tpr.fastpage.top/audio/stalled.mp3', {
    onLoading: () => events.push('loading'),
    onPlaying: () => events.push('playing'),
    onError: () => events.push('error'),
  });

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(events, ['loading', 'error']);
  assert.equal(audio.paused, true);
});
