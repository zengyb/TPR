import React, { useState, useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeftRight, Loader2, Square, Volume2 } from 'lucide-react';
import { Sentence, VocabularyItem } from '../types';
import { mediaMap } from '../data/mediaMap';
import { invalidateImage, preloadImageWithRetry } from '../lib/imagePreloader';
import { audioManager } from '../lib/audioManager';
import { useAudioPlayer } from '../hooks/useAudioPlayer';

interface VocabularyCardProps {
  item: VocabularyItem;
  onSwipeLeft: () => void;
  onSwipeRight: () => void;
}

const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** 纸质卡片风格的单词红色，与插画卡一致 */
const WORD_COLOR = '#E8453C';

const FACE_STYLE: React.CSSProperties = {
  backfaceVisibility: 'hidden',
  WebkitBackfaceVisibility: 'hidden',
};

interface AudioAreaProps {
  isPlaying: boolean;
  isLoading: boolean;
  progress: number;
  onToggle: () => void;
  color: string;
  label: string;
  className?: string;
  iconPosition?: 'top' | 'center';
  children: React.ReactNode;
}

/** 一个可点击播放音频的区域，右上角显示喇叭 / 加载 / 停止图标与播放进度 */
const AudioArea: React.FC<AudioAreaProps> = ({
  isPlaying,
  isLoading,
  progress,
  onToggle,
  color,
  label,
  className = '',
  iconPosition = 'top',
  children,
}) => {
  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggle();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={`relative cursor-pointer transition-colors ${className}`}
    >
      <span
        aria-hidden="true"
        style={{ backgroundColor: color }}
        className={`absolute right-2 w-6 h-6 rounded-full flex items-center justify-center text-white shadow-sm ${
          iconPosition === 'center' ? 'top-1/2 -translate-y-1/2' : 'top-2'
        }`}
      >
        {isPlaying && (
          <svg className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none" viewBox="0 0 32 32">
            <circle
              cx="16"
              cy="16"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE - (progress / 100) * RING_CIRCUMFERENCE}
              className="opacity-40 transition-all duration-100 ease-linear"
            />
          </svg>
        )}
        {isLoading ? (
          <Loader2 className="w-3 h-3 animate-spin" />
        ) : isPlaying ? (
          <Square className="w-2.5 h-2.5 fill-current" />
        ) : (
          <Volume2 className="w-3 h-3" />
        )}
      </span>
      {children}
    </div>
  );
};

