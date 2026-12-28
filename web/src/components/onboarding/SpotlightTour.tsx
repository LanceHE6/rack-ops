import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Chip } from '@heroui/react';
import { ChevronLeft, ChevronRight, Compass, MousePointerClick, X } from 'lucide-react';
import { GUIDE_TAB_LABEL, GuideAppTab, TourStepConfig } from './guideConfig';

interface Props {
  isOpen: boolean;
  tourTitle?: string;
  steps: TourStepConfig[];
  activeTab: GuideAppTab;
  onEnsureStepContext: (step: TourStepConfig) => void;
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
const POLL_INTERVAL_MS = 60;
const WAIT_TIMEOUT_MS = 1400;
const CLICK_ADVANCE_DELAY_MS = 80;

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

function isClippedByViewportOrScrollAncestor(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (
    rect.top < 4 ||
    rect.left < 4 ||
    rect.bottom > window.innerHeight - 4 ||
    rect.right > window.innerWidth - 4
  ) {
    return true;
  }
  let ancestor = el.parentElement;
  while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
    const style = window.getComputedStyle(ancestor);
    const scrollableY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    const scrollableX = style.overflowX === 'auto' || style.overflowX === 'scroll';
    if (scrollableY || scrollableX) {
      const aRect = ancestor.getBoundingClientRect();
      if (scrollableY && (rect.top < aRect.top + 2 || rect.bottom > aRect.bottom - 2)) {
        return true;
      }
      if (scrollableX && (rect.left < aRect.left + 2 || rect.right > aRect.right - 2)) {
        return true;
      }
    }
    ancestor = ancestor.parentElement;
  }
  return false;
}

function toSpotlightRect(rect: DOMRect): SpotlightRect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.round(Math.max(4, rect.left - SPOTLIGHT_PADDING));
  const top = Math.round(Math.max(4, rect.top - SPOTLIGHT_PADDING));
  const right = Math.round(Math.min(vw - 4, rect.right + SPOTLIGHT_PADDING));
  const bottom = Math.round(Math.min(vh - 4, rect.bottom + SPOTLIGHT_PADDING));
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
    Math.min(
      Math.max(VIEWPORT_MARGIN, x),
      Math.max(VIEWPORT_MARGIN, vw - cardWidth - VIEWPORT_MARGIN)
    );
  const clampY = (y: number) =>
    Math.min(
      Math.max(VIEWPORT_MARGIN, y),
      Math.max(VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN)
    );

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
    // 若高亮区域很大（如整个 2D 画布），优先浮在视口底部居中偏右或剩余空间最大侧，确保卡片不被遮挡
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

function getDefaultActionHint(step: TourStepConfig): string | null {
  if (step.actionHint) return step.actionHint;
  if (step.interactionMode === 'click-finish') {
    return '可以直接点击高亮按钮开始操作，或点下方继续预览';
  }
  if (step.interactionMode === 'click-next') {
    return '可以直接点击高亮区域体验，或点击下方「下一步」继续';
  }
  return null;
}

