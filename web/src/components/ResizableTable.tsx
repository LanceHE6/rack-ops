import React, { useEffect, useRef } from 'react';
import { Table, TableProps } from '@heroui/react';

export interface ResizableTableProps extends TableProps {
  /** 用于持久化列宽的标识；缺省时回退到 aria-label */
  storageKey?: string;
}

const STORAGE_PREFIX = 'rackops:table-col-widths-v2:';

function fitWidthsToContainer(raw: number[], targetW: number, mins: number[]): number[] {
  const sum = raw.reduce((s, w) => s + w, 0);
  if (raw.length === 0 || targetW <= 0) return [...raw];
  if (Math.abs(sum - targetW) <= 1) return [...raw];

  const out = [...raw];
  if (sum < targetW) {
    const diff = targetW - sum;
    let added = 0;
    for (let k = 0; k < out.length; k++) {
      const add = k === out.length - 1 ? diff - added : Math.round((diff * out[k]) / Math.max(sum, 1));
      out[k] += add;
      added += add;
    }
    return out;
  }

  let excess = sum - targetW;
  const totalSlack = out.reduce((s, w, k) => s + Math.max(0, w - mins[k]), 0);
  if (totalSlack <= 0) {
    let used = 0;
    return out.map((w, k) => {
      const nw =
        k === out.length - 1
          ? Math.max(20, targetW - used)
          : Math.max(20, Math.floor((targetW * w) / Math.max(sum, 1)));
      used += nw;
      return nw;
    });
  }

  let reduced = 0;
  for (let k = 0; k < out.length; k++) {
    const slack = Math.max(0, out[k] - mins[k]);
    const cut =
      k === out.length - 1
        ? Math.min(slack, excess - reduced)
        : Math.min(slack, Math.round((excess * slack) / totalSlack));
    out[k] -= cut;
    reduced += cut;
  }

  let remain = excess - reduced;
  while (remain > 0) {
    let best = -1;
    for (let k = 0; k < out.length; k++) {
      if (out[k] > mins[k] && (best < 0 || out[k] > out[best])) best = k;
    }
    if (best < 0) break;
    const d = Math.min(remain, out[best] - mins[best]);
    out[best] -= d;
    remain -= d;
  }
  return out;
}

/**
 * 支持拖拽表头列间分隔手柄调整列宽、双击恢复默认宽度的 HeroUI Table 封装。
 * - 列间零和联动缩放，表格总宽始终锁定在容器（屏幕）宽度内，不出现横向撑破；
 * - 手柄挂载在外层滚动容器（wrapper）覆层上，兼容 HeroUI 虚拟化 Spacer 行并按比例持久化到 localStorage。
 */
