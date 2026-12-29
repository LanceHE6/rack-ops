package model

import (
	"math"
	"strings"
	"time"
)

type Role string

const (
	RoleAdmin    Role = "admin"
	RoleOperator Role = "operator"
	RoleViewer   Role = "viewer"
)

type User struct {
	ID                   int64        `json:"id"`
	Username             string       `json:"username"`
	DisplayName          string       `json:"display_name"`
	Department           string       `json:"department"`
	PasswordHash         string       `json:"-"`
	Role                 Role         `json:"role"`
	Enabled              bool         `json:"enabled"`
	TokenVersion         int64        `json:"-"`
	CustomPermissions    []Permission `json:"custom_permissions,omitempty"`
	Permissions          []Permission `json:"permissions"`
	HasCustomPermissions bool         `json:"has_custom_permissions"`
	LastLoginAt          *time.Time   `json:"last_login_at,omitempty"`
	CreatedAt            time.Time    `json:"created_at"`
	UpdatedAt            time.Time    `json:"updated_at"`
}

type RoomRow struct {
	ID             int64     `json:"id"`
	Name           string    `json:"name"`             // 如 "A排"
	SortOrder      int       `json:"sort_order"`       // 排序号
	RackCount      int       `json:"rack_count"`       // 该排机柜数量
	DefaultUHeight int       `json:"default_u_height"` // 默认机柜U数，如 42
	AisleDirection string    `json:"aisle_direction"`  // cold/hot 面对冷通道还是热通道
	FrontDir       string    `json:"front_dir"`        // 机柜正面在平面图上的朝向：up/down/left/right
	ViewSide       string    `json:"view_side"`        // 3D 默认观察侧：front 正面 / back 背面（进机房方向）
	Prefix         string    `json:"prefix"`           // 编号前缀，如 "A"
	PosX           float64   `json:"pos_x"`            // 机房俯视图位置（单位：机柜格，1格=1个机柜宽）
	PosY           float64   `json:"pos_y"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
	Racks          []*Rack   `json:"racks,omitempty"`
}

type Rack struct {
	ID          int64     `json:"id"`
	RowID       int64     `json:"row_id"`
	ColIndex    int       `json:"col_index"` // 排内第几个机柜（从1开始）
	Code        string    `json:"code"`      // 如 "A01"
	Name        string    `json:"name"`      // 机柜展示名称
	TotalU      int       `json:"total_u"`   // 总U数，默认42
	Description string    `json:"description"`
	RelX        float64   `json:"rel_x"` // 相对机排原点横向位置（单位：机柜格）
	RelY        float64   `json:"rel_y"` // 相对机排原点纵向位置
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`

	// 动态统计字段
	UsedU            int       `json:"used_u,omitempty"`
	MaxTemp          *float64  `json:"max_temp,omitempty"`
	HealthState      string    `json:"health_state,omitempty"` // ok, warning, critical, unknown
	TotalPowerWatts  *float64  `json:"total_power_watts,omitempty"`
	PowerDeviceCount int       `json:"power_device_count,omitempty"`
	Devices          []*Device `json:"devices,omitempty"`
}

const (
	MountStatusMounted   = "mounted"
	MountStatusUnmounted = "unmounted"

	PowerDisplayAuto   = "auto"
	PowerDisplayManual = "manual"

	PowerSourceRedfish = "redfish"
	PowerSourceManual  = "manual"
	PowerSourceNone    = "none"
)

func IsValidMountStatus(s string) bool {
	return s == MountStatusMounted || s == MountStatusUnmounted
}

func IsValidPowerDisplayMode(s string) bool {
	return s == PowerDisplayAuto || s == PowerDisplayManual
}

type DeviceType string

const (
	DeviceTypeServer  DeviceType = "server"
	DeviceTypeSwitch  DeviceType = "switch"
	DeviceTypeStorage DeviceType = "storage"
	DeviceTypeOther   DeviceType = "other"
)

