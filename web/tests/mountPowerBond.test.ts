import test from 'node:test';
import assert from 'node:assert/strict';

import type { Device, RoomRow } from '../src/types';
import type { NetworkTopologyLink, NetworkTopologyNode } from '../src/types/networkTopology';
import {
  formatPowerWatts,
  getEffectivePower,
  sumRoomPower,
} from '../src/utils/power';
import {
  formatBondStatusLabel,
  formatBondSummary,
  formatPortIP,
  formatPortIPSourceLabel,
  getLinkBondGroupKeys,
  getLinkCollapseBundleKey,
} from '../src/utils/bond';
import {
  DEFAULT_NETWORK_TOPOLOGY_FILTER,
  buildCanvasLinkBondIndex,
  filterNetworkTopology,
  foldTopologyLinks,
  formatCanvasEdgeLabel,
  getRelatedCanvasLinkIds,
} from '../src/utils/networkTopoGraph';

function makeDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 1,
    rack_id: 1,
    start_u: 1,
    u_height: 2,
    type: 'server',
    sub_brand: '',
    name: 'srv-01',
    hostname: 'srv-01',
    asset_tag: '',
    vendor: 'Dell',
    model: 'R750',
    serial_number: '',
    mgmt_ip: '10.0.0.1',
    sp_b_ip: '',
    bmc_ip: '10.0.1.1',
    notes: '',
    owner: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    mount_status: 'mounted',
    ...overrides,
  };
}

function makeTopoNode(
  key: string,
  name: string,
  overrides: Partial<NetworkTopologyNode> = {},
): NetworkTopologyNode {
  return {
    key,
    kind: 'device',
    device_id: 1,
    name,
    hostname: name,
    device_type: 'server',
    sub_brand: '',
    vendor: 'Lenovo',
    model: 'SR650',
    tier: 'endpoint',
    row_id: 1,
    row_name: 'A排',
    rack_id: 1,
    rack_code: 'A01',
    rack_name: 'A01',
    start_u: 10,
    u_height: 2,
    mgmt_ip: '192.168.10.11',
    sp_b_ip: '',
    bmc_ip: '',
    subnets: ['192.168.10.0/24'],
    online_status: 'online',
    health_status: 'ok',
    port_total: 8,
    port_used: 2,
    tags: [],
    ...overrides,
  };
}

function makeTopoLink(overrides: Partial<NetworkTopologyLink> = {}): NetworkTopologyLink {
  return {
    id: 1,
    source_key: 'dev:srv1',
    target_key: 'dev:swA',
    a_port_id: 101,
    a_port_name: 'eth0',
    a_port_kind: 'sfp28',
    a_port_speed_mbps: 25000,
    a_port_media: 'fiber',
    a_port_ips: [{ ip: '10.10.1.10', prefix: 24, source: 'bond', via: 'bond0' }],
    a_bond_group: {
      id: 10,
      name: 'bond0',
      kind: 'bond',
      mode: '802.3ad',
      link_status: 'up',
      speed_mbps: 50000,
    },
    b_port_id: 201,
    b_port_name: 'Eth1/1',
    b_port_kind: 'sfp28',
    b_port_speed_mbps: 25000,
    b_port_media: 'fiber',
    b_bond_group: {
      id: 100,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: '1',
      link_status: 'up',
      speed_mbps: 50000,
    },
    b_external: '',
    cable_kind: 'om4',
    cable_label: '',
    status: 'up',
    network_plane: 'business',
    vlan: '100',
    note: '',
    ...overrides,
  };
}

/* ---- power.ts tests ---- */

test('formatPowerWatts formats watts, kilowatts, zero, and invalid values cleanly', () => {
  assert.equal(formatPowerWatts(0), '0 W');
  assert.equal(formatPowerWatts(245.6), '246 W');
  assert.equal(formatPowerWatts(999), '999 W');
  assert.equal(formatPowerWatts(1000), '1.00 kW');
  assert.equal(formatPowerWatts(1560), '1.56 kW');
  assert.equal(formatPowerWatts(null), '--');
  assert.equal(formatPowerWatts(undefined), '--');
  assert.equal(formatPowerWatts(Number.NaN), '--');
  assert.equal(formatPowerWatts(-50), '--');
});

