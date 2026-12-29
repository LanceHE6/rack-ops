import test from 'node:test';
import assert from 'node:assert/strict';

import type {
  LayoutNodeBox,
  NetworkTopologyLink,
  NetworkTopologyNode,
} from '../src/types/networkTopology';
import {
  DEFAULT_NETWORK_TOPOLOGY_FILTER,
  computeLinkGeometries,
  computeTopologyLayout,
  estimateTextWidth,
  filterNetworkTopology,
  findNetworkPaths,
  measureNodeCard,
  wrapTextToWidth,
} from '../src/utils/networkTopoGraph';
import {
  buildExportFilename,
  buildTopologySvgString,
  escapeXml,
  getTopologyThemeTokens,
} from '../src/utils/networkTopoExport';

function makeDeviceNode(
  id: number,
  overrides: Partial<NetworkTopologyNode> = {},
): NetworkTopologyNode {
  return {
    key: `dev:${id}`,
    kind: 'device',
    device_id: id,
    name: `Device-${id}`,
    hostname: `host-${id}`,
    device_type: 'server',
    sub_brand: '',
    vendor: 'Lenovo',
    model: 'SR650',
    tier: 'endpoint',
    row_id: 1,
    row_name: 'A排',
    rack_id: 1,
    rack_code: 'A01',
    rack_name: 'A排-01号机柜',
    start_u: 10 + id,
    u_height: 2,
    mgmt_ip: `192.168.10.${10 + id}`,
    sp_b_ip: '',
    bmc_ip: `10.10.10.${10 + id}`,
    subnets: ['192.168.10.0/24', '10.10.10.0/24'],
    online_status: 'online',
    health_status: 'ok',
    port_total: 8,
    port_used: 2,
    tags: [],
    ...overrides,
  };
}

function makeExternalNode(
  name: string,
  overrides: Partial<NetworkTopologyNode> = {},
): NetworkTopologyNode {
  return {
    key: `ext:${name}`,
    kind: 'external',
    name,
    hostname: '',
    device_type: 'external',
    sub_brand: '',
    vendor: '',
    model: '',
    tier: 'external',
    row_name: '',
    rack_code: '',
    rack_name: '',
    start_u: 0,
    u_height: 0,
    mgmt_ip: '',
    sp_b_ip: '',
    bmc_ip: '',
    subnets: [],
    online_status: 'unknown',
    health_status: 'unknown',
    port_total: 0,
    port_used: 0,
    tags: [],
    ...overrides,
  };
}

function makeLink(
  id: number,
  sourceKey: string,
  targetKey: string,
  overrides: Partial<NetworkTopologyLink> = {},
): NetworkTopologyLink {
  return {
    id,
    source_key: sourceKey,
    target_key: targetKey,
    a_port_id: id * 10 + 1,
    a_port_name: `SFP+${id}`,
    a_port_kind: 'sfp_plus',
    a_port_speed_mbps: 10000,
    a_port_media: 'fiber',
    b_port_id: id * 10 + 2,
    b_port_name: `eth${id}`,
    b_port_kind: 'sfp_plus',
    b_port_speed_mbps: 10000,
    b_port_media: 'fiber',
    b_external: '',
    cable_kind: 'om4',
    cable_label: `C-${id}`,
    length_m: 3,
    status: 'up',
    network_plane: 'business',
    vlan: '100',
    note: '',
    ...overrides,
  };
}

function assertBoxesZeroOverlap(boxes: LayoutNodeBox[]) {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = !(
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y
      );
      assert.equal(
        overlap,
        false,
        `Nodes ${a.key} (${a.x},${a.y},${a.width}x${a.height}) and ${b.key} (${b.x},${b.y},${b.width}x${b.height}) must not overlap`,
      );
    }
  }
}

