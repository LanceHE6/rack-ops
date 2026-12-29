import { useState } from 'react';
import { useTheme } from '../useTheme';
import { INDUSTRIAL_STEEL_DARK, getPaletteTokens } from '../styles/tokens';
import { Button } from '@heroui/react';
import {
  ArrowLeft,
  Plus,
  Server,
  EthernetPort,
  Database,
  Cpu,
  Thermometer,
  ChevronRight,
  Trash2,
  Zap,
} from 'lucide-react';
import { RoomRow, Rack, Device, Role } from '../types';
import { formatPowerWatts, sumRoomPower } from '../utils/power';
import { api } from '../api/client';
import { ConfirmDialog } from './ConfirmDialog';

const CELL = 11; // 每 U 像素高度
const RAIL_W = 26; // 左侧 U 编号轨宽

interface Props {
  row: RoomRow;
  userRole: Role;
  canEditTopology?: boolean;
  highlightRackId?: number | null;
  onBack: () => void;
  onOpenRack: (rack: Rack, deviceId?: number) => void;
  onRefresh: () => Promise<void> | void;
  onToast: (message: string, undo?: () => Promise<void>) => void;
}

const TYPE_STYLE: Record<string, { bg: string; border: string; icon: typeof Server }> = {
  server: { ...INDUSTRIAL_STEEL_DARK.deviceBar.server, icon: Server },
  switch: { ...INDUSTRIAL_STEEL_DARK.deviceBar.switch, icon: EthernetPort },
  storage: { ...INDUSTRIAL_STEEL_DARK.deviceBar.storage, icon: Database },
  other: { ...INDUSTRIAL_STEEL_DARK.deviceBar.other, icon: Cpu },
};

