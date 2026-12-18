package model

import (
	"encoding/json"
	"sort"
	"strings"
)

// Permission 表示系统内一个独立的模块操作权限点
type Permission string

const (
	PermTopologyWrite    Permission = "topology:write"
	PermDeviceWrite      Permission = "device:write"
	PermDeviceCredential Permission = "device:credential"
	PermCablingWrite     Permission = "cabling:write"
	PermAlertManage      Permission = "alert:manage"
	PermConsoleWebSSH    Permission = "console:webssh"
	PermTagWrite         Permission = "tag:write"
	PermAuditRead        Permission = "audit:read"
	PermUserManage       Permission = "user:manage"
)

// PermissionMeta 用于向前端提供权限点元数据（名称、分组、说明）
type PermissionMeta struct {
	Code        Permission `json:"code"`
	Name        string     `json:"name"`
	Group       string     `json:"group"`
	Description string     `json:"description"`
}

// RoleMeta 用于向前端提供预设角色元数据与默认权限列表
type RoleMeta struct {
	Role        Role         `json:"role"`
	Name        string       `json:"name"`
	Description string       `json:"description"`
	Permissions []Permission `json:"permissions"`
}

// AllPermissionsMeta 按展示顺序返回系统内所有可分配权限点
func AllPermissionsMeta() []PermissionMeta {
	return []PermissionMeta{
		{Code: PermTopologyWrite, Name: "机房与拓扑编辑", Group: "拓扑与布局", Description: "编辑机排/机柜、应用 2D 布局、保存/重置网络拓扑布局"},
		{Code: PermDeviceWrite, Name: "设备管理与采集", Group: "资产与设备", Description: "新增/编辑/删除设备、调整 U 位、触发采集与连通性校验"},
		{Code: PermDeviceCredential, Name: "设备凭据访问", Group: "资产与设备", Description: "查看与回显设备 SSH / BMC 明文凭据（高敏权限）"},
		{Code: PermCablingWrite, Name: "端口与接线管理", Group: "网络与接线", Description: "增删改网卡与端口、同步端口、管理接线与 LLDP 自动发现"},
		{Code: PermAlertManage, Name: "告警处置", Group: "监控与告警", Description: "忽略/恢复一般告警、标记/撤销告警恢复"},
		{Code: PermConsoleWebSSH, Name: "远程控制台", Group: "运维操作", Description: "通过 WebSSH 连接设备终端"},
		{Code: PermTagWrite, Name: "标签管理", Group: "资产与设备", Description: "创建、编辑与删除设备标签"},
		{Code: PermAuditRead, Name: "审计日志查看", Group: "系统安全", Description: "查阅平台用户登录与操作审计记录"},
		{Code: PermUserManage, Name: "用户与权限管理", Group: "系统安全", Description: "管理成员账号、分配角色与细粒度权限、重置密码与强制下线"},
	}
}

var validPermissionSet = func() map[Permission]bool {
	m := make(map[Permission]bool)
	for _, p := range AllPermissionsMeta() {
		m[p.Code] = true
	}
	return m
}()

// AllPermissions 返回全部权限点列表
func AllPermissions() []Permission {
	meta := AllPermissionsMeta()
	out := make([]Permission, 0, len(meta))
	for _, p := range meta {
		out = append(out, p.Code)
	}
	return out
}

// IsValidRole 校验角色是否合法
func IsValidRole(role Role) bool {
	switch role {
	case RoleAdmin, RoleOperator, RoleViewer:
		return true
	default:
		return false
	}
}

// DefaultPermissionsForRole 返回指定预设角色的默认权限集合
func DefaultPermissionsForRole(role Role) []Permission {
	switch role {
	case RoleAdmin:
		return AllPermissions()
	case RoleOperator:
		return []Permission{
			PermTopologyWrite,
			PermDeviceWrite,
			PermCablingWrite,
			PermAlertManage,
			PermConsoleWebSSH,
			PermTagWrite,
		}
	default:
		return []Permission{}
	}
}

// AllRolesMeta 返回所有预设角色及其默认权限矩阵
func AllRolesMeta() []RoleMeta {
	return []RoleMeta{
		{
			Role:        RoleAdmin,
			Name:        "系统管理员",
			Description: "拥有平台全部管理、高敏凭据、审计与成员权限",
			Permissions: DefaultPermissionsForRole(RoleAdmin),
		},
		{
			Role:        RoleOperator,
			Name:        "运维工程师",
			Description: "负责日常机房拓扑、设备、接线、告警处置与远程终端，不含账号与高敏凭据管理",
			Permissions: DefaultPermissionsForRole(RoleOperator),
		},
		{
			Role:        RoleViewer,
			Name:        "只读查看者",
			Description: "仅可浏览机房拓扑、设备信息、告警与接线状态",
			Permissions: DefaultPermissionsForRole(RoleViewer),
		},
	}
}

// NormalizePermissions 去重、过滤非法权限点并保持确定顺序
func NormalizePermissions(perms []Permission) []Permission {
	if len(perms) == 0 {
		return []Permission{}
	}
	seen := make(map[Permission]bool, len(perms))
	out := make([]Permission, 0, len(perms))
	for _, p := range perms {
		cp := Permission(strings.TrimSpace(string(p)))
		if validPermissionSet[cp] && !seen[cp] {
			seen[cp] = true
			out = append(out, cp)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// ParsePermissionsJSON 解析存储在数据库中的自定义权限 JSON；空串返回 nil（表示使用角色默认）
func ParsePermissionsJSON(raw string) []Permission {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	var list []Permission
	if err := json.Unmarshal([]byte(trimmed), &list); err != nil {
		return nil
	}
	return NormalizePermissions(list)
}

// MarshalPermissionsJSON 将自定义权限序列化为 JSON；nil 表示恢复角色默认（存空串）
func MarshalPermissionsJSON(perms []Permission) string {
	if perms == nil {
		return ""
	}
	norm := NormalizePermissions(perms)
	b, err := json.Marshal(norm)
	if err != nil {
		return ""
	}
	return string(b)
}

// EffectivePermissions 计算用户实际生效的权限集合
func (u *User) EffectivePermissions() []Permission {
	if u == nil {
		return []Permission{}
	}
	// 默认超级管理员账号 admin 始终拥有全部权限，防止误操作锁死系统
	if u.Username == "admin" {
		return AllPermissions()
	}
	if u.CustomPermissions != nil {
		return NormalizePermissions(u.CustomPermissions)
	}
	return DefaultPermissionsForRole(u.Role)
}

// HasPermission 判断用户是否拥有指定权限点
func (u *User) HasPermission(perm Permission) bool {
	if u == nil {
		return false
	}
	for _, p := range u.EffectivePermissions() {
		if p == perm {
			return true
		}
	}
	return false
}

// HydratePermissions 填充面向前端返回的 Permissions 字段
func (u *User) HydratePermissions() {
	if u == nil {
		return
	}
	u.Permissions = u.EffectivePermissions()
	u.HasCustomPermissions = u.CustomPermissions != nil && u.Username != "admin"
}
