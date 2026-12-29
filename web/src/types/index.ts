export type Role = 'admin' | 'operator' | 'viewer';

export type Permission =
  | 'topology:write'
  | 'device:write'
  | 'device:credential'
  | 'cabling:write'
  | 'alert:manage'
  | 'console:webssh'
  | 'tag:write'
  | 'audit:read'
  | 'user:manage';

export interface PermissionMeta {
  code: Permission;
  name: string;
  group: string;
  description: string;
}

export interface RoleMeta {
  role: Role;
  name: string;
  description: string;
  permissions: Permission[];
}

export interface RBACMeta {
  roles: RoleMeta[];
  permissions: PermissionMeta[];
}

export interface User {
  id: number;
  username: string;
  display_name?: string;
  department?: string;
  role: Role;
  enabled: boolean;
  custom_permissions?: Permission[];
  permissions?: Permission[];
  has_custom_permissions?: boolean;
  last_login_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface RoomRow {
  id: number;
  name: string;
  sort_order: number;
  rack_count: number;
  default_u_height: number;
  aisle_direction: string;
  /** 机柜正面在平面图上的朝向：up/down/left/right */
  front_dir: string;
  /** 3D 默认观察侧：front / back */
  view_side: string;
  prefix: string;
  pos_x: number;
  pos_y: number;
  created_at?: string;
  updated_at?: string;
  racks?: Rack[];
}

export interface Rack {
  id: number;
  row_id: number;
  col_index: number;
  code: string;
  name: string;
  total_u: number;
  description: string;
  rel_x: number;
  rel_y: number;
  created_at?: string;
  updated_at?: string;
  used_u?: number;
  max_temp?: number;
  health_state?: 'ok' | 'warning' | 'critical' | 'unknown';
  total_power_watts?: number;
  power_device_count?: number;
  devices?: Device[];
}

export type DeviceType = 'server' | 'switch' | 'storage' | 'other';

export type MountStatus = 'mounted' | 'unmounted';
export type PowerDisplayMode = 'auto' | 'manual';
export type PowerSource = 'redfish' | 'manual' | 'none';
export type PortIPSource = 'direct' | 'bond' | 'vlan' | 'bridge' | 'bmc' | 'mgmt';
export type BondKind = 'bond' | 'lag' | 'mlag';

export interface Device {
  id: number;
  rack_id: number;
  start_u: number;
  u_height: number;
  type: DeviceType;
  sub_brand: string;
  rear_layout?: string;
  name: string;
  hostname: string;
  asset_tag: string;
  vendor: string;
  model: string;
  serial_number: string;
  mgmt_ip: string;
  sp_b_ip: string;
  bmc_ip: string;
  notes: string;
  owner: string;
  tags?: Tag[];
  created_at: string;
  updated_at: string;
  mount_status?: MountStatus;
  unmounted_at?: string | null;
  unmount_note?: string;
  origin_rack_id?: number | null;
  origin_rack_code?: string;
  origin_row_name?: string;
  origin_start_u?: number;
  estimated_power_watts?: number | null;
  power_display_mode?: PowerDisplayMode;
  effective_power_watts?: number | null;
  power_source?: PowerSource;
  rack_code?: string;
  row_name?: string;
  telemetry?: DeviceTelemetry;
  credential?: DeviceCredential;
}

export interface UnmountDeviceResult {
  device_id: number;
  device_name: string;
  mount_status: MountStatus;
  origin_rack_id?: number | null;
  origin_rack_code?: string;
  origin_row_name?: string;
  origin_start_u?: number;
  unmounted_at: string;
  unmount_note?: string;
  unlinked_count: number;
}

export interface MountDeviceResult {
  device_id: number;
  device_name: string;
  mount_status: MountStatus;
  rack_id: number;
  rack_code: string;
  row_name: string;
  start_u: number;
  u_height: number;
}

export interface DeviceCredential {
  device_id: number;
  bmc_protocol: string;
  bmc_port: number;
  bmc_user: string;
  bmc_password_mask?: string;
  bmc_insecure_tls: boolean;
  terminal_protocol?: string;
  ssh_port: number;
  ssh_user: string;
  ssh_auth_type: string;
  ssh_secret_mask?: string;
  sp_b_ssh_port?: number;
  sp_b_ssh_user?: string;
  sp_b_ssh_secret_mask?: string;
}

export interface PowerSupplyDetail {
  name: string;
  model?: string;
  serial?: string;
  input_watts?: number;
  output_watts?: number;
  capacity_watts?: number;
  health?: string;
  state?: string;
}

export interface PortIPAddress {
  ip: string;
  prefix?: number;
  source: PortIPSource | string;
  via?: string;
}

export interface SVIIP {
  interface: string;
  ip: string;
  prefix?: number;
  vlan?: string;
  status?: string;
}

export interface PortBondBrief {
  id: number;
  name: string;
  kind: BondKind | string;
  mode: string;
  mlag_id?: string;
  link_status: string;
  speed_mbps?: number;
}

export interface DeviceBondGroup {
  id: number;
  device_id: number;
  name: string;
  kind: BondKind | string;
  mode: string;
  mlag_id?: string;
  link_status: string;
  speed_mbps: number;
  ip_addresses?: PortIPAddress[];
  members?: string[];
  active_slave?: string;
  source?: string;
  note?: string;
  created_at?: string;
  updated_at?: string;
}

export interface DeviceTelemetry {
  device_id: number;
  online_status: 'online' | 'offline' | 'unknown';
  power_state: 'on' | 'off' | 'unknown';
  health_status: 'ok' | 'warning' | 'critical' | 'unknown';
  max_temp_c?: number;
  inlet_temp_c?: number;
  power_watts?: number | null;
  power_avg_watts?: number | null;
  power_peak_watts?: number | null;
  power_capacity_watts?: number | null;
  power_supplies?: PowerSupplyDetail[];
  svi_ips?: SVIIP[];
  cpu_model: string;
  cpu_count: number;
  memory_gb: number;
  disk_count: number;
  disk_details?: DiskDetail[];
  temps?: TempReading[];
  disk_health_summary: string;
  firmware_version: string;
  os_info: string;
  mcloud_version?: string;
  last_collected_at?: string;
  last_error: string;
}

export interface VerifyConnectionRequest {
  target: 'ssh' | 'sp2' | 'bmc';
  device_id?: number;
  ip: string;
  port?: number;
  protocol?: string;
  user?: string;
  auth_type?: string;
  secret?: string;
  use_saved_secret?: boolean;
}

export interface VerifyConnectionResult {
  ok: boolean;
  message: string;
  latency_ms: number;
}

export interface DeviceEnvironment {
  device_id: number;
  architecture: string;
  os_version: string;
  deployer_version: string;
  mcloud_version: string;
  mdbs_version: string;
  probe_note?: string;
  probed_at?: string;
}

export interface DiskDetail {
  name?: string;
  model?: string;
  serial?: string;
  size_gb?: number;
  media?: string;
  health?: string;
}

export interface TempReading {
  name: string;
  value: number;
  group?: 'inlet' | 'exhaust' | 'cpu' | 'memory' | 'psu' | 'board' | 'other';
  status?: string;
}

export interface Tag {
  id: number;
  name: string;
  color: string;
  device_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface LayoutApplyPayload {
  row_positions: { id: number; pos_x: number; pos_y: number }[];
  rack_positions: { id: number; row_id?: number; rel_x: number; rel_y: number }[];
  rack_creates: { row_id: number; total_u: number; rel_x: number; rel_y: number }[];
  row_creates: {
    name: string;
    prefix: string;
    aisle_direction: string;
    front_dir?: string;
    view_side?: string;
    default_u_height: number;
    sort_order: number;
    pos_x: number;
    pos_y: number;
    racks: { rel_x: number; rel_y: number }[];
  }[];
  rack_deletes: number[];
  row_deletes: number[];
}

export interface AuditLog {
  id: number;
  user_id: number;
  username: string;
  role: Role;
  action: string;
  target_type: string;
  target_id: number;
  target_name: string;
  detail_json: string;
  client_ip: string;
  status: string;
  created_at: string;
}

/** 端口上的链路（含对端信息） */
export interface PortLinkView {
  id: number;
  status: string;              // up | reserved | fault
  cable_kind: string;
  cable_label: string;
  length_m?: number;
  network_plane?: string;
  vlan?: string;
  note: string;
  peer_port_id?: number;
  peer_port_name: string;
  peer_device_id?: number;
  peer_device_name: string;
  peer_rack_id?: number;
  peer_rack_code: string;
  peer_rack_name: string;
  peer_external: string;
}

/** 设备物理网口 */
export interface DevicePort {
  id: number;
  device_id: number;
  name: string;
  kind: string;                // rj45 | sfp | sfp_plus | sfp28 | qsfp | lc | unknown
  speed_mbps: number;
  media: string;               // copper | fiber
  seq: number;
  source: string;              // redfish | ssh | template | manual
  mac: string;
  adapter: string;
  slot?: string;
  link_status: string;         // up | down | unknown
  note: string;
  ip_addresses?: PortIPAddress[];
  bond_group_id?: number | null;
  bond_group?: PortBondBrief | null;
  link?: PortLinkView | null;
}

/** 接线清单行 */
/** 3D 视图端口几何：端口 + 设备/机柜位置 */
export interface PortGeom {
  id: number;
  device_id: number;
  device_name: string;
  device_type: string;
  device_sub_brand?: string;
  device_vendor?: string;
  device_rear_layout?: string;
  rack_id: number;
  start_u: number;
  u_height: number;
  total_u: number;
  name: string;
  kind: string;
  media: string;
  seq: number;
  adapter?: string;
  slot?: string;
  link_status: string;
  speed_mbps: number;
}

export interface CablingLinkRow {
  id: number;
  status: string;
  cable_kind: string;
  cable_label: string;
  length_m?: number;
  network_plane?: string;
  vlan?: string;
  note: string;
  a_port_id: number;
  a_port_name: string;
  a_port_kind: string;
  a_port_speed_mbps: number;
  a_port_ips?: PortIPAddress[];
  a_bond_group?: PortBondBrief | null;
  a_device_id: number;
  a_device_name: string;
  a_rack_code: string;
  a_rack_name: string;
  a_rack_id: number;
  a_row_id: number;
  b_port_id?: number;
  b_port_name: string;
  b_port_kind: string;
  b_port_speed_mbps: number;
  b_port_ips?: PortIPAddress[];
  b_bond_group?: PortBondBrief | null;
  b_device_id?: number;
  b_device_name: string;
  b_rack_code: string;
  b_rack_name: string;
  b_rack_id?: number;
  b_external: string;
  // 3D 跳线渲染所需几何（后端 JOIN 带出）
  a_start_u: number;
  a_u_height: number;
  a_port_seq: number;
  a_port_count: number;
  b_start_u: number;
  b_u_height: number;
  b_port_seq: number;
  b_port_count: number;
  created_at?: string;
}

export interface PortSummaryEntry {
  device_id: number;
  total: number;
  used: number;
}
export interface SwitchProbeStatus {
  device_id: number;
  device_name: string;
  mgmt_ip: string;
  sub_brand: string;
  protocol: string;
  ok: boolean;
  error?: string;
  lldp_count: number;
  mac_count: number;
}

export interface ExistingLinkBrief {
  link_id: number;
  side: 'a' | 'b';
  port_name: string;
  peer_text: string;
  cable_kind: string;
  status: string;
}

export interface DiscoveredCandidate {
  key: string;
  a_port_id: number;
  a_device_id: number;
  a_device_name: string;
  a_device_type: string;
  a_rack_code: string;
  a_port_name: string;
  a_port_kind: string;
  a_port_speed_mbps: number;
  b_port_id: number;
  b_device_id: number;
  b_device_name: string;
  b_device_type: string;
  b_rack_code: string;
  b_port_name: string;
  b_port_kind: string;
  b_port_speed_mbps: number;
  b_port_mac?: string;
  source: string;
  confidence: 'high' | 'medium' | 'low';
  status: 'new' | 'exact_match' | 'conflict';
  cable_kind: string;
  reason: string;
  existing_links?: ExistingLinkBrief[];
}

export interface PortReadinessSummary {
  total_hosts: number;
  missing_bmc_mac_hosts: number;
  missing_nic_mac_hosts: number;
  missing_any_mac_device_ids: number[];
}

export interface SyncDevicePortsResult {
  device_id: number;
  device_name: string;
  mgmt_ip: string;
  sp_b_ip?: string;
  bmc_ip: string;
  source?: string;
  synced: number;
  bmc_synced?: boolean;
  bmc_mac?: string;
  warning?: string;
  error?: string;
}

export interface DiscoverLinksResponse {
  switches: SwitchProbeStatus[];
  candidates: DiscoveredCandidate[];
  stats: {
    total_switches: number;
    ok_switches: number;
    new_count: number;
    conflict_count: number;
    exact_count: number;
    unmatched_switch_ports?: number;
    unmatched_macs?: number;
  };
  readiness?: PortReadinessSummary;
}

export interface ApplyDiscoveredResult {
  created: number;
  replaced: number;
  skipped_existing: number;
  skipped_conflict: number;
  errors?: string[];
}

export interface IgnoredAlert {
  alert_key: string;
  severity: string;
  title: string;
  reason: string;
  ignored_by: string;
  created_at: string;
}

export interface ResolvedAlert {
  alert_key: string;
  fingerprint: string;
  severity: string;
  title: string;
  reason: string;
  resolved_by: string;
  created_at: string;
}

export type DeviceLinkAction = 'keep' | 'unlink_same_rack' | 'unlink_all';

export interface MoveDeviceResult {
  device_id: number;
  device_name: string;
  from_rack_id: number;
  from_rack_code: string;
  from_start_u: number;
  to_rack_id: number;
  to_rack_code: string;
  to_start_u: number;
  u_height: number;
  link_action: DeviceLinkAction;
  unlinked_count: number;
}