type Device struct {
	ID           int64      `json:"id"`
	RackID       int64      `json:"rack_id"`
	StartU       int        `json:"start_u"`   // 起始U位（从下往上，1到TotalU）
	UHeight      int        `json:"u_height"`  // 占用U高（如 1U, 2U, 4U）
	Type         DeviceType `json:"type"`      // server, switch, storage, other
	SubBrand     string     `json:"sub_brand"` // inspur_m5, inspur_m6, xfusion, netrix, hygon, centec, h3c, brocade, san, other
	RearLayout   string     `json:"rear_layout,omitempty"`
	Name         string     `json:"name"`
	Hostname     string     `json:"hostname"`
	AssetTag     string     `json:"asset_tag"`
	Vendor       string     `json:"vendor"`
	Model        string     `json:"model"`
	SerialNumber string     `json:"serial_number"`
	MgmtIP       string     `json:"mgmt_ip"`
	SpBIP        string     `json:"sp_b_ip"`
	BmcIP        string     `json:"bmc_ip"`
	Notes        string     `json:"notes"`
	Owner        string     `json:"owner"` // 使用人（默认空）
	Tags         []*Tag     `json:"tags,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`

	// 上下架生命周期字段
	MountStatus    string     `json:"mount_status"` // mounted | unmounted
	UnmountedAt    *time.Time `json:"unmounted_at,omitempty"`
	UnmountNote    string     `json:"unmount_note,omitempty"`
	OriginRackID   *int64     `json:"origin_rack_id,omitempty"`
	OriginRackCode string     `json:"origin_rack_code,omitempty"`
	OriginRowName  string     `json:"origin_row_name,omitempty"`
	OriginStartU   int        `json:"origin_start_u,omitempty"`

	// 功耗配置与有效功耗计算字段
	EstimatedPowerWatts *float64 `json:"estimated_power_watts,omitempty"`
	PowerDisplayMode    string   `json:"power_display_mode"` // auto | manual
	EffectivePowerWatts *float64 `json:"effective_power_watts,omitempty"`
	PowerSource         string   `json:"power_source,omitempty"` // redfish | manual | none

	// 关联或聚合字段
	RackCode   string            `json:"rack_code,omitempty"`
	RowName    string            `json:"row_name,omitempty"`
	Credential *DeviceCredential `json:"credential,omitempty"`
	Telemetry  *DeviceTelemetry  `json:"telemetry,omitempty"`
}

func isValidPowerValue(v *float64) bool {
	return v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) && *v >= 0
}

func float64Ptr(v float64) *float64 {
	return &v
}

// ComputeEffectivePower 计算设备当前有效功耗及数据来源。
func ComputeEffectivePower(dev *Device) (*float64, string) {
	if dev == nil || dev.MountStatus == MountStatusUnmounted {
		return nil, PowerSourceNone
	}

	isOffOrOffline := dev.Telemetry != nil &&
		(strings.EqualFold(dev.Telemetry.PowerState, "off") || strings.EqualFold(dev.Telemetry.OnlineStatus, "offline"))

	mode := dev.PowerDisplayMode
	if mode == "" {
		mode = PowerDisplayAuto
	}

	hasManual := isValidPowerValue(dev.EstimatedPowerWatts)
	if mode == PowerDisplayManual && hasManual {
		if isOffOrOffline {
			return float64Ptr(0.0), PowerSourceManual
		}
		return float64Ptr(*dev.EstimatedPowerWatts), PowerSourceManual
	}

	hasRedfish := dev.Telemetry != nil && isValidPowerValue(dev.Telemetry.PowerWatts)
	if isOffOrOffline {
		if hasRedfish {
			return float64Ptr(0.0), PowerSourceRedfish
		}
		if hasManual {
			return float64Ptr(0.0), PowerSourceManual
		}
		return nil, PowerSourceNone
	}

	if hasRedfish {
		return float64Ptr(*dev.Telemetry.PowerWatts), PowerSourceRedfish
	}
	if hasManual {
		return float64Ptr(*dev.EstimatedPowerWatts), PowerSourceManual
	}
	return nil, PowerSourceNone
}

// HydratePower 按当前遥测与功耗配置填充设备的有效功耗与功耗来源。
func (d *Device) HydratePower() {
	if d == nil {
		return
	}
	d.EffectivePowerWatts, d.PowerSource = ComputeEffectivePower(d)
}