function assertXmlWellFormed(svg: string) {
  assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(svg.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(!svg.includes('<foreignObject'));
  const withoutStdNs = svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
  assert.ok(!/https?:\/\//i.test(withoutStdNs), 'SVG must not contain external http(s) URLs');
  assert.ok(!svg.includes('NaN'), 'SVG must not contain NaN coordinates');

  // Simple XML tag stack balance validator (ignoring <?...?> and self-closing <.../>)
  const body = svg.replace(/^<\?xml[^?]*\?>\s*/, '');
  const tagRegex = /<\/?([a-zA-Z0-9_-]+)(?:\s+[^<>]*?)?\s*(\/?)>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(body)) !== null) {
    const full = match[0];
    const tag = match[1];
    const selfClosing = match[2] === '/';
    if (full.startsWith('</')) {
      const top = stack.pop();
      assert.equal(top, tag, `Mismatched closing tag </${tag}>, expected </${top}>`);
    } else if (!selfClosing) {
      stack.push(tag);
    }
  }
  assert.equal(stack.length, 0, `Unclosed XML tags remaining: ${stack.join(', ')}`);
}

test('filterNetworkTopology: multi-dimension filtering preserves referential integrity and prunes externals', () => {
  const nodes: NetworkTopologyNode[] = [
    makeExternalNode('Core-GW'),
    makeDeviceNode(1, {
      name: 'Core-SW-A',
      device_type: 'switch',
      tier: 'core',
      row_id: 1,
      rack_id: 1,
      rack_code: 'A01',
      subnets: ['192.168.10.0/24'],
      online_status: 'online',
      health_status: 'ok',
    }),
    makeDeviceNode(2, {
      name: 'K8s-Node-01',
      device_type: 'server',
      tier: 'endpoint',
      row_id: 1,
      rack_id: 1,
      rack_code: 'A01',
      subnets: ['192.168.10.0/24'],
      online_status: 'online',
      health_status: 'warning',
      tags: [{ id: 1, name: 'K8S', color: '#38bdf8' }],
    }),
    makeDeviceNode(3, {
      name: 'SAN-Storage-01',
      device_type: 'storage',
      tier: 'endpoint',
      row_id: 2,
      row_name: 'B排',
      rack_id: 2,
      rack_code: 'B01',
      rack_name: 'B排-01号机柜',
      mgmt_ip: '192.168.20.5',
      bmc_ip: '',
      subnets: ['192.168.20.0/24'],
      online_status: 'offline',
      health_status: 'critical',
    }),
    makeDeviceNode(4, {
      name: 'Isolated-Server',
      device_type: 'server',
      tier: 'endpoint',
      row_id: 1,
      rack_id: 1,
    }),
  ];

  const links: NetworkTopologyLink[] = [
    makeLink(1, 'dev:1', 'ext:Core-GW', { network_plane: 'uplink', status: 'up', b_external: 'Core-GW' }),
    makeLink(2, 'dev:1', 'dev:2', { network_plane: 'business', status: 'up', cable_label: 'BUS-01' }),
    makeLink(3, 'dev:1', 'dev:3', { network_plane: 'storage', status: 'fault', cable_label: 'SAN-ERR' }),
  ];

  // 1. 按机排 rowId=1 筛选：B排设备 dev:3 隐藏，连线 3 被剔除，ext:Core-GW 因仍连 dev:1 而保留
  const row1 = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    rowId: 1,
  });
  assert.deepEqual(
    row1.nodes.map((n) => n.key),
    ['ext:Core-GW', 'dev:1', 'dev:2', 'dev:4'],
  );
  assert.deepEqual(row1.links.map((l) => l.id), [1, 2]);
  assert.equal(row1.stats.isolated_devices, 1);

  // 2. hideIsolated 隐藏孤立设备 dev:4
  const noIso = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    rowId: 1,
    hideIsolated: true,
  });
  assert.ok(!noIso.nodes.some((n) => n.key === 'dev:4'));

  // 3. 按网段 + 隐藏孤立：仅 192.168.20.0/24（dev:3），其关联链路两端 dev:1 不在网段内故无保留链路，外部节点裁剪
  const subnetRes = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    subnet: '192.168.20.0/24',
  });
  assert.deepEqual(subnetRes.nodes.map((n) => n.key), ['dev:3']);
  assert.equal(subnetRes.links.length, 0);

  // 4. 按设备状态 alert / offline
  const alertRes = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    deviceStatus: 'alert',
  });
  assert.deepEqual(alertRes.nodes.map((n) => n.key), ['dev:2', 'dev:3']);
  const offlineRes = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    deviceStatus: 'offline',
  });
  assert.deepEqual(offlineRes.nodes.map((n) => n.key), ['dev:3']);

  // 5. 按网络平面 storage + 链路状态 fault
  const storageFault = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    networkPlane: 'storage',
    linkStatus: 'fault',
    hideIsolated: true,
  });
  assert.deepEqual(storageFault.links.map((l) => l.id), [3]);
  assert.deepEqual(storageFault.nodes.map((n) => n.key), ['dev:1', 'dev:3']);

  // 6. 显式只看 external 设备类型
  const extOnly = filterNetworkTopology(nodes, links, {
    ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
    deviceType: 'external',
  });
  assert.deepEqual(extOnly.nodes.map((n) => n.key), ['ext:Core-GW']);
});

