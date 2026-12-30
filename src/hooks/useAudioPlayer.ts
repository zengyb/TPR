import { useCallback, useEffect, useRef, useState } from 'react';
import { audioManager } from '../lib/audioManager';

export type PlaybackStatus = 'idle' | 'loading' | 'playing';

const ERROR_TOAST_DURATION_MS = 2500;
const PLAYBACK_ERROR_TEXT = '音频加载失败，请稍后重试';

/**
 * 卡片内的音频播放器：同一时间只播放一个音频，
 * 再次点击正在播放或加载中的区域会停止播放。
 *
 * 内部通过统一 AudioManager 在点击手势同步栈内直接驱动单例 <audio>：
 * - 已预加载的音频 0ms 播放内存 Blob URL；
 * - 未预加载完成的音频立即流式起播并显示加载态；
 * - 加载或播放失败时给出轻量错误提示并重置状态。
 */
export const useAudioPlayer = () => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const tokenRef = useRef(0);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearErrorTimer = useCallback(() => {
    if (errorTimerRef.current) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  const showError = useCallback(
    (message: string) => {
      clearErrorTimer();
      setErrorMessage(message);
      errorTimerRef.current = setTimeout(() => {
        setErrorMessage(null);
        errorTimerRef.current = null;
      }, ERROR_TOAST_DURATION_MS);
    },
    [clearErrorTimer]
  );

  const stop = useCallback(() => {
    tokenRef.current += 1;
    audioManager.stop();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    clearErrorTimer();
    setActiveId(null);
    setStatus('idle');
    setProgress(0);
    setErrorMessage(null);
  }, [clearErrorTimer]);

  const toggle = useCallback(
    (id: string, audioUrl?: string, fallbackText?: string) => {
      if (activeId === id) {
        stop();
        return;
      }

      stop();

      const token = tokenRef.current + 1;
      tokenRef.current = token;

      if (audioUrl) {
        setActiveId(id);
        setStatus(audioManager.isCached(audioUrl) ? 'playing' : 'loading');

        audioManager.play(audioUrl, {
          onLoading: () => {
            if (tokenRef.current !== token) return;
            setStatus('loading');
          },
          onPlaying: () => {
            if (tokenRef.current !== token) return;
            setStatus('playing');
          },
          onProgress: percent => {
            if (tokenRef.current === token) setProgress(percent);
          },
          onEnded: () => {
            if (tokenRef.current !== token) return;
            setActiveId(null);
            setStatus('idle');
            setProgress(0);
          },
          onError: () => {
            if (tokenRef.current !== token) return;
            setActiveId(null);
            setStatus('idle');
            setProgress(0);
            showError(PLAYBACK_ERROR_TEXT);
          },
        });
        return;
      }

      // 仅当词汇未配置音频文件时，退回系统语音朗读
      if (
        fallbackText &&
        typeof window !== 'undefined' &&
        'speechSynthesis' in window
      ) {
        setActiveId(id);
        setStatus('playing');
        const utterance = new SpeechSynthesisUtterance(fallbackText);
        utterance.lang = 'en-US';
        utterance.onend = () => {
          if (tokenRef.current !== token) return;
          setActiveId(null);
          setStatus('idle');
          setProgress(0);
        };
        utterance.onerror = () => {
          if (tokenRef.current !== token) return;
          setActiveId(null);
          setStatus('idle');
          setProgress(0);
          showError(PLAYBACK_ERROR_TEXT);
        };
        window.speechSynthesis.speak(utterance);
      }
    },
    [activeId, stop, showError]
  );

  useEffect(() => {
    return () => {
      tokenRef.current += 1;
      audioManager.stop();
      clearErrorTimer();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [clearErrorTimer]);

  return { activeId, status, progress, errorMessage, toggle, stop };
};