type UnmountDeviceResult struct {
	DeviceID       int64     `json:"device_id"`
	DeviceName     string    `json:"device_name"`
	MountStatus    string    `json:"mount_status"`
	OriginRackID   *int64    `json:"origin_rack_id,omitempty"`
	OriginRackCode string    `json:"origin_rack_code,omitempty"`
	OriginRowName  string    `json:"origin_row_name,omitempty"`
	OriginStartU   int       `json:"origin_start_u,omitempty"`
	UnmountedAt    time.Time `json:"unmounted_at"`
	UnmountNote    string    `json:"unmount_note,omitempty"`
	UnlinkedCount  int64     `json:"unlinked_count"`
}

type MountDeviceResult struct {
	DeviceID    int64  `json:"device_id"`
	DeviceName  string `json:"device_name"`
	MountStatus string `json:"mount_status"`
	RackID      int64  `json:"rack_id"`
	RackCode    string `json:"rack_code"`
	RowName     string `json:"row_name"`
	StartU      int    `json:"start_u"`
	UHeight     int    `json:"u_height"`
}

type DeviceCredential struct {
	DeviceID        int64  `json:"device_id"`
	BmcProtocol     string `json:"bmc_protocol"` // redfish, ipmi
	BmcPort         int    `json:"bmc_port"`
	BmcUser         string `json:"bmc_user"`
	BmcPasswordEnc   string `json:"-"`
	BmcPasswordMask  string `json:"bmc_password_mask,omitempty"`
	ClearBmcPassword bool   `json:"clear_bmc_password,omitempty"`
	BmcInsecureTLS   bool   `json:"bmc_insecure_tls"`
	TerminalProtocol string `json:"terminal_protocol"` // ssh, telnet
	SSHPort          int    `json:"ssh_port"`
	SSHUser          string `json:"ssh_user"`
	SSHAuthType      string `json:"ssh_auth_type"` // password, key
	SSHSecretEnc      string `json:"-"`
	SSHSecretMask     string `json:"ssh_secret_mask,omitempty"`
	ClearSSHSecret    bool   `json:"clear_ssh_secret,omitempty"`
	SpBSSHPort        int    `json:"sp_b_ssh_port,omitempty"`
	SpBSSHUser        string `json:"sp_b_ssh_user,omitempty"`
	SpBSSHSecretEnc   string `json:"-"`
	SpBSSHSecretMask  string `json:"sp_b_ssh_secret_mask,omitempty"`
	ClearSpBSSHSecret bool   `json:"clear_sp_b_ssh_secret,omitempty"`
}

// ResolveSSHCreds 根据目标控制器（sp2 表示 SAN SP-B，其余为主控/SP-A）解析实际连接端口、用户名、认证方式与凭据
func (c *DeviceCredential) ResolveSSHCreds(target, defaultSecret, spBSecret string) (port int, user, authType, secret string) {
	if c == nil {
		return 22, "root", "password", defaultSecret
	}
	port = c.SSHPort
	user = strings.TrimSpace(c.SSHUser)
	authType = c.SSHAuthType
	secret = defaultSecret
	if target == "sp2" || target == "sp_b" {
		if c.SpBSSHPort > 0 {
			port = c.SpBSSHPort
		}
		if strings.TrimSpace(c.SpBSSHUser) != "" {
			user = strings.TrimSpace(c.SpBSSHUser)
		}
		if spBSecret != "" {
			secret = spBSecret
		}
	}
	if port <= 0 {
		if strings.EqualFold(c.TerminalProtocol, "telnet") {
			port = 23
		} else {
			port = 22
		}
	}
	return port, user, authType, secret
}