test('search matching across device name, IP, rack, tags, port names, and cable label', () => {
  const nodes = [
    makeDeviceNode(1, {
      name: 'H3C-Core',
      hostname: 'sw-core-01',
      mgmt_ip: '172.16.1.10',
      sp_b_ip: '172.16.2.10',
      bmc_ip: '10.99.0.10',
      rack_code: 'R99',
      tags: [{ id: 1, name: '生产核心', color: '#34d399' }],
    }),
    makeDeviceNode(2, { name: 'Compute-Node-B', rack_code: 'A02' }),
  ];
  const links = [
    makeLink(10, 'dev:1', 'dev:2', {
      a_port_name: 'QSFP28-1',
      b_port_name: 'eth0',
      cable_label: 'FIBER-TRUNK-88',
    }),
  ];

  for (const query of ['H3C-Core', 'sw-core-01', '172.16.2.10', '10.99.0.10', 'R99', '生产核心']) {
    const res = filterNetworkTopology(nodes, links, {
      ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
      searchQuery: query,
    });
    assert.ok(res.matchedNodeKeys.has('dev:1'), `Expected dev:1 matched for query "${query}"`);
  }

  for (const linkQuery of ['QSFP28-1', 'FIBER-TRUNK-88']) {
    const res = filterNetworkTopology(nodes, links, {
      ...DEFAULT_NETWORK_TOPOLOGY_FILTER,
      searchQuery: linkQuery,
    });
    assert.ok(res.matchedLinkIds.has(10), `Expected link 10 matched for "${linkQuery}"`);
    assert.ok(res.matchedNodeKeys.has('dev:1') && res.matchedNodeKeys.has('dev:2'));
  }
});

