/**
 * 统一音频管理器（移动端 / iPhone 静音键 & 微信浏览器优化版）：
 * 1. 弃用 Web Audio API，改用 fetch 预加载内存 Blob URL + 全局单例 <audio> 播放：
 *    - 原生 <audio> 搭配 iOS audioSession = 'playback' 可在 iPhone 静音模式下正常出声；
 *    - 彻底规避 iOS AudioContext 切后台进入 interrupted 状态无声的问题；
 * 2. 保护移动端用户手势上下文：
 *    - 命中内存 Blob 缓存时，在点击同步调用栈内直接 player.play() 实现 0ms 秒播；
 *    - 未命中缓存时，在点击同步调用栈内直接流式播放远程 URL（利用服务端 206 Range），
 *      绝不在 player.play() 前 await 网络请求导致 NotAllowedError；
 * 3. 分级预加载 + 超时与重试：
 *    - 支持 high / low 优先级队列，最多 3 并发；
 *    - 单次 fetch 带 8 秒超时与 2 次退避重试，不再一错永久锁死整个会话；
 * 4. 会话级短缓存：
 *    - 仅保留内存 LRU（最多 60 条），刷新即清空，配合 HTTP ETag 保障音频更新及时生效。
 */

export type PreloadPriority = 'high' | 'low';

export interface AudioPlaybackHandlers {
  onLoading?: () => void;
  onPlaying?: () => void;
  onProgress?: (percent: number) => void;
  onEnded?: () => void;
  onError?: () => void;
}

export interface AudioElementLike {
  src: string;
  preload: string;
  currentTime: number;
  readonly duration: number;
  readonly readyState: number;
  readonly paused: boolean;
  playsInline?: boolean;
  onplaying: ((ev?: unknown) => void) | null;
  onwaiting: ((ev?: unknown) => void) | null;
  ontimeupdate: ((ev?: unknown) => void) | null;
  onended: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  play: () => Promise<void> | void;
  pause: () => void;
  load: () => void;
  setAttribute?: (name: string, value: string) => void;
}

export interface AudioManagerDependencies {
  fetchImpl?: typeof fetch;
  createAudio?: () => AudioElementLike | null;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  activateAudioSession?: () => void;
  fetchTimeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  streamLoadTimeoutMs?: number;
  maxConcurrentDownloads?: number;
  maxCachedBlobs?: number;
}

interface QueuedDownload {
  url: string;
  priority: PreloadPriority;
  start: () => void;
}

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: {
    type?: string;
  };
}

