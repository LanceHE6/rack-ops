import type { Device, PowerSource, RoomRow } from '../types';

function isValidPowerValue(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function formatPowerWatts(watts?: number | null): string {
  if (watts == null || !Number.isFinite(watts) || watts < 0) {
    return '--';
  }
  if (watts >= 1000) {
    return `${(watts / 1000).toFixed(2)} kW`;
  }
  return `${Math.round(watts)} W`;
}

export function getEffectivePower(device: Device): { watts: number | null; source: PowerSource } {
  if (!device || device.mount_status === 'unmounted') {
    return { watts: null, source: 'none' };
  }

  if (device.power_source === 'redfish' || device.power_source === 'manual') {
    if (isValidPowerValue(device.effective_power_watts)) {
      return { watts: device.effective_power_watts, source: device.power_source };
    }
  } else if (device.power_source === 'none') {
    return { watts: null, source: 'none' };
  }

  const powerState = (device.telemetry?.power_state || '').trim().toLowerCase();
  const onlineStatus = (device.telemetry?.online_status || '').trim().toLowerCase();
  const isOffOrOffline = powerState === 'off' || onlineStatus === 'offline';

  const mode = device.power_display_mode || 'auto';
  const manualWatts = isValidPowerValue(device.estimated_power_watts)
    ? device.estimated_power_watts
    : null;
  if (mode === 'manual' && manualWatts !== null) {
    return {
      watts: isOffOrOffline ? 0 : manualWatts,
      source: 'manual',
    };
  }

  const telemetryPowerWatts = device.telemetry?.power_watts;
  const redfishWatts = isValidPowerValue(telemetryPowerWatts) ? telemetryPowerWatts : null;
  if (isOffOrOffline) {
    if (redfishWatts !== null) {
      return { watts: 0, source: 'redfish' };
    }
    if (manualWatts !== null) {
      return { watts: 0, source: 'manual' };
    }
    return { watts: null, source: 'none' };
  }

  if (redfishWatts !== null) {
    return { watts: redfishWatts, source: 'redfish' };
  }
  if (manualWatts !== null) {
    return { watts: manualWatts, source: 'manual' };
  }
  return { watts: null, source: 'none' };
}

export function formatPowerSourceLabel(source?: PowerSource | string): string {
  switch ((source || '').trim().toLowerCase()) {
    case 'redfish':
      return 'Redfish';
    case 'manual':
      return '手动估算';
    default:
      return '--';
  }
}

export function formatPowerHealthLabel(health?: string): string {
  switch ((health || '').trim().toLowerCase()) {
    case 'ok':
      return '正常';
    case 'warning':
      return '预警';
    case 'critical':
      return '故障';
    default:
      return '未知';
  }
}

export function formatPowerStateLabel(state?: string): string {
  switch ((state || '').trim().toLowerCase()) {
    case 'enabled':
      return '在位运行';
    case 'standby':
    case 'standbyspare':
    case 'standbyoffline':
      return '热备';
    case 'absent':
      return '未插入';
    case 'disabled':
      return '已停用';
    default:
      return '未知';
  }
}

export function sumRoomPower(rows: RoomRow[]): { totalWatts: number | null; deviceCount: number } {
  let totalWatts = 0;
  let deviceCount = 0;

  for (const row of rows || []) {
    for (const rack of row.racks || []) {
      const count = rack.power_device_count;
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        deviceCount += count;
      }
      if (isValidPowerValue(rack.total_power_watts)) {
        totalWatts += rack.total_power_watts;
      }
    }
  }

  if (deviceCount === 0) {
    return { totalWatts: null, deviceCount: 0 };
  }
  return { totalWatts, deviceCount };
}