export function SpotlightTour({
  isOpen,
  tourTitle = '交互式界面导览',
  steps,
  activeTab,
  onEnsureStepContext,
  onComplete,
  onClose,
}: Props) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: 360,
    height: 220,
  });

  const cardRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<GuideAppTab>(activeTab);
  activeTabRef.current = activeTab;

  const onEnsureStepContextRef = useRef(onEnsureStepContext);
  onEnsureStepContextRef.current = onEnsureStepContext;

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const navDirRef = useRef<1 | -1>(1);
  const skippedRef = useRef<Set<number>>(new Set());
  const hasShownAnyRef = useRef(false);
  const clickAdvanceTimerRef = useRef<number | null>(null);

  const clearClickTimer = useCallback(() => {
    if (clickAdvanceTimerRef.current !== null) {
      window.clearTimeout(clickAdvanceTimerRef.current);
      clickAdvanceTimerRef.current = null;
    }
  }, []);

  const setTargetRectIfChanged = useCallback((next: SpotlightRect | null) => {
    setTargetRect((prev) => {
      if (prev === next) return prev;
      if (!prev || !next) return next;
      if (
        Math.abs(prev.left - next.left) < 0.5 &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.width - next.width) < 0.5 &&
        Math.abs(prev.height - next.height) < 0.5
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  // 打开/关闭导览时重置游标与跳过记录（父级已绑定 key={tourRunKey} 确保跨剧本干净重挂载）
  useEffect(() => {
    clearClickTimer();
    if (!isOpen) {
      setCurrentIndex(0);
      setTargetRectIfChanged(null);
      skippedRef.current = new Set();
      hasShownAnyRef.current = false;
      navDirRef.current = 1;
      return;
    }
    if (steps.length === 0) {
      onCloseRef.current();
    }
  }, [isOpen, steps.length, clearClickTimer, setTargetRectIfChanged]);

  const activeStep = isOpen ? steps[currentIndex] ?? null : null;
  const hasTarget = targetRect !== null;

  const findStepInDir = useCallback(
    (fromIndex: number, dir: 1 | -1): number | null => {
      let i = fromIndex + dir;
      while (i >= 0 && i < steps.length) {
        if (!skippedRef.current.has(i)) return i;
        i += dir;
      }
      return null;
    },
    [steps.length]
  );

  const goNext = useCallback(() => {
    clearClickTimer();
    navDirRef.current = 1;
    const nextIdx = findStepInDir(currentIndex, 1);
    if (nextIdx !== null) {
      setCurrentIndex(nextIdx);
    } else {
      onCompleteRef.current();
    }
  }, [clearClickTimer, currentIndex, findStepInDir]);

  const goPrev = useCallback(() => {
    clearClickTimer();
    navDirRef.current = -1;
    const prevIdx = findStepInDir(currentIndex, -1);
    if (prevIdx !== null) {
      setCurrentIndex(prevIdx);
    }
  }, [clearClickTimer, currentIndex, findStepInDir]);

  const measureCurrentTarget = useCallback(() => {
    if (!isOpen || !activeStep) return false;
    if (activeStep.tab && activeTabRef.current !== activeStep.tab) return false;
    const el = getVisibleTargetElement(activeStep.target);
    if (!el) return false;
    setTargetRectIfChanged(toSpotlightRect(el.getBoundingClientRect()));
    return true;
  }, [isOpen, activeStep, setTargetRectIfChanged]);

  // 进入某一步时：自动切换目标页面上下文 + 异步等待目标锚点挂载并锁定位置；超时自动按方向跳过
  useEffect(() => {
    if (!isOpen || !activeStep) {
      setTargetRectIfChanged(null);
      return;
    }

    clearClickTimer();
    let cancelled = false;
    let locked = false;
    let settleTimer1: number | null = null;
    let settleTimer2: number | null = null;
    let pollTimer: number | null = null;
    let timeoutTimer: number | null = null;
    let observer: MutationObserver | null = null;

    const cleanupWaiters = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (timeoutTimer !== null) {
        window.clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };

    const cleanupSettleTimers = () => {
      if (settleTimer1 !== null) {
        window.clearTimeout(settleTimer1);
        settleTimer1 = null;
      }
      if (settleTimer2 !== null) {
        window.clearTimeout(settleTimer2);
        settleTimer2 = null;
      }
    };

    // 切页或执行步骤上下文动作（进入编辑态、打开抽屉/弹窗等）
    const needsTabSwitch = Boolean(activeStep.tab && activeTabRef.current !== activeStep.tab);
    const hasStepAction = Boolean(activeStep.stepAction);
    const alreadyVisibleOnPage = !needsTabSwitch && Boolean(getVisibleTargetElement(activeStep.target));

    if (needsTabSwitch || hasStepAction) {
      if (!alreadyVisibleOnPage) {
        setTargetRectIfChanged(null);
      }
      onEnsureStepContextRef.current(activeStep);
    }

    const scheduleSettleMeasure = () => {
      cleanupSettleTimers();
      const remeasure = () => {
        if (cancelled) return;
        const fresh = getVisibleTargetElement(activeStep.target);
        if (fresh) {
          setTargetRectIfChanged(toSpotlightRect(fresh.getBoundingClientRect()));
        }
      };
      // 适配抽屉滑入 / 弹窗缩放动画（180ms + 360ms 二次微调）
      settleTimer1 = window.setTimeout(remeasure, 180);
      settleTimer2 = window.setTimeout(remeasure, 360);
    };

    const tryLockTarget = () => {
      if (cancelled || locked) return false;
      if (activeStep.tab && activeTabRef.current !== activeStep.tab) return false;
      const el = getVisibleTargetElement(activeStep.target);
      if (!el) return false;

      locked = true;
      hasShownAnyRef.current = true;
      cleanupWaiters();

      if (isClippedByViewportOrScrollAncestor(el)) {
        el.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
      }
      setTargetRectIfChanged(toSpotlightRect(el.getBoundingClientRect()));
      scheduleSettleMeasure();

      return true;
    };

    // 若目标已在当前页可见（如连续处于同一抽屉/编辑态中），直接锁定平滑过渡
    if (alreadyVisibleOnPage && tryLockTarget()) {
      return () => {
        cancelled = true;
        cleanupSettleTimers();
      };
    }

    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        tryLockTarget();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'data-tour'],
      });
    }

    pollTimer = window.setInterval(() => {
      tryLockTarget();
    }, POLL_INTERVAL_MS);

    timeoutTimer = window.setTimeout(() => {
      if (cancelled || locked) return;
      cleanupWaiters();
      skippedRef.current.add(currentIndex);

      const dir = navDirRef.current;
      const nextInDir = findStepInDir(currentIndex, dir);
      if (nextInDir !== null) {
        setCurrentIndex(nextInDir);
        return;
      }
      const fallbackOtherDir = findStepInDir(currentIndex, dir === 1 ? -1 : 1);
      if (fallbackOtherDir !== null && !hasShownAnyRef.current) {
        navDirRef.current = dir === 1 ? -1 : 1;
        setCurrentIndex(fallbackOtherDir);
        return;
      }
      if (hasShownAnyRef.current && dir === 1) {
        onCompleteRef.current();
      } else {
        onCloseRef.current();
      }
    }, WAIT_TIMEOUT_MS);

    // 下一帧即尝试一次，缩短切页/开弹窗感知延迟
    const rafId = window.requestAnimationFrame(() => {
      tryLockTarget();
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      cleanupWaiters();
      cleanupSettleTimers();
    };
  }, [isOpen, currentIndex, activeStep, findStepInDir, clearClickTimer, setTargetRectIfChanged]);

  // 穿透点击监听：不阻断原目标事件，按 interactionMode 决定自动推进或结束导览
  useEffect(() => {
    if (!isOpen || !activeStep || !hasTarget) return;
    const mode = activeStep.interactionMode || 'info';
    if (mode === 'info') return;

    const onDocClick = (e: MouseEvent) => {
      const clickedNode = e.target as Node | null;
      if (!clickedNode) return;
      if (cardRef.current && cardRef.current.contains(clickedNode)) return;
      const el = getVisibleTargetElement(activeStep.target);
      if (!el || !el.contains(clickedNode)) return;

      clearClickTimer();
      clickAdvanceTimerRef.current = window.setTimeout(() => {
        clickAdvanceTimerRef.current = null;
        if (mode === 'click-finish') {
          onCompleteRef.current();
        } else if (mode === 'click-next') {
          goNext();
        }
      }, CLICK_ADVANCE_DELAY_MS);
    };

    document.addEventListener('click', onDocClick, true);
    return () => {
      document.removeEventListener('click', onDocClick, true);
      clearClickTimer();
    };
  }, [isOpen, activeStep, hasTarget, goNext, clearClickTimer]);

  // 监听 resize / scroll 动态更新定位与视口尺寸
  useEffect(() => {
    if (!isOpen || !activeStep || !hasTarget) return;
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
      measureCurrentTarget();
    };
    const onScroll = () => {
      measureCurrentTarget();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [isOpen, activeStep, hasTarget, measureCurrentTarget]);

  // 动态测量气泡实际尺寸，防止窗口缩放或文字换行后溢出视口
  useLayoutEffect(() => {
    if (!isOpen || !activeStep || !hasTarget || !cardRef.current) return;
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
  }, [isOpen, activeStep, currentIndex, hasTarget, viewportSize]);

  // 键盘 Escape 退出导览
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearClickTimer();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, clearClickTimer]);

  if (!isOpen || !activeStep || typeof document === 'undefined') return null;

  // 切页或打开弹层等待目标挂载期间，显示轻量半透明过渡幕布避免闪烁
  if (!targetRect) {
    return createPortal(
      <div
        data-react-aria-top-layer="true"
        className="fixed inset-0 z-[60] rk-tour-scrim-piece pointer-events-none"
        aria-hidden="true"
      />,
      document.body
    );
  }

  const canGoPrev = findStepInDir(currentIndex, -1) !== null;
  const isLast = findStepInDir(currentIndex, 1) === null;
  const maxCardWidth = Math.min(368, viewportSize.width - VIEWPORT_MARGIN * 2);
  const pos = computeCardPosition(
    targetRect,
    Math.min(cardSize.width, maxCardWidth),
    cardSize.height,
    activeStep.placement || 'bottom'
  );
  const actionHint = getDefaultActionHint(activeStep);
  const bottomStart = targetRect.top + targetRect.height;
  const rightStart = targetRect.left + targetRect.width;

  return createPortal(
    <div
      data-react-aria-top-layer="true"
      role="dialog"
      aria-modal="false"
      aria-label={`${tourTitle}：${activeStep.title}`}
    >
      {/* 四边遮罩（Portal 到 body，z-[60] 位于 HeroUI Drawer/Modal z-50 之上，低于 Toast z-[100]） */}
      <div
        className="fixed left-0 right-0 top-0 z-[60] rk-tour-scrim-piece"
        style={{ height: Math.max(0, targetRect.top) }}
        aria-hidden="true"
      />
      <div
        className="fixed left-0 right-0 bottom-0 z-[60] rk-tour-scrim-piece"
        style={{ top: Math.max(0, bottomStart) }}
        aria-hidden="true"
      />
      <div
        className="fixed left-0 z-[60] rk-tour-scrim-piece"
        style={{
          top: targetRect.top,
          width: Math.max(0, targetRect.left),
          height: targetRect.height,
        }}
        aria-hidden="true"
      />
      <div
        className="fixed right-0 z-[60] rk-tour-scrim-piece"
        style={{
          top: targetRect.top,
          left: Math.max(0, rightStart),
          height: targetRect.height,
        }}
        aria-hidden="true"
      />

      {/* 目标脉冲高亮框（不拦截点击，确保高亮按钮/区域可直接操作） */}
      <div
        className="fixed z-[61] pointer-events-none rounded-[10px] border-2 border-sky-400 rk-tour-ring transition-all duration-200"
        style={{
          top: targetRect.top,
          left: targetRect.left,
          width: targetRect.width,
          height: targetRect.height,
        }}
      />

      {/* 气泡说明卡片 */}
      <div
        ref={cardRef}
        className="fixed z-[62] rounded-xl bg-slate-900 border border-slate-700 text-slate-100 shadow-2xl p-4 space-y-2.5 transition-[top,left] duration-200"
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
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-mono text-sky-400 truncate">{tourTitle}</span>
                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                  {currentIndex + 1} / {steps.length}
                </span>
                {activeStep.tab && (
                  <Chip
                    size="sm"
                    variant="flat"
                    color="primary"
                    className="h-4 px-1 text-[10px] leading-none"
                  >
                    {GUIDE_TAB_LABEL[activeStep.tab]}
                  </Chip>
                )}
              </div>
              <div className="text-xs font-bold text-slate-100 leading-snug mt-0.5">
                {activeStep.title}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              clearClickTimer();
              onClose();
            }}
            aria-label="退出导览"
            className="rk-guide-icon-btn p-0.5 rounded transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">{activeStep.description}</p>

        {actionHint && (
          <div className="flex items-start gap-1.5 rounded-lg bg-sky-500/10 border border-sky-500/25 px-2.5 py-1.5 text-[11px] text-sky-300 leading-snug">
            <MousePointerClick className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
            <span>{actionHint}</span>
          </div>
        )}

        {/* 步骤进度点 + 操作按钮 */}
        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800">
          <div className="flex items-center gap-1 flex-wrap max-w-[110px]">
            {steps.map((s, idx) => (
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
              onPress={() => {
                clearClickTimer();
                onClose();
              }}
            >
              跳过
            </Button>
            {canGoPrev && (
              <Button
                size="sm"
                variant="flat"
                className="h-7 min-w-0 px-2.5 text-xs bg-slate-800 text-slate-200 border border-slate-700"
                startContent={<ChevronLeft className="w-3.5 h-3.5" />}
                onPress={goPrev}
              >
                上一步
              </Button>
            )}
            <Button
              size="sm"
              color="primary"
              className="h-7 min-w-0 px-3 text-xs font-medium"
              endContent={!isLast ? <ChevronRight className="w-3.5 h-3.5" /> : undefined}
              onPress={goNext}
            >
              {isLast ? '完成' : '下一步'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