test('getEffectivePower handles mounted/unmounted, auto/redfish/manual, and off/offline states', () => {
  // Unmounted device always returns none
  const unmounted = makeDevice({
    mount_status: 'unmounted',
    estimated_power_watts: 350,
    effective_power_watts: 350,
    power_source: 'manual',
  });
  assert.deepEqual(getEffectivePower(unmounted), { watts: null, source: 'none' });

  // Auto mode uses Redfish telemetry when available
  const autoRedfish = makeDevice({
    power_display_mode: 'auto',
    estimated_power_watts: 400,
    telemetry: {
      device_id: 1,
      online_status: 'online',
      power_state: 'on',
      health_status: 'ok',
      power_watts: 312,
      cpu_model: '',
      cpu_count: 0,
      memory_gb: 0,
      disk_count: 0,
      disk_health_summary: '',
      firmware_version: '',
      os_info: '',
      last_error: '',
    },
  });
  assert.deepEqual(getEffectivePower(autoRedfish), { watts: 312, source: 'redfish' });

  // Auto mode falls back to manual estimate when Redfish power is absent
  const autoFallback = makeDevice({
    power_display_mode: 'auto',
    estimated_power_watts: 420,
  });
  assert.deepEqual(getEffectivePower(autoFallback), { watts: 420, source: 'manual' });

  // Manual mode prioritizes estimated_power_watts over Redfish
  const manualOverride = makeDevice({
    power_display_mode: 'manual',
    estimated_power_watts: 450,
    telemetry: {
      ...autoRedfish.telemetry!,
      power_watts: 312,
    },
  });
  assert.deepEqual(getEffectivePower(manualOverride), { watts: 450, source: 'manual' });

  // Powered-off device reports 0 W while keeping source attribution
  const poweredOff = makeDevice({
    power_display_mode: 'auto',
    estimated_power_watts: 400,
    telemetry: {
      ...autoRedfish.telemetry!,
      power_state: 'off',
      power_watts: 312,
    },
  });
  assert.deepEqual(getEffectivePower(poweredOff), { watts: 0, source: 'redfish' });

  // Offline device in manual mode reports 0 W with manual source
  const offlineManual = makeDevice({
    power_display_mode: 'manual',
    estimated_power_watts: 380,
    telemetry: {
      ...autoRedfish.telemetry!,
      online_status: 'offline',
      power_watts: null,
    },
  });
  assert.deepEqual(getEffectivePower(offlineManual), { watts: 0, source: 'manual' });

  // Backend pre-computed effective power is respected directly
  const backendComputed = makeDevice({
    effective_power_watts: 520,
    power_source: 'redfish',
  });
  assert.deepEqual(getEffectivePower(backendComputed), { watts: 520, source: 'redfish' });
});

test('sumRoomPower sums rack totals and returns null total when no powered devices exist', () => {
  const emptyRows: RoomRow[] = [
    {
      id: 1,
      name: 'A排',
      sort_order: 1,
      rack_count: 1,
      default_u_height: 42,
      aisle_direction: 'front',
      front_dir: 'down',
      view_side: 'front',
      prefix: 'A',
      pos_x: 0,
      pos_y: 0,
      racks: [
        {
          id: 1,
          row_id: 1,
          col_index: 0,
          code: 'A01',
          name: 'A01',
          total_u: 42,
          description: '',
          rel_x: 0,
          rel_y: 0,
          total_power_watts: 0,
          power_device_count: 0,
        },
      ],
    },
  ];
  assert.deepEqual(sumRoomPower(emptyRows), { totalWatts: null, deviceCount: 0 });

  const populatedRows: RoomRow[] = [
    {
      ...emptyRows[0],
      racks: [
        { ...emptyRows[0].racks![0], id: 1, total_power_watts: 1200, power_device_count: 3 },
        { ...emptyRows[0].racks![0], id: 2, total_power_watts: 850, power_device_count: 2 },
      ],
    },
  ];
  assert.deepEqual(sumRoomPower(populatedRows), { totalWatts: 2050, deviceCount: 5 });
});