test('findNetworkPaths: shortest, K-paths, skipFault, parallel representative link, self & unreachable', () => {
  const nodes = [
    makeDeviceNode(1, { name: 'A', device_type: 'server' }),
    makeDeviceNode(2, { name: 'B', device_type: 'switch' }),
    makeDeviceNode(3, { name: 'C', device_type: 'switch' }),
    makeDeviceNode(4, { name: 'D', device_type: 'server' }),
    makeDeviceNode(5, { name: 'E', device_type: 'switch' }),
    makeDeviceNode(6, { name: 'Isolated', device_type: 'server' }),
    makeDeviceNode(7, { name: 'TransitServer', device_type: 'server' }),
  ];

  const links: NetworkTopologyLink[] = [
    // A <-> B 有两条平行链路：id=1 (10G reserved), id=2 (25G up) -> 代表链路应选 id=2
    makeLink(1, 'dev:1', 'dev:2', { status: 'reserved', a_port_speed_mbps: 10000, b_port_speed_mbps: 10000 }),
    makeLink(2, 'dev:1', 'dev:2', { status: 'up', a_port_speed_mbps: 25000, b_port_speed_mbps: 25000 }),
    makeLink(3, 'dev:2', 'dev:4', { status: 'up' }),
    // 备选路径 A -> C -> D
    makeLink(4, 'dev:1', 'dev:3', { status: 'up' }),
    makeLink(5, 'dev:3', 'dev:4', { status: 'up' }),
    // 更长路径 A -> C -> E -> D
    makeLink(6, 'dev:3', 'dev:5', { status: 'up' }),
    makeLink(7, 'dev:5', 'dev:4', { status: 'up' }),
    // 直连故障路径 A -> D (fault)
    makeLink(8, 'dev:1', 'dev:4', { status: 'fault' }),
    // 自环不应干扰跳数计算
    makeLink(9, 'dev:1', 'dev:1', { status: 'up' }),
  ];

  // 1. 同节点 0 跳
  const selfRes = findNetworkPaths(nodes, links, 'dev:1', 'dev:1');
  assert.equal(selfRes.reachable, true);
  assert.equal(selfRes.paths.length, 1);
  assert.equal(selfRes.paths[0].hopCount, 0);
  assert.equal(selfRes.paths[0].isSelf, true);

  // 2. skipFault = true：忽略直连故障链路 8，返回 2 跳与 3 跳路径，且 A->B 跳包含 2 条平行链路且主链路为 id=2
  const resNoFault = findNetworkPaths(nodes, links, 'dev:1', 'dev:4', { skipFault: true, maxPaths: 5 });
  assert.equal(resNoFault.reachable, true);
  assert.equal(resNoFault.paths.length, 3);
  assert.deepEqual(
    resNoFault.paths.map((p) => p.hopCount),
    [2, 2, 3],
  );
  const abPath = resNoFault.paths.find((p) => p.nodeKeys[1] === 'dev:2')!;
  assert.equal(abPath.hops[0].representativeLink.id, 2);
  assert.deepEqual(abPath.hops[0].parallelLinkIds, [2, 1]);
  assert.equal(abPath.hops[0].parallelCount, 2);

  // 3. skipFault = false：包含直连 1 跳故障路径
  const resWithFault = findNetworkPaths(nodes, links, 'dev:1', 'dev:4', { skipFault: false, maxPaths: 5 });
  assert.equal(resWithFault.paths[0].hopCount, 1);
  assert.equal(resWithFault.paths[0].hops[0].representativeLink.id, 8);

  // 4. maxDepth 限制
  const resDepth1 = findNetworkPaths(nodes, links, 'dev:1', 'dev:4', { skipFault: true, maxDepth: 1 });
  assert.equal(resDepth1.reachable, false);

  // 5. 不可达节点
  const unreach = findNetworkPaths(nodes, links, 'dev:1', 'dev:6');
  assert.equal(unreach.reachable, false);
  assert.equal(unreach.paths.length, 0);

  // 6. 回归测试：服务器节点不可充当中间转发跳点（即使同时连到两台交换机）
  const serverTransitLinks: NetworkTopologyLink[] = [
    makeLink(101, 'dev:2', 'dev:7', { status: 'up' }),
    makeLink(102, 'dev:7', 'dev:3', { status: 'up' }),
  ];
  const noServerTransit = findNetworkPaths(nodes, serverTransitLinks, 'dev:2', 'dev:3');
  assert.equal(noServerTransit.reachable, false);
});