type DeviceTelemetry struct {
	DeviceID           int64               `json:"device_id"`
	OnlineStatus       string              `json:"online_status"` // online, offline, unknown
	PowerState         string              `json:"power_state"`   // on, off, unknown
	HealthStatus       string              `json:"health_status"` // ok, warning, critical, unknown
	MaxTempC           *float64            `json:"max_temp_c"`
	InletTempC         *float64            `json:"inlet_temp_c"`
	PowerWatts         *float64            `json:"power_watts,omitempty"`
	PowerAvgWatts      *float64            `json:"power_avg_watts,omitempty"`
	PowerPeakWatts     *float64            `json:"power_peak_watts,omitempty"`
	PowerCapacityWatts *float64            `json:"power_capacity_watts,omitempty"`
	PowerSupplies      []PowerSupplyDetail `json:"power_supplies,omitempty"`
	SVIIPs             []SVIIP             `json:"svi_ips,omitempty"`
	CPUModel           string              `json:"cpu_model"`
	CPUCount           int                 `json:"cpu_count"`
	MemoryGB           int                 `json:"memory_gb"`
	DiskCount          int                 `json:"disk_count"`
	DiskDetails        []DiskDetail        `json:"disk_details,omitempty"`
	Temps              []TempReading       `json:"temps,omitempty"`
	DiskHealthSummary  string              `json:"disk_health_summary"`
	FirmwareVersion    string              `json:"firmware_version"`
	OSInfo             string              `json:"os_info"`
	MCloudVersion      string              `json:"mcloud_version,omitempty"`
	RawSensorsJSON     string              `json:"raw_sensors_json,omitempty"`
	LastCollectedAt    *time.Time          `json:"last_collected_at"`
	LastError          string              `json:"last_error"`
}

// PowerSupplyDetail 单颗电源模块明细（来自 Redfish Power）
type PowerSupplyDetail struct {
	Name          string   `json:"name"`
	Model         string   `json:"model,omitempty"`
	Serial        string   `json:"serial,omitempty"`
	InputWatts    *float64 `json:"input_watts,omitempty"`
	OutputWatts   *float64 `json:"output_watts,omitempty"`
	CapacityWatts *float64 `json:"capacity_watts,omitempty"`
	Health        string   `json:"health,omitempty"`
	State         string   `json:"state,omitempty"`
}

// PortIPAddress 端口关联的 IP 地址（直配 / Bond / VLAN / Bridge / BMC / MGMT）
type PortIPAddress struct {
	IP     string `json:"ip"`
	Prefix int    `json:"prefix,omitempty"`
	Source string `json:"source"` // direct | bond | vlan | bridge | bmc | mgmt
	Via    string `json:"via,omitempty"`
}

// SVIIP 交换机三层接口 / VLANIF IP 信息
type SVIIP struct {
	Interface string `json:"interface"`
	IP        string `json:"ip"`
	Prefix    int    `json:"prefix,omitempty"`
	VLAN      string `json:"vlan,omitempty"`
	Status    string `json:"status,omitempty"`
}

// DeviceBondGroup 设备端口聚合组（Linux Bond / 交换机 LAG / MLAG）
type DeviceBondGroup struct {
	ID          int64           `json:"id"`
	DeviceID    int64           `json:"device_id"`
	Name        string          `json:"name"`
	Kind        string          `json:"kind"` // bond | lag | mlag
	Mode        string          `json:"mode"`
	MlagID      string          `json:"mlag_id,omitempty"`
	LinkStatus  string          `json:"link_status"`
	SpeedMbps   int             `json:"speed_mbps"`
	IPAddresses []PortIPAddress `json:"ip_addresses,omitempty"`
	Members     []string        `json:"members,omitempty"`
	ActiveSlave string          `json:"active_slave,omitempty"`
	Source      string          `json:"source,omitempty"`
	Note        string          `json:"note,omitempty"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
}

// PortBondBrief 端口上挂载的聚合组摘要
type PortBondBrief struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Mode       string `json:"mode"`
	MlagID     string `json:"mlag_id,omitempty"`
	LinkStatus string `json:"link_status"`
	SpeedMbps  int    `json:"speed_mbps,omitempty"`
}

// DeviceEnvironment 服务器基础软件与系统环境信息（详情页按需探测）
type DeviceEnvironment struct {
	DeviceID        int64      `json:"device_id"`
	Architecture    string     `json:"architecture"`     // x86 / arm / N/A
	OSVersion       string     `json:"os_version"`       // 系统版本 / N/A
	DeployerVersion string     `json:"deployer_version"` // /etc/version / N/A
	MCloudVersion   string     `json:"mcloud_version"`   // mcloud-bin status / N/A
	MDBSVersion     string     `json:"mdbs_version"`     // rpm -q --qf '%{VERSION}\n' mdbs / N/A
	ProbeNote       string     `json:"probe_note,omitempty"`
	ProbedAt        *time.Time `json:"probed_at,omitempty"`
}

// DiskDetail 单块物理磁盘信息（优先来自 BMC 的存储控制器视图）
type DiskDetail struct {
	Name   string `json:"name,omitempty"`   // 槽位/设备名，如 PhysicalDrive0 / Disk0
	Model  string `json:"model,omitempty"`  // 型号
	Serial string `json:"serial,omitempty"` // 序列号
	SizeGB int    `json:"size_gb,omitempty"`
	Media  string `json:"media,omitempty"`  // SSD / HDD
	Health string `json:"health,omitempty"` // OK / Warning / Critical
}

// TempReading 单个温度传感器读数
type TempReading struct {
	Name   string  `json:"name"`
	Value  float64 `json:"value"`
	Group  string  `json:"group,omitempty"`  // inlet, exhaust, cpu, memory, psu, board, other
	Status string  `json:"status,omitempty"` // OK / Warning / Critical
}

// Tag 设备标签
type Tag struct {
	ID          int64     `json:"id"`
	Name        string    `json:"name"`
	Color       string    `json:"color"`
	DeviceCount int       `json:"device_count,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type AuditLog struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"user_id"`
	Username   string    `json:"username"`
	Role       Role      `json:"role"`
	Action     string    `json:"action"`      // login, topology_edit, device_create, device_update, device_delete, webssh_start, ipmisol_start, collect_refresh
	TargetType string    `json:"target_type"` // row, rack, device, user, system
	TargetID   int64     `json:"target_id"`
	TargetName string    `json:"target_name"`
	DetailJSON string    `json:"detail_json"`
	ClientIP   string    `json:"client_ip"`
	Status     string    `json:"status"` // success, failure
	CreatedAt  time.Time `json:"created_at"`
}