/* ---- bond.ts tests ---- */

test('formatBondSummary deduplicates MLAG prefix and formats bond/lag/mlag modes', () => {
  assert.equal(
    formatBondSummary({
      id: 1,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: '1',
      link_status: 'up',
    }),
    'BAGG1 MLAG 1',
  );
  assert.equal(
    formatBondSummary({
      id: 2,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: 'MLAG-1',
      link_status: 'up',
    }),
    'BAGG1 MLAG-1',
  );
  assert.equal(
    formatBondSummary({
      id: 3,
      name: 'bond0',
      kind: 'bond',
      mode: '802.3ad',
      link_status: 'up',
    }),
    'bond0 802.3ad',
  );
  assert.equal(
    formatBondSummary({
      id: 4,
      name: 'Po10',
      kind: 'lag',
      mode: '',
      link_status: 'degraded',
    }),
    'Po10 LAG',
  );
  assert.equal(formatBondSummary(null), '');
});

test('formatPortIP, formatPortIPSourceLabel, and formatBondStatusLabel localize cleanly', () => {
  assert.equal(formatPortIP({ ip: '10.1.2.3', prefix: 24, source: 'direct' }), '10.1.2.3/24');
  assert.equal(formatPortIP({ ip: '10.1.2.3', source: 'mgmt' }), '10.1.2.3');
  assert.equal(formatPortIP({ ip: '   ', prefix: 24, source: 'direct' }), '');

  assert.equal(formatPortIPSourceLabel('direct'), '直配');
  assert.equal(formatPortIPSourceLabel('bond'), 'Bond');
  assert.equal(formatPortIPSourceLabel('vlan'), 'VLAN');
  assert.equal(formatPortIPSourceLabel('bridge'), '网桥');
  assert.equal(formatPortIPSourceLabel('bmc'), 'BMC');
  assert.equal(formatPortIPSourceLabel('mgmt'), '管理口');
  assert.equal(formatPortIPSourceLabel('other'), '未知');

  assert.equal(formatBondStatusLabel('up'), '正常');
  assert.equal(formatBondStatusLabel('degraded'), '降级');
  assert.equal(formatBondStatusLabel('down'), '断开');
  assert.equal(formatBondStatusLabel(''), '未知');
});

test('getLinkCollapseBundleKey and getLinkBondGroupKeys handle same-pair folding and cross-switch MLAG', () => {
  const legA1 = makeTopoLink({ id: 1, source_key: 'dev:srv1', target_key: 'dev:swA' });
  const legA2Reversed = makeTopoLink({
    id: 2,
    source_key: 'dev:swA',
    target_key: 'dev:srv1',
    a_bond_group: legA1.b_bond_group,
    b_bond_group: legA1.a_bond_group,
  });
  const legB1 = makeTopoLink({
    id: 3,
    source_key: 'dev:srv1',
    target_key: 'dev:swB',
    b_bond_group: {
      id: 200,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: '1',
      link_status: 'up',
    },
  });
  const plain = makeTopoLink({ id: 4, a_bond_group: null, b_bond_group: null });

  assert.equal(getLinkCollapseBundleKey(legA1), getLinkCollapseBundleKey(legA2Reversed));
  assert.notEqual(getLinkCollapseBundleKey(legA1), getLinkCollapseBundleKey(legB1));
  assert.equal(getLinkCollapseBundleKey(plain), null);

  const keysA = getLinkBondGroupKeys(legA1);
  const keysB = getLinkBondGroupKeys(legB1);
  assert.ok(keysA.includes('bond:dev:srv1:10'));
  assert.ok(keysA.includes('bond:dev:swA:100'));
  assert.ok(keysA.includes('mlag:1'));
  assert.ok(keysB.includes('bond:dev:srv1:10'));
  assert.ok(keysB.includes('mlag:1'));
});