test('dynamic zero-truncation node sizing and multi-line wrapping for long CJK and unbroken ASCII names', () => {
  const longCjk =
    '超长核心数据中心高性能人工智能GPU大规模分布式训练集群核心汇聚骨干交换机节点一号机房B排03号机柜';
  const longUnbrokenAscii = 'SuperLongUnbrokenCoreSwitchHostIdentifierWithoutAnySpacesOrSeparators2026Production';

  const cjkNode = makeDeviceNode(101, { name: longCjk, hostname: 'gpu-cluster-core-sw-01' });
  const asciiNode = makeDeviceNode(102, { name: longUnbrokenAscii });
  const normalNode = makeDeviceNode(103, { name: 'TOR-A01', hostname: 'tor-a01' });

  const mNormal = measureNodeCard(normalNode);
  assert.ok(mNormal.width >= 200 && mNormal.width <= 280);

  for (const [label, node] of [
    ['CJK', cjkNode],
    ['Unbroken ASCII', asciiNode],
  ] as const) {
    const m = measureNodeCard(node);
    assert.ok(m.width >= 200 && m.width <= 280, `${label} width ${m.width} out of [200, 280]`);
    assert.ok(m.titleLines.length > 2, `${label} should wrap beyond 2 lines without capping`);
    assert.ok(m.height > mNormal.height, `${label} card height ${m.height} should expand`);

    const joined = m.titleLines.join('');
    assert.ok(!joined.includes('...'), `${label} must not contain ellipsis`);
    assert.equal(joined.replace(/\s+/g, ''), node.name.replace(/\s+/g, ''), `${label} text must not drop characters`);

    for (const line of m.titleLines) {
      const est = estimateTextWidth(line, 'title');
      assert.ok(
        est <= m.width - 44 + 1,
        `${label} wrapped line "${line}" estimated width ${est} exceeds available ${m.width - 44}`,
      );
    }
  }

  const wrapped = wrapTextToWidth('AlphaBetaGammaDeltaEpsilonZetaEtaTheta', 90, 'title');
  assert.ok(wrapped.length >= 3);
  assert.equal(wrapped.join(''), 'AlphaBetaGammaDeltaEpsilonZetaEtaTheta');
});