// ---- 拓扑快照（删除后用于撤销恢复） ----

type DeviceSnapshot struct {
	Device          *Device           `json:"device"`
	Credential      *DeviceCredential `json:"credential,omitempty"`
	BmcPasswordEnc  string            `json:"bmc_password_enc"`
	SSHSecretEnc    string            `json:"ssh_secret_enc"`
	SpBSSHSecretEnc string            `json:"sp_b_ssh_secret_enc,omitempty"`
	Telemetry       *DeviceTelemetry  `json:"telemetry"`
}

type RackSnapshot struct {
	Rack    *Rack             `json:"rack"`
	Devices []*DeviceSnapshot `json:"devices"`
}

type RowSnapshot struct {
	Row   *RoomRow        `json:"row"`
	Racks []*RackSnapshot `json:"racks"`
}

// PortKind 端口物理类型
const (
	PortKindRJ45     = "rj45"
	PortKindSFP      = "sfp"
	PortKindSFPPlus  = "sfp_plus"
	PortKindSFP28    = "sfp28"
	PortKindQSFP     = "qsfp"
	PortKindQSFP28   = "qsfp28"
	PortKindLC       = "lc"
	PortKindUnknown  = "unknown"
	PortMediaCopper  = "copper"
	PortMediaFiber   = "fiber"
	PortSrcRedfish   = "redfish"
	PortSrcTemplate  = "template"
	PortSrcManual    = "manual"
	LinkStatusUp       = "up"
	LinkStatusReserved = "reserved"
	LinkStatusFault    = "fault"

	NetworkPlaneBusiness = "business"
	NetworkPlaneMgmt     = "mgmt"
	NetworkPlaneBMC      = "bmc"
	NetworkPlaneStorage  = "storage"
	NetworkPlaneUplink   = "uplink"
)

func IsValidNetworkPlane(p string) bool {
	switch p {
	case NetworkPlaneBusiness, NetworkPlaneMgmt, NetworkPlaneBMC, NetworkPlaneStorage, NetworkPlaneUplink:
		return true
	default:
		return false
	}
}

func IsValidLinkStatus(s string) bool {
	switch s {
	case LinkStatusUp, LinkStatusReserved, LinkStatusFault:
		return true
	default:
		return false
	}
}