/* ---- networkTopoGraph.ts T7 tests ---- */

test('foldTopologyLinks collapses same-pair bonds with deterministic fault-first representative and keeps cross-switch MLAG separate', () => {
  const upSlow = makeTopoLink({
    id: 1,
    status: 'up',
    a_port_speed_mbps: 10000,
    b_port_speed_mbps: 10000,
  });
  const faultLink = makeTopoLink({
    id: 2,
    status: 'fault',
    a_port_name: 'eth1',
    b_port_name: 'Eth1/2',
    a_port_speed_mbps: 10000,
    b_port_speed_mbps: 10000,
  });
  const reservedFast = makeTopoLink({
    id: 3,
    status: 'reserved',
    a_port_name: 'eth2',
    b_port_name: 'Eth1/3',
    a_port_speed_mbps: 25000,
    b_port_speed_mbps: 25000,
  });
  const crossSwitchLeg = makeTopoLink({
    id: 4,
    target_key: 'dev:swB',
    a_port_name: 'eth3',
    b_port_name: 'Eth1/1',
    b_bond_group: {
      id: 200,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: '1',
      link_status: 'up',
    },
  });
  const plainLink = makeTopoLink({
    id: 5,
    source_key: 'dev:srv2',
    target_key: 'dev:swA',
    a_bond_group: null,
    b_bond_group: null,
  });

  const folded = foldTopologyLinks(
    [upSlow, faultLink, reservedFast, crossSwitchLeg, plainLink],
    true,
  );

  // 3 links: folded bundle (fault rep id=2), cross-switch leg (id=4), plain link (id=5)
  assert.equal(folded.links.length, 3);
  assert.equal(folded.links[0].id, 2, 'fault member must be selected as representative');
  assert.equal(folded.links[0].status, 'fault');

  const members = folded.bundledLinksByRepId.get(2);
  assert.ok(members);
  assert.deepEqual(
    members.map((m) => m.id),
    [2, 3, 1],
    'members ordered deterministically by severity > speed > id',
  );
  assert.equal(folded.repIdByMemberId.get(1), 2);
  assert.equal(folded.repIdByMemberId.get(2), 2);
  assert.equal(folded.repIdByMemberId.get(3), 2);
  assert.equal(folded.bundledLinksByRepId.has(4), false, 'single cross-switch leg stays unbundled');
  assert.equal(folded.bundledLinksByRepId.has(5), false);

  // Unfolded keeps all 5 links with identity mapping
  const unfolded = foldTopologyLinks(
    [upSlow, faultLink, reservedFast, crossSwitchLeg, plainLink],
    false,
  );
  assert.equal(unfolded.links.length, 5);
  assert.equal(unfolded.bundledLinksByRepId.size, 0);
  assert.equal(unfolded.repIdByMemberId.get(3), 3);
});

test('buildCanvasLinkBondIndex and getRelatedCanvasLinkIds link cross-switch MLAG legs', () => {
  const legA1 = makeTopoLink({ id: 10, target_key: 'dev:swA' });
  const legA2 = makeTopoLink({ id: 11, target_key: 'dev:swA', a_port_name: 'eth1', b_port_name: 'Eth1/2' });
  const legB = makeTopoLink({
    id: 20,
    target_key: 'dev:swB',
    a_port_name: 'eth2',
    b_port_name: 'Eth1/1',
    b_bond_group: {
      id: 200,
      name: 'BAGG1',
      kind: 'mlag',
      mode: '802.3ad',
      mlag_id: '1',
      link_status: 'up',
    },
  });
  const unrelated = makeTopoLink({
    id: 30,
    source_key: 'dev:srv2',
    target_key: 'dev:swA',
    a_bond_group: null,
    b_bond_group: null,
  });

  const folded = foldTopologyLinks([legA1, legA2, legB, unrelated], true);
  const index = buildCanvasLinkBondIndex(folded.links, folded.bundledLinksByRepId);

  const relFromBundle = getRelatedCanvasLinkIds(10, index);
  assert.ok(relFromBundle.has(10));
  assert.ok(relFromBundle.has(20));
  assert.equal(relFromBundle.has(30), false);

  const relFromCrossLeg = getRelatedCanvasLinkIds(20, index);
  assert.ok(relFromCrossLeg.has(10));
  assert.ok(relFromCrossLeg.has(20));
  assert.equal(relFromCrossLeg.has(30), false);
});

