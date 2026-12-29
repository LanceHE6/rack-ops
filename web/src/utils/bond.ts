import type { DeviceBondGroup, PortBondBrief, PortIPAddress } from '../types';
import type { NetworkTopologyLink } from '../types/networkTopology';

export function formatPortIPSourceLabel(source?: string): string {
  switch ((source || '').trim().toLowerCase()) {
    case 'direct':
      return '直配';
    case 'bond':
      return 'Bond';
    case 'vlan':
      return 'VLAN';
    case 'bridge':
      return '网桥';
    case 'bmc':
      return 'BMC';
    case 'mgmt':
      return '管理口';
    default:
      return '未知';
  }
}

export function formatPortIP(addr: PortIPAddress): string {
  const ip = (addr?.ip || '').trim();
  if (!ip) {
    return '';
  }
  if (typeof addr.prefix === 'number' && Number.isFinite(addr.prefix) && addr.prefix > 0) {
    return `${ip}/${addr.prefix}`;
  }
  return ip;
}

export function formatBondSummary(bond?: PortBondBrief | DeviceBondGroup | null): string {
  if (!bond) {
    return '';
  }

  const parts: string[] = [];
  const name = (bond.name || '').trim();
  const mlagId = (bond.mlag_id || '').trim();
  const kind = (bond.kind || '').trim().toLowerCase();
  const mode = (bond.mode || '').trim();

  if (name) {
    parts.push(name);
  }

  if (mlagId) {
    parts.push(/^mlag(?:\b|[-_\s]|\d)/i.test(mlagId) ? mlagId : `MLAG ${mlagId}`);
  } else if (mode) {
    if (kind === 'mlag' && !mode.toLowerCase().includes('mlag')) {
      parts.push('MLAG');
    }
    parts.push(mode);
  } else if (kind === 'mlag') {
    parts.push('MLAG');
  } else if (kind === 'lag') {
    parts.push('LAG');
  }

  return parts.join(' ');
}

export function formatBondStatusLabel(status?: string): string {
  switch ((status || '').trim().toLowerCase()) {
    case 'up':
      return '正常';
    case 'down':
      return '断开';
    case 'degraded':
      return '降级';
    default:
      return '未知';
  }
}

function appendBondGroupKeys(
  target: Set<string>,
  deviceKey: string,
  bond?: PortBondBrief | null
): void {
  if (!bond) {
    return;
  }
  const normalizedDeviceKey = (deviceKey || '').trim();
  if (normalizedDeviceKey && bond.id != null) {
    target.add(`bond:${normalizedDeviceKey}:${bond.id}`);
  }
  const mlagId = (bond.mlag_id || '').trim();
  if (mlagId) {
    target.add(`mlag:${mlagId}`);
  }
}

export function getLinkBondGroupKeys(link: NetworkTopologyLink): string[] {
  const keys = new Set<string>();
  if (!link) {
    return [];
  }
  appendBondGroupKeys(keys, link.source_key, link.a_bond_group);
  appendBondGroupKeys(keys, link.target_key, link.b_bond_group);
  return Array.from(keys);
}

interface EndpointBondSide {
  nodeKey: string;
  bond?: PortBondBrief | null;
}

function sideBondToken(side: EndpointBondSide): string {
  if (!side.bond || side.bond.id == null) {
    return '';
  }
  return `bond:${side.nodeKey}:${side.bond.id}`;
}

export function getLinkCollapseBundleKey(link: NetworkTopologyLink): string | null {
  if (!link || !link.source_key || !link.target_key) {
    return null;
  }
  if (!link.a_bond_group && !link.b_bond_group) {
    return null;
  }

  const sides: [EndpointBondSide, EndpointBondSide] = [
    { nodeKey: link.source_key, bond: link.a_bond_group },
    { nodeKey: link.target_key, bond: link.b_bond_group },
  ];

  sides.sort((a, b) => {
    if (a.nodeKey !== b.nodeKey) {
      return a.nodeKey < b.nodeKey ? -1 : 1;
    }
    const aId = a.bond?.id ?? -1;
    const bId = b.bond?.id ?? -1;
    return aId - bId;
  });

  const bondTokens = [sideBondToken(sides[0]), sideBondToken(sides[1])].filter(Boolean);
  if (bondTokens.length === 0) {
    return null;
  }

  return `bundle:${sides[0].nodeKey}<->${sides[1].nodeKey}::${bondTokens.join('|')}`;
}