function DeviceCell({ dev, onOpen }: { dev: Device; onOpen: (d: Device) => void }) {
  const style = TYPE_STYLE[dev.type] || TYPE_STYLE.other;
  const Icon = style.icon;
  const offline = dev.telemetry?.online_status === 'offline';
  const critical = dev.telemetry?.health_status === 'critical';
  const warning = dev.telemetry?.health_status === 'warning';
  const ledColor = offline || critical ? '#f08a86' : warning ? '#e5b34f' : '#65c48c';
  const h = dev.u_height * CELL - 2;

  return (
    <div
      data-device={dev.id}
      data-device-u={dev.start_u}
      className="absolute rounded-[4px] border cursor-pointer overflow-hidden transition-transform hover:brightness-125 hover:scale-[1.015]"
      style={{
        left: RAIL_W + 3,
        right: 6,
        bottom: (dev.start_u - 1) * CELL + 1,
        height: h,
        background: style.bg,
        borderColor: style.border,
        filter: offline ? 'saturate(0.35) brightness(0.75)' : undefined,
      }}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(dev);
      }}
      title={`${dev.name} / U${dev.start_u}~U${dev.start_u + dev.u_height - 1} / ${dev.vendor} ${dev.model}`}
    >
      <div className="flex items-center h-full px-1.5 gap-1">
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${critical ? 'led-critical' : ''}`}
          style={{ background: ledColor }}
        />
        {h >= 20 && <Icon className="w-3 h-3 text-white/95 shrink-0" />}
        <span className="text-[9px] font-semibold text-white truncate leading-none">{dev.name}</span>
        {h >= 20 && dev.telemetry?.max_temp_c != null && dev.telemetry.max_temp_c > 0 && (
          <span
            className="ml-auto text-[8px] font-mono shrink-0"
            style={{ color: dev.telemetry.max_temp_c >= 70 ? '#FFF1F0' : 'rgba(255,255,255,0.95)' }}
          >
            {Math.round(dev.telemetry.max_temp_c)}°
          </span>
        )}
      </div>
    </div>
  );
}

function RackElevationCard({
  rack,
  highlight,
  canDelete,
  onOpen,
  onDelete,
}: {
  rack: Rack;
  highlight: boolean;
  canDelete?: boolean;
  onOpen: (rack: Rack, deviceId?: number) => void;
  onDelete?: (rack: Rack) => void;
}) {
  const totalU = rack.total_u || 42;
  const devices = rack.devices || [];
  const theme = useTheme();
  const light = theme === 'light';
  const palette = getPaletteTokens(theme);
  const used = rack.used_u || 0;
  const servers = devices.filter((d) => d.type === 'server').length;
  const switches = devices.filter((d) => d.type === 'switch').length;
  const storage = devices.filter((d) => d.type === 'storage').length;

  const uLabels = [];
  for (let u = totalU; u >= 1; u -= 6) {
    uLabels.push(
      <span
        key={u}
        className="absolute left-0 w-[22px] text-right text-[8px] font-mono text-[var(--text-muted)] leading-none"
        style={{ bottom: (u - 1) * CELL + CELL / 2 - 4 }}
      >
        {u}
      </span>
    );
  }

  const isCritical = rack.health_state === 'critical';
  const isWarning = rack.health_state === 'warning';
  const alarmClass = isCritical
    ? 'rack-alarm-critical'
    : isWarning
    ? 'rack-alarm-warning'
    : '';

  return (
    <div
      data-rack={rack.code}
      data-rack-id={rack.id}
      className={`rk-rack-card relative shrink-0 w-[248px] rounded-xl border bg-[var(--bg-card)] overflow-hidden transition-transform hover:-translate-y-0.5 cursor-pointer ${
        highlight
          ? 'border-[var(--accent-primary)] rack-highlight'
          : alarmClass || 'border-[var(--border-default)] hover:border-[var(--accent-primary)]'
      }`}
      style={{ boxShadow: highlight || alarmClass ? undefined : 'var(--card-shadow)' }}
      onClick={() => onOpen(rack)}
    >
      {/* 贴顶 2px 状态条 */}
      {(isCritical || isWarning) && (
        <div
          className="absolute inset-x-0 top-0 h-[2px] z-10"
          style={{
            backgroundColor: isCritical ? 'var(--status-danger)' : 'var(--status-warn)',
          }}
        />
      )}

      {/* 卡片头（统一中性 bg-panel + border-subtle） */}
      <div className="rk-rack-card-header px-3 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-base font-bold text-[var(--text-primary)]">{rack.code}</span>
          <div className="flex items-center gap-1.5">
            {rack.max_temp != null && (
              <span className="flex items-center gap-0.5 text-[10px] font-mono text-[var(--text-secondary)]">
                <Thermometer className="w-3 h-3" style={{ color: 'var(--status-warn)' }} />
                {Math.round(rack.max_temp)}°C
              </span>
            )}
            <span
              className={`w-2 h-2 rounded-full ${rack.health_state === 'critical' ? 'led-critical' : ''}`}
              style={{
                background:
                  rack.health_state === 'critical'
                    ? palette.statusColors.critical
                    : rack.health_state === 'warning'
                    ? palette.statusColors.warning
                    : palette.statusColors.ok,
              }}
            />
            {canDelete && onDelete && (
              <button
                type="button"
                title="删除机柜"
                className="p-1 rounded text-[var(--text-muted)] hover:text-red-400 hover:bg-red-500/10 transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(rack);
                }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 mt-0.5">
          <span className="text-[11px] text-[var(--text-secondary)] truncate min-w-0">{rack.name}</span>
          <div className="flex items-center gap-2 shrink-0 font-mono text-[10px]">
            <span
              className={`inline-flex items-center gap-0.5 ${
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
              {formatPowerWatts(rack.total_power_watts)}
            </span>
            <span className="text-[var(--text-secondary)]">{used}/{totalU}U</span>
          </div>
        </div>
      </div>

      {/* U 位格子区：设备按真实 U 位相对位置渲染 */}
      <div className="relative mx-3 my-2" style={{ height: totalU * CELL }}>
        {/* 背景网格（每 U 一格，使用 var(--bg-slot)） */}
        <div
          className="rk-rack-slot-bg absolute inset-0 rounded border border-[var(--border-subtle)]"
          style={{
            background: 'var(--bg-slot)',
            backgroundImage:
              `repeating-linear-gradient(0deg, transparent 0 ${CELL - 1}px, var(--border-subtle) ${CELL - 1}px ${CELL}px)`,
          }}
        />
        {uLabels}
        {/* 空闲格提示（底层） */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {devices.length === 0 && (
            <span className="text-[10px] text-[var(--text-muted)]">空机柜</span>
          )}
        </div>
        {devices.map((dev) => (
          <DeviceCell key={dev.id} dev={dev} onOpen={(d) => onOpen(rack, d.id)} />
        ))}
      </div>

      {/* 卡片脚 */}
      <div className="px-3 py-2 border-t border-[var(--border-subtle)] flex items-center justify-between">
        <div className="flex items-center gap-2 text-[10px] text-[var(--text-secondary)]">
          {servers > 0 && <span className="flex items-center gap-0.5"><Server className="w-3 h-3" style={{ color: palette.typeAccents.server }} />{servers}</span>}
          {switches > 0 && <span className="flex items-center gap-0.5"><EthernetPort className="w-3 h-3" style={{ color: palette.typeAccents.switch }} />{switches}</span>}
          {storage > 0 && <span className="flex items-center gap-0.5"><Database className="w-3 h-3" style={{ color: palette.typeAccents.storage }} />{storage}</span>}
          {devices.length === 0 && <span className="text-[var(--text-muted)]">无设备</span>}
        </div>
        <span className="flex items-center gap-0.5 text-[10px] text-[var(--accent-primary)] font-medium">
          进入机柜 <ChevronRight className="w-3 h-3" />
        </span>
      </div>
    </div>
  );
}

