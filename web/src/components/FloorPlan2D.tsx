import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import {
  Plus,
  X,
  GripVertical,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ChevronRight,
  Server,
  EthernetPort,
  Database,
  Cpu,
  Thermometer,
  Wind,
  Zap,
} from 'lucide-react';
import { RoomRow, Rack, Device, Role } from '../types';
import { formatPowerWatts } from '../utils/power';
import { ConfirmDialog } from './ConfirmDialog';

// 网格：1 格 = 1 个机柜位。编辑模式严格吸附整格
const UNIT = 132;
const RACK_W = 1.0;
const RACK_D = 2.0;
const RACK_SPACING = 1.0;
const ROW_PAD = 0.5;
const RACK_INSET = 5;
const FLOOR_MARGIN = 1.6;

interface Props {
  rows: RoomRow[];
  userRole: Role;
  canEditTopology?: boolean;
  editMode: boolean;
  highlightRackId: number | null;
  devicesByRack: Record<number, Device[]>;
  allocTempId: () => number;
  onOpenRack: (rack: Rack) => void;
  onOpenRow: (row: RoomRow) => void;
  onDraftChange: (rows: RoomRow[]) => void;
  onAddRow: () => void;
}

interface DragSession {
  kind: 'rack' | 'row' | 'pan';
  id: number;
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  moved: boolean;
  row?: RoomRow;
  latestX?: number;
  latestY?: number;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function rowLocalBounds(row: RoomRow): Bounds {
  const racks = row.racks || [];
  if (racks.length === 0) {
    return { minX: 0, minY: 0, maxX: RACK_W, maxY: RACK_D };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of racks) {
    minX = Math.min(minX, r.rel_x);
    minY = Math.min(minY, r.rel_y);
    maxX = Math.max(maxX, r.rel_x + RACK_W);
    maxY = Math.max(maxY, r.rel_y + RACK_D);
  }
  return { minX, minY, maxX, maxY };
}

function computeFloorBounds(rows: RoomRow[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const row of rows) {
    const lb = rowLocalBounds(row);
    minX = Math.min(minX, row.pos_x + lb.minX - ROW_PAD);
    minY = Math.min(minY, row.pos_y + lb.minY - ROW_PAD);
    maxX = Math.max(maxX, row.pos_x + lb.maxX + ROW_PAD);
    maxY = Math.max(maxY, row.pos_y + lb.maxY + ROW_PAD);
  }
  if (!isFinite(minX)) {
    minX = 0; minY = 0; maxX = 6; maxY = 5;
  }
  return {
    minX: minX - FLOOR_MARGIN,
    minY: minY - FLOOR_MARGIN,
    maxX: maxX + FLOOR_MARGIN,
    maxY: maxY + FLOOR_MARGIN,
  };
}

// 默认缩放只看机柜实际占位，四周留一点边距，避免机房留白把视图缩得很小
function computeRackBounds(rows: RoomRow[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const row of rows) {
    for (const rk of row.racks || []) {
      minX = Math.min(minX, row.pos_x + rk.rel_x);
      minY = Math.min(minY, row.pos_y + rk.rel_y);
      maxX = Math.max(maxX, row.pos_x + rk.rel_x + RACK_W);
      maxY = Math.max(maxY, row.pos_y + rk.rel_y + RACK_D);
    }
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 4, maxY: 3 };
  const pad = 0.5;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const snapGrid = (v: number) => Math.round(v);

function healthColor(state: string | undefined, light: boolean) {
  const s = getPaletteTokens(light ? 'light' : 'dark').statusColors;
  switch (state) {
    case 'critical': return s.critical;
    case 'warning': return s.warning;
    case 'ok': return s.ok;
    default: return s.unknown;
  }
}

import { useTheme } from '../useTheme';
import { getPaletteTokens } from '../styles/tokens';

export function FloorPlan2D({
  rows,
  userRole,
  canEditTopology,
  editMode,
  highlightRackId,
  devicesByRack,
  allocTempId,
  onOpenRack,
  onOpenRow,
  onDraftChange,
  onAddRow,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [localRows, setLocalRows] = useState<RoomRow[]>(rows);
  const [scale, setScale] = useState(0.9);
  const [offset, setOffset] = useState({ x: 60, y: 60 });
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ device: Device; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'rack' | 'row'; id: number; label: string } | null>(null);

  const dragRef = useRef<DragSession | null>(null);
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  const fittedRef = useRef(false);
  const localRowsRef = useRef(localRows);
  scaleRef.current = scale;
  offsetRef.current = offset;
  localRowsRef.current = localRows;

  useEffect(() => {
    if (!dragRef.current) setLocalRows(rows);
  }, [rows]);

  const bounds = computeFloorBounds(localRows);
  const worldW = (bounds.maxX - bounds.minX) * UNIT;
  const worldH = (bounds.maxY - bounds.minY) * UNIT;

  // 限制画布平移与缩放后的偏移范围，防止无限滑动导致内容脱离视口
  const clampOffset = (next: { x: number; y: number }, s: number, useRows?: RoomRow[]) => {
    const el = containerRef.current;
    if (!el) return next;
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return next;
    const floor = computeFloorBounds(useRows || localRowsRef.current);
    const w = (floor.maxX - floor.minX) * UNIT * s;
    const h = (floor.maxY - floor.minY) * UNIT * s;
    const pad = 120;
    const minX = Math.min(rect.width - w - pad, pad);
    const maxX = Math.max(rect.width - w - pad, pad);
    const minY = Math.min(rect.height - h - pad, pad);
    const maxY = Math.max(rect.height - h - pad, pad);
    return {
      x: clamp(next.x, minX, maxX),
      y: clamp(next.y, minY, maxY),
    };
  };

  const applyZoom = (factor: number) => {
    const el = containerRef.current;
    const old = scaleRef.current;
    const next = clamp(old * factor, 0.3, 2.6);
    if (!el) {
      setScale(next);
      return;
    }
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const off = offsetRef.current;
    setScale(next);
    setOffset(
      clampOffset(
        { x: cx - ((cx - off.x) / old) * next, y: cy - ((cy - off.y) / old) * next },
        next
      )
    );
  };

  const fitView = (useRows?: RoomRow[]) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const b = computeRackBounds(useRows || localRowsRef.current);
    const w = (b.maxX - b.minX) * UNIT;
    const h = (b.maxY - b.minY) * UNIT;
    // 为顶部机排标签（zy - 14）与底部图例/缩放条预留留白，确保默认适配不贴边不遮挡
    const padX = 64;
    const padTop = 56;
    const padBottom = 60;
    const availW = Math.max(80, rect.width - padX * 2);
    const availH = Math.max(80, rect.height - padTop - padBottom);
    const s = clamp(Math.min(availW / w, availH / h), 0.3, 2.2);
    setScale(s);
    // 以机柜包围盒为中心；容器与世界共用 computeFloorBounds 原点，Y 轴居中于安全可视带
    const floor = computeFloorBounds(useRows || localRowsRef.current);
    const centerX = rect.width / 2;
    const centerY = padTop + availH / 2;
    setOffset({
      x: centerX - ((b.minX + b.maxX) / 2 - floor.minX) * UNIT * s,
      y: centerY - ((b.minY + b.maxY) / 2 - floor.minY) * UNIT * s,
    });
  };

  useEffect(() => {
    if (fittedRef.current || rows.length === 0) return;
    let cancelled = false;
    const tryFit = (attempt: number) => {
      if (cancelled) return;
      const el = containerRef.current;
      if (el && el.getBoundingClientRect().height > 80) {
        fittedRef.current = true;
        fitView(rows);
        return;
      }
      if (attempt < 10) setTimeout(() => tryFit(attempt + 1), 60);
    };
    tryFit(0);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!fittedRef.current && localRowsRef.current.length > 0 && el.getBoundingClientRect().height > 80) {
        fittedRef.current = true;
        fitView();
      } else if (fittedRef.current) {
        setOffset((prev) => clampOffset(prev, scaleRef.current));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 滚轮缩放（以光标为中心）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const old = scaleRef.current;
      const next = clamp(old * (e.deltaY < 0 ? 1.12 : 0.89), 0.3, 2.6);
      const off = offsetRef.current;
      setScale(next);
      setOffset(
        clampOffset(
          { x: cx - ((cx - off.x) / old) * next, y: cy - ((cy - off.y) / old) * next },
          next
        )
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // 拖拽（机柜 / 机排 / 画布平移），松手吸附整格并提交草稿
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const s = dragRef.current;
      if (!s) return;
      const dxScreen = e.clientX - s.startClientX;
      const dyScreen = e.clientY - s.startClientY;
      if (Math.hypot(dxScreen, dyScreen) > 4) s.moved = true;
      if (s.kind === 'pan') {
        setOffset(clampOffset({ x: s.origX + dxScreen, y: s.origY + dyScreen }, scaleRef.current));
        return;
      }
      const dx = dxScreen / scaleRef.current / UNIT;
      const dy = dyScreen / scaleRef.current / UNIT;
      const nx = s.origX + dx;
      const ny = s.origY + dy;
      s.latestX = nx;
      s.latestY = ny;
      // 吸附预览：显示落点所在的标准网格单元（机柜拖拽支持跨排落入其他机排）
      if (s.kind === 'rack' && s.row) {
        const wx = s.row.pos_x + nx;
        const wy = s.row.pos_y + ny;
        const target = localRowsRef.current.find((r) => {
          if (r.id === s.row!.id) return false;
          const lb = rowLocalBounds(r);
          return (
            wx + RACK_W / 2 >= r.pos_x + lb.minX - 0.8 &&
            wx + RACK_W / 2 <= r.pos_x + lb.maxX + 0.8 &&
            wy + RACK_D / 2 >= r.pos_y + lb.minY - 0.8 &&
            wy + RACK_D / 2 <= r.pos_y + lb.maxY + 0.8
          );
        }) || s.row;
        const snX = snapGrid(wx - target.pos_x);
        const snY = snapGrid(wy - target.pos_y);
        setPreview({ x: target.pos_x - s.row.pos_x + snX, y: target.pos_y - s.row.pos_y + snY, w: RACK_W, h: RACK_D });
      } else if (s.kind === 'row' && s.row) {
        const lb = rowLocalBounds(s.row);
        setPreview({
          x: snapGrid(nx) + lb.minX - ROW_PAD,
          y: snapGrid(ny) + lb.minY - ROW_PAD,
          w: lb.maxX - lb.minX + ROW_PAD * 2,
          h: lb.maxY - lb.minY + ROW_PAD * 2,
        });
      }
      setLocalRows((prev) =>
        prev.map((row) => {
          if (s.kind === 'row' && row.id === s.id) return { ...row, pos_x: nx, pos_y: ny };
          if (s.kind === 'rack' && row.id === s.row?.id) {
            return {
              ...row,
              racks: (row.racks || []).map((rk) => (rk.id === s.id ? { ...rk, rel_x: nx, rel_y: ny } : rk)),
            };
          }
          return row;
        })
      );
    };

    const onUp = () => {
      const s = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      setPreview(null);
      if (!s) return;
      if (s.kind === 'pan') return;

      if (!s.moved) {
        if (s.kind === 'row' && s.row && !editMode) onOpenRow(s.row);
        return;
      }

      const base = localRowsRef.current;
      let next: RoomRow[];
      if (s.kind === 'rack' && s.row) {
        const latestRelX = s.latestX !== undefined ? s.latestX : s.origX;
        const latestRelY = s.latestY !== undefined ? s.latestY : s.origY;
        const wx = s.row.pos_x + latestRelX;
        const wy = s.row.pos_y + latestRelY;
        const targetRow = base.find((r) => {
          if (r.id === s.row!.id) return false;
          const lb = rowLocalBounds(r);
          return (
            wx + RACK_W / 2 >= r.pos_x + lb.minX - 0.8 &&
            wx + RACK_W / 2 <= r.pos_x + lb.maxX + 0.8 &&
            wy + RACK_D / 2 >= r.pos_y + lb.minY - 0.8 &&
            wy + RACK_D / 2 <= r.pos_y + lb.maxY + 0.8
          );
        }) || s.row;
        const newRelX = snapGrid(wx - targetRow.pos_x);
        const newRelY = snapGrid(wy - targetRow.pos_y);
        if (targetRow.id === s.row.id) {
          next = base.map((row) =>
            row.id === s.row!.id
              ? { ...row, racks: (row.racks || []).map((rk) => (rk.id === s.id ? { ...rk, rel_x: newRelX, rel_y: newRelY } : rk)) }
              : row
          );
        } else {
          const movedRack = (base.find((r) => r.id === s.row!.id)?.racks || []).find((rk) => rk.id === s.id);
          next = base.map((row) => {
            if (row.id === s.row!.id) {
              return { ...row, racks: (row.racks || []).filter((rk) => rk.id !== s.id) };
            }
            if (row.id === targetRow.id && movedRack) {
              return { ...row, racks: [...(row.racks || []), { ...movedRack, row_id: targetRow.id, rel_x: newRelX, rel_y: newRelY }] };
            }
            return row;
          });
        }
      } else {
        const snappedX = s.latestX !== undefined ? snapGrid(s.latestX) : s.origX;
        const snappedY = s.latestY !== undefined ? snapGrid(s.latestY) : s.origY;
        next = base.map((row) =>
          s.kind === 'row' && row.id === s.id ? { ...row, pos_x: snappedX, pos_y: snappedY } : row
        );
      }
      setLocalRows(next);
      onDraftChange(next);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging, editMode]);

  const beginDrag = (e: React.PointerEvent, session: Omit<DragSession, 'startClientX' | 'startClientY' | 'moved'>) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { ...session, startClientX: e.clientX, startClientY: e.clientY, moved: false };
    setDragging(true);
  };

  const startPan = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = {
      kind: 'pan',
      id: 0,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: offsetRef.current.x,
      origY: offsetRef.current.y,
      moved: false,
    };
    setDragging(true);
  };