// DevicePort 设备物理网口
type DevicePort struct {
	ID          int64           `json:"id"`
	DeviceID    int64           `json:"device_id"`
	Name        string          `json:"name"`
	Kind        string          `json:"kind"`
	SpeedMbps   int             `json:"speed_mbps"`
	Media       string          `json:"media"`
	Seq         int             `json:"seq"`
	Source      string          `json:"source"`
	Mac         string          `json:"mac"`
	Adapter     string          `json:"adapter"`
	Slot        string          `json:"slot"`
	LinkStatus  string          `json:"link_status"`
	Note        string          `json:"note"`
	IPAddresses []PortIPAddress `json:"ip_addresses,omitempty"`
	BondGroupID *int64          `json:"bond_group_id,omitempty"`
	BondGroup   *PortBondBrief  `json:"bond_group,omitempty"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`

	// 视图字段：本端端口上的链路（无链路则为 nil）
	Link *PortLinkView `json:"link,omitempty"`
}

// PortLinkView 链路视图（含对端信息），用于端口列表与接线清单
type PortLinkView struct {
	ID           int64    `json:"id"`
	Status       string   `json:"status"`
	CableKind    string   `json:"cable_kind"`
	CableLabel   string   `json:"cable_label"`
	LengthM      *float64 `json:"length_m,omitempty"`
	NetworkPlane string   `json:"network_plane"`
	VLAN         string   `json:"vlan"`
	Note         string   `json:"note"`

	// 本端朝向的对端
	PeerPortID     *int64 `json:"peer_port_id,omitempty"`
	PeerPortName   string `json:"peer_port_name"`
	PeerDeviceID   *int64 `json:"peer_device_id,omitempty"`
	PeerRackID     *int64 `json:"peer_rack_id,omitempty"`
	PeerDeviceName string `json:"peer_device_name"`
	PeerRackCode   string `json:"peer_rack_code"`
	PeerRackName   string `json:"peer_rack_name"`
	PeerExternal   string `json:"peer_external"`
}