const defaultActivateAudioSession = (): void => {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as NavigatorWithAudioSession;
  try {
    if (nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // 忽略不支持 audioSession 或只读环境
  }
};

const defaultCreateAudio = (): AudioElementLike | null => {
  if (typeof Audio === 'undefined') return null;
  const audio = new Audio();
  audio.preload = 'auto';
  try {
    (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
  } catch {
    // 忽略部分旧浏览器不支持的属性
  }
  return audio as unknown as AudioElementLike;
};

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * 计算当前卡片与相邻卡片的分级预加载列表：
 * - frontImmediate: 当前卡片正面 2 条（高优先级立即加载）
 * - idleBackground: 当前卡片背面 6 条 + 前后邻卡正面各 2 条（空闲低优先级加载）
 */
export const buildPreloadPlan = (
  currentAudioUrls: string[] | undefined,
  neighborAudioUrlLists: Array<string[] | undefined>
): { frontImmediate: string[]; idleBackground: string[] } => {
  const frontImmediate = (currentAudioUrls ?? []).slice(0, 2);
  const currentBack = (currentAudioUrls ?? []).slice(2);
  const neighborFront = neighborAudioUrlLists.flatMap(urls =>
    (urls ?? []).slice(0, 2)
  );

  const seen = new Set(frontImmediate);
  const idleBackground: string[] = [];

  for (const url of [...currentBack, ...neighborFront]) {
    if (!seen.has(url)) {
      seen.add(url);
      idleBackground.push(url);
    }
  }

  return { frontImmediate, idleBackground };
};

export class AudioManager {
  private readonly fetchImpl: typeof fetch;
  private readonly createAudio: () => AudioElementLike | null;
  private readonly createObjectURL: (blob: Blob) => string;
  private readonly revokeObjectURL: (url: string) => void;
  private readonly activateAudioSession: () => void;
  private readonly fetchTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly streamLoadTimeoutMs: number;
  private readonly maxConcurrentDownloads: number;
  private readonly maxCachedBlobs: number;

  private player: AudioElementLike | null = null;
  private blobCache = new Map<string, string>();
  private pendingBlobs = new Map<string, Promise<string | null>>();

  private activeDownloads = 0;
  private downloadQueue: QueuedDownload[] = [];

  private playToken = 0;
  private currentUrl: string | null = null;
  private currentSrc: string | null = null;
  private streamLoadTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredRevokeUrls = new Set<string>();

  constructor(deps: AudioManagerDependencies = {}) {
    this.fetchImpl =
      deps.fetchImpl ??
      ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    this.createAudio = deps.createAudio ?? defaultCreateAudio;
    this.createObjectURL =
      deps.createObjectURL ?? (blob => URL.createObjectURL(blob));
    this.revokeObjectURL =
      deps.revokeObjectURL ?? (url => URL.revokeObjectURL(url));
    this.activateAudioSession =
      deps.activateAudioSession ?? defaultActivateAudioSession;
    this.fetchTimeoutMs = deps.fetchTimeoutMs ?? 8000;
    this.maxRetries = deps.maxRetries ?? 2;
    this.retryBaseDelayMs = deps.retryBaseDelayMs ?? 300;
    this.streamLoadTimeoutMs = deps.streamLoadTimeoutMs ?? 12000;
    this.maxConcurrentDownloads = deps.maxConcurrentDownloads ?? 3;
    this.maxCachedBlobs = deps.maxCachedBlobs ?? 60;
  }

  private getPlayer(): AudioElementLike | null {
    if (!this.player) {
      this.player = this.createAudio();
    }
    return this.player;
  }

  private flushDeferredRevokes(): void {
    for (const blobUrl of this.deferredRevokeUrls) {
      if (blobUrl !== this.currentSrc) {
        try {
          this.revokeObjectURL(blobUrl);
        } catch {
          // 忽略重复释放
        }
        this.deferredRevokeUrls.delete(blobUrl);
      }
    }
  }

  private safeRevoke(blobUrl: string): void {
    if (blobUrl === this.currentSrc) {
      this.deferredRevokeUrls.add(blobUrl);
      return;
    }
    try {
      this.revokeObjectURL(blobUrl);
    } catch {
      // 忽略释放异常
    }
  }

  private getCachedBlobUrl(url: string): string | undefined {
    const cached = this.blobCache.get(url);
    if (!cached) return undefined;
    // LRU：命中后刷新到队尾
    this.blobCache.delete(url);
    this.blobCache.set(url, cached);
    return cached;
  }

  private cacheBlobUrl(url: string, blobUrl: string): void {
    const existing = this.blobCache.get(url);
    if (existing && existing !== blobUrl) {
      this.safeRevoke(existing);
    }
    this.blobCache.delete(url);
    this.blobCache.set(url, blobUrl);

    while (this.blobCache.size > this.maxCachedBlobs) {
      const oldestKey = this.blobCache.keys().next().value;
      if (!oldestKey || oldestKey === url) break;
      // 如果最旧条目正是当前播放中的音频，顺延到下一个可淘汰条目
      if (oldestKey === this.currentUrl) {
        let evicted = false;
        for (const candidate of this.blobCache.keys()) {
          if (candidate !== url && candidate !== this.currentUrl) {
            const candidateBlob = this.blobCache.get(candidate);
            this.blobCache.delete(candidate);
            if (candidateBlob) this.safeRevoke(candidateBlob);
            evicted = true;
            break;
          }
        }
        if (!evicted) break;
        continue;
      }
      const oldestBlob = this.blobCache.get(oldestKey);
      this.blobCache.delete(oldestKey);
      if (oldestBlob) this.safeRevoke(oldestBlob);
    }
  }

  /** 移除单条失效缓存，确保下次点击重新拉取 */
  invalidate = (url: string): void => {
    const cached = this.blobCache.get(url);
    if (cached) {
      this.blobCache.delete(url);
      this.safeRevoke(cached);
    }
  };

  /** 查询是否已在内存 Blob 缓存中就绪 */
  isCached = (url: string): boolean => this.blobCache.has(url);

  private acquireDownloadSlot(
    url: string,
    priority: PreloadPriority
  ): Promise<void> {
    if (this.activeDownloads < this.maxConcurrentDownloads) {
      this.activeDownloads += 1;
      return Promise.resolve();
    }

    return new Promise<void>(resolve => {
      this.downloadQueue.push({ url, priority, start: resolve });
    });
  }

  private promoteQueuedDownload(url: string): void {
    const item = this.downloadQueue.find(entry => entry.url === url);
    if (item && item.priority === 'low') {
      item.priority = 'high';
    }
  }

  private releaseDownloadSlot(): void {
    if (this.downloadQueue.length > 0) {
      // 优先出队高优先级任务
      let nextIndex = this.downloadQueue.findIndex(
        entry => entry.priority === 'high'
      );
      if (nextIndex === -1) nextIndex = 0;
      const [next] = this.downloadQueue.splice(nextIndex, 1);
      next.start();
      return;
    }

    this.activeDownloads = Math.max(0, this.activeDownloads - 1);
  }

  private async fetchBlobWithRetry(url: string): Promise<Blob | null> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => controller.abort(), this.fetchTimeoutMs)
        : null;

      try {
        const response = await this.fetchImpl(url, {
          mode: 'cors',
          credentials: 'omit',
          signal: controller?.signal,
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const blob = await response.blob();
        if (!blob || blob.size === 0) {
          throw new Error('Empty audio blob');
        }

        return blob;
      } catch {
        if (attempt < this.maxRetries) {
          await sleep(this.retryBaseDelayMs * (attempt + 1));
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    return null;
  }

  /**
   * 预加载单个音频为内存 Blob URL。
   * 单次失败仅放弃该条，不会永久禁用后续预加载。
   */
  preload = (
    url: string,
    priority: PreloadPriority = 'low'
  ): Promise<string | null> => {
    const cached = this.getCachedBlobUrl(url);
    if (cached) return Promise.resolve(cached);

    const pending = this.pendingBlobs.get(url);
    if (pending) {
      if (priority === 'high') {
        this.promoteQueuedDownload(url);
      }
      return pending;
    }

    const task = (async (): Promise<string | null> => {
      await this.acquireDownloadSlot(url, priority);
      try {
        const hitDuringWait = this.getCachedBlobUrl(url);
        if (hitDuringWait) return hitDuringWait;

        const blob = await this.fetchBlobWithRetry(url);
        if (!blob) return null;

        const blobUrl = this.createObjectURL(blob);
        this.cacheBlobUrl(url, blobUrl);
        return blobUrl;
      } finally {
        this.releaseDownloadSlot();
      }
    })();

    this.pendingBlobs.set(url, task);
    void task.finally(() => {
      if (this.pendingBlobs.get(url) === task) {
        this.pendingBlobs.delete(url);
      }
    });

    return task;
  };

  /** 批量按指定优先级预加载 */
  preloadBatch = (
    urls: string[],
    priority: PreloadPriority = 'low'
  ): void => {
    for (const url of urls) {
      if (url) {
        void this.preload(url, priority);
      }
    }
  };

  private clearStreamLoadTimer(): void {
    if (this.streamLoadTimer) {
      clearTimeout(this.streamLoadTimer);
      this.streamLoadTimer = null;
    }
  }

  private unbindPlayerEvents(player: AudioElementLike): void {
    player.onplaying = null;
    player.onwaiting = null;
    player.ontimeupdate = null;
    player.onended = null;
    player.onerror = null;
  }

  private stopPlayback(): void {
    this.clearStreamLoadTimer();

    if (this.player) {
      this.unbindPlayerEvents(this.player);
      try {
        this.player.pause();
      } catch {
        // 忽略暂停异常
      }
    }

    this.currentUrl = null;
  }

  stop = (): void => {
    this.playToken += 1;
    this.stopPlayback();
  };

  /**
   * 同步触发播放（必须在用户点击手势调用栈内直接调用）：
   * - 命中内存 Blob 缓存 -> 0ms 本地播放
   * - 未命中 -> 同步流式直播远程 URL，不等待预加载完成，避免移动端拦截
   */
  play = (url: string, handlers: AudioPlaybackHandlers = {}): void => {
    const token = ++this.playToken;
    this.stopPlayback();
    this.activateAudioSession();

    const player = this.getPlayer();
    if (!player) {
      handlers.onError?.();
      return;
    }

    const cachedBlobUrl = this.getCachedBlobUrl(url);
    const usingBlob = Boolean(cachedBlobUrl);
    const targetSrc = cachedBlobUrl ?? url;

    this.currentUrl = url;

    let hasStartedPlaying = false;

    const cleanup = () => {
      this.clearStreamLoadTimer();
      this.unbindPlayerEvents(player);
    };

    const fail = () => {
      if (token !== this.playToken) return;
      cleanup();
      this.currentUrl = null;
      if (usingBlob) {
        this.invalidate(url);
      }
      handlers.onError?.();
    };

    const markPlaying = () => {
      if (token !== this.playToken) return;
      this.clearStreamLoadTimer();
      if (!hasStartedPlaying) {
        hasStartedPlaying = true;
        handlers.onPlaying?.();
        // 如果是直接流式起播成功，顺手补进内存缓存供下次秒播
        if (!usingBlob && !this.isCached(url)) {
          void this.preload(url, 'low');
        }
      }
    };

    if (!usingBlob) {
      handlers.onLoading?.();
      this.streamLoadTimer = setTimeout(() => {
        if (token !== this.playToken || hasStartedPlaying) return;
        try {
          player.pause();
        } catch {
          // 忽略暂停异常
        }
        fail();
      }, this.streamLoadTimeoutMs);
    }

    player.onplaying = () => {
      markPlaying();
    };

    player.onwaiting = () => {
      if (token !== this.playToken || hasStartedPlaying) return;
      handlers.onLoading?.();
    };

    player.ontimeupdate = () => {
      if (token !== this.playToken) return;
      if (player.currentTime > 0 && !hasStartedPlaying) {
        markPlaying();
      }
      if (player.duration > 0 && Number.isFinite(player.duration)) {
        const percent = Math.min(
          100,
          Math.max(0, (player.currentTime / player.duration) * 100)
        );
        handlers.onProgress?.(percent);
      }
    };

    player.onended = () => {
      if (token !== this.playToken) return;
      cleanup();
      this.currentUrl = null;
      handlers.onEnded?.();
    };

    player.onerror = () => {
      fail();
    };

    const reuseLoadedSrc =
      this.currentSrc === targetSrc && player.readyState >= 2;

    if (reuseLoadedSrc) {
      try {
        player.currentTime = 0;
      } catch {
        player.src = targetSrc;
      }
    } else {
      player.src = targetSrc;
      this.currentSrc = targetSrc;
      this.flushDeferredRevokes();
    }

    if (usingBlob) {
      hasStartedPlaying = true;
      handlers.onPlaying?.();
    }

    try {
      const result = player.play();
      if (result && typeof result.then === 'function') {
        result.then(
          () => {
            // 正常启动播放，后续进度与结束由 player 事件驱动
          },
          (err: unknown) => {
            if (token !== this.playToken) return;
            const errName =
              typeof err === 'object' && err !== null && 'name' in err
                ? String((err as { name?: unknown }).name)
                : '';
            if (errName === 'AbortError') return;
            fail();
          }
        );
      }
    } catch {
      fail();
    }
  };
}

export const createAudioManager = (
  deps: AudioManagerDependencies = {}
): AudioManager => new AudioManager(deps);

export const audioManager = createAudioManager();