test('computeTopologyLayout: zero overlap in tier mode, rack mode, and partial saved positions', () => {
  const nodes: NetworkTopologyNode[] = [
    makeExternalNode('外部核心出口路由器-ChinaNet-BGP-Edge-01'),
    makeDeviceNode(1, { name: 'Core-A', device_type: 'switch', tier: 'core', rack_code: 'A01', start_u: 42 }),
    makeDeviceNode(2, { name: 'Core-B', device_type: 'switch', tier: 'core', rack_code: 'A02', start_u: 42 }),
    makeDeviceNode(3, { name: 'Access-1', device_type: 'switch', tier: 'access', rack_code: 'A01', start_u: 40 }),
    makeDeviceNode(4, { name: 'Access-2', device_type: 'switch', tier: 'access', rack_id: 2, rack_code: 'B01', row_id: 2, row_name: 'B排', start_u: 40 }),
  ];

  // 在 endpoint 层放 9 台设备触发多行换行（MAX_PER_ROW=6）
  for (let i = 5; i <= 13; i++) {
    nodes.push(
      makeDeviceNode(i, {
        name: i === 7 ? '超长名称计算节点-K8S-Worker-Cluster-Node-07-GPU-Training-Host' : `Server-${i}`,
        device_type: i === 12 ? 'storage' : 'server',
        tier: 'endpoint',
        rack_id: i % 2 === 0 ? 1 : 2,
        rack_code: i % 2 === 0 ? 'A01' : 'B01',
        row_id: i % 2 === 0 ? 1 : 2,
        row_name: i % 2 === 0 ? 'A排' : 'B排',
        start_u: i * 2,
      }),
    );
  }

  const links: NetworkTopologyLink[] = [
    makeLink(1, 'dev:1', 'ext:外部核心出口路由器-ChinaNet-BGP-Edge-01'),
    makeLink(2, 'dev:1', 'dev:3'),
    makeLink(3, 'dev:2', 'dev:4'),
    makeLink(4, 'dev:3', 'dev:5'),
    makeLink(5, 'dev:3', 'dev:7'),
    makeLink(6, 'dev:4', 'dev:12'),
  ];

  // 1. 默认拓扑视图（tier key）：无汇聚/SAN/计算层级框，全自动无重叠布局
  const tierLayout = computeTopologyLayout(nodes, links, 'tier');
  assertBoxesZeroOverlap(tierLayout.nodes);
  assert.equal(tierLayout.zones.length, 0);

  // 2. Rack 模式零重叠 + 同机柜内按 start_u 降序排列
  const rackLayout = computeTopologyLayout(nodes, links, 'rack');
  assertBoxesZeroOverlap(rackLayout.nodes);
  const a01Zone = rackLayout.zones.find((z) => z.rackCode === 'A01')!;
  assert.ok(a01Zone);
  for (let i = 1; i < a01Zone.nodeKeys.length; i++) {
    const prev = rackLayout.nodeMap[a01Zone.nodeKeys[i - 1]];
    const curr = rackLayout.nodeMap[a01Zone.nodeKeys[i]];
    assert.ok(prev.node.start_u >= curr.node.start_u, 'Rack nodes must be sorted by start_u desc');
    assert.ok(prev.y + prev.height < curr.y, 'Rack nodes must stack vertically without overlap');
  }

  // 3. 部分已保存坐标 + 新增未保存节点碰撞推离：确保零重叠且 Zone 边框随保存节点扩展
  const partialNodes = nodes.map((n, idx) => {
    if (idx === 0) return { ...n, positions: { tier: { x: 180, y: 120 } } };
    if (idx === 1) return { ...n, positions: { tier: { x: 180, y: 120 } } }; // 故意与 idx=0 同位置测试兜底防重叠
    if (idx === 5) return { ...n, positions: { tier: { x: 1200, y: 950 } } };
    return n;
  });
  const partialLayout = computeTopologyLayout(partialNodes, links, 'tier');
  assertBoxesZeroOverlap(partialLayout.nodes);
  for (const zone of partialLayout.zones) {
    for (const nk of zone.nodeKeys) {
      const b = partialLayout.nodeMap[nk];
      assert.ok(b.x >= zone.x && b.x + b.width <= zone.x + zone.width);
      assert.ok(b.y >= zone.y && b.y + b.height <= zone.y + zone.height);
    }
  }
});