export const VocabularyCard: React.FC<VocabularyCardProps> = ({ item, onSwipeLeft, onSwipeRight }) => {
  const [isFlipped, setIsFlipped] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const { activeId, status, progress, errorMessage, toggle, stop } = useAudioPlayer();

  // Lookup external media resources based on the word key
  const media = mediaMap[item.word.toLowerCase()];
  const audioUrls = media?.audioUrls ?? [];

  // Reset flip state and stop playback when item changes
  useEffect(() => {
    setIsFlipped(false);
    setImageFailed(false);
    setImageAttempt(0);
    stop();
  }, [item.id, stop]);

  // 当前卡片图片优先预加载；失败由 preloadImageWithRetry 自动重试
  useEffect(() => {
    const url = media?.imageUrl;
    if (!url) return;

    setImageFailed(false);
    void preloadImageWithRetry(url).catch(() => {
      // 最终失败由 <img> 的 onError 与重试按钮兜底
    });
  }, [item.id, imageAttempt, media?.imageUrl]);

  const handleDragEnd = (event: any, info: any) => {
    const swipeThreshold = 50;
    if (info.offset.x < -swipeThreshold) {
      onSwipeLeft();
    } else if (info.offset.x > swipeThreshold) {
      onSwipeRight();
    }
  };

  // 单词字号按长度分档，保证 throw away 这类长词在手机上也放得下
  const wordSizeClass =
    item.word.length >= 8
      ? 'text-[clamp(2.125rem,10.5vw,3.25rem)]'
      : item.word.length >= 6
        ? 'text-[clamp(2.5rem,13vw,3.75rem)]'
        : 'text-[clamp(2.75rem,16vw,4.5rem)]';

  const flipButton = (toFlipped: boolean) => (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (toFlipped) {
          audioManager.preloadBatch(audioUrls.slice(2), 'high');
        }
        setIsFlipped(toFlipped);
      }}
      className="p-1.5 rounded-full bg-white/30 text-white active:bg-white/50 transition-colors shrink-0"
      aria-label={toFlipped ? 'Show more examples' : 'Back to word'}
    >
      <ArrowLeftRight className="w-3.5 h-3.5" />
    </button>
  );

  const sentenceArea = (id: string, sentence: Sentence, audioUrl: string | undefined, index: number) => (
    <AudioArea
      key={id}
      isPlaying={activeId === id && status === 'playing'}
      isLoading={activeId === id && status === 'loading'}
      progress={progress}
      onToggle={() => toggle(id, audioUrl, sentence.en)}
      color={item.scene.color}
      label={`Play: ${sentence.en}`}
      iconPosition="center"
      className={`bg-[#F8F7F2] rounded-xl py-2 pl-2.5 pr-9 text-left ${index > 0 ? 'mt-1.5' : ''}`}
    >
      <p className="text-[clamp(15px,2.25vh,19px)] font-bold text-[#2F2F2B] leading-snug">{sentence.en}</p>
      <p className="text-[clamp(11px,1.65vh,14px)] text-[#767468] leading-snug mt-0.5">{sentence.zh}</p>
    </AudioArea>
  );

  return (
    <div className="w-full h-full mx-auto perspective-1000 relative">
      <motion.div
        className="w-full h-full relative"
        style={{ transformStyle: 'preserve-3d' }}
        animate={{ rotateY: isFlipped ? 180 : 0 }}
        transition={{ duration: 0.6, type: "spring", stiffness: 260, damping: 20 }}
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.2}
        onDragEnd={handleDragEnd}
      >
        {/* Front of Card：主题色外框 + 白色内容卡 */}
        <div
          style={{ ...FACE_STYLE, transform: 'rotateY(0deg)', backgroundColor: item.scene.color }}
          className="absolute inset-0 rounded-[28px] p-2 flex flex-col shadow-[0_18px_40px_rgba(0,0,0,0.14)] overflow-hidden"
        >
          {/* 主题名称栏 */}
          <div className="flex items-center gap-2 px-1 py-1 shrink-0">
            <span className="flex-1" />
            <span className="text-white font-black text-[13px] tracking-[0.2em] drop-shadow-[0_1px_1px_rgba(0,0,0,0.25)]">
              {item.scene.zh}
            </span>
            <span className="flex-1 flex justify-end">{flipButton(true)}</span>
          </div>

          {/* 点击区域 1：图片 + 单词（音频 word.mp3） */}
          <AudioArea
            isPlaying={activeId === 'word' && status === 'playing'}
            isLoading={activeId === 'word' && status === 'loading'}
            progress={progress}
            onToggle={() => toggle('word', audioUrls[0], item.word)}
            color={item.scene.color}
            label={`Play: ${item.word}`}
            className="bg-white rounded-[20px] flex-1 min-h-0 flex flex-col p-2 active:bg-[#FBFAF6]"
          >
            {/* Image Area */}
            <div className="w-full flex-1 min-h-[80px] flex flex-col items-center justify-center group relative overflow-hidden">
              {media?.imageUrl && !imageFailed ? (
                <img
                  key={imageAttempt}
                  src={media.imageUrl}
                  alt={item.word}
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
                  onError={() => {
                    invalidateImage(media.imageUrl);
                    setImageFailed(true);
                  }}
                  className="max-w-full max-h-full object-contain mix-blend-multiply"
                />
              ) : media?.imageUrl ? (
                <button
                  type="button"
                  onClick={event => {
                    event.stopPropagation();
                    setImageAttempt(attempt => attempt + 1);
                  }}
                  className="text-[11px] font-bold text-[#8C8A81] underline underline-offset-2 px-4 py-2"
                >
                  图片加载失败，点击重试
                </button>
              ) : (
                <>
                  <span className="text-3xl opacity-50">🖼️</span>
                  <p className="text-[10px] text-[#8C8A81] opacity-0 group-hover:opacity-100 transition-opacity px-4 text-center">
                    图片暂未上传
                  </p>
                </>
              )}
            </div>

            {/* 单词：随屏幕宽度放大，突出视觉主体 */}
            <div className="shrink-0 text-center pt-1 pr-7">
              <p
                className={`font-black leading-none tracking-tight whitespace-nowrap ${wordSizeClass}`}
                style={{ color: WORD_COLOR }}
              >
                {item.word}
              </p>
            </div>
          </AudioArea>

          {/* 点击区域 2：例句（音频 word1.mp3） */}
          <AudioArea
            isPlaying={activeId === 'l2' && status === 'playing'}
            isLoading={activeId === 'l2' && status === 'loading'}
            progress={progress}
            onToggle={() => toggle('l2', audioUrls[1], item.l2.en)}
            color={item.scene.color}
            label={`Play: ${item.l2.en}`}
            className="w-full shrink-0 bg-white rounded-[20px] mt-2 text-center py-2 px-3 active:bg-[#FBFAF6]"
          >
            <p className="text-[16px] font-black text-[#2F2F2B] leading-snug pr-7">{item.l2.en}</p>
            <p className="text-[13px] text-[#767468] leading-snug">{item.l2.zh}</p>
          </AudioArea>
        </div>

        {/* Back of Card：同样的主题色外框 */}
        <div
          style={{ ...FACE_STYLE, transform: 'rotateY(180deg)', backgroundColor: item.scene.color }}
          className="absolute inset-0 rounded-[28px] p-2 flex flex-col shadow-[0_18px_40px_rgba(0,0,0,0.14)] overflow-hidden"
        >
          <div className="flex items-center gap-2 px-1 py-1 shrink-0">
            <h3 className="text-white font-black text-[15px] truncate drop-shadow-[0_1px_1px_rgba(0,0,0,0.25)]">
              {item.word}
            </h3>
            <span className="flex-1" />
            {flipButton(false)}
          </div>

          <div className="flex-1 min-h-0 bg-white rounded-[20px] p-2 flex flex-col gap-2 overflow-y-auto overscroll-contain custom-scrollbar">
            <div>
              <h4 className="text-[12px] font-black tracking-widest text-[#A5A396] mb-1 px-0.5">
                扩展句式
              </h4>
              {item.l3.map((sentence, idx) =>
                sentenceArea(`l3-${idx}`, sentence, audioUrls[2 + idx], idx)
              )}
            </div>

            <div>
              <h4 className="text-[12px] font-black tracking-widest text-[#A5A396] mb-1 px-0.5">
                进阶句式
              </h4>
              {item.l4.map((sentence, idx) =>
                sentenceArea(`l4-${idx}`, sentence, audioUrls[5 + idx], idx)
              )}
            </div>
          </div>
        </div>
      </motion.div>

      <AnimatePresence>
        {errorMessage && (
          <motion.div
            key="audio-error-toast"
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className="pointer-events-none absolute top-12 left-1/2 -translate-x-1/2 z-20 whitespace-nowrap rounded-full bg-[#2F2F2B]/90 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-sm"
          >
            {errorMessage}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
