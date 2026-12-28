import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import { ChevronLeft, ChevronRight, Compass, X } from 'lucide-react';
import { TourStepConfig } from './guideConfig';

interface Props {
  isOpen: boolean;
  steps: TourStepConfig[];
  onComplete: () => void;
  onClose: () => void;
}

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PADDING = 6;
const CARD_GAP = 14;
const VIEWPORT_MARGIN = 12;

function getVisibleTargetElement(selector: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return null;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return el;
}

function toSpotlightRect(rect: DOMRect): SpotlightRect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(4, rect.left - SPOTLIGHT_PADDING);
  const top = Math.max(4, rect.top - SPOTLIGHT_PADDING);
  const right = Math.min(vw - 4, rect.right + SPOTLIGHT_PADDING);
  const bottom = Math.min(vh - 4, rect.bottom + SPOTLIGHT_PADDING);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function computeCardPosition(
  target: SpotlightRect,
  cardWidth: number,
  cardHeight: number,
  preferred: 'bottom' | 'top' | 'left' | 'right'
): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const clampX = (x: number) =>
    Math.min(Math.max(VIEWPORT_MARGIN, x), Math.max(VIEWPORT_MARGIN, vw - cardWidth - VIEWPORT_MARGIN));
  const clampY = (y: number) =>
    Math.min(Math.max(VIEWPORT_MARGIN, y), Math.max(VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN));

  const targetCenterX = target.left + target.width / 2;
  const targetCenterY = target.top + target.height / 2;

  const spaces = {
    bottom: vh - (target.top + target.height) - VIEWPORT_MARGIN,
    top: target.top - VIEWPORT_MARGIN,
    right: vw - (target.left + target.width) - VIEWPORT_MARGIN,
    left: target.left - VIEWPORT_MARGIN,
  };

  const candidates: ('bottom' | 'top' | 'right' | 'left')[] = [
    preferred,
    ...(['bottom', 'top', 'right', 'left'] as const).filter((d) => d !== preferred),
  ];

  const fits = (dir: 'bottom' | 'top' | 'right' | 'left') => {
    if (dir === 'bottom' || dir === 'top') return spaces[dir] >= cardHeight + CARD_GAP;
    return spaces[dir] >= cardWidth + CARD_GAP;
  };

  let chosen = candidates.find(fits);
  if (!chosen) {
    // 无方向完全容纳时，选垂直/水平剩余空间最大的一侧并 clamp 到视口内
    chosen = (['bottom', 'top', 'right', 'left'] as const).reduce((best, dir) =>
      spaces[dir] > spaces[best] ? dir : best
    );
  }

  if (chosen === 'bottom') {
    return {
      top: clampY(target.top + target.height + CARD_GAP),
      left: clampX(targetCenterX - cardWidth / 2),
    };
  }
  if (chosen === 'top') {
    return {
      top: clampY(target.top - cardHeight - CARD_GAP),
      left: clampX(targetCenterX - cardWidth / 2),
    };
  }
  if (chosen === 'right') {
    return {
      top: clampY(targetCenterY - cardHeight / 2),
      left: clampX(target.left + target.width + CARD_GAP),
    };
  }
  return {
    top: clampY(targetCenterY - cardHeight / 2),
    left: clampX(target.left - cardWidth - CARD_GAP),
  };
}

