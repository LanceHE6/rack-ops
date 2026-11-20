export type Role = 'admin' | 'viewer';

export interface User {
  id: number;
  username: string;
  role: Role;
  enabled: boolean;
  created_at: string;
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
  devices?: Device[];
}

export type DeviceType = 'server' | 'switch' | 'storage' | 'other';

export interface Device {
  id: number;
  rack_id: number;
  start_u: number;
  u_height: number;
  type: DeviceType;
  sub_brand: string;
  name: string;
  hostname: string;
  asset_tag: string;
  vendor: string;
  model: string;
  serial_number: string;
  mgmt_ip: string;
  bmc_ip: string;
  notes: string;
  owner: string;
  tags?: Tag[];
  created_at: string;
  updated_at: string;
  rack_code?: string;
  row_name?: string;
  telemetry?: DeviceTelemetry;
  credential?: DeviceCredential;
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
}

export interface DeviceTelemetry {
  device_id: number;
  online_status: 'online' | 'offline' | 'unknown';
  power_state: 'on' | 'off' | 'unknown';
  health_status: 'ok' | 'warning' | 'critical' | 'unknown';
  max_temp_c?: number;
  inlet_temp_c?: number;
  cpu_model: string;
  cpu_count: number;
  memory_gb: number;
  disk_count: number;
  disk_details?: DiskDetail[];
  temps?: TempReading[];
  disk_health_summary: string;
  firmware_version: string;
  os_info: string;
  last_collected_at?: string;
  last_error: string;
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
  link_status: string;         // up | down | unknown
  note: string;
  link?: PortLinkView | null;
}

/** 接线清单行 */
/** 3D 视图端口几何：端口 + 设备/机柜位置 */
export interface PortGeom {
  id: number;
  device_id: number;
  device_name: string;
  device_type: string;
  rack_id: number;
  start_u: number;
  u_height: number;
  total_u: number;
  name: string;
  kind: string;
  media: string;
  seq: number;
  link_status: string;
  speed_mbps: number;
}

export interface CablingLinkRow {
  id: number;
  status: string;
  cable_kind: string;
  cable_label: string;
  length_m?: number;
  note: string;
  a_port_id: number;
  a_port_name: string;
  a_port_kind: string;
  a_port_speed_mbps: number;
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
}

export interface PortSummaryEntry {
  device_id: number;
  total: number;
  used: number;
}