  // 编辑模式：在草稿中追加一个机柜（不落库）
  const addRackDraft = (row: RoomRow) => {
    const racks = row.racks || [];
    const maxRelX = racks.length ? Math.max(...racks.map((r) => r.rel_x)) : -RACK_SPACING;
    const nextCol = racks.length ? Math.max(...racks.map((r) => r.col_index)) + 1 : 1;
    const colStr = String(nextCol).padStart(2, '0');
    const tempRack: Rack = {
      id: allocTempId(),
      row_id: row.id,
      col_index: nextCol,
      code: `${row.prefix}${colStr}`,
      name: `${row.name}-${colStr}`,
      total_u: row.default_u_height || 42,
      description: '',
      rel_x: maxRelX + RACK_SPACING,
      rel_y: 0,
      created_at: '',
      updated_at: '',
      devices: [],
    };
    const next = localRowsRef.current.map((r) => (r.id === row.id ? { ...r, racks: [...(r.racks || []), tempRack] } : r));
    setLocalRows(next);
    onDraftChange(next);
  };

  const doDelete = () => {
    if (!confirm) return;
    const target = confirm;
    setConfirm(null);
    const base = localRowsRef.current;
    let next: RoomRow[] = [];
    if (target.kind === 'rack') {
      next = base.map((r) => ({ ...r, racks: (r.racks || []).filter((rk) => rk.id !== target.id) }));
    } else {
      next = base.filter((r) => r.id !== target.id);
    }
    setLocalRows(next);
    onDraftChange(next);
  };