// PortLink 链路原始记录（库内两端均可为空，为空时用 BExternal）
type PortLink struct {
	ID           int64     `json:"id"`
	APortID      int64     `json:"a_port_id"`
	BPortID      *int64    `json:"b_port_id,omitempty"`
	BExternal    string    `json:"b_external"`
	CableKind    string    `json:"cable_kind"`
	CableLabel   string    `json:"cable_label"`
	LengthM      *float64  `json:"length_m,omitempty"`
	Status       string    `json:"status"`
	NetworkPlane string    `json:"network_plane"`
	VLAN         string    `json:"vlan"`
	Note         string    `json:"note"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// PortTemplate 端口模板（按设备类型批量生成端口）
type PortTemplate struct {
	ID          int64  `json:"id"`
	DeviceType  string `json:"device_type"`
	NamePattern string `json:"name_pattern"`
	Kind        string `json:"kind"`
	SpeedMbps   int    `json:"speed_mbps"`
	Media       string `json:"media"`
	Qty         int    `json:"qty"`
	SeqStart    int    `json:"seq_start"`
}

// PortSummary 设备端口占用小计
type PortSummary struct {
	DeviceID int64 `json:"device_id"`
	Total    int   `json:"total"`
	Used     int   `json:"used"`
}

// IgnoredAlert 已忽略的一般告警持久化记录
type IgnoredAlert struct {
	AlertKey  string    `json:"alert_key"`
	Severity  string    `json:"severity"`
	Title     string    `json:"title"`
	Reason    string    `json:"reason"`
	IgnoredBy string    `json:"ignored_by"`
	CreatedAt time.Time `json:"created_at"`
}

// ResolvedAlert 已手动标记恢复的告警记录（同指纹告警不再重复报警，出现新异常时自动恢复报警）
type ResolvedAlert struct {
	AlertKey    string    `json:"alert_key"`
	Fingerprint string    `json:"fingerprint"`
	Severity    string    `json:"severity"`
	Title       string    `json:"title"`
	Reason      string    `json:"reason"`
	ResolvedBy  string    `json:"resolved_by"`
	CreatedAt   time.Time `json:"created_at"`
}

// ---- 网络拓扑图模型 ----

type NetworkTopologyPosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type NetworkTopologyNode struct {
	Key          string                             `json:"key"`
	Kind         string                             `json:"kind"` // device | external
	DeviceID     int64                              `json:"device_id"`
	Name         string                             `json:"name"`
	Hostname     string                             `json:"hostname"`
	DeviceType   string                             `json:"device_type"`
	SubBrand     string                             `json:"sub_brand"`
	Vendor       string                             `json:"vendor"`
	Model        string                             `json:"model"`
	Tier         string                             `json:"tier"` // external | core | access | endpoint
	RowID        int64                              `json:"row_id"`
	RowName      string                             `json:"row_name"`
	RackID       int64                              `json:"rack_id"`
	RackCode     string                             `json:"rack_code"`
	RackName     string                             `json:"rack_name"`
	StartU       int                                `json:"start_u"`
	UHeight      int                                `json:"u_height"`
	MgmtIP       string                             `json:"mgmt_ip"`
	SpBIP        string                             `json:"sp_b_ip"`
	BmcIP        string                             `json:"bmc_ip"`
	Subnets      []string                           `json:"subnets"`
	OnlineStatus string                             `json:"online_status"`
	HealthStatus string                             `json:"health_status"`
	PortTotal    int                                `json:"port_total"`
	PortUsed     int                                `json:"port_used"`
	Tags         []*Tag                             `json:"tags"`
	Positions    map[string]NetworkTopologyPosition `json:"positions"`
}

type NetworkTopologyLink struct {
	ID             int64           `json:"id"`
	SourceKey      string          `json:"source_key"`
	TargetKey      string          `json:"target_key"`
	APortID        int64           `json:"a_port_id"`
	APortName      string          `json:"a_port_name"`
	APortKind      string          `json:"a_port_kind"`
	APortSpeedMbps int             `json:"a_port_speed_mbps"`
	APortMedia     string          `json:"a_port_media"`
	APortIPs       []PortIPAddress `json:"a_port_ips,omitempty"`
	ABondGroup     *PortBondBrief  `json:"a_bond_group,omitempty"`
	BPortID        *int64          `json:"b_port_id,omitempty"`
	BPortName      string          `json:"b_port_name"`
	BPortKind      string          `json:"b_port_kind"`
	BPortSpeedMbps int             `json:"b_port_speed_mbps"`
	BPortMedia     string          `json:"b_port_media"`
	BPortIPs       []PortIPAddress `json:"b_port_ips,omitempty"`
	BBondGroup     *PortBondBrief  `json:"b_bond_group,omitempty"`
	BExternal      string          `json:"b_external"`
	CableKind      string          `json:"cable_kind"`
	CableLabel     string          `json:"cable_label"`
	LengthM        *float64        `json:"length_m,omitempty"`
	Status         string          `json:"status"`
	NetworkPlane   string          `json:"network_plane"`
	VLAN           string          `json:"vlan"`
	Note           string          `json:"note"`
}

type NetworkTopologyRowFacet struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type NetworkTopologyRackFacet struct {
	ID      int64  `json:"id"`
	Code    string `json:"code"`
	Name    string `json:"name"`
	RowID   int64  `json:"row_id"`
	RowName string `json:"row_name"`
}

type NetworkTopologyFacets struct {
	Rows          []NetworkTopologyRowFacet  `json:"rows"`
	Racks         []NetworkTopologyRackFacet `json:"racks"`
	Subnets       []string                   `json:"subnets"`
	NetworkPlanes []string                   `json:"network_planes"`
	CableKinds    []string                   `json:"cable_kinds"`
	Statuses      []string                   `json:"statuses"`
}

type NetworkTopologyStats struct {
	TotalNodes      int `json:"total_nodes"`
	DeviceNodes     int `json:"device_nodes"`
	ExternalNodes   int `json:"external_nodes"`
	TotalLinks      int `json:"total_links"`
	UpLinks         int `json:"up_links"`
	ReservedLinks   int `json:"reserved_links"`
	FaultLinks      int `json:"fault_links"`
	IsolatedDevices int `json:"isolated_devices"`
}

type NetworkTopologyResponse struct {
	Nodes  []NetworkTopologyNode  `json:"nodes"`
	Links  []NetworkTopologyLink  `json:"links"`
	Facets NetworkTopologyFacets  `json:"facets"`
	Stats  NetworkTopologyStats   `json:"stats"`
}

type NetworkTopologyLayoutPosition struct {
	NodeKey string  `json:"node_key"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
}

type NetworkTopologyLayoutSaveRequest struct {
	LayoutMode string                          `json:"layout_mode"`
	Positions  []NetworkTopologyLayoutPosition `json:"positions"`
}