test('regression: zones pairwise zero overlap in tier/rack modes and strict vertical alignment inside rack stacks', () => {
  const nodes: NetworkTopologyNode[] = [
    makeExternalNode('External-GW-01'),
    makeDeviceNode(1, { name: 'SW-Core-A', device_type: 'switch', tier: 'core', row_id: 1, row_name: 'A排', rack_id: 1, rack_code: 'A01', start_u: 42 }),
    makeDeviceNode(2, { name: 'Server-A01-LongerNameWidthCheck-01', device_type: 'server', tier: 'endpoint', row_id: 1, row_name: 'A排', rack_id: 1, rack_code: 'A01', start_u: 20 }),
    makeDeviceNode(3, { name: 'Srv2', device_type: 'server', tier: 'endpoint', row_id: 1, row_name: 'A排', rack_id: 1, rack_code: 'A01', start_u: 10 }),
    makeDeviceNode(4, { name: 'SW-ToR-A02', device_type: 'switch', tier: 'access', row_id: 1, row_name: 'A排', rack_id: 2, rack_code: 'A02', start_u: 40 }),
    makeDeviceNode(5, { name: 'Storage-A02-01', device_type: 'storage', tier: 'endpoint', row_id: 1, row_name: 'A排', rack_id: 2, rack_code: 'A02', start_u: 18 }),
    makeDeviceNode(6, { name: 'Compute-B01-01', device_type: 'server', tier: 'endpoint', row_id: 2, row_name: 'B排', rack_id: 3, rack_code: 'B01', start_u: 12 }),
    makeDeviceNode(7, { name: 'Compute-B01-02', device_type: 'server', tier: 'endpoint', row_id: 2, row_name: 'B排', rack_id: 3, rack_code: 'B01', start_u: 8 }),
  ];

  const links: NetworkTopologyLink[] = [
    makeLink(1, 'dev:1', 'ext:External-GW-01'),
    makeLink(2, 'dev:1', 'dev:4'),
    makeLink(3, 'dev:4', 'dev:2'),
    makeLink(4, 'dev:4', 'dev:5'),
  ];

  const assertZonesZeroOverlap = (zones: { id: string; x: number; y: number; width: number; height: number }[], modeLabel: string) => {
    for (let i = 0; i < zones.length; i++) {
      for (let j = i + 1; j < zones.length; j++) {
        const a = zones[i];
        const b = zones[j];
        const overlap = !(
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        );
        assert.equal(
          overlap,
          false,
          `${modeLabel} zones ${a.id} and ${b.id} must not overlap`,
        );
      }
    }
  };

  const tierLayout = computeTopologyLayout(nodes, links, 'tier');
  assertBoxesZeroOverlap(tierLayout.nodes);
  assertZonesZeroOverlap(tierLayout.zones, 'tier');

  const rackLayout = computeTopologyLayout(nodes, links, 'rack');
  assertBoxesZeroOverlap(rackLayout.nodes);
  assertZonesZeroOverlap(rackLayout.zones, 'rack');

  // 每个机柜内（无保存坐标时）所有成员卡片中心 X 严格垂直对齐，绝不出现错位 zigzag
  for (const zone of rackLayout.zones) {
    if (zone.nodeKeys.length <= 1) continue;
    const first = rackLayout.nodeMap[zone.nodeKeys[0]];
    const firstCenterX = first.x + first.width / 2;
    for (let i = 1; i < zone.nodeKeys.length; i++) {
      const curr = rackLayout.nodeMap[zone.nodeKeys[i]];
      const currCenterX = curr.x + curr.width / 2;
      assert.ok(
        Math.abs(firstCenterX - currCenterX) < 1e-6,
        `Rack zone ${zone.id} nodes ${first.key} (${firstCenterX}) and ${curr.key} (${currCenterX}) must be vertically aligned`,
      );
    }
  }
});

test('computeLinkGeometries: parallel separation, self-loops, staggered labels, and len < 1e-6 zero-vector guard', () => {
  const n1 = makeDeviceNode(1, { name: 'SW-A', tier: 'core' });
  const n2 = makeDeviceNode(2, { name: 'SW-B', tier: 'access' });
  const layout = computeTopologyLayout([n1, n2], [], 'tier');

  const links: NetworkTopologyLink[] = [
    makeLink(1, 'dev:1', 'dev:2', { a_port_name: 'P1', b_port_name: 'P1' }),
    makeLink(2, 'dev:2', 'dev:1', { a_port_name: 'P2', b_port_name: 'P2' }), // 反向平行链路
    makeLink(3, 'dev:1', 'dev:2', { a_port_name: 'P3', b_port_name: 'P3' }),
    makeLink(4, 'dev:1', 'dev:1', { a_port_name: 'Loop1', b_port_name: 'Loop2' }),
    makeLink(5, 'dev:1', 'dev:1', { a_port_name: 'Loop3', b_port_name: 'Loop4' }),
  ];

  const geoms = computeLinkGeometries(links, layout.nodeMap, 'tier');
  assert.equal(geoms.length, 5);

  const parallelPaths = new Set(geoms.slice(0, 3).map((g) => g.pathD));
  assert.equal(parallelPaths.size, 3, 'All 3 parallel links must have distinct Bezier paths');

  const selfLoops = geoms.filter((g) => g.isSelfLoop);
  assert.equal(selfLoops.length, 2);
  assert.notEqual(selfLoops[0].pathD, selfLoops[1].pathD);

  // 零向量退化保护：强行令两节点坐标完全重合（len === 0）
  const overlappingMap: Record<string, LayoutNodeBox> = {
    'dev:1': { ...layout.nodeMap['dev:1'], x: 200, y: 200 },
    'dev:2': { ...layout.nodeMap['dev:2'], x: 200, y: 200 },
  };
  const degenerateGeoms = computeLinkGeometries(links, overlappingMap, 'tier');
  for (const g of degenerateGeoms) {
    assert.ok(!g.pathD.includes('NaN'), `Path must not contain NaN: ${g.pathD}`);
    assert.ok(Number.isFinite(g.sourcePoint.x) && Number.isFinite(g.sourcePoint.y));
    assert.ok(Number.isFinite(g.targetPoint.x) && Number.isFinite(g.targetPoint.y));
    assert.ok(Number.isFinite(g.controlPoint1.x) && Number.isFinite(g.controlPoint1.y));
    assert.ok(Number.isFinite(g.controlPoint2.x) && Number.isFinite(g.controlPoint2.y));
    assert.ok(Number.isFinite(g.labelPoint.x) && Number.isFinite(g.labelPoint.y));
  }
});