test('formatCanvasEdgeLabel builds concise labels without middle dots', () => {
  const m1 = makeTopoLink({ id: 1, a_port_speed_mbps: 25000, b_port_speed_mbps: 25000 });
  const m2 = makeTopoLink({ id: 2, a_port_speed_mbps: 25000, b_port_speed_mbps: 25000 });
  const m3 = makeTopoLink({ id: 3, a_port_speed_mbps: 10000, b_port_speed_mbps: 10000 });
  const plain = makeTopoLink({ id: 4, a_bond_group: null, b_bond_group: null });

  const sameSpeedBundleLabel = formatCanvasEdgeLabel(m1, [m1, m2], 'eth0↔Eth1/1 25G');
  assert.equal(sameSpeedBundleLabel, 'BAGG1 MLAG 1 2x25G');
  assert.equal(sameSpeedBundleLabel.includes('\u00b7'), false);

  const mixedSpeedBundleLabel = formatCanvasEdgeLabel(m1, [m1, m3], 'eth0↔Eth1/1 25G');
  assert.equal(mixedSpeedBundleLabel, 'BAGG1 MLAG 1 2条 35G');
  assert.equal(mixedSpeedBundleLabel.includes('\u00b7'), false);

  const singleMlagLabel = formatCanvasEdgeLabel(m1, undefined, 'eth0↔Eth1/1 25G');
  assert.equal(singleMlagLabel, 'BAGG1 MLAG 1 / eth0↔Eth1/1 25G');
  assert.equal(singleMlagLabel.includes('\u00b7'), false);

  const plainLabel = formatCanvasEdgeLabel(plain, undefined, 'eth0↔Eth1/1 25G');
  assert.equal(plainLabel, 'eth0↔Eth1/1 25G');
});

test('filterNetworkTopology matches links by bond name, MLAG ID, and port IPv4', () => {
  const nodes = [
    makeTopoNode('dev:srv1', 'Server-1'),
    makeTopoNode('dev:swA', 'Switch-A', { device_type: 'switch', tier: 'access' }),
    makeTopoNode('dev:srv2', 'Server-2'),
  ];
  const l1 = makeTopoLink({
    id: 1,
    source_key: 'dev:srv1',
    target_key: 'dev:swA',
    a_port_ips: [{ ip: '10.20.30.40', prefix: 24, source: 'bond', via: 'bond0' }],
  });
  const l2 = makeTopoLink({
    id: 2,
    source_key: 'dev:srv2',
    target_key: 'dev:swA',
    a_bond_group: null,
    b_bond_group: null,
    a_port_ips: [{ ip: '172.16.8.9', prefix: 24, source: 'direct' }],
  });

  const byBond = filterNetworkTopology(nodes, [l1, l2], {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    searchQuery: 'BAGG1',
  });
  assert.equal(byBond.matchedLinkIds.has(1), true);
  assert.equal(byBond.matchedLinkIds.has(2), false);

  const byMlag = filterNetworkTopology(nodes, [l1, l2], {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    searchQuery: 'MLAG 1',
  });
  assert.equal(byMlag.matchedLinkIds.has(1), true);
  assert.equal(byMlag.matchedLinkIds.has(2), false);

  const byPortIP = filterNetworkTopology(nodes, [l1, l2], {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    searchQuery: '172.16.8.9/24',
  });
  assert.equal(byPortIP.matchedLinkIds.has(2), true);
  assert.equal(byPortIP.matchedLinkIds.has(1), false);
});
