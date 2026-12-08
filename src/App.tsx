import React, { useState, useMemo, useEffect } from 'react';
import { vocabularyData, SCENES } from './data/vocabulary';
import { mediaMap } from './data/mediaMap';
import { preloadImageWithRetry } from './lib/imagePreloader';
import { audioManager } from './lib/audioManager';
import { VocabularyCard } from './components/VocabularyCard';
import logo from './assets/logo.jpg';
import { List, Play, Search, Languages, Filter } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

function App() {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showIndex, setShowIndex] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [uiLang, setUiLang] = useState<'zh' | 'en'>('zh');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredData = useMemo(() => {
    let data = vocabularyData;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      data = data.filter(item => 
        item.word.toLowerCase().includes(q) || 
        item.meaning.includes(q) ||
        item.scene.en.toLowerCase().includes(q) ||
        item.scene.zh.includes(q)
      );
    }
    return data;
  }, [searchQuery]);

  const handleSwipeLeft = () => {
    if (currentIndex < filteredData.length - 1) {
      setCurrentIndex(prev => prev + 1);
    }
  };

  const handleSwipeRight = () => {
    if (currentIndex > 0) {
      setCurrentIndex(prev => prev - 1);
    }
  };

  useEffect(() => {
    setCurrentIndex(0);
  }, [searchQuery]);

  const currentItem = filteredData[currentIndex];
  const activeScene = currentItem?.scene.en || 'ALL';

  // 当前卡片音频优先预加载，相邻卡片图片与音频随后预加载
  useEffect(() => {
    if (showIndex) return;

    const current = filteredData[currentIndex];
    if (!current) return;

    const neighborItems = [
      filteredData[currentIndex - 1],
      filteredData[currentIndex + 1],
    ].filter(item => item !== undefined);

    const currentMedia = mediaMap[current.word.toLowerCase()];
    const neighborMedia = neighborItems
      .map(item => mediaMap[item.word.toLowerCase()])
      .filter(media => media !== undefined);

    // 第一阶段：当前卡片音频，保证点击时已就绪
    currentMedia?.audioUrls?.forEach(url => {
      void audioManager.preload(url);
    });

    // 相邻卡片图片立即预加载
    neighborMedia.forEach(media => {
      if (media?.imageUrl) {
        void preloadImageWithRetry(media.imageUrl).catch(() => {
          // 单张预加载失败不影响当前卡片
        });
      }
    });

    // 第二阶段：相邻卡片音频在浏览器空闲时预加载
    let cancelled = false;
    let idleId: number | null = null;
    const idleWindow = window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number }
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    const loadNeighborAudio = () => {
      if (cancelled) return;
      neighborMedia.forEach(media => {
        media?.audioUrls?.forEach(url => {
          void audioManager.preload(url);
        });
      });
    };

    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleId = idleWindow.requestIdleCallback(loadNeighborAudio, {
        timeout: 2000,
      });
    } else {
      idleId = window.setTimeout(loadNeighborAudio, 600);
    }

    return () => {
      cancelled = true;
      if (idleId === null) return;
      if (typeof idleWindow.cancelIdleCallback === 'function') {
        idleWindow.cancelIdleCallback(idleId);
      } else {
        window.clearTimeout(idleId);
      }
    };
  }, [currentIndex, filteredData, showIndex]);

  const jumpToScene = (sceneEn: string) => {
    if (sceneEn === 'ALL') {
      setCurrentIndex(0);
      return;
    }
    const index = filteredData.findIndex(item => item.scene.en === sceneEn);
    if (index !== -1) {
      setCurrentIndex(index);
    }
  };

  return (
    <div className="h-[100dvh] bg-gradient-to-b from-[#F9F8F4] to-[#F2F0E9] flex flex-col font-sans text-[#4A4A4A] overflow-hidden">
      {/* Header / Filter Bar */}
      <header className="bg-white/80 backdrop-blur-md px-4 py-3 shadow-sm z-10 flex flex-col gap-3 shrink-0 border-b border-[#EAE7DF]">
        <div className="flex justify-between items-center max-w-sm mx-auto w-full">
          <div className="flex items-center gap-2 min-w-0">
            <img src={logo} alt="抱抱羊文创" className="w-8 h-8 rounded-lg object-cover shrink-0" />
            <h1 className="text-lg font-bold tracking-tight text-[#5C6350] truncate">抱抱羊文创</h1>
          </div>
          <div className="flex gap-2">
            <button 
              onClick={() => setShowFilters(!showFilters)}
              className={`p-2 rounded-full transition-colors w-9 h-9 flex items-center justify-center ${showFilters ? 'bg-[#5C6350] text-white' : 'bg-[#F2F0E9] text-[#8C8A81] hover:bg-[#EAE7DF]'}`}
              aria-label="Toggle Filters"
            >
              <Filter className="w-4 h-4" />
            </button>
            <button 
              onClick={() => setUiLang(prev => prev === 'zh' ? 'en' : 'zh')}
              className="p-2 bg-[#F2F0E9] text-[#8C8A81] rounded-full hover:bg-[#EAE7DF] transition-colors flex items-center justify-center w-9 h-9"
              aria-label="Toggle Language"
            >
              <Languages className="w-4 h-4" />
            </button>
            <button 
              onClick={() => setShowIndex(!showIndex)}
              className={`p-2 rounded-full transition-colors w-9 h-9 flex items-center justify-center ${showIndex ? 'bg-[#5C6350] text-white' : 'bg-[#F2F0E9] text-[#8C8A81] hover:bg-[#EAE7DF]'}`}
              aria-label="Toggle Index"
            >
              {showIndex ? <Play className="w-5 h-5" /> : <List className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {showFilters && (
            <motion.div 
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden flex flex-col gap-3 max-w-sm mx-auto w-full"
            >
              {/* Scene Jump */}
              <div className="flex gap-2 overflow-x-auto pb-2 pt-1 custom-scrollbar hide-scrollbar">
                <button
                  onClick={() => jumpToScene('ALL')}
                  className={`px-4 py-1.5 rounded-full text-[10px] uppercase tracking-wider font-bold whitespace-nowrap transition-colors border ${
                    activeScene === 'ALL' ? 'bg-[#5C6350] text-white border-[#5C6350]' : 'bg-white text-[#8C8A81] border-[#EAE7DF] hover:bg-[#F2F0E9]'
                  }`}
                >
                  {uiLang === 'zh' ? '全部场景' : 'All Scenes'}
                </button>
                {Object.values(SCENES).map((scene) => (
                  <button
                    key={scene.en}
                    onClick={() => jumpToScene(scene.en)}
                    className={`px-4 py-1.5 rounded-full text-[10px] uppercase tracking-wider font-bold whitespace-nowrap transition-colors border`}
                    style={{ 
                      backgroundColor: activeScene === scene.en ? scene.color : 'white',
                      color: activeScene === scene.en ? 'white' : '#8C8A81',
                      borderColor: activeScene === scene.en ? scene.color : '#EAE7DF'
                    }}
                  >
                    {uiLang === 'zh' ? scene.zh : scene.en}
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-h-0 flex flex-col px-3 pt-3 pb-2">
        <AnimatePresence mode="wait">
          {showIndex ? (
            <motion.div 
              key="index"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="w-full max-w-sm mx-auto flex-1 min-h-0 bg-[#FDFCF0] rounded-[32px] shadow-[0_20px_50px_rgba(0,0,0,0.06)] border border-[#EAE7DF] overflow-hidden flex flex-col"
            >
              <div className="p-6 border-b border-[#EAE7DF] bg-white flex flex-col gap-4">
                <div className="flex justify-between items-center">
                  <h2 className="font-bold text-lg text-[#5C6350]">{uiLang === 'zh' ? '词汇目录' : 'Vocabulary List'}</h2>
                  <p className="text-sm text-[#8C8A81]">{filteredData.length} {uiLang === 'zh' ? '个词汇' : 'words'}</p>
                </div>
                <div className="relative">
                  <input 
                    type="text" 
                    placeholder={uiLang === 'zh' ? '搜索中英文...' : 'Search English / 中文...'}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-4 py-2.5 bg-[#F9F8F4] border border-[#EAE7DF] rounded-2xl text-sm focus:outline-none focus:border-[#A7B899] text-[#5C6350] placeholder-[#8C8A81]"
                  />
                  <Search className="w-4 h-4 text-[#8C8A81] absolute left-4 top-3.5" />
                </div>
              </div>
              <div className="overflow-y-auto p-4 flex flex-col gap-3 custom-scrollbar">
                {filteredData.map((item, index) => {
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setCurrentIndex(index);
                        setShowIndex(false);
                      }}
                      className={`flex items-center justify-between p-4 rounded-3xl border border-[#EAE7DF] transition-colors hover:bg-white bg-[#F9F8F4] text-left shadow-sm`}
                    >
                      <div>
                        <p className={`font-bold text-lg text-[#5C6350]`}>{item.word}</p>
                        <p className={`text-sm text-[#8C8A81] font-medium`}>{item.meaning}</p>
                      </div>
                      <span 
                        className={`px-3 py-1 rounded-full text-[10px] font-bold text-white uppercase tracking-widest`}
                        style={{ backgroundColor: item.scene.color }}
                      >
                        {uiLang === 'zh' ? item.scene.zh : item.scene.en}
                      </span>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          ) : (
            filteredData.length > 0 ? (
              <motion.div
                key={currentItem.id}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.3 }}
                className="w-full max-w-sm mx-auto flex-1 min-h-0 flex flex-col"
              >
                <div className="flex-1 min-h-0">
                  <VocabularyCard 
                    item={currentItem} 
                    onSwipeLeft={handleSwipeLeft} 
                    onSwipeRight={handleSwipeRight} 
                    uiLang={uiLang}
                  />
                </div>
                
                {/* Dots indicator */}
                <div className="flex justify-center items-center gap-1.5 mt-2.5 max-w-sm mx-auto h-2 shrink-0">
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${currentIndex > 0 ? 'w-1.5 bg-[#D5D2C4]' : 'w-1.5 bg-transparent'}`} />
                  <div className="h-1.5 w-6 rounded-full" style={{ backgroundColor: currentItem.scene.color }} />
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${currentIndex < filteredData.length - 1 ? 'w-1.5 bg-[#D5D2C4]' : 'w-1.5 bg-transparent'}`} />
                </div>
              </motion.div>
            ) : (
              <motion.div 
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-center text-[#8C8A81]"
              >
                <p className="text-xl font-bold mb-2 text-[#5C6350]">{uiLang === 'zh' ? '未找到相关词汇' : 'No words found'}</p>
                <p className="text-sm">{uiLang === 'zh' ? '请尝试更改搜索或筛选条件。' : 'Try changing your filters or search query.'}</p>
              </motion.div>
            )
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}

export default App;