export function SpotlightTour({ isOpen, steps, onComplete, onClose }: Props) {
  const rawMaskId = useId();
  const maskId = `rk-tour-mask-${rawMaskId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [visibleSteps, setVisibleSteps] = useState<TourStepConfig[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 200,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);

  const resolveSteps = useCallback(() => {
    return steps.filter((s) => getVisibleTargetElement(s.target) !== null);
  }, [steps]);

  // 开启时过滤当前页面可见的锚点步骤：
  // 仅当全部预期步骤都已可见时立即展示；若部分步骤尚未挂载（如刚切回 2D 视图），等待短暂重试后再确定最终步骤，避免因顶栏锚点常驻提前短路
  useEffect(() => {
    if (!isOpen) {
      setVisibleSteps([]);
      setCurrentIndex(0);
      setTargetRect(null);
      return;
    }

    if (steps.length === 0) {
      onClose();
      return;
    }

    const immediate = resolveSteps();
    if (immediate.length === steps.length) {
      setVisibleSteps(immediate);
      setCurrentIndex(0);
      return;
    }

    let finalTimer: number | null = null;
    const firstTimer = window.setTimeout(() => {
      const firstRetry = resolveSteps();
      if (firstRetry.length === steps.length) {
        setVisibleSteps(firstRetry);
        setCurrentIndex(0);
        return;
      }
      finalTimer = window.setTimeout(() => {
        const finalRetry = resolveSteps();
        if (finalRetry.length > 0) {
          setVisibleSteps(finalRetry);
          setCurrentIndex(0);
        } else {
          onClose();
        }
      }, 140);
    }, 120);

    return () => {
      window.clearTimeout(firstTimer);
      if (finalTimer !== null) {
        window.clearTimeout(finalTimer);
      }
    };
  }, [isOpen, steps.length, resolveSteps, onClose]);

  const activeStep = visibleSteps[currentIndex] ?? null;

  const measureCurrentTarget = useCallback(() => {
    if (!isOpen || !activeStep) {
      setTargetRect(null);
      return;
    }
    const el = getVisibleTargetElement(activeStep.target);
    if (!el) {
      // 目标意外隐藏时尝试跳过或关闭
      const remaining = resolveSteps();
      if (remaining.length === 0) {
        onClose();
      } else {
        setVisibleSteps(remaining);
        setCurrentIndex((prev) => Math.min(prev, remaining.length - 1));
      }
      return;
    }
    setTargetRect(toSpotlightRect(el.getBoundingClientRect()));
  }, [isOpen, activeStep, resolveSteps, onClose]);

  // 切换步骤时确保目标在视口内并测量位置
  useEffect(() => {
    if (!isOpen || !activeStep) return;
    const el = getVisibleTargetElement(activeStep.target);
    if (el) {
      const rect = el.getBoundingClientRect();
      const outOfView =
        rect.top < 0 ||
        rect.left < 0 ||
        rect.bottom > window.innerHeight ||
        rect.right > window.innerWidth;
      if (outOfView) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    }
    measureCurrentTarget();
    const rafId = window.requestAnimationFrame(measureCurrentTarget);
    const settleTimer = window.setTimeout(measureCurrentTarget, 160);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, [isOpen, activeStep, measureCurrentTarget]);

  // 监听 resize / scroll 动态更新定位与视口尺寸
  useEffect(() => {
    if (!isOpen || !activeStep) return;
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
      measureCurrentTarget();
    };
    const onScroll = () => measureCurrentTarget();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [isOpen, activeStep, measureCurrentTarget]);

  // 测量气泡实际尺寸并随容器/窗口变化动态重测，防止换行后溢出视口
  useLayoutEffect(() => {
    if (!isOpen || !activeStep || !cardRef.current) return;
    const el = cardRef.current;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCardSize((prev) =>
          Math.abs(prev.width - rect.width) > 1 || Math.abs(prev.height - rect.height) > 1
            ? { width: rect.width, height: rect.height }
            : prev
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isOpen, activeStep, currentIndex, targetRect, viewportSize]);

  // 键盘 Escape 退出
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !activeStep || !targetRect) return null;

  const isFirst = currentIndex === 0;
  const isLast = currentIndex === visibleSteps.length - 1;
  const maxCardWidth = Math.min(340, window.innerWidth - VIEWPORT_MARGIN * 2);
  const pos = computeCardPosition(
    targetRect,
    Math.min(cardSize.width, maxCardWidth),
    cardSize.height,
    activeStep.placement || 'bottom'
  );

  return (
    <div
      className="fixed inset-0 z-[100]"
      role="dialog"
      aria-modal="true"
      aria-label={`操作导览：${activeStep.title}`}
    >
      {/* 全屏 SVG 挖空遮罩（阻断底层误点击） */}
      <svg
        className="fixed inset-0 w-full h-full"
        width="100%"
        height="100%"
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            <rect
              x={targetRect.left}
              y={targetRect.top}
              width={targetRect.width}
              height={targetRect.height}
              rx={10}
              ry={10}
              fill="black"
            />
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill="var(--rk-tour-scrim, rgba(2, 6, 23, 0.72))"
          mask={`url(#${maskId})`}
        />
      </svg>

      {/* 目标高亮框 */}
      <div
        className="fixed pointer-events-none rounded-[10px] border-2 border-sky-400 transition-all duration-200"
        style={{
          top: targetRect.top,
          left: targetRect.left,
          width: targetRect.width,
          height: targetRect.height,
          boxShadow: '0 0 0 4px rgba(56, 189, 248, 0.24), 0 0 24px rgba(56, 189, 248, 0.28)',
        }}
      />

      {/* 气泡说明卡片 */}
      <div
        ref={cardRef}
        className="fixed z-10 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 shadow-2xl p-4 space-y-3 transition-[top,left] duration-200"
        style={{
          top: pos.top,
          left: pos.left,
          width: maxCardWidth,
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-md bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <Compass className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-[10px] font-mono text-sky-400">
                界面导览 · 第 {currentIndex + 1} / {visibleSteps.length} 步
              </div>
              <div className="text-xs font-bold text-slate-100 truncate">
                {activeStep.title}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="退出导览"
            className="rk-guide-icon-btn p-0.5 rounded transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">{activeStep.description}</p>

        {/* 步骤进度点 + 操作按钮 */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800">
          <div className="flex items-center gap-1.5">
            {visibleSteps.map((s, idx) => (
              <span
                key={s.id}
                className={`h-1.5 rounded-full transition-all ${
                  idx === currentIndex
                    ? 'w-4 bg-sky-400'
                    : idx < currentIndex
                    ? 'w-1.5 bg-sky-500/50'
                    : 'w-1.5 bg-slate-600'
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              size="sm"
              variant="light"
              className="h-7 min-w-0 px-2 text-xs text-slate-400"
              onPress={onClose}
            >
              跳过
            </Button>
            {!isFirst && (
              <Button
                size="sm"
                variant="flat"
                className="h-7 min-w-0 px-2.5 text-xs bg-slate-800 text-slate-200 border border-slate-700"
                startContent={<ChevronLeft className="w-3.5 h-3.5" />}
                onPress={() => setCurrentIndex((i) => Math.max(0, i - 1))}
              >
                上一步
              </Button>
            )}
            <Button
              size="sm"
              color="primary"
              className="h-7 min-w-0 px-3 text-xs font-medium"
              endContent={!isLast ? <ChevronRight className="w-3.5 h-3.5" /> : undefined}
              onPress={() => {
                if (isLast) {
                  onComplete();
                } else {
                  setCurrentIndex((i) => Math.min(visibleSteps.length - 1, i + 1));
                }
              }}
            >
              {isLast ? '完成' : '下一步'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
