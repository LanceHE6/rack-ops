import React, { createContext, useCallback, useContext, useState } from 'react';
import { Spinner } from '@heroui/react';

interface FullScreenLoadingContextValue {
  isRefreshing: boolean;
  runWithLoading: <T>(task: () => Promise<T>, label?: string) => Promise<T>;
}

const FullScreenLoadingContext = createContext<FullScreenLoadingContextValue>({
  isRefreshing: false,
  runWithLoading: (task) => task(),
});

export function useFullScreenLoading() {
  return useContext(FullScreenLoadingContext);
}

/** 全局全屏加载遮罩 Provider：供各页面「刷新」按钮触发统一全屏 Loading 反馈 */
export function FullScreenLoadingProvider({ children }: { children: React.ReactNode }) {
  const [count, setCount] = useState(0);
  const [label, setLabel] = useState('正在刷新数据...');

  const runWithLoading = useCallback(
    async <T,>(task: () => Promise<T>, nextLabel = '正在刷新数据...'): Promise<T> => {
      setLabel(nextLabel);
      setCount((c) => c + 1);
      const startedAt = Date.now();
      try {
        return await task();
      } finally {
        const elapsed = Date.now() - startedAt;
        if (elapsed < 320) {
          await new Promise((resolve) => setTimeout(resolve, 320 - elapsed));
        }
        setCount((c) => Math.max(0, c - 1));
      }
    },
    []
  );

  const visible = count > 0;

  return (
    <FullScreenLoadingContext.Provider value={{ isRefreshing: visible, runWithLoading }}>
      {children}
      {visible && (
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          className="rk-fullscreen-backdrop fixed inset-0 z-[9999] flex items-center justify-center"
        >
          <div className="flex items-center gap-3 rounded-2xl border border-slate-700/80 bg-slate-900/95 px-6 py-4 shadow-2xl">
            <Spinner size="md" color="primary" />
            <span className="text-sm font-medium text-slate-100">{label}</span>
          </div>
        </div>
      )}
    </FullScreenLoadingContext.Provider>
  );
}
