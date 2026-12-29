import { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { Button, Input, Tabs, Tab, Chip, Tooltip } from '@heroui/react';
import {
  Search,
  Plus,
  RefreshCw,
  Box,
  Layers,
  Thermometer,
  Pencil,
  Undo2,
  Redo2,
  Save,
  XCircle,
  Server,
  Activity,
  AlertTriangle,
  LayoutGrid,
  Cable,
  ArrowLeft,
  Zap,
} from 'lucide-react';
import { RoomRow, Rack, Device, User, LayoutApplyPayload, CablingLinkRow, PortGeom } from '../types';
import { hasPermission } from '../utils/permissions';
import { formatPowerWatts, sumRoomPower } from '../utils/power';
import { api } from '../api/client';
import type { TourCommand } from '../components/onboarding/guideConfig';
import { FloorPlan2D } from '../components/FloorPlan2D';
import { RowView } from '../components/RowView';
import { Room3DView } from '../components/Room3DView';
import { RackDetailDrawer, DrawerTourCommand } from '../components/RackDetailDrawer';
import { RowConfigModal } from '../components/RowConfigModal';
import { UndoToast, ToastState } from '../components/UndoToast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFullScreenLoading } from '../components/FullScreenLoading';

export interface LocateDeviceRequest {
  deviceId: number;
  rackId: number;
  mode: 'drawer' | '3d';
  linkId?: number;
  fromTab?: string;
  nonce: number;
}

interface Props {
  currentUser: User;
  locateRequest?: LocateDeviceRequest | null;
  onLocateHandled?: () => void;
  returnLabel?: string;
  onReturnBack?: () => void;
  onDataMutated?: () => void;
  tourCommand?: TourCommand | null;
  onTourCommandHandled?: () => void;
  tourActive?: boolean;
  onEditModeChange?: (editing: boolean) => void;
}

const cloneRows = (rows: RoomRow[]): RoomRow[] => JSON.parse(JSON.stringify(rows));

const buildLayoutPayload = (original: RoomRow[], draft: RoomRow[]): LayoutApplyPayload => {
  const origRowById = new Map(original.map((r) => [r.id, r]));
  const origRacks = original.flatMap((r) => r.racks || []);
  const origRackById = new Map(origRacks.map((k) => [k.id, k]));
  const draftRackIds = new Set(draft.flatMap((r) => r.racks || []).filter((k) => k.id > 0).map((k) => k.id));
  const draftRowIds = new Set(draft.filter((r) => r.id > 0).map((r) => r.id));

  const rowDeletes = original.filter((r) => !draftRowIds.has(r.id)).map((r) => r.id);
  const rackDeletes = origRacks.filter((k) => !draftRackIds.has(k.id)).map((k) => k.id);

  const rowPositions: LayoutApplyPayload['row_positions'] = [];
  const rackPositions: LayoutApplyPayload['rack_positions'] = [];
  const rackCreates: LayoutApplyPayload['rack_creates'] = [];
  const rowCreates: LayoutApplyPayload['row_creates'] = [];

  for (const r of draft) {
    if (r.id > 0) {
      const o = origRowById.get(r.id);
      if (o && (o.pos_x !== r.pos_x || o.pos_y !== r.pos_y)) {
        rowPositions.push({ id: r.id, pos_x: r.pos_x, pos_y: r.pos_y });
      }
      for (const k of r.racks || []) {
        if (k.id > 0) {
          const ok = origRackById.get(k.id);
          if (ok && (ok.row_id !== r.id || ok.rel_x !== k.rel_x || ok.rel_y !== k.rel_y)) {
            rackPositions.push({ id: k.id, row_id: r.id, rel_x: k.rel_x, rel_y: k.rel_y });
          }
        } else {
          rackCreates.push({ row_id: r.id, total_u: k.total_u, rel_x: k.rel_x, rel_y: k.rel_y });
        }
      }
    } else {
      rowCreates.push({
        name: r.name,
        prefix: r.prefix,
        aisle_direction: r.aisle_direction,
        front_dir: r.front_dir,
        view_side: r.view_side,
        default_u_height: r.default_u_height,
        sort_order: r.sort_order,
        pos_x: r.pos_x,
        pos_y: r.pos_y,
        racks: (r.racks || []).map((k) => ({ rel_x: k.rel_x, rel_y: k.rel_y })),
      });
    }
  }

  return {
    row_positions: rowPositions,
    rack_positions: rackPositions,
    rack_creates: rackCreates,
    row_creates: rowCreates,
    rack_deletes: rackDeletes,
    row_deletes: rowDeletes,
  };
};

const isLayoutPayloadEmpty = (payload: LayoutApplyPayload): boolean =>
  payload.row_positions.length === 0 &&
  payload.rack_positions.length === 0 &&
  payload.rack_creates.length === 0 &&
  payload.row_creates.length === 0 &&
  payload.rack_deletes.length === 0 &&
  payload.row_deletes.length === 0;

export function TopologyPage({
  currentUser,
  locateRequest,
  onLocateHandled,
  returnLabel,
  onReturnBack,
  onDataMutated,
  tourCommand,
  onTourCommandHandled,
  tourActive = false,
  onEditModeChange,
}: Props) {
  const [rows, setRows] = useState<RoomRow[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [topologyLoaded, setTopologyLoaded] = useState(false);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [subView, setSubView] = useState<'room' | 'row'>('room');
  const [activeRow, setActiveRow] = useState<RoomRow | null>(null);

  // 编辑模式草稿（保存前不落库）
  const [draftRows, setDraftRows] = useState<RoomRow[] | null>(null);
  const [editMode, setEditMode] = useState(false);
  const historyRef = useRef<RoomRow[][]>([]);
  const historyIdxRef = useRef(-1);
  const [historyVersion, setHistoryVersion] = useState(0);
  const tempIdRef = useRef(-1);
  const allocTempId = useCallback(() => {
    const id = tempIdRef.current;
    tempIdRef.current -= 1;
    return id;
  }, []);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Device[]>([]);

  const [highlightRackId, setHighlightRackId] = useState<number | null>(null);
  const [highlightDeviceId, setHighlightDeviceId] = useState<number | null>(null);
  const [highlightPortId, setHighlightPortId] = useState<number | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<number | null>(null);
  const [focusLinkNonce, setFocusLinkNonce] = useState(0);
  const [autoFocusRackId, setAutoFocusRackId] = useState<number | null>(null);
  const [links, setLinks] = useState<CablingLinkRow[]>([]);
  const [allPorts, setAllPorts] = useState<PortGeom[]>([]);
  const [showAllCables, setShowAllCables] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerBusyRef = useRef(false);
  const handleDrawerBusyChange = useCallback((busy: boolean) => {
    drawerBusyRef.current = busy;
  }, []);
  const [drawerTourCmd, setDrawerTourCmd] = useState<DrawerTourCommand | null>(null);
  const drawerCmdSeqRef = useRef(0);
  const handleDrawerTourCmdHandled = useCallback(() => setDrawerTourCmd(null), []);
  const [drawerReturnActive, setDrawerReturnActive] = useState(false);
  const [selectedRackId, setSelectedRackId] = useState<number>(0);
  const [rowModalOpen, setRowModalOpen] = useState(false);
  const rowModalDirtyRef = useRef(false);
  const handleRowModalDirtyChange = useCallback((dirty: boolean) => {
    rowModalDirtyRef.current = dirty;
  }, []);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const { runWithLoading } = useFullScreenLoading();

  const showToast = useCallback((message: string, undo?: () => Promise<void>) => {
    setToast({ id: Date.now(), message, undo });
  }, []);

  const fetchTopology = useCallback(async () => {
    setLoading(true);
    try {
      const [rowData, devData] = await Promise.all([api.getRows(), api.getAllDevices()]);
      setRows(rowData);
      setDevices(devData);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
      setTopologyLoaded(true);
    }
  }, []);

  const refreshActiveRow = useCallback(async () => {
    if (!activeRow) return;
    try {
      const detail = await api.getRowDetail(activeRow.id);
      setActiveRow(detail);
    } catch {
      setActiveRow(null);
      setSubView('room');
    }
  }, [activeRow]);

  const fetchLinks = useCallback(async () => {
    try {
      const [list, ports] = await Promise.all([api.listLinks({}), api.listAllPorts()]);
      setLinks(list || []);
      setAllPorts(ports || []);
    } catch {
      setLinks([]);
      setAllPorts([]);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await fetchTopology();
    await fetchLinks();
    await refreshActiveRow();
  }, [fetchTopology, fetchLinks, refreshActiveRow]);

  useEffect(() => {
    fetchTopology();
    fetchLinks();
  }, [fetchTopology, fetchLinks]);

  useEffect(() => {
    if (!locateRequest) return;
    setSearchQuery('');
    setSearchResults([]);
    setHighlightPortId(null);
    setSelectedLinkId(null);
    if (locateRequest.mode === '3d') {
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      setViewMode('3d');
      if (locateRequest.linkId != null) {
        setAutoFocusRackId(null);
        setHighlightRackId(null);
        setHighlightDeviceId(null);
        setSelectedLinkId(locateRequest.linkId);
        setFocusLinkNonce((n) => n + 1);
        showToast('已切换到 3D 视图并定位该线缆及两端设备');
      } else {
        setAutoFocusRackId(locateRequest.rackId);
        setHighlightRackId(locateRequest.rackId);
        setHighlightDeviceId(locateRequest.deviceId);
        showToast('已切换到 3D 视图并定位设备');
      }
    } else {
      setDrawerReturnActive(Boolean(locateRequest.fromTab));
      setSelectedRackId(locateRequest.rackId);
      setHighlightRackId(locateRequest.rackId);
      setHighlightDeviceId(locateRequest.deviceId);
      setDrawerOpen(true);
    }
    onLocateHandled?.();
  }, [locateRequest, onLocateHandled, showToast]);

  useEffect(() => {
    if (!tourCommand) return;

    const resetEditState = () => {
      setEditMode(false);
      setDraftRows(null);
      historyRef.current = [];
      historyIdxRef.current = -1;
      setHistoryVersion(0);
    };

    const isEditDirty = () =>
      Boolean(editMode && draftRows && !isLayoutPayloadEmpty(buildLayoutPayload(rows, draftRows)));

    if (tourCommand.action === 'topology:2d-force') {
      resetEditState();
      setDiscardOpen(false);
      setRowModalOpen(false);
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      setViewMode('2d');
      setSubView('room');
      setActiveRow(null);
      setSearchQuery('');
      setSearchResults([]);
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:2d') {
      // 若编辑态存在未保存草稿，严禁静默丢弃（仅无改动时退出编辑态）
      if (isEditDirty()) {
        onTourCommandHandled?.();
        return;
      }
      resetEditState();
      setDiscardOpen(false);
      setRowModalOpen(false);
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      setViewMode('2d');
      setSubView('room');
      setActiveRow(null);
      setSearchQuery('');
      setSearchResults([]);
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:enter-edit') {
      if (!hasPermission(currentUser, 'topology:write')) {
        onTourCommandHandled?.();
        return;
      }
      if (!topologyLoaded) return;
      setDiscardOpen(false);
      if (!rowModalDirtyRef.current) {
        setRowModalOpen(false);
      }
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      setViewMode('2d');
      setSubView('room');
      setActiveRow(null);
      if (!editMode) {
        const draft = cloneRows(rows);
        historyRef.current = [draft];
        historyIdxRef.current = 0;
        setDraftRows(cloneRows(draft));
        setEditMode(true);
        setHistoryVersion((v) => v + 1);
      }
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:exit-edit-if-clean') {
      if (!rowModalDirtyRef.current) {
        setRowModalOpen(false);
      }
      if (editMode && !isEditDirty() && !rowModalDirtyRef.current) {
        resetEditState();
      }
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:open-row-modal') {
      if (!hasPermission(currentUser, 'topology:write')) {
        onTourCommandHandled?.();
        return;
      }
      if (!topologyLoaded) return;
      setDiscardOpen(false);
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      setViewMode('2d');
      setSubView('room');
      setActiveRow(null);
      if (!editMode) {
        const draft = cloneRows(rows);
        historyRef.current = [draft];
        historyIdxRef.current = 0;
        setDraftRows(cloneRows(draft));
        setEditMode(true);
        setHistoryVersion((v) => v + 1);
      }
      setRowModalOpen(true);
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:close-row-modal-if-clean') {
      if (!rowModalDirtyRef.current) {
        setRowModalOpen(false);
      }
      onTourCommandHandled?.();
      return;
    }

    const ensureFirstRackDrawerOpen = (): boolean => {
      if (drawerOpen) return true;
      const firstRack = rows.flatMap((r) => r.racks || [])[0];
      if (!firstRack) return false;
      if (editMode && !isEditDirty()) {
        resetEditState();
      }
      setViewMode('2d');
      setSubView('room');
      setActiveRow(null);
      setDrawerReturnActive(false);
      setSelectedRackId(firstRack.id);
      setHighlightRackId(firstRack.id);
      setHighlightDeviceId(null);
      setHighlightPortId(null);
      setDrawerOpen(true);
      return true;
    };

    if (tourCommand.action === 'topology:open-first-rack') {
      if (!topologyLoaded) return;
      ensureFirstRackDrawerOpen();
      onTourCommandHandled?.();
      return;
    }

    if (
      tourCommand.action === 'topology:open-placement' ||
      tourCommand.action === 'topology:open-device-basic' ||
      tourCommand.action === 'topology:open-device-network' ||
      tourCommand.action === 'topology:close-device-submodals-if-clean' ||
      tourCommand.action === 'topology:select-first-device'
    ) {
      if (!topologyLoaded) return;
      if (
        (tourCommand.action === 'topology:open-placement' ||
          tourCommand.action === 'topology:open-device-basic' ||
          tourCommand.action === 'topology:open-device-network') &&
        !hasPermission(currentUser, 'device:write')
      ) {
        onTourCommandHandled?.();
        return;
      }
      if (ensureFirstRackDrawerOpen()) {
        const actionMap: Record<string, DrawerTourCommand['action']> = {
          'topology:open-placement': 'open-placement',
          'topology:open-device-basic': 'open-device-basic',
          'topology:open-device-network': 'open-device-network',
          'topology:close-device-submodals-if-clean': 'close-submodals-if-clean',
          'topology:select-first-device': 'select-first-device',
        };
        setDrawerTourCmd({
          action: actionMap[tourCommand.action],
          nonce: ++drawerCmdSeqRef.current,
        });
      }
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:close-drawer') {
      setDrawerTourCmd(null);
      setDrawerReturnActive(false);
      setDrawerOpen(false);
      onTourCommandHandled?.();
      return;
    }

    if (tourCommand.action === 'topology:close-drawer-if-clean') {
      if (!drawerBusyRef.current) {
        setDrawerTourCmd(null);
        setDrawerReturnActive(false);
        setDrawerOpen(false);
      }
      onTourCommandHandled?.();
    }
  }, [tourCommand, rows, topologyLoaded, editMode, draftRows, drawerOpen, currentUser, onTourCommandHandled]);

  useEffect(() => {
    onEditModeChange?.(editMode);
  }, [editMode, onEditModeChange]);

  useEffect(() => {
    return () => {
      onEditModeChange?.(false);
    };
  }, [onEditModeChange]);

  const devicesByRack = useMemo(() => {
    const map: Record<number, Device[]> = {};
    for (const d of devices) {
      (map[d.rack_id] = map[d.rack_id] || []).push(d);
    }
    return map;
  }, [devices]);

  // ---- 编辑会话 ----
  const pushDraft = useCallback((next: RoomRow[]) => {
    const stack = historyRef.current.slice(0, historyIdxRef.current + 1);
    stack.push(cloneRows(next));
    if (stack.length > 40) stack.shift();
    historyRef.current = stack;
    historyIdxRef.current = stack.length - 1;
    setDraftRows(cloneRows(next));
    setHistoryVersion((v) => v + 1);
  }, []);

  const enterEdit = () => {
    setViewMode('2d');
    setSubView('room');
    const draft = cloneRows(rows);
    historyRef.current = [draft];
    historyIdxRef.current = 0;
    setDraftRows(cloneRows(draft));
    setEditMode(true);
    setHistoryVersion((v) => v + 1);
  };

  const exitEdit = () => {
    setEditMode(false);
    setDraftRows(null);
    historyRef.current = [];
    historyIdxRef.current = -1;
    setHistoryVersion(0);
  };

  const undoEdit = useCallback(() => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    setDraftRows(cloneRows(historyRef.current[historyIdxRef.current]));
    setHistoryVersion((v) => v + 1);
  }, []);

  const redoEdit = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current += 1;
    setDraftRows(cloneRows(historyRef.current[historyIdxRef.current]));
    setHistoryVersion((v) => v + 1);
  }, []);

  // 编辑模式下 Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
  useEffect(() => {
    if (!editMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoEdit();
        else undoEdit();
      } else if (key === 'y') {
        e.preventDefault();
        redoEdit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editMode, undoEdit, redoEdit]);

  const saveEdit = async () => {
    if (!draftRows) return;
    const payload = buildLayoutPayload(rows, draftRows);
    const isEmpty = isLayoutPayloadEmpty(payload);
    if (!isEmpty) {
      setLoading(true);
      try {
        await api.applyLayout(payload);
      } catch (err: any) {
        setLoading(false);
        showToast(`保存失败: ${err.message}`);
        return;
      }
    }
    exitEdit();
    await refreshAll();
    if (!isEmpty) {
      onDataMutated?.();
    }
    setLoading(false);
    showToast(isEmpty ? '无改动' : '布局修改已保存');
  };

  const openRow = async (row: RoomRow) => {
    setEditMode(false);
    setDraftRows(null);
    setDrawerOpen(false);
    try {
      const detail = await api.getRowDetail(row.id);
      setActiveRow(detail);
      setSubView('row');
    } catch (err: any) {
      showToast(`进入机排失败: ${err.message}`);
    }
  };

  // 从设备网口点击对端 → 切到 3D 视图，定位对端所在机排与设备
  const jumpToPeerIn3D = (deviceId: number, rackId?: number, linkId?: number) => {
    setDrawerReturnActive(false);
    setDrawerOpen(false);
    setViewMode('3d');
    if (linkId != null) {
      setAutoFocusRackId(null);
      setHighlightRackId(null);
      setHighlightDeviceId(null);
      setSelectedLinkId(linkId);
      setFocusLinkNonce((n) => n + 1);
      setSearchQuery('');
      setSearchResults([]);
      showToast('已切换到 3D 视图并聚焦该连接两端设备');
      return;
    }
    setSelectedLinkId(null);
    setAutoFocusRackId(rackId ?? null);
    setHighlightRackId(rackId ?? null);
    setHighlightDeviceId(deviceId);
    setSearchQuery('');
    setSearchResults([]);
    showToast('已切换到 3D 视图并定位对端设备');
  };

  const openRack = (rack: Rack, deviceId?: number, portId?: number, keepReturn = false) => {
    if (!keepReturn) setDrawerReturnActive(false);
    setSelectedRackId(rack.id);
    setHighlightRackId(rack.id);
    setHighlightDeviceId(deviceId ?? null);
    setHighlightPortId(portId ?? null);
    setDrawerOpen(true);
  };

  const handleSearch = async (val: string) => {
    setSearchQuery(val);
    if (!val.trim()) {
      setSearchResults([]);
      setHighlightRackId(null);
      setHighlightDeviceId(null);
      return;
    }
    try {
      const results = (await api.searchDevices(val.trim())) || [];
      setSearchResults(results);
      if (results.length > 0) {
        setHighlightRackId(results[0].rack_id);
        setHighlightDeviceId(results[0].id);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleGlobalCollect = async () => {
    try {
      await api.triggerCollect();
      showToast('已触发全机房状态采集任务');
      setTimeout(async () => {
        await refreshAll();
        onDataMutated?.();
      }, 3000);
    } catch (err: any) {
      showToast(`触发采集失败: ${err.message}`);
    }
  };

  const addDraftRow = (data: {
    name: string;
    prefix: string;
    rack_count: number;
    default_u_height: number;
    aisle_direction: string;
    front_dir?: string;
    view_side?: string;
    sort_order: number;
  }) => {
    const base = draftRows || [];
    const baseY = base.length ? Math.max(...base.map((r) => r.pos_y)) + 3 : 0;
    const rowId = allocTempId();
    const racks: Rack[] = Array.from({ length: data.rack_count }, (_, i) => {
      const colStr = String(i + 1).padStart(2, '0');
      return {
        id: allocTempId(),
        row_id: rowId,
        col_index: i + 1,
        code: `${data.prefix}${colStr}`,
        name: `${data.name}-${colStr}`,
        total_u: data.default_u_height,
        description: '',
        rel_x: i,
        rel_y: 0,
        created_at: '',
        updated_at: '',
        devices: [],
      };
    });
    const row: RoomRow = {
      id: rowId,
      name: data.name,
      sort_order: data.sort_order,
      rack_count: racks.length,
      default_u_height: data.default_u_height,
      aisle_direction: data.aisle_direction,
      front_dir: data.front_dir || 'up',
      view_side: data.view_side || 'back',
      prefix: data.prefix,
      pos_x: 0,
      pos_y: baseY,
      created_at: '',
      updated_at: '',
      racks,
    };
    pushDraft([...base, row]);
  };

  const totalRacks = rows.reduce((s, r) => s + (r.racks?.length || 0), 0);
  const roomPower = useMemo(() => sumRoomPower(rows), [rows]);
  const onlineCount = devices.filter((d) => d.telemetry?.online_status === 'online').length;
  const alertCount = devices.filter(
    (d) => d.telemetry?.health_status === 'critical' || d.telemetry?.health_status === 'warning'
  ).length;
  const onlinePct = devices.length ? Math.round((onlineCount / devices.length) * 100) : 0;

  // 进风口温度区间：优先取遥测的 inlet_temp_c，缺失时从 temps 里找 group=inlet 的读数
  const inletTemps = devices
    .map((d) => {
      const direct = d.telemetry?.inlet_temp_c;
      if (typeof direct === 'number' && isFinite(direct)) return direct;
      const fromList = d.telemetry?.temps?.find((t) => t.group === 'inlet')?.value;
      return typeof fromList === 'number' && isFinite(fromList) ? fromList : null;
    })
    .filter((v): v is number => v != null);
  const inletMin = inletTemps.length ? Math.min(...inletTemps) : null;
  const inletMax = inletTemps.length ? Math.max(...inletTemps) : null;
  const inletText =
    inletMin == null || inletMax == null
      ? '--'
      : inletMin === inletMax
      ? `${inletMin.toFixed(1)}°C`
      : `${inletMin.toFixed(1)}~${inletMax.toFixed(1)}°C`;

  const canTopologyWrite = hasPermission(currentUser, 'topology:write');
  const canDeviceWrite = hasPermission(currentUser, 'device:write');
  const inRoom2D = viewMode === '2d' && subView === 'room';
  const canUndo = historyIdxRef.current > 0;
  const canRedo = historyIdxRef.current < historyRef.current.length - 1;
  void historyVersion; // 触发工具条重渲染

  return (
    <div className="flex flex-col h-[calc(100vh-64px)] overflow-hidden">
      {/* 工具栏 */}
      <div className="rk-toolbar flex items-center justify-between px-5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          {returnLabel && onReturnBack && (
            <Button
              size="sm"
              variant="flat"
              color="primary"
              className="text-xs h-8"
              startContent={<ArrowLeft className="w-3.5 h-3.5" />}
              onPress={onReturnBack}
            >
              {returnLabel}
            </Button>
          )}
          <div data-tour="view-switch" className="inline-flex">
            <Tabs
              selectedKey={viewMode}
              onSelectionChange={(k) => {
                setViewMode(k as '2d' | '3d');
                if (editMode) exitEdit();
                setDrawerReturnActive(false);
                setDrawerOpen(false);
              }}
              color="primary"
              size="sm"
              variant="solid"
              classNames={{
                tabList: 'bg-[var(--bg-slot)] border border-[var(--border-subtle)]',
                cursor: 'bg-[var(--rk-primary-solid)]',
                tabContent: 'group-data-[selected=true]:text-white',
              }}
            >
              <Tab
                key="2d"
                title={
                  <div className="flex items-center gap-1.5 px-1">
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span>2D 平面图</span>
                  </div>
                }
              />
              <Tab
                key="3d"
                title={
                  <div className="flex items-center gap-1.5 px-1">
                    <Box className="w-3.5 h-3.5" />
                    <span>3D 视图</span>
                  </div>
                }
              />
            </Tabs>
          </div>

          {viewMode === '3d' && (
            <Button
              size="sm"
              variant={showAllCables ? 'flat' : 'bordered'}
              color={showAllCables ? 'primary' : 'default'}
              className="text-xs"
              startContent={<Cable className="w-3.5 h-3.5" />}
              onPress={() => setShowAllCables((v) => !v)}
            >
              {showAllCables ? '隐藏全部跳线' : '显示全部跳线'}
            </Button>
          )}

          {inRoom2D && canTopologyWrite && !editMode && (
            <div data-tour="layout-edit" className="flex items-center gap-2.5">
              <Button
                size="sm"
                variant="bordered"
                data-tour="layout-enter-edit"
                className="text-xs bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--text-primary)]"
                startContent={<Pencil className="w-3.5 h-3.5" />}
                onPress={enterEdit}
              >
                编辑布局
              </Button>
              <Button
                size="sm"
                variant="bordered"
                data-tour="layout-new-row"
                className="text-xs bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--text-primary)]"
                startContent={<Plus className="w-3.5 h-3.5" />}
                onPress={() => setRowModalOpen(true)}
              >
                新建机排
              </Button>
            </div>
          )}


          {editMode && (
            <>
              <div data-tour="edit-undo-redo" className="inline-flex items-center gap-2.5">
                <Tooltip content="撤销 (Ctrl+Z)" size="sm">
                  <Button
                    size="sm"
                    variant="flat"
                    className="text-xs text-slate-300 bg-slate-800"
                    startContent={<Undo2 className="w-3.5 h-3.5" />}
                    isDisabled={!canUndo}
                    onPress={undoEdit}
                  >
                    撤销
                  </Button>
                </Tooltip>
                <Tooltip content="重做 (Ctrl+Y)" size="sm">
                  <Button
                    size="sm"
                    variant="flat"
                    className="text-xs text-slate-300 bg-slate-800"
                    startContent={<Redo2 className="w-3.5 h-3.5" />}
                    isDisabled={!canRedo}
                    onPress={redoEdit}
                  >
                    重做
                  </Button>
                </Tooltip>
              </div>
              <div data-tour="edit-save-discard" className="inline-flex items-center gap-2.5">
                <Button
                  size="sm"
                  color="primary"
                  className="text-xs"
                  startContent={<Save className="w-3.5 h-3.5" />}
                  onPress={saveEdit}
                  isLoading={loading}
                >
                  保存修改
                </Button>
                <Button
                  size="sm"
                  variant="bordered"
                  className="text-xs border-red-500/50 text-red-300"
                  startContent={<XCircle className="w-3.5 h-3.5" />}
                  onPress={() => setDiscardOpen(true)}
                >
                  放弃修改
                </Button>
              </div>
              <Chip
                size="sm"
                variant="bordered"
                className="text-[11px] bg-[var(--accent-soft)] border-[var(--accent-primary)] text-[var(--rk-edit-banner-text)]"
              >
                编辑中 · 未保存
              </Chip>
            </>
          )}

          {!editMode && (
            <Button
              size="sm"
              variant="flat"
              className="text-xs text-slate-300 border border-slate-700"
              startContent={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onPress={() => runWithLoading(refreshAll, '正在刷新机房拓扑...')}
            >
              刷新
            </Button>
          )}

          {canDeviceWrite && !editMode && (
            <Button
              size="sm"
              variant="bordered"
              data-tour="global-collect"
              className="text-xs bg-[var(--bg-card)] border-[var(--border-default)] text-[var(--text-secondary)]"
              startContent={<Activity className="w-3.5 h-3.5" />}
              onPress={handleGlobalCollect}
            >
              一键采集
            </Button>
          )}
        </div>

        {/* 全局搜索 */}
        <div className="relative w-[430px] max-w-full" data-tour="global-search">
          <Input
            placeholder="搜索设备名 / IP / SN / 标签"
            size="sm"
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            startContent={<Search className="w-4 h-4 text-slate-400" />}
            isClearable
            onClear={() => handleSearch('')}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700 text-xs' }}
          />
          {searchQuery && searchResults.length > 0 && (
            <div className="absolute right-0 top-11 w-96 max-h-80 overflow-y-auto z-50 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl">
              <div className="text-[11px] font-medium text-slate-400 px-3 py-2 border-b border-slate-800">
                共找到 {searchResults.length} 台设备
              </div>
              <div className="divide-y divide-slate-800">
                {searchResults.map((d) => (
                  <div
                    key={d.id}
                    onClick={() => {
                      setHighlightRackId(d.rack_id);
                      setHighlightDeviceId(d.id);
                      setSearchResults([]);
                      if (viewMode === '3d') {
                        showToast(`已在 3D 视图中高亮：${d.name}`);
                        setSearchQuery('');
                        return;
                      }
                      const matchedRow = rows.find((r) => r.racks?.some((rk) => rk.id === d.rack_id));
                      const matchedRack = matchedRow?.racks?.find((rk) => rk.id === d.rack_id);
                      if (matchedRack) openRack(matchedRack, d.id);
                      setSearchQuery('');
                    }}
                    className="px-3 py-2 rk-sel-hover hover:bg-slate-800/80 cursor-pointer transition-colors"
                  >
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-xs font-medium text-slate-100 truncate">{d.name}</span>
                      <span className="text-[10px] font-mono text-sky-400 shrink-0">
                        {d.row_name} {d.rack_code} / U{d.start_u}~U{d.start_u + d.u_height - 1}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono flex items-center gap-3">
                      {d.mgmt_ip && <span>IP: {d.mgmt_ip}</span>}
                      {d.vendor && <span>{d.vendor} {d.model}</span>}
                      {d.owner && <span>使用人: {d.owner}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {searchQuery && searchResults.length === 0 && (
            <div className="absolute right-0 top-11 w-80 z-50 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl px-3 py-2.5 text-xs text-slate-400">
              未找到匹配设备
            </div>
          )}
        </div>
      </div>

      {/* 统计条 */}
      <div className="flex items-center gap-4 px-5 py-1.5 border-b border-slate-800/60 bg-slate-950/60 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-slate-500" />
          <span>{rows.length} 排 {totalRacks} 机柜</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Server className="w-3.5 h-3.5 text-slate-500" />
          <span>{devices.length} 台设备，在线率 {onlinePct}%</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Thermometer className="w-3.5 h-3.5 text-slate-500" />
          <span>进风温度 {inletText}</span>
        </span>
        <Tooltip
          size="sm"
          content={
            roomPower.deviceCount > 0
              ? `已统计 ${roomPower.deviceCount} 台在架设备`
              : '暂无设备功耗数据'
          }
        >
          <span className="inline-flex items-center gap-1.5 cursor-default">
            <Zap className="w-3.5 h-3.5 text-slate-500" />
            <span>
              总功耗 <span className="font-mono">{formatPowerWatts(roomPower.totalWatts)}</span>
            </span>
          </span>
        </Tooltip>
        {alertCount > 0 && (
          <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>{alertCount} 条告警</span>
          </span>
        )}
      </div>

      {/* 主视图 */}
      <div className="flex-1 min-h-0">
        {viewMode === '3d' ? (
          <div className="h-full p-5 overflow-y-auto">
            <Room3DView
              rows={rows}
              devicesByRack={devicesByRack}
              highlightRackId={highlightRackId}
              highlightDeviceId={highlightDeviceId}
              autoFocusRackId={autoFocusRackId}
              cables={links}
              showAllCables={showAllCables}
              ports={allPorts}
              selectedLinkId={selectedLinkId}
              onSelectLinkId={setSelectedLinkId}
              focusLinkNonce={focusLinkNonce}
              onSelectRack={(rk) => openRack(rk)}
              // 3D 里左键点击设备 → 进入设备详情；右键设备 → 由 3D 视图显示其接线
              onSelectDevice={(rk, dev, portId) => openRack(rk, dev.id, portId)}
            />
          </div>
        ) : subView === 'row' && activeRow ? (
          <RowView
            row={activeRow}
            userRole={currentUser.role}
            canEditTopology={canTopologyWrite}
            highlightRackId={highlightRackId}
            onBack={() => {
              setSubView('room');
              setActiveRow(null);
            }}
            onOpenRack={openRack}
            onRefresh={async () => {
              await refreshAll();
              onDataMutated?.();
            }}
            onToast={showToast}
          />
        ) : (
          <div data-tour="topology-canvas" className="h-full">
            <FloorPlan2D
              rows={editMode && draftRows ? draftRows : rows}
              userRole={currentUser.role}
              canEditTopology={canTopologyWrite}
              editMode={editMode}
              highlightRackId={highlightRackId}
              devicesByRack={devicesByRack}
              allocTempId={allocTempId}
              onOpenRack={(rk) => {
                if (!editMode) openRack(rk);
              }}
              onOpenRow={openRow}
              onDraftChange={pushDraft}
              onAddRow={() => setRowModalOpen(true)}
            />
          </div>
        )}
      </div>

      {/* 机柜详情抽屉（仅打开时挂载，避免浮层残留阻塞点击） */}
      {drawerOpen && (
        <RackDetailDrawer
          isOpen={drawerOpen}
          onClose={() => {
            setDrawerOpen(false);
            if (drawerReturnActive) {
              setDrawerReturnActive(false);
              onReturnBack?.();
            }
          }}
          rackId={selectedRackId}
          userRole={currentUser.role}
          currentUser={currentUser}
          highlightDeviceId={highlightDeviceId}
          highlightPortId={highlightPortId}
          onSelectDeviceId={(id) => setHighlightDeviceId(id)}
          onJumpToPeer={jumpToPeerIn3D}
          onToast={showToast}
          rowRacks={rows.find((r) => (r.racks || []).some((rk) => rk.id === selectedRackId))?.racks || []}
          onSelectRack={(rk) => openRack(rk, undefined, undefined, true)}
          onDeviceChange={() => {
            refreshAll();
            onDataMutated?.();
          }}
          returnLabel={drawerReturnActive ? returnLabel : undefined}
          tourActive={tourActive}
          onBusyChange={handleDrawerBusyChange}
          drawerTourCmd={drawerTourCmd}
          onDrawerTourCmdHandled={handleDrawerTourCmdHandled}
        />
      )}

      {/* 新建机排（编辑模式进草稿，否则直接创建） */}
      {rowModalOpen && (
        <RowConfigModal
          isOpen={rowModalOpen}
          tourActive={tourActive}
          onDirtyChange={handleRowModalDirtyChange}
          onClose={() => setRowModalOpen(false)}
          onSuccess={
            editMode
              ? () => {}
              : async () => {
                  await refreshAll();
                  onDataMutated?.();
                }
          }
          nextSortOrder={rows.length + 1}
          onCreate={editMode ? async (data) => addDraftRow(data) : undefined}
        />
      )}

      {discardOpen && (
        <ConfirmDialog
          isOpen={discardOpen}
          title="放弃修改"
          message="本次布局编辑尚未保存，确定放弃全部改动并返回吗？"
          confirmLabel="放弃修改"
          onClose={() => setDiscardOpen(false)}
          onConfirm={async () => {
            setDiscardOpen(false);
            exitEdit();
            await refreshAll();
            showToast('已放弃本次布局修改');
          }}
        />
      )}

      <UndoToast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