  const theme = useTheme();
  const light = theme === 'light';
  const palette = getPaletteTokens(theme);

  const px = (x: number) => (x - bounds.minX) * UNIT;
  const py = (y: number) => (y - bounds.minY) * UNIT;

  // 全屏纯点阵背景（无实线方格）
  const gridStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-canvas)',
    backgroundImage: 'radial-gradient(var(--grid-line) 1px, transparent 1px)',
    backgroundSize: '24px 24px',
  };

  return (
    <div className={`w-full h-full flex flex-col overflow-hidden ${dragging ? 'dragging' : ''}`}>
      {/* 编辑模式独立流式提示栏：与画布上下分离，彻底避免与机排标签重叠遮挡 */}
      {editMode && (
        <div className="shrink-0 px-4 py-2 rk-floor-edit-banner flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs leading-relaxed">
            编辑模式：拖拽机柜或机排调整位置，点击虚线框添加机柜，完成后点击「保存修改」生效
          </span>
          {(canEditTopology ?? userRole === 'admin') && (
            <Button
              size="sm"
              color="primary"
              variant="flat"
              data-tour="edit-add-row"
              startContent={<Plus className="w-4 h-4" />}
              onPress={onAddRow}
              className="text-xs h-7 shrink-0"
            >
              新增机排
            </Button>
          )}
        </div>
      )}

      <div
        ref={containerRef}
        data-floor-container="1"
        className="floor-surface relative flex-1 min-h-0 w-full overflow-hidden border-0"
        style={{ ...gridStyle, border: 'none', cursor: dragging ? 'grabbing' : editMode ? 'default' : 'grab' }}
        onPointerDown={startPan}
      >
      {/* 机柜/机排层 */}
      <div
        className="absolute top-0 left-0"
        style={{
          width: worldW,
          height: worldH,
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          transformOrigin: '0 0',
        }}
      >
        {/* 机房范围轮廓 */}
        <div className="absolute inset-0 rounded-2xl border border-sky-500/25 pointer-events-none" />

        {(() => {
          const anchorRow = localRows.find((r) => (r.racks?.length || 0) > 0) || localRows[0];
          const anchorRowId = anchorRow?.id ?? null;
          const anchorRackId = anchorRow?.racks?.[0]?.id ?? null;

          return localRows.map((row) => {
          const lb = rowLocalBounds(row);
          const zx = px(row.pos_x + lb.minX - ROW_PAD);
          const zy = py(row.pos_y + lb.minY - ROW_PAD);
          const zw = (lb.maxX - lb.minX + ROW_PAD * 2) * UNIT;
          const zh = (lb.maxY - lb.minY + ROW_PAD * 2) * UNIT;
          const racks = row.racks || [];
          const maxRelX = racks.length ? Math.max(...racks.map((r) => r.rel_x)) : -RACK_SPACING;
          const isAnchorRow = row.id === anchorRowId;

          return (
            <div key={row.id}>
              <div
                className="absolute rounded-xl border border-dashed border-sky-500/30 bg-sky-500/[0.03]"
                style={{ left: zx, top: zy, width: zw, height: zh, pointerEvents: 'none' }}
              />
              <div
                data-row-label={row.name}
                data-row-id={row.id}
                data-tour={editMode && isAnchorRow ? 'edit-row-label' : undefined}
                className={`absolute z-10 flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-lg border text-xs font-semibold select-none ${
                  editMode
                    ? 'border-[var(--accent-primary)] cursor-grab'
                    : 'bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--text-primary)] cursor-pointer rk-sel-hover'
                }`}
                style={{
                  left: zx + 8,
                  top: zy - 14,
                  pointerEvents: 'auto',
                  boxShadow: 'var(--card-shadow)',
                  ...(editMode
                    ? {
                        backgroundColor: 'var(--bg-card)',
                        backgroundImage: 'linear-gradient(var(--accent-soft), var(--accent-soft))',
                        color: light ? '#1D4ED8' : '#93C5FD',
                      }
                    : {}),
                }}
                onPointerDown={
                  editMode
                    ? (e) => beginDrag(e, { kind: 'row', id: row.id, origX: row.pos_x, origY: row.pos_y, row })
                    : undefined
                }
                onClick={!editMode ? () => onOpenRow(row) : undefined}
              >
                {editMode && <GripVertical className="w-3.5 h-3.5 opacity-70" />}
                <span>{row.name}</span>
                <span className="font-normal opacity-70">{racks.length} 柜</span>
                {!editMode && <ChevronRight className="w-3.5 h-3.5 opacity-70" />}
                {editMode && (
                  <button
                    className="ml-1 p-0.5 rounded hover:bg-red-500/30 text-red-300"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirm({ kind: 'row', id: row.id, label: row.name });
                    }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* 机柜正面朝向标记：细条画在机柜正面对的边上（跟随机排设置） */}
              {!editMode && racks.length > 0 && (() => {
                const minX = Math.min(...racks.map((r) => r.rel_x));
                const maxX = Math.max(...racks.map((r) => r.rel_x)) + RACK_W;
                const fd = row.front_dir || 'up';
                const isVertical = fd === 'left' || fd === 'right';
                const style: React.CSSProperties = isVertical
                  ? { left: px(row.pos_x + (fd === 'left' ? minX : maxX)) - 3, top: py(row.pos_y), width: 6, height: RACK_D * UNIT }
                  : { left: px(row.pos_x + minX), top: py(row.pos_y + (fd === 'up' ? 0 : RACK_D)) - 3, width: (maxX - minX) * UNIT, height: 6 };
                const label = { up: '正面朝上', down: '正面朝下', left: '正面朝左', right: '正面朝右' }[fd] || '';
                return (
                  <div
                    className="absolute rounded-full bg-sky-400/85"
                    style={{ ...style, pointerEvents: 'none' }}
                    title={`机柜正面朝向：${label}`}
                  />
                );
              })()}

              {racks.map((rack) => {
                const isHighlight = rack.id === highlightRackId;
                const used = rack.used_u || 0;
                const total = rack.total_u || 42;
                const pct = Math.min(100, Math.round((used / total) * 100));
                const devs = devicesByRack[rack.id] || rack.devices || [];
                // 进风口温度取柜内设备上报值的最高一处；红色闪烁灯代表柜内存在严重健康态设备
                let inletTemp = 0;
                let criticalCount = 0;
                let warningCount = 0;
                let offlineCount = 0;
                for (const d of devs) {
                  const iv = d.telemetry?.inlet_temp_c;
                  if (iv != null && iv > 0) inletTemp = Math.max(inletTemp, iv);
                  const h = d.telemetry?.health_status;
                  if (h === 'critical') criticalCount += 1;
                  else if (h === 'warning') warningCount += 1;
                  if (d.telemetry?.online_status === 'offline') offlineCount += 1;
                }
                const healthStateText =
                  rack.health_state === 'critical'
                    ? `严重告警：${criticalCount} 台设备状态严重`
                    : rack.health_state === 'warning'
                    ? `告警：${warningCount} 台设备状态预警`
                    : rack.health_state === 'ok'
                    ? '全部已采集设备健康'
                    : '暂无采集数据';
                const healthTitle = `${healthStateText}${offlineCount > 0 ? `，${offlineCount} 台离线` : ''}`;
                const isCritical = rack.health_state === 'critical';
                const isWarning = rack.health_state === 'warning';
                const alarmClass = isCritical
                  ? 'rack-alarm-critical'
                  : isWarning
                  ? 'rack-alarm-warning'
                  : '';
                const isAnchorRack = rack.id === anchorRackId;
                return (
                  <div
                    key={rack.id}
                    data-rack={rack.code}
                    data-rack-id={rack.id}
                    data-tour={isAnchorRack ? (editMode ? 'edit-rack-card' : 'first-rack-card') : undefined}
                    className="absolute"
                    style={{
                      left: px(row.pos_x + rack.rel_x),
                      top: py(row.pos_y + rack.rel_y),
                      width: RACK_W * UNIT,
                      height: RACK_D * UNIT,
                      pointerEvents: 'auto',
                      cursor: editMode ? 'grab' : 'pointer',
                    }}
                    onPointerDown={
                      editMode
                        ? (e) => beginDrag(e, { kind: 'rack', id: rack.id, origX: rack.rel_x, origY: rack.rel_y, row })
                        : undefined
                    }
                    onClick={!editMode ? () => onOpenRack(rack) : undefined}
                  >
                    {/* 卡片使用纯净平底 bg-card + default 1px 边 + card-shadow */}
                    <div
                      className={`rk-rack-card absolute rounded-lg border overflow-hidden ${
                        isHighlight
                          ? 'rack-highlight border-[var(--accent-primary)]'
                          : alarmClass || 'border-[var(--border-default)]'
                      } ${
                        !alarmClass && (editMode ? 'hover:border-[var(--accent-primary)]' : 'hover:border-[var(--accent-primary)]')
                      } ${rack.id < 0 ? 'ring-1 ring-[var(--accent-primary)]' : ''}`}
                      style={{
                        position: 'absolute',
                        inset: RACK_INSET,
                        background: 'var(--bg-card)',
                        boxShadow: isHighlight || alarmClass ? undefined : 'var(--card-shadow)',
                      }}
                    >
                      {(isCritical || isWarning) && (
                        <div
                          className="absolute inset-x-0 top-0 h-[2px]"
                          style={{
                            backgroundColor: isCritical ? 'var(--status-danger)' : 'var(--status-warn)',
                          }}
                        />
                      )}
                      <div className="relative h-full flex flex-col justify-between p-2 pr-4 pt-3">
                        <div className="flex items-start justify-between gap-1">
                          <span className="font-mono text-sm font-bold text-[var(--text-primary)]">{rack.code}</span>
                          <span
                            title={healthTitle}
                            className={`w-2 h-2 rounded-full mt-1 shrink-0 ${rack.health_state === 'critical' ? 'led-critical' : ''}`}
                            style={{ background: healthColor(rack.health_state, light) }}
                          />
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)] truncate">{rack.name}</div>
                        <div className="space-y-1">
                          {rack.max_temp != null && (
                            <div
                              className="flex items-center gap-1 text-[10px] font-mono text-[var(--text-secondary)]"
                              title={`设备最高传感器温度 ${Math.round(rack.max_temp)}°C（取柜内所有温度传感器读数的最大值，非环境温度）`}
                            >
                              <Thermometer className="w-2.5 h-2.5" style={{ color: 'var(--status-warn)' }} />
                              <span className="text-[9px] text-[var(--text-muted)]">最高</span>
                              {Math.round(rack.max_temp)}°C
                            </div>
                          )}
                          {inletTemp > 0 && (
                            <div
                              className="flex items-center gap-1 text-[9px] font-mono text-[var(--text-secondary)]"
                              title="进风口温度（设备进风传感器读数，取柜内最高一处）"
                            >
                              <Wind className="w-2.5 h-2.5 text-[var(--text-muted)]" />
                              进风 {Math.round(inletTemp)}°C
                            </div>
                          )}
                          <div
                            className={`flex items-center gap-1 text-[10px] font-mono min-w-0 ${
                              rack.power_device_count && rack.power_device_count > 0
                                ? 'text-[var(--text-secondary)]'
                                : 'text-[var(--text-muted)]'
                            }`}
                            title={
                              rack.power_device_count && rack.power_device_count > 0
                                ? `已统计 ${rack.power_device_count} 台设备功耗`
                                : '暂无功耗数据'
                            }
                          >
                            <Zap
                              className="w-2.5 h-2.5 shrink-0"
                              style={{ color: rack.power_device_count && rack.power_device_count > 0 ? 'var(--accent-primary)' : undefined }}
                            />
                            <span className="truncate">{formatPowerWatts(rack.total_power_watts)}</span>
                          </div>
                          <div className="flex justify-between text-[9px] font-mono text-[var(--text-secondary)]">
                            <span>{used}/{total}U</span>
                            <span>{devs.length > 0 ? `${devs.length} 台` : ''}</span>
                          </div>
                          <div className="h-1 rounded-full bg-[var(--bg-slot)] overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${pct}%`,
                                background: pct > 80 ? 'var(--status-warn)' : pct > 50 ? 'var(--accent-primary)' : 'var(--status-idle)',
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      {/* 竖向设备示意（机柜视图缩小版）：按真实 U 位自下而上排布，悬停显示概略信息 */}
                      <div
                        className="rk-rack-slot-bg absolute right-1.5 w-3 rounded-sm bg-[var(--bg-slot)] border border-[var(--border-subtle)] overflow-hidden"
                        style={{ top: '22%', bottom: '28%', pointerEvents: 'auto' }}
                        onMouseLeave={() => setHoverInfo(null)}
                      >
                        {devs.map((d) => (
                          <div
                            key={d.id}
                            className="absolute left-0 w-full hover:brightness-150"
                            style={{
                              bottom: `${(((d.start_u - 1) / total) * 100).toFixed(2)}%`,
                              height: `${Math.max((d.u_height / total) * 100, 3).toFixed(2)}%`,
                              minHeight: 4,
                              background: palette.typeAccents[d.type as keyof typeof palette.typeAccents] || palette.typeAccents.other,
                              opacity: d.telemetry?.online_status === 'offline' ? 0.45 : 0.95,
                            }}
                            onMouseEnter={(e) => {
                              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              const cont = containerRef.current?.getBoundingClientRect();
                              if (!cont) return;
                              setHoverInfo({
                                device: d,
                                x: Math.min(r.right - cont.left + 8, cont.width - 230),
                                y: Math.min(Math.max(r.top - cont.top - 10, 8), cont.height - 130),
                              });
                            }}
                          />
                        ))}
                        {devs.length === 0 && (
                          <span className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[7px] text-[var(--text-muted)]">
                            空
                          </span>
                        )}
                      </div>
                    </div>
                    {editMode && (
                      <button
                        data-tour={isAnchorRack ? 'edit-delete-rack' : undefined}
                        className="absolute top-1 right-1 p-0.5 rounded bg-red-500/20 border border-red-500/40 text-red-300 hover:bg-red-500/25"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirm({ kind: 'rack', id: rack.id, label: rack.code });
                        }}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}

              {editMode && (
                <div
                  data-tour={isAnchorRow ? 'edit-add-rack' : undefined}
                  className="absolute rounded-lg border-2 border-dashed border-emerald-500/40 bg-emerald-500/[0.05] flex flex-col items-center justify-center gap-1 cursor-pointer hover:bg-emerald-500/15 hover:border-emerald-400/70 transition-colors"
                  style={{
                    left: px(row.pos_x + maxRelX + RACK_SPACING) + RACK_INSET,
                    top: py(row.pos_y) + RACK_INSET,
                    width: RACK_W * UNIT - RACK_INSET * 2,
                    height: RACK_D * UNIT - RACK_INSET * 2,
                    pointerEvents: 'auto',
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => addRackDraft(row)}
                >
                  <Plus className="w-5 h-5 text-emerald-400" />
                  <span className="text-[10px] text-emerald-300 font-medium">添加机柜</span>
                </div>
              )}
            </div>
          );
          });
        })()}

        {/* 拖拽吸附落点预览 */}
        {preview && (
          <div
            className="absolute rounded-lg border-2 border-dashed border-amber-400/70 bg-amber-400/[0.06] pointer-events-none"
            style={{ left: px(preview.x), top: py(preview.y), width: preview.w * UNIT, height: preview.h * UNIT }}
          />
        )}
      </div>

      <div
        className="rk-toolbar absolute bottom-3 left-4 flex items-center gap-3 px-3 py-1.5 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)] pointer-events-none"
        style={{ boxShadow: 'var(--card-shadow)' }}
      >
        <span className="flex items-center gap-1"><Server className="w-3 h-3" style={{ color: palette.typeAccents.server }} />服务器</span>
        <span className="flex items-center gap-1"><EthernetPort className="w-3 h-3" style={{ color: palette.typeAccents.switch }} />交换机</span>
        <span className="flex items-center gap-1"><Database className="w-3 h-3" style={{ color: palette.typeAccents.storage }} />存储</span>
        <span className="flex items-center gap-1"><Cpu className="w-3 h-3" style={{ color: palette.typeAccents.other }} />其他</span>
        <span className="w-px h-3 bg-[var(--border-subtle)]" />
        <span className="flex items-center gap-1" title="机柜右上角指示灯：柜内设备健康状态聚合"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-ok)' }} />正常</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-warn)' }} />告警</span>
        <span className="flex items-center gap-1" title="红色闪烁表示柜内存在严重告警设备"><span className="w-2 h-2 rounded-full led-critical" style={{ backgroundColor: 'var(--status-danger)' }} />严重</span>
        <span className="flex items-center gap-1" title="灰色表示设备尚未采集到遥测数据"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--rk-unknown)' }} />无数据</span>
        <span className="w-px h-3 bg-[var(--border-subtle)]" />
        <span className="flex items-center gap-1" title="卡片内温度为设备传感器读数，非机房环境温度">
          <Thermometer className="w-3 h-3" style={{ color: 'var(--status-warn)' }} />最高温
          <Wind className="w-3 h-3 text-[var(--text-secondary)]" />进风温
        </span>
        <span className="flex items-center gap-1" title="机柜内已统计在架设备的聚合功耗">
          <Zap className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />功耗
        </span>
      </div>

      <div
        className="rk-toolbar absolute bottom-3 right-4 flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[var(--bg-panel)] border border-[var(--border-default)]"
        style={{ boxShadow: 'var(--card-shadow)' }}
      >
        <Button size="sm" isIconOnly variant="light" className="text-[var(--text-secondary)] min-w-7 w-7 h-7" onPress={() => applyZoom(0.89)}>
          <ZoomOut className="w-3.5 h-3.5" />
        </Button>
        <span className="text-[11px] font-mono text-[var(--text-secondary)] w-10 text-center">{Math.round(scale * 100)}%</span>
        <Button size="sm" isIconOnly variant="light" className="text-[var(--text-secondary)] min-w-7 w-7 h-7" onPress={() => applyZoom(1.12)}>
          <ZoomIn className="w-3.5 h-3.5" />
        </Button>
        <Button size="sm" isIconOnly variant="light" className="text-[var(--accent-primary)] min-w-7 w-7 h-7" onPress={() => fitView()}>
          <Maximize2 className="w-3.5 h-3.5" />
        </Button>
      </div>

      {/* 设备概略信息悬浮卡 */}
      {hoverInfo && (
        <div
          className="rk-rack-card absolute z-40 pointer-events-none w-56 p-2.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-default)]"
          style={{ left: hoverInfo.x, top: hoverInfo.y, boxShadow: 'var(--card-shadow)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-bold text-slate-100 truncate">{hoverInfo.device.name}</span>
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background:
                  hoverInfo.device.telemetry?.online_status === 'online'
                    ? palette.statusColors.online
                    : hoverInfo.device.telemetry?.online_status === 'offline'
                    ? palette.statusColors.offline
                    : palette.statusColors.unknown,
              }}
            />
          </div>
          <div className="text-[10px] font-mono text-sky-300 mt-1">{hoverInfo.device.mgmt_ip || '无管理 IP'}</div>
          <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-1">
            <span className="truncate">{hoverInfo.device.vendor} {hoverInfo.device.model}</span>
            <span className="shrink-0 font-mono">U{hoverInfo.device.start_u}~U{hoverInfo.device.start_u + hoverInfo.device.u_height - 1}</span>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
            <span>
              {hoverInfo.device.telemetry?.online_status === 'online' ? '在线' : hoverInfo.device.telemetry?.online_status === 'offline' ? '离线' : '状态未知'}
            </span>
            {hoverInfo.device.telemetry?.max_temp_c != null && hoverInfo.device.telemetry.max_temp_c > 0 && (
              <span className="font-mono">{Math.round(hoverInfo.device.telemetry.max_temp_c)}°C</span>
            )}
            {hoverInfo.device.owner && (
              <span className="truncate">使用人 {hoverInfo.device.owner}</span>
            )}
          </div>
        </div>
      )}

      {confirm && (
        <ConfirmDialog
          isOpen={!!confirm}
          title={confirm.kind === 'rack' ? '删除机柜' : '删除机排'}
          message={
            confirm.kind === 'rack'
              ? `确定从布局中移除机柜 ${confirm.label}？保存修改后其内部设备将一并删除。`
              : `确定从布局中移除机排 ${confirm.label}？保存修改后该排全部机柜与设备将一并删除。`
          }
          onConfirm={doDelete}
          onClose={() => setConfirm(null)}
        />
      )}
      </div>
    </div>
  );
}
