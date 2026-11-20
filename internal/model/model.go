package model

import "time"

type Role string

const (
	RoleAdmin  Role = "admin"
	RoleViewer Role = "viewer"
)

type User struct {
	ID           int64     `json:"id"`
	Username     string    `json:"username"`
	PasswordHash string    `json:"-"`
	Role         Role      `json:"role"`
	Enabled      bool      `json:"enabled"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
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
	UsedU       int       `json:"used_u,omitempty"`
	MaxTemp     *float64  `json:"max_temp,omitempty"`
	HealthState string    `json:"health_state,omitempty"` // ok, warning, critical, unknown
	Devices     []*Device `json:"devices,omitempty"`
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
	Name         string     `json:"name"`
	Hostname     string     `json:"hostname"`
	AssetTag     string     `json:"asset_tag"`
	Vendor       string     `json:"vendor"`
	Model        string     `json:"model"`
	SerialNumber string     `json:"serial_number"`
	MgmtIP       string     `json:"mgmt_ip"`
	BmcIP        string     `json:"bmc_ip"`
	Notes        string     `json:"notes"`
	Owner        string     `json:"owner"` // 使用人（默认空）
	Tags         []*Tag     `json:"tags,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`

	// 关联或聚合字段
	RackCode   string            `json:"rack_code,omitempty"`
	RowName    string            `json:"row_name,omitempty"`
	Credential *DeviceCredential `json:"credential,omitempty"`
	Telemetry  *DeviceTelemetry  `json:"telemetry,omitempty"`
}

type DeviceCredential struct {
	DeviceID        int64  `json:"device_id"`
	BmcProtocol     string `json:"bmc_protocol"` // redfish, ipmi
	BmcPort         int    `json:"bmc_port"`
	BmcUser         string `json:"bmc_user"`
	BmcPasswordEnc  string `json:"-"`
	BmcPasswordMask string `json:"bmc_password_mask,omitempty"`
	BmcInsecureTLS  bool   `json:"bmc_insecure_tls"`
	TerminalProtocol string `json:"terminal_protocol"` // ssh, telnet
	SSHPort          int    `json:"ssh_port"`
	SSHUser         string `json:"ssh_user"`
	SSHAuthType     string `json:"ssh_auth_type"` // password, key
	SSHSecretEnc    string `json:"-"`
	SSHSecretMask   string `json:"ssh_secret_mask,omitempty"`
}

type DeviceTelemetry struct {
	DeviceID          int64         `json:"device_id"`
	OnlineStatus      string        `json:"online_status"` // online, offline, unknown
	PowerState        string        `json:"power_state"`   // on, off, unknown
	HealthStatus      string        `json:"health_status"` // ok, warning, critical, unknown
	MaxTempC          *float64      `json:"max_temp_c"`
	InletTempC        *float64      `json:"inlet_temp_c"`
	CPUModel          string        `json:"cpu_model"`
	CPUCount          int           `json:"cpu_count"`
	MemoryGB          int           `json:"memory_gb"`
	DiskCount         int           `json:"disk_count"`
	DiskDetails       []DiskDetail  `json:"disk_details,omitempty"`
	Temps             []TempReading `json:"temps,omitempty"`
	DiskHealthSummary string        `json:"disk_health_summary"`
	FirmwareVersion   string        `json:"firmware_version"`
	OSInfo            string        `json:"os_info"`
	RawSensorsJSON    string        `json:"raw_sensors_json,omitempty"`
	LastCollectedAt   *time.Time    `json:"last_collected_at"`
	LastError         string        `json:"last_error"`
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
	Device         *Device           `json:"device"`
	Credential     *DeviceCredential `json:"credential,omitempty"`
	BmcPasswordEnc string            `json:"bmc_password_enc"`
	SSHSecretEnc   string            `json:"ssh_secret_enc"`
	Telemetry      *DeviceTelemetry  `json:"telemetry"`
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
	LinkStatusUp     = "up"
	LinkStatusReserved = "reserved"
	LinkStatusFault  = "fault"
)

// DevicePort 设备物理网口
type DevicePort struct {
	ID         int64     `json:"id"`
	DeviceID   int64     `json:"device_id"`
	Name       string    `json:"name"`
	Kind       string    `json:"kind"`
	SpeedMbps  int       `json:"speed_mbps"`
	Media      string    `json:"media"`
	Seq        int       `json:"seq"`
	Source     string    `json:"source"`
	Mac        string    `json:"mac"`
	Adapter    string    `json:"adapter"`
	LinkStatus string    `json:"link_status"`
	Note       string    `json:"note"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`

	// 视图字段：本端端口上的链路（无链路则为 nil）
	Link *PortLinkView `json:"link,omitempty"`
}

// PortLinkView 链路视图（含对端信息），用于端口列表与接线清单
type PortLinkView struct {
	ID          int64    `json:"id"`
	Status      string   `json:"status"`
	CableKind   string   `json:"cable_kind"`
	CableLabel  string   `json:"cable_label"`
	LengthM     *float64 `json:"length_m,omitempty"`
	Note        string   `json:"note"`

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
	ID         int64    `json:"id"`
	APortID    int64    `json:"a_port_id"`
	BPortID    *int64   `json:"b_port_id,omitempty"`
	BExternal  string   `json:"b_external"`
	CableKind  string   `json:"cable_kind"`
	CableLabel string   `json:"cable_label"`
	LengthM    *float64 `json:"length_m,omitempty"`
	Status     string   `json:"status"`
	Note       string   `json:"note"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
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