export function ResizableTable({ storageKey, isHeaderSticky = true, classNames, ...props }: ResizableTableProps) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const ariaLabel = typeof props['aria-label'] === 'string' ? props['aria-label'] : '';
  const effectiveKey = storageKey || ariaLabel;
  const lsKey = effectiveKey ? `${STORAGE_PREFIX}${effectiveKey}` : '';

  useEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const wrapper = table.parentElement;
    if (!wrapper) return;

    if (getComputedStyle(wrapper).position === 'static') {
      wrapper.style.position = 'relative';
    }

    const layer = document.createElement('div');
    layer.className = 'rk-col-resizer-layer';
    layer.setAttribute('aria-hidden', 'true');
    wrapper.appendChild(layer);

    const getHeaderCells = (): HTMLTableCellElement[] => {
      const thead = table.querySelector('thead');
      if (!thead) return [];
      // HeroUI Table 会在 thead 末尾插入一个 aria-hidden 的空 Spacer <tr>，需取最后一个包含 <th> 的行
      const rows = Array.from(thead.querySelectorAll('tr'));
      for (let idx = rows.length - 1; idx >= 0; idx--) {
        const ths = Array.from(rows[idx].children).filter(
          (el): el is HTMLTableCellElement => el.tagName === 'TH'
        );
        if (ths.length > 0) return ths;
      }
      return [];
    };

    const getMaxTableWidth = (): number => {
      const cs = getComputedStyle(wrapper);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      return Math.max(240, Math.floor(wrapper.clientWidth - padX));
    };

    const getMinWidths = (ths: HTMLTableCellElement[], totalWidth: number): number[] => {
      const cap = Math.max(20, Math.floor(totalWidth / Math.max(ths.length, 1)));
      return ths.map((th) => Math.min(cap, th.textContent?.trim() ? 44 : 28));
    };

    const applyWidths = (widths: number[]) => {
      const ths = getHeaderCells();
      if (ths.length === 0 || ths.length !== widths.length) return;
      const total = widths.reduce((sum, w) => sum + w, 0) || 1;
      table.dataset.colResized = 'true';
      table.style.tableLayout = 'fixed';
      table.style.width = '100%';
      table.style.minWidth = '0';
      table.style.maxWidth = '100%';
      ths.forEach((th, idx) => {
        th.style.width = `${((widths[idx] / total) * 100).toFixed(4)}%`;
      });
    };

    const saveWidths = (widths: number[]) => {
      if (!lsKey) return;
      try {
        localStorage.setItem(lsKey, JSON.stringify(widths.map((w) => Math.round(w))));
      } catch {
        // 忽略隐私模式或配额异常
      }
    };

    const loadWidths = (expectedCount: number): number[] | null => {
      if (!lsKey || expectedCount <= 0) return null;
      try {
        const raw = localStorage.getItem(lsKey);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
          Array.isArray(parsed) &&
          parsed.length === expectedCount &&
          parsed.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 20)
        ) {
          return parsed;
        }
      } catch {
        // 忽略损坏缓存
      }
      return null;
    };

    let activeCleanup: (() => void) | null = null;
    let draggingIdx = -1;

    const positionHandles = () => {
      const ths = getHeaderCells();
      const handles = Array.from(layer.children) as HTMLElement[];
      if (ths.length <= 1 || handles.length !== ths.length - 1) return;

      const wrapRect = wrapper.getBoundingClientRect();
      const originX = wrapRect.left + wrapper.clientLeft - wrapper.scrollLeft;
      const originY = wrapRect.top + wrapper.clientTop - wrapper.scrollTop;

      for (let idx = 0; idx < handles.length; idx++) {
        const handle = handles[idx];
        const r = ths[idx].getBoundingClientRect();
        const left = r.right - originX - 7;
        const top = r.top - originY;
        handle.style.left = `${Math.round(left)}px`;
        handle.style.top = `${Math.round(top)}px`;
        handle.style.height = `${Math.max(24, Math.round(r.height))}px`;
        if (draggingIdx === idx) {
          handle.dataset.active = 'true';
        } else {
          delete handle.dataset.active;
        }
      }
    };

    const resetWidths = () => {
      delete table.dataset.colResized;
      table.style.tableLayout = '';
      table.style.width = '';
      table.style.minWidth = '';
      table.style.maxWidth = '';
      getHeaderCells().forEach((th) => {
        th.style.width = '';
      });
      if (lsKey) {
        try {
          localStorage.removeItem(lsKey);
        } catch {
          // 忽略存储异常
        }
      }
      requestAnimationFrame(positionHandles);
    };

    const rebuildHandles = (colCount: number) => {
      layer.innerHTML = '';
      const handleCount = Math.max(0, colCount - 1);
      for (let i = 0; i < handleCount; i++) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.tabIndex = -1;
        handle.className = 'rk-col-resizer';
        handle.title = '拖拽调整列宽，双击恢复默认';
        handle.setAttribute('aria-label', '调整列宽');

        handle.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        handle.addEventListener('dblclick', (e) => {
          e.preventDefault();
          e.stopPropagation();
          resetWidths();
        });

        handle.addEventListener('pointerdown', (e: PointerEvent) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();

          const ths = getHeaderCells();
          if (i < 0 || i >= ths.length - 1) return;

          const maxW = getMaxTableWidth();
          const mins = getMinWidths(ths, maxW);
          const measured = ths.map((cell) =>
            Math.max(20, Math.round(cell.getBoundingClientRect().width))
          );
          const baseWidths = fitWidthsToContainer(measured, maxW, mins);
          const startX = e.clientX;
          let latestWidths = [...baseWidths];

          draggingIdx = i;
          applyWidths(latestWidths);
          positionHandles();
          document.body.classList.add('rk-col-resizing');

          const onMove = (moveEv: PointerEvent) => {
            const delta = Math.round(moveEv.clientX - startX);
            const next = [...baseWidths];
            if (delta > 0) {
              // 向右拖：加宽第 i 列，并从右侧相邻列依次借取空间，保持总宽不超容器
              let taken = 0;
              for (let j = i + 1; j < next.length && taken < delta; j++) {
                const avail = Math.max(0, baseWidths[j] - mins[j]);
                const take = Math.min(avail, delta - taken);
                next[j] = baseWidths[j] - take;
                taken += take;
              }
              next[i] = baseWidths[i] + taken;
            } else if (delta < 0) {
              // 向左拖：缩窄第 i 列（不低于 minW），释出宽度给右侧相邻列
              const avail = Math.max(0, baseWidths[i] - mins[i]);
              const give = Math.min(avail, -delta);
              next[i] = baseWidths[i] - give;
              next[i + 1] = baseWidths[i + 1] + give;
            }
            latestWidths = next;
            applyWidths(latestWidths);
            positionHandles();
          };

          const finish = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', finish);
            draggingIdx = -1;
            document.body.classList.remove('rk-col-resizing');
            saveWidths(latestWidths);
            positionHandles();
            activeCleanup = null;
          };

          activeCleanup?.();
          activeCleanup = finish;
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', finish);
          window.addEventListener('pointercancel', finish);
        });

        layer.appendChild(handle);
      }
    };

    const syncAll = () => {
      const ths = getHeaderCells();
      if (ths.length === 0) {
        layer.innerHTML = '';
        return;
      }
      if (layer.children.length !== Math.max(0, ths.length - 1)) {
        rebuildHandles(ths.length);
      }
      if (table.dataset.colResized !== 'true') {
        const saved = loadWidths(ths.length);
        if (saved) {
          const maxW = getMaxTableWidth();
          const mins = getMinWidths(ths, maxW);
          applyWidths(fitWidthsToContainer(saved, maxW, mins));
        }
      }
      positionHandles();
    };

    syncAll();

    const mutationObserver = new MutationObserver(() => {
      syncAll();
    });
    mutationObserver.observe(table, { childList: true, subtree: true });

    const resizeObserver = new ResizeObserver(() => {
      positionHandles();
    });
    resizeObserver.observe(table);
    resizeObserver.observe(wrapper);

    let scrollRaf = 0;
    const onWrapperScroll = () => {
      if (scrollRaf) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        positionHandles();
      });
    };
    wrapper.addEventListener('scroll', onWrapperScroll, { passive: true });

    return () => {
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      wrapper.removeEventListener('scroll', onWrapperScroll);
      if (scrollRaf) window.cancelAnimationFrame(scrollRaf);
      activeCleanup?.();
      document.body.classList.remove('rk-col-resizing');
      layer.remove();
    };
  }, [lsKey]);

  const mergedClassNames = {
    ...classNames,
    wrapper: classNames?.wrapper
      ? classNames.wrapper.includes('rk-table-wrapper')
        ? classNames.wrapper
        : `rk-table-wrapper ${classNames.wrapper}`
      : 'rk-table-wrapper',
  };

  return <Table ref={tableRef} isHeaderSticky={isHeaderSticky} classNames={mergedClassNames} {...props} />;
}