test('buildTopologySvgString: well-formed XML, XSS escaping, theme colors, and >=640x360 empty state', () => {
  // 1. 空图谱最小尺寸与占位符校验
  const emptyLayout = computeTopologyLayout([], [], 'tier');
  const emptySvgDark = buildTopologySvgString({
    layout: emptyLayout,
    links: [],
    theme: 'dark',
  });
  assertXmlWellFormed(emptySvgDark);
  assert.ok(emptySvgDark.includes('width="640" height="360"'));
  assert.ok(emptySvgDark.includes('#0B0E14'));
  assert.ok(emptySvgDark.includes(getTopologyThemeTokens('dark').canvasBg));
  assert.ok(emptySvgDark.includes('暂无符合当前筛选条件的拓扑节点'));

  // 2. 特殊字符转义 + dark/light 主题 + 长多行标签导出
  const evilName = 'Core<Switch>&"Prod"\'01';
  const n1 = makeDeviceNode(1, {
    name: evilName,
    device_type: 'switch',
    tier: 'core',
    tags: [{ id: 1, name: 'A&B<Tag>', color: '#3B82F6' }],
  });
  const n2 = makeExternalNode('Ext<Router>&"GW"');
  const link = makeLink(1, 'dev:1', 'ext:Ext<Router>&"GW"', {
    cable_label: 'C<1>&"A"',
    status: 'fault',
  });
  const layout = computeTopologyLayout([n1, n2], [link], 'tier');

  const darkSvg = buildTopologySvgString({
    layout,
    links: [link],
    theme: 'dark',
    showLinkLabels: true,
  });
  assertXmlWellFormed(darkSvg);
  assert.ok(darkSvg.includes('#0B0E14'));
  assert.ok(darkSvg.includes(escapeXml(evilName)));
  assert.ok(!darkSvg.includes(evilName), 'Raw unescaped special characters must not appear in SVG');
  assert.ok(darkSvg.includes('id="topo-legend"'));
  assert.ok(darkSvg.includes('id="topo-nodes"'));
  assert.ok(darkSvg.includes('id="topo-links"'));

  const lightSvg = buildTopologySvgString({
    layout,
    links: [link],
    theme: 'light',
    showLinkLabels: true,
  });
  assertXmlWellFormed(lightSvg);
  assert.ok(lightSvg.includes('#F1F5F9'));
  assert.ok(lightSvg.includes(getTopologyThemeTokens('light').canvasBg));
  assert.equal(buildExportFilename('png', 'rackops-network-topology', '2026-12-07'), 'rackops-network-topology-2026-12-07.png');
});