export function RowView({ row, userRole, canEditTopology, highlightRackId, onBack, onOpenRack, onRefresh, onToast }: Props) {
  const canEdit = canEditTopology ?? userRole === 'admin';
  const [deleteTarget, setDeleteTarget] = useState<Rack | null>(null);
  const [deleting, setDeleting] = useState(false);
  const racks = [...(row.racks || [])].sort(
    (a, b) => a.rel_x - b.rel_x || a.rel_y - b.rel_y || a.col_index - b.col_index || a.id - b.id
  );
  const allDevices = racks.flatMap((r) => r.devices || []);
  const rowPower = sumRoomPower([row]);
  const alerts = allDevices.filter(
    (d) => d.telemetry?.health_status === 'critical' || d.telemetry?.health_status === 'warning'
  ).length;

  const addRack = async () => {
    try {
      const rk = await api.createRackInRow(row.id);
      onToast(`已添加机柜 ${rk.code}`);
      await onRefresh();
    } catch (err: any) {
      onToast(`添加机柜失败: ${err.message}`);
    }
  };

  const requestDeleteRack = (rk: Rack) => {
    const devCount = (rk.devices || []).length;
    if (devCount > 0) {
      onToast(`机柜 ${rk.code} 内仍有 ${devCount} 台设备，请先移除设备后再删除`);
      return;
    }
    setDeleteTarget(rk);
  };

  const confirmDeleteRack = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteRack(deleteTarget.id);
      onToast(`已删除机柜 ${deleteTarget.code}`);
      setDeleteTarget(null);
      await onRefresh();
    } catch (err: any) {
      onToast(`删除机柜失败: ${err.message}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex flex-col h-full view-in">
      {/* 机排视角头部 */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-slate-800 bg-slate-900/50">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="flat" className="text-xs text-slate-300" startContent={<ArrowLeft className="w-3.5 h-3.5" />} onPress={onBack}>
            机房总览
          </Button>
          <span className="text-slate-600">/</span>
          <h2 className="text-base font-bold text-slate-100">
            {row.name}
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-400">{racks.length} 个机柜</span>
          <span className="text-xs text-slate-400">{allDevices.length} 台设备</span>
          <span
            className="inline-flex items-center gap-1 text-xs text-slate-400"
            title={
              rowPower.deviceCount > 0
                ? `已统计 ${rowPower.deviceCount} 台在架设备`
                : '暂无设备功耗数据'
            }
          >
            <Zap className="w-3.5 h-3.5 text-slate-500" />
            <span>
              总功耗 <span className="font-mono">{formatPowerWatts(rowPower.totalWatts)}</span>
            </span>
          </span>
          {alerts > 0 && (
            <span className="text-xs font-medium text-amber-400">{alerts} 条告警</span>
          )}
          {canEdit && (
            <Button size="sm" color="primary" variant="flat" className="text-xs" startContent={<Plus className="w-3.5 h-3.5" />} onPress={addRack}>
              添加机柜
            </Button>
          )}
        </div>
      </div>

      {/* 机柜卡片横向阵列 */}
      <div className="flex-1 overflow-x-auto overflow-y-auto">
        <div className="flex gap-5 p-6 min-w-max items-start">
          {racks.map((rack) => (
            <RackElevationCard
              key={rack.id}
              rack={rack}
              highlight={rack.id === highlightRackId}
              canDelete={canEdit}
              onOpen={onOpenRack}
              onDelete={requestDeleteRack}
            />
          ))}
          {racks.length === 0 && (
            <div className="text-sm text-slate-500 py-12">该机排暂无机柜{canEdit ? '，点击右上角「添加机柜」开始部署' : ''}</div>
          )}
        </div>
      </div>
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="删除机柜"
        message={deleteTarget ? `确认删除空机柜 ${deleteTarget.code}（${deleteTarget.name}）？该操作不可恢复。` : ''}
        confirmLabel={deleting ? '删除中...' : '确认删除'}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteRack}
      />
    </div>
  );
}
