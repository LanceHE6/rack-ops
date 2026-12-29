package repository

import (
	"database/sql"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/LanceHE6/rackops/internal/crypto"
	"github.com/LanceHE6/rackops/internal/model"
)

type Repository struct {
	db        *sql.DB
	secretKey []byte
}

func NewRepository(db *sql.DB, secretKey []byte) *Repository {
	return &Repository{
		db:        db,
		secretKey: secretKey,
	}
}

// UserCreateOptions 创建用户扩展参数
type UserCreateOptions struct {
	Username          string
	DisplayName       string
	Department        string
	Password          string
	Role              model.Role
	CustomPermissions []model.Permission // nil 表示沿用角色默认权限
}

// UserUpdateOptions 更新用户扩展参数
type UserUpdateOptions struct {
	DisplayName          *string
	Department           *string
	Role                 model.Role
	Enabled              bool
	NewPassword          string
	UpdateCustomPerms    bool
	CustomPermissions    []model.Permission // UpdateCustomPerms=true 且为 nil 表示恢复角色默认
	OperatorUserID       int64              // 当前操作人 ID，用于防止自我禁用或自我降权
}

const userSelectCols = `id, username, display_name, department, password_hash, role, enabled, permissions_json, token_version, last_login_at, created_at, updated_at`

func scanUser(scanner interface{ Scan(dest ...any) error }) (*model.User, error) {
	u := &model.User{}
	var permsJSON string
	var lastLogin sql.NullTime
	if err := scanner.Scan(
		&u.ID,
		&u.Username,
		&u.DisplayName,
		&u.Department,
		&u.PasswordHash,
		&u.Role,
		&u.Enabled,
		&permsJSON,
		&u.TokenVersion,
		&lastLogin,
		&u.CreatedAt,
		&u.UpdatedAt,
	); err != nil {
		return nil, err
	}
	if lastLogin.Valid {
		t := lastLogin.Time
		u.LastLoginAt = &t
	}
	if u.TokenVersion <= 0 {
		u.TokenVersion = 1
	}
	u.CustomPermissions = model.ParsePermissionsJSON(permsJSON)
	u.HydratePermissions()
	return u, nil
}

// User methods
func (r *Repository) GetUserByUsername(username string) (*model.User, error) {
	row := r.db.QueryRow("SELECT "+userSelectCols+" FROM users WHERE username = ?", username)
	return scanUser(row)
}

func (r *Repository) GetUserByID(id int64) (*model.User, error) {
	row := r.db.QueryRow("SELECT "+userSelectCols+" FROM users WHERE id = ?", id)
	return scanUser(row)
}

func (r *Repository) ListUsers() ([]*model.User, error) {
	rows, err := r.db.Query("SELECT " + userSelectCols + " FROM users ORDER BY id ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var users []*model.User
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	if users == nil {
		users = []*model.User{}
	}
	return users, nil
}

func (r *Repository) CreateUser(username, password string, role model.Role) (*model.User, error) {
	return r.CreateUserWithOptions(UserCreateOptions{
		Username: username,
		Password: password,
		Role:     role,
	})
}

func (r *Repository) CreateUserWithOptions(opts UserCreateOptions) (*model.User, error) {
	username := strings.TrimSpace(opts.Username)
	if username == "" {
		return nil, errors.New("用户名不能为空")
	}
	if len(opts.Password) < 6 {
		return nil, errors.New("密码长度不能少于 6 位")
	}
	role := opts.Role
	if role == "" {
		role = model.RoleViewer
	}
	if !model.IsValidRole(role) {
		return nil, fmt.Errorf("无效的角色类型: %s", role)
	}
	hash, err := crypto.HashPassword(opts.Password)
	if err != nil {
		return nil, err
	}
	permsJSON := ""
	if opts.CustomPermissions != nil {
		permsJSON = model.MarshalPermissionsJSON(opts.CustomPermissions)
	}
	now := time.Now()
	res, err := r.db.Exec(
		"INSERT INTO users (username, display_name, department, password_hash, role, enabled, permissions_json, token_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?, ?)",
		username, strings.TrimSpace(opts.DisplayName), strings.TrimSpace(opts.Department), hash, role, permsJSON, now, now,
	)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, errors.New("用户名已存在")
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	return r.GetUserByID(id)
}

func (r *Repository) UpdateUser(id int64, role model.Role, enabled bool, newPassword string) error {
	_, err := r.UpdateUserWithOptions(id, UserUpdateOptions{
		Role:        role,
		Enabled:     enabled,
		NewPassword: newPassword,
	})
	return err
}

func (r *Repository) UpdateUserWithOptions(id int64, opts UserUpdateOptions) (*model.User, error) {
	existing, err := r.GetUserByID(id)
	if err != nil {
		return nil, errors.New("用户不存在")
	}
	role := opts.Role
	if role == "" {
		role = existing.Role
	}
	if !model.IsValidRole(role) {
		return nil, fmt.Errorf("无效的角色类型: %s", role)
	}
	if opts.NewPassword != "" && len(opts.NewPassword) < 6 {
		return nil, errors.New("新密码长度不能少于 6 位")
	}

	// 保护规则 1：默认 admin 账号不可禁用、不可降级
	if existing.Username == "admin" {
		if !opts.Enabled {
			return nil, errors.New("默认系统管理员账号 admin 不能被禁用")
		}
		if role != model.RoleAdmin {
			return nil, errors.New("默认系统管理员账号 admin 不能修改角色")
		}
	}

	// 保护规则 2：防止操作人禁用自己或移除自己的用户管理权限
	if opts.OperatorUserID > 0 && opts.OperatorUserID == id {
		if !opts.Enabled {
			return nil, errors.New("不能禁用当前登录账号")
		}
		if role != model.RoleAdmin && (!opts.UpdateCustomPerms || !containsPerm(opts.CustomPermissions, model.PermUserManage)) {
			// 允许继续拥有 user:manage 的情况下才可变更；否则拒绝自锁
			nextCandidate := *existing
			nextCandidate.Role = role
			if opts.UpdateCustomPerms {
				nextCandidate.CustomPermissions = opts.CustomPermissions
			}
			if !nextCandidate.HasPermission(model.PermUserManage) {
				return nil, errors.New("不能移除当前登录账号的用户管理权限")
			}
		}
	}

	// 保护规则 3：至少保留一名启用状态的系统管理员
	wasEnabledAdmin := existing.Role == model.RoleAdmin && existing.Enabled
	willBeEnabledAdmin := role == model.RoleAdmin && opts.Enabled
	if wasEnabledAdmin && !willBeEnabledAdmin {
		var count int
		if err := r.db.QueryRow("SELECT COUNT(*) FROM users WHERE role = 'admin' AND enabled = 1").Scan(&count); err != nil {
			return nil, err
		}
		if count <= 1 {
			return nil, errors.New("至少需保留一名启用状态的系统管理员")
		}
	}

	displayName := existing.DisplayName
	if opts.DisplayName != nil {
		displayName = strings.TrimSpace(*opts.DisplayName)
	}
	department := existing.Department
	if opts.Department != nil {
		department = strings.TrimSpace(*opts.Department)
	}

	permsJSON := model.MarshalPermissionsJSON(existing.CustomPermissions)
	permsChanged := false
	if opts.UpdateCustomPerms {
		nextJSON := ""
		if existing.Username != "admin" && opts.CustomPermissions != nil {
			nextJSON = model.MarshalPermissionsJSON(opts.CustomPermissions)
		}
		if nextJSON != permsJSON {
			permsChanged = true
			permsJSON = nextJSON
		}
	}

	// 改密、禁用、变更角色或变更自定义权限时自动递增 token_version 使旧会话失效
	bumpTokenVersion := opts.NewPassword != "" || !opts.Enabled || role != existing.Role || permsChanged
	nextTokenVersion := existing.TokenVersion
	if bumpTokenVersion {
		nextTokenVersion++
	}

	now := time.Now()
	if opts.NewPassword != "" {
		hash, err := crypto.HashPassword(opts.NewPassword)
		if err != nil {
			return nil, err
		}
		_, err = r.db.Exec(
			"UPDATE users SET display_name = ?, department = ?, role = ?, enabled = ?, permissions_json = ?, password_hash = ?, token_version = ?, updated_at = ? WHERE id = ?",
			displayName, department, role, opts.Enabled, permsJSON, hash, nextTokenVersion, now, id,
		)
		if err != nil {
			return nil, err
		}
	} else {
		_, err = r.db.Exec(
			"UPDATE users SET display_name = ?, department = ?, role = ?, enabled = ?, permissions_json = ?, token_version = ?, updated_at = ? WHERE id = ?",
			displayName, department, role, opts.Enabled, permsJSON, nextTokenVersion, now, id,
		)
		if err != nil {
			return nil, err
		}
	}
	return r.GetUserByID(id)
}

func containsPerm(perms []model.Permission, target model.Permission) bool {
	for _, p := range perms {
		if p == target {
			return true
		}
	}
	return false
}

// ChangeUserPassword 用户自助改密，同时递增 token_version 使其他设备旧会话失效
func (r *Repository) ChangeUserPassword(id int64, newPassword string) (*model.User, error) {
	if len(newPassword) < 6 {
		return nil, errors.New("新密码长度不能少于 6 位")
	}
	hash, err := crypto.HashPassword(newPassword)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	_, err = r.db.Exec(
		"UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?",
		hash, now, id,
	)
	if err != nil {
		return nil, err
	}
	return r.GetUserByID(id)
}

// ForceLogoutUser 递增 token_version 强制使目标用户所有现有会话立即失效
func (r *Repository) ForceLogoutUser(id int64) (*model.User, error) {
	now := time.Now()
	res, err := r.db.Exec("UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?", now, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, errors.New("用户不存在")
	}
	return r.GetUserByID(id)
}

// TouchUserLastLogin 更新用户最后登录时间
func (r *Repository) TouchUserLastLogin(id int64) error {
	now := time.Now()
	_, err := r.db.Exec("UPDATE users SET last_login_at = ? WHERE id = ?", now, id)
	return err
}

func (r *Repository) DeleteUser(id int64) error {
	var targetUsername, targetRole string
	if err := r.db.QueryRow("SELECT username, role FROM users WHERE id = ?", id).Scan(&targetUsername, &targetRole); err != nil {
		return err
	}
	if targetUsername == "admin" {
		return errors.New("默认系统管理员账号 admin 不能被删除")
	}
	if targetRole == string(model.RoleAdmin) {
		var count int
		if err := r.db.QueryRow("SELECT COUNT(*) FROM users WHERE role = 'admin'").Scan(&count); err != nil {
			return err
		}
		if count <= 1 {
			return errors.New("cannot delete the only administrator")
		}
	}
	_, err := r.db.Exec("DELETE FROM users WHERE id = ?", id)
	return err
}

// RoomRows and Racks (Topology)
func (r *Repository) ListRoomRows() ([]*model.RoomRow, error) {
	rows, err := r.db.Query("SELECT id, name, sort_order, rack_count, default_u_height, aisle_direction, front_dir, view_side, prefix, pos_x, pos_y, created_at, updated_at FROM room_rows ORDER BY sort_order ASC, id ASC")
	if err != nil {
		return nil, err
	}

	var result []*model.RoomRow
	for rows.Next() {
		rr := &model.RoomRow{}
		if err := rows.Scan(&rr.ID, &rr.Name, &rr.SortOrder, &rr.RackCount, &rr.DefaultUHeight, &rr.AisleDirection, &rr.FrontDir, &rr.ViewSide, &rr.Prefix, &rr.PosX, &rr.PosY, &rr.CreatedAt, &rr.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		result = append(result, rr)
	}
	rows.Close()

	for _, rr := range result {
		racks, err := r.ListRacksByRowID(rr.ID)
		if err == nil {
			rr.Racks = racks
		}
	}
	return result, nil
}

func (r *Repository) ListRacksByRowID(rowID int64) ([]*model.Rack, error) {
	rows, err := r.db.Query(`
		SELECT r.id, r.row_id, r.col_index, r.code, r.name, r.total_u, r.description, r.rel_x, r.rel_y, r.created_at, r.updated_at,
		       COALESCE(SUM(d.u_height), 0) as used_u,
		       MAX(t.max_temp_c) as max_temp,
		       CASE 
		         WHEN SUM(CASE WHEN t.health_status = 'critical' THEN 1 ELSE 0 END) > 0 THEN 'critical'
		         WHEN SUM(CASE WHEN t.health_status = 'warning' THEN 1 ELSE 0 END) > 0 THEN 'warning'
		         WHEN SUM(CASE WHEN t.health_status = 'ok' THEN 1 ELSE 0 END) > 0 THEN 'ok'
		         ELSE 'unknown'
		       END as health_state
		FROM racks r
		LEFT JOIN devices d ON d.rack_id = r.id AND COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE r.row_id = ?
		GROUP BY r.id
		ORDER BY r.col_index ASC
	`, rowID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var racks []*model.Rack
	for rows.Next() {
		rk := &model.Rack{}
		var maxTemp sql.NullFloat64
		if err := rows.Scan(&rk.ID, &rk.RowID, &rk.ColIndex, &rk.Code, &rk.Name, &rk.TotalU, &rk.Description, &rk.RelX, &rk.RelY, &rk.CreatedAt, &rk.UpdatedAt, &rk.UsedU, &maxTemp, &rk.HealthState); err != nil {
			return nil, err
		}
		if maxTemp.Valid {
			tempVal := maxTemp.Float64
			rk.MaxTemp = &tempVal
		}
		racks = append(racks, rk)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	r.attachRackPowerStats(racks)
	return racks, nil
}

func (r *Repository) attachRackPowerStats(racks []*model.Rack) {
	if len(racks) == 0 {
		return
	}
	placeholders := make([]string, 0, len(racks))
	args := make([]any, 0, len(racks))
	for _, rk := range racks {
		if rk == nil {
			continue
		}
		placeholders = append(placeholders, "?")
		args = append(args, rk.ID)
	}
	if len(placeholders) == 0 {
		return
	}

	rows, err := r.db.Query(`
		SELECT d.rack_id, d.estimated_power_watts, COALESCE(NULLIF(d.power_display_mode, ''), 'auto'),
		       COALESCE(NULLIF(d.mount_status, ''), 'mounted'),
		       COALESCE(t.online_status, 'unknown'), COALESCE(t.power_state, 'unknown'), t.power_watts
		FROM devices d
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE d.rack_id IN (`+strings.Join(placeholders, ",")+`)
		  AND COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'`, args...)
	if err != nil {
		return
	}
	defer rows.Close()

	sums := make(map[int64]float64)
	counts := make(map[int64]int)
	for rows.Next() {
		var rackID int64
		var estPower, telPower sql.NullFloat64
		var displayMode, mountStatus, onlineStatus, powerState string
		if err := rows.Scan(&rackID, &estPower, &displayMode, &mountStatus, &onlineStatus, &powerState, &telPower); err != nil {
			continue
		}
		dev := &model.Device{
			MountStatus:      mountStatus,
			PowerDisplayMode: displayMode,
			Telemetry: &model.DeviceTelemetry{
				OnlineStatus: onlineStatus,
				PowerState:   powerState,
			},
		}
		if estPower.Valid {
			v := estPower.Float64
			dev.EstimatedPowerWatts = &v
		}
		if telPower.Valid {
			v := telPower.Float64
			dev.Telemetry.PowerWatts = &v
		}
		if eff, _ := model.ComputeEffectivePower(dev); eff != nil {
			sums[rackID] += *eff
			counts[rackID]++
		}
	}

	for _, rk := range racks {
		if rk == nil {
			continue
		}
		if cnt := counts[rk.ID]; cnt > 0 {
			total := sums[rk.ID]
			rk.TotalPowerWatts = &total
			rk.PowerDeviceCount = cnt
		}
	}
}

func (r *Repository) GetRackByID(rackID int64) (*model.Rack, error) {
	row := r.db.QueryRow(`
		SELECT r.id, r.row_id, r.col_index, r.code, r.name, r.total_u, r.description, r.rel_x, r.rel_y, r.created_at, r.updated_at,
		       COALESCE(SUM(d.u_height), 0) as used_u
		FROM racks r
		LEFT JOIN devices d ON d.rack_id = r.id AND COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		WHERE r.id = ?
		GROUP BY r.id
	`, rackID)
	rk := &model.Rack{}
	err := row.Scan(&rk.ID, &rk.RowID, &rk.ColIndex, &rk.Code, &rk.Name, &rk.TotalU, &rk.Description, &rk.RelX, &rk.RelY, &rk.CreatedAt, &rk.UpdatedAt, &rk.UsedU)
	if err != nil {
		return nil, err
	}
	devices, err := r.ListDevicesByRackID(rk.ID)
	if err == nil {
		rk.Devices = devices
	}
	r.attachRackPowerStats([]*model.Rack{rk})
	return rk, nil
}

func (r *Repository) CreateRoomRow(name string, sortOrder int, rackCount int, defaultU int, aisle, frontDir, viewSide, prefix string) (*model.RoomRow, error) {
	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	now := time.Now()
	if defaultU <= 0 {
		defaultU = 42
	}
	if aisle == "" {
		aisle = "cold"
	}
	// 机柜编号前缀留空时，机柜编号直接用 01、02…
	if frontDir == "" {
		frontDir = "up"
	}
	if viewSide == "" {
		viewSide = "back"
	}

	// 新排在机房俯视图中默认放置在现有最下方一排的下面
	var maxY float64
	_ = tx.QueryRow("SELECT COALESCE(MAX(pos_y), -3) FROM room_rows").Scan(&maxY)
	posY := maxY + 3

	res, err := tx.Exec("INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, front_dir, view_side, prefix, pos_x, pos_y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
		name, sortOrder, rackCount, defaultU, aisle, frontDir, viewSide, prefix, posY, now, now)
	if err != nil {
		return nil, err
	}
	rowID, _ := res.LastInsertId()

	for c := 1; c <= rackCount; c++ {
		code := fmt.Sprintf("%s%02d", prefix, c)
		rackName := fmt.Sprintf("%s-%02d", name, c)
		relX := float64(c-1) * RackSpacing
		_, err = tx.Exec("INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '', ?, 0, ?, ?)",
			rowID, c, code, rackName, defaultU, relX, now, now)
		if err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &model.RoomRow{
		ID:             rowID,
		Name:           name,
		SortOrder:      sortOrder,
		RackCount:      rackCount,
		DefaultUHeight: defaultU,
		AisleDirection: aisle,
		FrontDir:       frontDir,
		ViewSide:       viewSide,
		Prefix:         prefix,
		PosX:           0,
		PosY:           posY,
		CreatedAt:      now,
		UpdatedAt:      now,
	}, nil
}

func (r *Repository) UpdateRoomRow(id int64, name string, sortOrder int, aisle, frontDir, viewSide, prefix string) error {
	now := time.Now()
	_, err := r.db.Exec("UPDATE room_rows SET name = ?, sort_order = ?, aisle_direction = ?, front_dir = ?, view_side = ?, prefix = ?, updated_at = ? WHERE id = ?",
		name, sortOrder, aisle, frontDir, viewSide, prefix, now, id)
	return err
}

func (r *Repository) UpdateRack(id int64, name string, totalU int, description string) error {
	now := time.Now()
	// 校验当前机柜内在架设备最大 U 位是否超出新的 totalU
	var maxU int
	_ = r.db.QueryRow("SELECT COALESCE(MAX(start_u + u_height - 1), 0) FROM devices WHERE rack_id = ? AND COALESCE(NULLIF(mount_status, ''), 'mounted') = 'mounted'", id).Scan(&maxU)
	if totalU < maxU {
		return fmt.Errorf("cannot reduce total_u to %d: device occupying up to %dU exists", totalU, maxU)
	}
	_, err := r.db.Exec("UPDATE racks SET name = ?, total_u = ?, description = ?, updated_at = ? WHERE id = ?",
		name, totalU, description, now, id)
	return err
}

const deviceSelectCols = `
	d.id, COALESCE(d.rack_id, 0), d.start_u, d.u_height, d.type, d.sub_brand, COALESCE(d.rear_layout, ''),
	d.name, d.hostname, d.asset_tag, d.vendor, d.model, d.serial_number,
	d.mgmt_ip, COALESCE(d.sp_b_ip, ''), d.bmc_ip, d.notes, d.owner, d.created_at, d.updated_at,
	COALESCE(NULLIF(d.mount_status, ''), 'mounted'), d.unmounted_at, COALESCE(d.unmount_note, ''),
	d.origin_rack_id, COALESCE(d.origin_rack_code, ''), COALESCE(d.origin_row_name, ''), COALESCE(d.origin_start_u, 0),
	d.estimated_power_watts, COALESCE(NULLIF(d.power_display_mode, ''), 'auto'),
	COALESCE(r.code, ''), COALESCE(rr.name, ''),
	t.online_status, t.power_state, t.health_status, t.max_temp_c, t.inlet_temp_c,
	t.cpu_model, t.cpu_count, t.memory_gb, t.disk_count, t.disk_health_summary,
	t.firmware_version, t.os_info, t.last_collected_at, t.last_error`

func normalizeMountStatusFilter(mountStatus ...string) (string, error) {
	if len(mountStatus) == 0 {
		return model.MountStatusMounted, nil
	}
	ms := strings.TrimSpace(mountStatus[0])
	if ms == "" {
		return model.MountStatusMounted, nil
	}
	switch ms {
	case model.MountStatusMounted, model.MountStatusUnmounted, "all":
		return ms, nil
	default:
		return "", fmt.Errorf("无效的上下架状态筛选: %s", ms)
	}
}

func validateDevicePower(estimated *float64, mode string) (string, error) {
	cleanMode := strings.TrimSpace(mode)
	if cleanMode == "" {
		cleanMode = model.PowerDisplayAuto
	}
	if !model.IsValidPowerDisplayMode(cleanMode) {
		return "", fmt.Errorf("无效的功耗展示模式: %s", mode)
	}
	if estimated != nil {
		if math.IsNaN(*estimated) || math.IsInf(*estimated, 0) || *estimated < 0 {
			return "", fmt.Errorf("预估功耗不能小于 0")
		}
	}
	return cleanMode, nil
}

// Device methods
func (r *Repository) ListDevicesByRackID(rackID int64) ([]*model.Device, error) {
	query := `
		SELECT ` + deviceSelectCols + `
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE d.rack_id = ? AND COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		ORDER BY d.start_u DESC
	`
	rows, err := r.db.Query(query, rackID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var devices []*model.Device = []*model.Device{}
	for rows.Next() {
		dev, err := scanDeviceRow(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, dev)
	}
	r.attachDetailTelemetry(devices)
	r.attachDeviceTags(devices)
	r.attachDeviceCredentials(devices)
	return devices, nil
}

func (r *Repository) GetDeviceByID(id int64) (*model.Device, error) {
	query := `
		SELECT ` + deviceSelectCols + `
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE d.id = ?
	`
	row := r.db.QueryRow(query, id)
	dev, err := scanDeviceRow(row)
	if err != nil {
		return nil, err
	}
	r.attachDetailTelemetry([]*model.Device{dev})
	r.attachDeviceTags([]*model.Device{dev})

	cred, err := r.GetDeviceCredential(id)
	if err == nil {
		dev.Credential = cred
	}
	return dev, nil
}

type scannable interface {
	Scan(dest ...any) error
}

func scanDeviceRow(s scannable) (*model.Device, error) {
	dev := &model.Device{}
	tel := &model.DeviceTelemetry{}
	var (
		unmountedAt                                 sql.NullTime
		originRackID                                sql.NullInt64
		estimatedPower                              sql.NullFloat64
		onlineStatus, powerState, healthStatus      sql.NullString
		maxTemp, inletTemp                          sql.NullFloat64
		cpuModel, diskHealth, fw, osInfo, lastError sql.NullString
		cpuCount, memGB, diskCount                  sql.NullInt64
		lastCollected                               sql.NullTime
	)

	err := s.Scan(
		&dev.ID, &dev.RackID, &dev.StartU, &dev.UHeight, &dev.Type, &dev.SubBrand, &dev.RearLayout,
		&dev.Name, &dev.Hostname, &dev.AssetTag, &dev.Vendor, &dev.Model, &dev.SerialNumber,
		&dev.MgmtIP, &dev.SpBIP, &dev.BmcIP, &dev.Notes, &dev.Owner, &dev.CreatedAt, &dev.UpdatedAt,
		&dev.MountStatus, &unmountedAt, &dev.UnmountNote,
		&originRackID, &dev.OriginRackCode, &dev.OriginRowName, &dev.OriginStartU,
		&estimatedPower, &dev.PowerDisplayMode,
		&dev.RackCode, &dev.RowName,
		&onlineStatus, &powerState, &healthStatus, &maxTemp, &inletTemp,
		&cpuModel, &cpuCount, &memGB, &diskCount, &diskHealth,
		&fw, &osInfo, &lastCollected, &lastError,
	)
	if err != nil {
		return nil, err
	}

	if unmountedAt.Valid {
		t := unmountedAt.Time
		dev.UnmountedAt = &t
	}
	if originRackID.Valid {
		id := originRackID.Int64
		dev.OriginRackID = &id
	}
	if estimatedPower.Valid {
		v := estimatedPower.Float64
		dev.EstimatedPowerWatts = &v
	}

	tel.DeviceID = dev.ID
	tel.OnlineStatus = "unknown"
	if onlineStatus.Valid {
		tel.OnlineStatus = onlineStatus.String
	}
	tel.PowerState = "unknown"
	if powerState.Valid {
		tel.PowerState = powerState.String
	}
	tel.HealthStatus = "unknown"
	if healthStatus.Valid {
		tel.HealthStatus = healthStatus.String
	}
	if maxTemp.Valid {
		v := maxTemp.Float64
		tel.MaxTempC = &v
	}
	if inletTemp.Valid {
		v := inletTemp.Float64
		tel.InletTempC = &v
	}
	if cpuModel.Valid {
		tel.CPUModel = cpuModel.String
	}
	if cpuCount.Valid {
		tel.CPUCount = int(cpuCount.Int64)
	}
	if memGB.Valid {
		tel.MemoryGB = int(memGB.Int64)
	}
	if diskCount.Valid {
		tel.DiskCount = int(diskCount.Int64)
	}
	if diskHealth.Valid {
		tel.DiskHealthSummary = diskHealth.String
	}
	if fw.Valid {
		tel.FirmwareVersion = fw.String
	}
	if osInfo.Valid {
		tel.OSInfo = osInfo.String
	}
	if lastCollected.Valid {
		t := lastCollected.Time
		tel.LastCollectedAt = &t
	}
	if lastError.Valid {
		tel.LastError = lastError.String
	}

	dev.Telemetry = tel
	return dev, nil
}

func (r *Repository) CheckUConflict(rackID int64, startU, uHeight int, excludeDeviceID int64) error {
	if startU < 1 {
		return fmt.Errorf("start_u (%d) must be at least 1", startU)
	}
	var totalU int
	err := r.db.QueryRow("SELECT total_u FROM racks WHERE id = ?", rackID).Scan(&totalU)
	if err != nil {
		return fmt.Errorf("rack not found: %w", err)
	}
	endU := startU + uHeight - 1
	if endU > totalU {
		return fmt.Errorf("device U range [%d, %d] exceeds rack total U (%d)", startU, endU, totalU)
	}

	query := "SELECT id, name, start_u, u_height FROM devices WHERE rack_id = ? AND COALESCE(NULLIF(mount_status, ''), 'mounted') = 'mounted' AND NOT (start_u + u_height - 1 < ? OR start_u > ?)"
	var rows *sql.Rows
	if excludeDeviceID > 0 {
		query += " AND id != ?"
		rows, err = r.db.Query(query, rackID, startU, endU, excludeDeviceID)
	} else {
		rows, err = r.db.Query(query, rackID, startU, endU)
	}
	if err != nil {
		return err
	}
	defer rows.Close()

	if rows.Next() {
		var conflictID int64
		var conflictName string
		var cStartU, cHeight int
		_ = rows.Scan(&conflictID, &conflictName, &cStartU, &cHeight)
		return fmt.Errorf("U space conflict with device '%s' (U%d~U%d)", conflictName, cStartU, cStartU+cHeight-1)
	}
	return nil
}

func (r *Repository) CreateDevice(dev *model.Device, cred *model.DeviceCredential) (*model.Device, error) {
	powerMode, err := validateDevicePower(dev.EstimatedPowerWatts, dev.PowerDisplayMode)
	if err != nil {
		return nil, err
	}
	dev.PowerDisplayMode = powerMode
	dev.MountStatus = model.MountStatusMounted

	if err := r.CheckUConflict(dev.RackID, dev.StartU, dev.UHeight, 0); err != nil {
		return nil, err
	}

	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	now := time.Now()
	res, err := tx.Exec(`
		INSERT INTO devices (
			rack_id, start_u, u_height, type, sub_brand, rear_layout, name, hostname, asset_tag,
			vendor, model, serial_number, mgmt_ip, sp_b_ip, bmc_ip, notes, owner,
			mount_status, estimated_power_watts, power_display_mode, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		dev.RackID, dev.StartU, dev.UHeight, dev.Type, dev.SubBrand, dev.RearLayout, dev.Name, dev.Hostname, dev.AssetTag,
		dev.Vendor, dev.Model, dev.SerialNumber, dev.MgmtIP, dev.SpBIP, dev.BmcIP, dev.Notes, dev.Owner,
		model.MountStatusMounted, dev.EstimatedPowerWatts, dev.PowerDisplayMode, now, now)
	if err != nil {
		return nil, err
	}
	devID, _ := res.LastInsertId()
	dev.ID = devID
	dev.CreatedAt = now
	dev.UpdatedAt = now

	// 凭据处理
	if cred != nil {
		var bmcEnc, sshEnc, spBSSHEnc string
		if cred.BmcPasswordMask != "" {
			bmcEnc, _ = crypto.Encrypt(cred.BmcPasswordMask, r.secretKey)
		}
		if cred.SSHSecretMask != "" {
			sshEnc, _ = crypto.Encrypt(cred.SSHSecretMask, r.secretKey)
		}
		if cred.SpBSSHSecretMask != "" {
			spBSSHEnc, _ = crypto.Encrypt(cred.SpBSSHSecretMask, r.secretKey)
		}
		_, err = tx.Exec(`
			INSERT INTO device_credentials (device_id, bmc_protocol, bmc_port, bmc_user, bmc_password_enc, bmc_insecure_tls, terminal_protocol, ssh_port, ssh_user, ssh_auth_type, ssh_secret_enc, sp_b_ssh_port, sp_b_ssh_user, sp_b_ssh_secret_enc)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			devID, cred.BmcProtocol, cred.BmcPort, cred.BmcUser, bmcEnc, cred.BmcInsecureTLS,
			defaultStr(cred.TerminalProtocol, "ssh"), cred.SSHPort, cred.SSHUser, cred.SSHAuthType, sshEnc,
			cred.SpBSSHPort, cred.SpBSSHUser, spBSSHEnc)
		if err != nil {
			return nil, err
		}
	}

	// 遥测初始行
	_, err = tx.Exec("INSERT INTO device_telemetry (device_id, online_status, power_state, health_status) VALUES (?, 'unknown', 'unknown', 'unknown')", devID)
	if err != nil {
		return nil, err
	}

	// 服务器默认配备一个左下 BMC 管理网口
	if dev.Type == model.DeviceTypeServer {
		_, err = tx.Exec(`
			INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
			VALUES (?, 'BMC', 'rj45', 1000, 'copper', 0, 'template', '', 'BMC', 'BMC', 'unknown', '带外管理网口', ?, ?)`,
			devID, now, now)
		if err != nil {
			return nil, err
		}
	}
	// 交换机默认配备一个带外 MGMT 管理网口
	if dev.Type == model.DeviceTypeSwitch {
		_, err = tx.Exec(`
			INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
			VALUES (?, 'MGMT', 'rj45', 1000, 'copper', 0, 'template', '', 'MGMT', 'MGMT', 'unknown', '带外管理网口', ?, ?)`,
			devID, now, now)
		if err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	dev.HydratePower()
	return dev, nil
}

func (r *Repository) UpdateDevice(dev *model.Device, cred *model.DeviceCredential) error {
	powerMode, err := validateDevicePower(dev.EstimatedPowerWatts, dev.PowerDisplayMode)
	if err != nil {
		return err
	}
	dev.PowerDisplayMode = powerMode

	var existingMountStatus string
	if err := r.db.QueryRow("SELECT COALESCE(NULLIF(mount_status, ''), 'mounted') FROM devices WHERE id = ?", dev.ID).Scan(&existingMountStatus); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("device not found")
		}
		return err
	}
	dev.MountStatus = existingMountStatus

	if existingMountStatus != model.MountStatusUnmounted {
		if err := r.CheckUConflict(dev.RackID, dev.StartU, dev.UHeight, dev.ID); err != nil {
			return err
		}
	}

	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	now := time.Now()
	if existingMountStatus == model.MountStatusUnmounted {
		uHeight := dev.UHeight
		if uHeight <= 0 {
			uHeight = 1
		}
		_, err = tx.Exec(`
			UPDATE devices
			SET rack_id = NULL, start_u = 0, mount_status = 'unmounted',
			    u_height = ?, type = ?, sub_brand = ?, rear_layout = ?, name = ?, hostname = ?,
			    asset_tag = ?, vendor = ?, model = ?, serial_number = ?, mgmt_ip = ?, sp_b_ip = ?, bmc_ip = ?,
			    notes = ?, owner = ?, estimated_power_watts = ?, power_display_mode = ?, updated_at = ?
			WHERE id = ?`,
			uHeight, dev.Type, dev.SubBrand, dev.RearLayout, dev.Name, dev.Hostname,
			dev.AssetTag, dev.Vendor, dev.Model, dev.SerialNumber, dev.MgmtIP, dev.SpBIP, dev.BmcIP,
			dev.Notes, dev.Owner, dev.EstimatedPowerWatts, dev.PowerDisplayMode, now, dev.ID)
	} else {
		_, err = tx.Exec(`
			UPDATE devices
			SET rack_id = ?, start_u = ?, u_height = ?, type = ?, sub_brand = ?, rear_layout = ?, name = ?, hostname = ?,
			    asset_tag = ?, vendor = ?, model = ?, serial_number = ?, mgmt_ip = ?, sp_b_ip = ?, bmc_ip = ?,
			    notes = ?, owner = ?, estimated_power_watts = ?, power_display_mode = ?, updated_at = ?
			WHERE id = ?`,
			dev.RackID, dev.StartU, dev.UHeight, dev.Type, dev.SubBrand, dev.RearLayout, dev.Name, dev.Hostname,
			dev.AssetTag, dev.Vendor, dev.Model, dev.SerialNumber, dev.MgmtIP, dev.SpBIP, dev.BmcIP,
			dev.Notes, dev.Owner, dev.EstimatedPowerWatts, dev.PowerDisplayMode, now, dev.ID)
	}
	if err != nil {
		return err
	}

	if cred != nil {
		var existingBmcEnc, existingSSHEnc, existingSpBSSHEnc string
		_ = tx.QueryRow("SELECT bmc_password_enc, ssh_secret_enc, COALESCE(sp_b_ssh_secret_enc, '') FROM device_credentials WHERE device_id = ?", dev.ID).Scan(&existingBmcEnc, &existingSSHEnc, &existingSpBSSHEnc)

		bmcEnc := existingBmcEnc
		if cred.BmcPasswordMask != "" {
			bmcEnc, _ = crypto.Encrypt(cred.BmcPasswordMask, r.secretKey)
		} else if cred.ClearBmcPassword {
			bmcEnc = ""
		}
		sshEnc := existingSSHEnc
		if cred.SSHSecretMask != "" {
			sshEnc, _ = crypto.Encrypt(cred.SSHSecretMask, r.secretKey)
		} else if cred.ClearSSHSecret {
			sshEnc = ""
		}
		spBSSHEnc := existingSpBSSHEnc
		if cred.SpBSSHSecretMask != "" {
			spBSSHEnc, _ = crypto.Encrypt(cred.SpBSSHSecretMask, r.secretKey)
		} else if cred.ClearSpBSSHSecret {
			spBSSHEnc = ""
		}

		_, err = tx.Exec(`
			INSERT INTO device_credentials (device_id, bmc_protocol, bmc_port, bmc_user, bmc_password_enc, bmc_insecure_tls, terminal_protocol, ssh_port, ssh_user, ssh_auth_type, ssh_secret_enc, sp_b_ssh_port, sp_b_ssh_user, sp_b_ssh_secret_enc)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(device_id) DO UPDATE SET
				bmc_protocol = excluded.bmc_protocol,
				bmc_port = excluded.bmc_port,
				bmc_user = excluded.bmc_user,
				bmc_password_enc = excluded.bmc_password_enc,
				bmc_insecure_tls = excluded.bmc_insecure_tls,
				terminal_protocol = excluded.terminal_protocol,
				ssh_port = excluded.ssh_port,
				ssh_user = excluded.ssh_user,
				ssh_auth_type = excluded.ssh_auth_type,
				ssh_secret_enc = excluded.ssh_secret_enc,
				sp_b_ssh_port = excluded.sp_b_ssh_port,
				sp_b_ssh_user = excluded.sp_b_ssh_user,
				sp_b_ssh_secret_enc = excluded.sp_b_ssh_secret_enc`,
			dev.ID, cred.BmcProtocol, cred.BmcPort, cred.BmcUser, bmcEnc, cred.BmcInsecureTLS,
			defaultStr(cred.TerminalProtocol, "ssh"), cred.SSHPort, cred.SSHUser, cred.SSHAuthType, sshEnc,
			cred.SpBSSHPort, cred.SpBSSHUser, spBSSHEnc)
		if err != nil {
			return err
		}
	}

	return tx.Commit()
}

type MoveDeviceResult struct {
	DeviceID      int64  `json:"device_id"`
	DeviceName    string `json:"device_name"`
	FromRackID    int64  `json:"from_rack_id"`
	FromRackCode  string `json:"from_rack_code"`
	FromStartU    int    `json:"from_start_u"`
	ToRackID      int64  `json:"to_rack_id"`
	ToRackCode    string `json:"to_rack_code"`
	ToStartU      int    `json:"to_start_u"`
	UHeight       int    `json:"u_height"`
	LinkAction    string `json:"link_action"`
	UnlinkedCount int64  `json:"unlinked_count"`
}

func (r *Repository) MoveDevice(deviceID, targetRackID int64, targetStartU int, linkAction string) (*MoveDeviceResult, error) {
	action := strings.TrimSpace(linkAction)
	if action == "" {
		action = "keep"
	}
	if action != "keep" && action != "unlink_same_rack" && action != "unlink_all" {
		return nil, fmt.Errorf("invalid link_action %q", linkAction)
	}

	var mountStatus string
	var fromRackID int64
	var fromStartU, uHeight int
	var devName, fromRackCode string
	err := r.db.QueryRow(`
		SELECT COALESCE(NULLIF(d.mount_status, ''), 'mounted'), COALESCE(d.rack_id, 0), d.start_u, d.u_height, d.name, COALESCE(r.code, '')
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		WHERE d.id = ?
	`, deviceID).Scan(&mountStatus, &fromRackID, &fromStartU, &uHeight, &devName, &fromRackCode)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("device not found")
		}
		return nil, err
	}
	if mountStatus == model.MountStatusUnmounted {
		return nil, fmt.Errorf("设备已下架，请先重新上架后再迁移")
	}

	var toRackCode string
	if err := r.db.QueryRow("SELECT COALESCE(code, '') FROM racks WHERE id = ?", targetRackID).Scan(&toRackCode); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("target rack not found")
		}
		return nil, err
	}

	if err := r.CheckUConflict(targetRackID, targetStartU, uHeight, deviceID); err != nil {
		return nil, err
	}

	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var unlinkedCount int64
	if action == "unlink_all" {
		res, err := tx.Exec(`
			DELETE FROM port_links
			WHERE a_port_id IN (SELECT id FROM device_ports WHERE device_id = ?)
			   OR b_port_id IN (SELECT id FROM device_ports WHERE device_id = ?)
		`, deviceID, deviceID)
		if err != nil {
			return nil, err
		}
		unlinkedCount, _ = res.RowsAffected()
	} else if action == "unlink_same_rack" && targetRackID != fromRackID {
		res, err := tx.Exec(`
			DELETE FROM port_links
			WHERE id IN (
				SELECT l.id
				FROM port_links l
				JOIN device_ports pa ON pa.id = l.a_port_id
				LEFT JOIN device_ports pb ON pb.id = l.b_port_id
				LEFT JOIN devices da ON da.id = pa.device_id
				LEFT JOIN devices db ON db.id = pb.device_id
				WHERE (pa.device_id = ? AND db.id IS NOT NULL AND db.id != ? AND db.rack_id = ?)
				   OR (pb.device_id = ? AND da.id IS NOT NULL AND da.id != ? AND da.rack_id = ?)
			)
		`, deviceID, deviceID, fromRackID, deviceID, deviceID, fromRackID)
		if err != nil {
			return nil, err
		}
		unlinkedCount, _ = res.RowsAffected()
	}

	now := time.Now()
	if _, err := tx.Exec(`
		UPDATE devices SET rack_id = ?, start_u = ?, updated_at = ?
		WHERE id = ?
	`, targetRackID, targetStartU, now, deviceID); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &MoveDeviceResult{
		DeviceID:      deviceID,
		DeviceName:    devName,
		FromRackID:    fromRackID,
		FromRackCode:  fromRackCode,
		FromStartU:    fromStartU,
		ToRackID:      targetRackID,
		ToRackCode:    toRackCode,
		ToStartU:      targetStartU,
		UHeight:       uHeight,
		LinkAction:    action,
		UnlinkedCount: unlinkedCount,
	}, nil
}

func (r *Repository) UnmountDevice(deviceID int64, note string, unlinkAll bool) (*model.UnmountDeviceResult, error) {
	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var (
		devName, mountStatus string
		rackID               sql.NullInt64
		startU               int
		rackCode, rowName    string
	)
	err = tx.QueryRow(`
		SELECT d.name, COALESCE(NULLIF(d.mount_status, ''), 'mounted'), d.rack_id, d.start_u,
		       COALESCE(r.code, ''), COALESCE(rr.name, '')
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		WHERE d.id = ?
	`, deviceID).Scan(&devName, &mountStatus, &rackID, &startU, &rackCode, &rowName)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("device not found")
		}
		return nil, err
	}
	if mountStatus == model.MountStatusUnmounted {
		return nil, fmt.Errorf("设备已处于下架状态")
	}

	var unlinkedCount int64
	if unlinkAll {
		res, err := tx.Exec(`
			DELETE FROM port_links
			WHERE a_port_id IN (SELECT id FROM device_ports WHERE device_id = ?)
			   OR b_port_id IN (SELECT id FROM device_ports WHERE device_id = ?)
		`, deviceID, deviceID)
		if err != nil {
			return nil, err
		}
		unlinkedCount, _ = res.RowsAffected()
	}

	var originRackID *int64
	var originRackArg any
	if rackID.Valid && rackID.Int64 > 0 {
		v := rackID.Int64
		originRackID = &v
		originRackArg = v
	}

	now := time.Now()
	cleanNote := strings.TrimSpace(note)
	if _, err := tx.Exec(`
		UPDATE devices
		SET rack_id = NULL, start_u = 0, mount_status = 'unmounted',
		    unmounted_at = ?, unmount_note = ?,
		    origin_rack_id = ?, origin_rack_code = ?, origin_row_name = ?, origin_start_u = ?,
		    updated_at = ?
		WHERE id = ?
	`, now, cleanNote, originRackArg, rackCode, rowName, startU, now, deviceID); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return &model.UnmountDeviceResult{
		DeviceID:       deviceID,
		DeviceName:     devName,
		MountStatus:    model.MountStatusUnmounted,
		OriginRackID:   originRackID,
		OriginRackCode: rackCode,
		OriginRowName:  rowName,
		OriginStartU:   startU,
		UnmountedAt:    now,
		UnmountNote:    cleanNote,
		UnlinkedCount:  unlinkedCount,
	}, nil
}

func (r *Repository) MountDevice(deviceID int64, targetRackID int64, targetStartU int, uHeight int) (*model.MountDeviceResult, error) {
	if targetRackID <= 0 {
		return nil, fmt.Errorf("target_rack_id required")
	}
	if targetStartU < 1 {
		return nil, fmt.Errorf("target_start_u must be at least 1")
	}

	var devName, mountStatus string
	var existingUHeight int
	err := r.db.QueryRow(`
		SELECT name, COALESCE(NULLIF(mount_status, ''), 'mounted'), u_height
		FROM devices
		WHERE id = ?
	`, deviceID).Scan(&devName, &mountStatus, &existingUHeight)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("device not found")
		}
		return nil, err
	}
	if mountStatus == model.MountStatusMounted {
		return nil, fmt.Errorf("设备已处于上架状态")
	}

	finalUHeight := uHeight
	if finalUHeight <= 0 {
		finalUHeight = existingUHeight
	}
	if finalUHeight <= 0 {
		finalUHeight = 1
	}

	var rackCode, rowName string
	err = r.db.QueryRow(`
		SELECT COALESCE(r.code, ''), COALESCE(rr.name, '')
		FROM racks r
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		WHERE r.id = ?
	`, targetRackID).Scan(&rackCode, &rowName)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("target rack not found")
		}
		return nil, err
	}

	if err := r.CheckUConflict(targetRackID, targetStartU, finalUHeight, deviceID); err != nil {
		return nil, err
	}

	now := time.Now()
	if _, err := r.db.Exec(`
		UPDATE devices
		SET rack_id = ?, start_u = ?, u_height = ?,
		    mount_status = 'mounted', unmounted_at = NULL, unmount_note = '',
		    origin_rack_id = NULL, origin_rack_code = '', origin_row_name = '', origin_start_u = 0,
		    updated_at = ?
		WHERE id = ?
	`, targetRackID, targetStartU, finalUHeight, now, deviceID); err != nil {
		return nil, err
	}

	return &model.MountDeviceResult{
		DeviceID:    deviceID,
		DeviceName:  devName,
		MountStatus: model.MountStatusMounted,
		RackID:      targetRackID,
		RackCode:    rackCode,
		RowName:     rowName,
		StartU:      targetStartU,
		UHeight:     finalUHeight,
	}, nil
}

func (r *Repository) DeleteDevice(id int64) error {
	_, err := r.db.Exec("DELETE FROM devices WHERE id = ?", id)
	return err
}

func (r *Repository) attachDeviceCredentials(devices []*model.Device) {
	if len(devices) == 0 {
		return
	}
	byID := make(map[int64]*model.Device, len(devices))
	placeholders := make([]string, 0, len(devices))
	args := make([]any, 0, len(devices))
	for _, d := range devices {
		byID[d.ID] = d
		placeholders = append(placeholders, "?")
		args = append(args, d.ID)
	}
	q := `SELECT device_id, bmc_protocol, bmc_port, bmc_user, bmc_insecure_tls,
	       COALESCE(NULLIF(terminal_protocol, ''), 'ssh'), ssh_port, ssh_user, ssh_auth_type,
	       CASE WHEN COALESCE(bmc_password_enc, '') <> '' THEN '******' ELSE '' END,
	       CASE WHEN COALESCE(ssh_secret_enc, '') <> '' THEN '******' ELSE '' END,
	       COALESCE(sp_b_ssh_port, 0), COALESCE(sp_b_ssh_user, ''),
	       CASE WHEN COALESCE(sp_b_ssh_secret_enc, '') <> '' THEN '******' ELSE '' END
	     FROM device_credentials WHERE device_id IN (` + strings.Join(placeholders, ",") + `)`
	rows, err := r.db.Query(q, args...)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		c := &model.DeviceCredential{}
		if err := rows.Scan(
			&c.DeviceID, &c.BmcProtocol, &c.BmcPort, &c.BmcUser, &c.BmcInsecureTLS,
			&c.TerminalProtocol, &c.SSHPort, &c.SSHUser, &c.SSHAuthType,
			&c.BmcPasswordMask, &c.SSHSecretMask,
			&c.SpBSSHPort, &c.SpBSSHUser, &c.SpBSSHSecretMask,
		); err != nil {
			continue
		}
		if dev := byID[c.DeviceID]; dev != nil {
			dev.Credential = c
		}
	}
}

func (r *Repository) GetDeviceCredential(deviceID int64) (*model.DeviceCredential, error) {
	row := r.db.QueryRow(`
		SELECT device_id, bmc_protocol, bmc_port, bmc_user, bmc_password_enc, bmc_insecure_tls,
		       COALESCE(NULLIF(terminal_protocol, ''), 'ssh'), ssh_port, ssh_user, ssh_auth_type, ssh_secret_enc,
		       COALESCE(sp_b_ssh_port, 0), COALESCE(sp_b_ssh_user, ''), COALESCE(sp_b_ssh_secret_enc, '')
		FROM device_credentials WHERE device_id = ?`, deviceID)
	c := &model.DeviceCredential{}
	var bmcEnc, sshEnc, spBSSHEnc string
	err := row.Scan(&c.DeviceID, &c.BmcProtocol, &c.BmcPort, &c.BmcUser, &bmcEnc, &c.BmcInsecureTLS,
		&c.TerminalProtocol, &c.SSHPort, &c.SSHUser, &c.SSHAuthType, &sshEnc,
		&c.SpBSSHPort, &c.SpBSSHUser, &spBSSHEnc)
	if err != nil {
		return nil, err
	}
	c.BmcPasswordEnc = bmcEnc
	c.SSHSecretEnc = sshEnc
	c.SpBSSHSecretEnc = spBSSHEnc
	if bmcEnc != "" {
		c.BmcPasswordMask = "******"
	}
	if sshEnc != "" {
		c.SSHSecretMask = "******"
	}
	if spBSSHEnc != "" {
		c.SpBSSHSecretMask = "******"
	}
	return c, nil
}

func (r *Repository) GetDecryptedDeviceCredential(deviceID int64) (*model.DeviceCredential, string, string, error) {
	cred, bmcPass, sshSecret, _, err := r.GetDecryptedDeviceCredentialFull(deviceID)
	return cred, bmcPass, sshSecret, err
}

func (r *Repository) GetDecryptedDeviceCredentialFull(deviceID int64) (*model.DeviceCredential, string, string, string, error) {
	cred, err := r.GetDeviceCredential(deviceID)
	if err != nil {
		return nil, "", "", "", err
	}
	var bmcPass, sshSecret, spBSSHSecret string
	if cred.BmcPasswordEnc != "" {
		bmcPass, _ = crypto.Decrypt(cred.BmcPasswordEnc, r.secretKey)
	}
	if cred.SSHSecretEnc != "" {
		sshSecret, _ = crypto.Decrypt(cred.SSHSecretEnc, r.secretKey)
	}
	if cred.SpBSSHSecretEnc != "" {
		spBSSHSecret, _ = crypto.Decrypt(cred.SpBSSHSecretEnc, r.secretKey)
	}
	return cred, bmcPass, sshSecret, spBSSHSecret, nil
}

func (r *Repository) UpdateTelemetry(t *model.DeviceTelemetry) error {
	now := time.Now()
	disksJSON, tempsJSON := marshalDetail(t)
	powerSuppliesJSON := marshalPowerSupplies(t.PowerSupplies)
	sviIPsJSON := marshalSVIIPs(t.SVIIPs)
	_, err := r.db.Exec(`
		INSERT INTO device_telemetry (
			device_id, online_status, power_state, health_status, max_temp_c, inlet_temp_c,
			power_watts, power_avg_watts, power_peak_watts, power_capacity_watts,
			power_supplies_json, svi_ips_json,
			cpu_model, cpu_count, memory_gb, disk_count, disk_health_summary,
			firmware_version, os_info, raw_sensors_json, last_collected_at, last_error,
			disk_details_json, temps_json, mcloud_version
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(device_id) DO UPDATE SET
			online_status = excluded.online_status,
			power_state = excluded.power_state,
			health_status = excluded.health_status,
			max_temp_c = excluded.max_temp_c,
			inlet_temp_c = excluded.inlet_temp_c,
			power_watts = excluded.power_watts,
			power_avg_watts = excluded.power_avg_watts,
			power_peak_watts = excluded.power_peak_watts,
			power_capacity_watts = excluded.power_capacity_watts,
			power_supplies_json = excluded.power_supplies_json,
			svi_ips_json = CASE WHEN excluded.svi_ips_json <> '' THEN excluded.svi_ips_json ELSE device_telemetry.svi_ips_json END,
			cpu_model = excluded.cpu_model,
			cpu_count = excluded.cpu_count,
			memory_gb = excluded.memory_gb,
			disk_count = excluded.disk_count,
			disk_health_summary = excluded.disk_health_summary,
			firmware_version = excluded.firmware_version,
			os_info = excluded.os_info,
			raw_sensors_json = excluded.raw_sensors_json,
			last_collected_at = excluded.last_collected_at,
			last_error = excluded.last_error,
			disk_details_json = excluded.disk_details_json,
			temps_json = excluded.temps_json,
			mcloud_version = CASE WHEN excluded.mcloud_version <> '' THEN excluded.mcloud_version ELSE device_telemetry.mcloud_version END`,
		t.DeviceID, t.OnlineStatus, t.PowerState, t.HealthStatus, t.MaxTempC, t.InletTempC,
		t.PowerWatts, t.PowerAvgWatts, t.PowerPeakWatts, t.PowerCapacityWatts,
		powerSuppliesJSON, sviIPsJSON,
		t.CPUModel, t.CPUCount, t.MemoryGB, t.DiskCount, t.DiskHealthSummary,
		t.FirmwareVersion, t.OSInfo, t.RawSensorsJSON, now, t.LastError,
		disksJSON, tempsJSON, t.MCloudVersion)
	return err
}

func (r *Repository) ListAllDevices(mountStatus ...string) ([]*model.Device, error) {
	ms, err := normalizeMountStatusFilter(mountStatus...)
	if err != nil {
		return nil, err
	}
	query := `
		SELECT ` + deviceSelectCols + `
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		LEFT JOIN device_telemetry t ON t.device_id = d.id`
	switch ms {
	case model.MountStatusMounted:
		query += `
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		ORDER BY rr.sort_order ASC, r.col_index ASC, d.start_u DESC`
	case model.MountStatusUnmounted:
		query += `
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'unmounted'
		ORDER BY d.unmounted_at DESC, d.id DESC`
	default:
		query += `
		ORDER BY CASE WHEN COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted' THEN 0 ELSE 1 END,
		         rr.sort_order ASC, r.col_index ASC, d.start_u DESC, d.unmounted_at DESC, d.id DESC`
	}
	rows, err := r.db.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var devices []*model.Device = []*model.Device{}
	for rows.Next() {
		dev, err := scanDeviceRow(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, dev)
	}
	r.attachDetailTelemetry(devices)
	r.attachDeviceTags(devices)
	r.attachDeviceCredentials(devices)
	return devices, nil
}

func (r *Repository) SearchDevices(query string, mountStatus ...string) ([]*model.Device, error) {
	ms, err := normalizeMountStatusFilter(mountStatus...)
	if err != nil {
		return nil, err
	}
	wildcard := "%" + query + "%"
	whereMount := ""
	switch ms {
	case model.MountStatusMounted:
		whereMount = `COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted' AND `
	case model.MountStatusUnmounted:
		whereMount = `COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'unmounted' AND `
	}
	sqlText := `
		SELECT ` + deviceSelectCols + `
		FROM devices d
		LEFT JOIN racks r ON r.id = d.rack_id
		LEFT JOIN room_rows rr ON rr.id = r.row_id
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE ` + whereMount + `(
		   d.name LIKE ? OR d.hostname LIKE ? OR d.asset_tag LIKE ? OR d.mgmt_ip LIKE ?
		   OR COALESCE(d.sp_b_ip, '') LIKE ? OR d.bmc_ip LIKE ? OR d.vendor LIKE ? OR d.model LIKE ? OR d.serial_number LIKE ?
		   OR COALESCE(r.code, '') LIKE ? OR COALESCE(rr.name, '') LIKE ? OR d.owner LIKE ?
		   OR (COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'unmounted' AND (
		       COALESCE(d.origin_rack_code, '') LIKE ? OR COALESCE(d.origin_row_name, '') LIKE ? OR COALESCE(d.unmount_note, '') LIKE ?
		   ))
		   OR EXISTS (
		     SELECT 1 FROM device_tags dt JOIN tags tg ON tg.id = dt.tag_id
		     WHERE dt.device_id = d.id AND tg.name LIKE ?
		   )
		)
		ORDER BY d.id DESC LIMIT 50
	`
	rows, err := r.db.Query(
		sqlText,
		wildcard, wildcard, wildcard, wildcard,
		wildcard, wildcard, wildcard, wildcard, wildcard,
		wildcard, wildcard, wildcard,
		wildcard, wildcard, wildcard,
		wildcard,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var devices []*model.Device = []*model.Device{}
	for rows.Next() {
		dev, err := scanDeviceRow(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, dev)
	}
	r.attachDetailTelemetry(devices)
	r.attachDeviceTags(devices)
	r.attachDeviceCredentials(devices)
	return devices, nil
}

// Audit Logs
func (r *Repository) InsertAuditLog(log *model.AuditLog) error {
	now := time.Now()
	_, err := r.db.Exec(`
		INSERT INTO audit_logs (user_id, username, role, action, target_type, target_id, target_name, detail_json, client_ip, status, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		log.UserID, log.Username, log.Role, log.Action, log.TargetType, log.TargetID, log.TargetName, log.DetailJSON, log.ClientIP, log.Status, now)
	return err
}

type AuditLogFilter struct {
	Keyword    string
	Action     string
	TargetType string
	Status     string
	StartTime  string // "2006-01-02 15:04:05" in time.Local
	EndTime    string // "2006-01-02 15:04:05" in time.Local
}

func escapeLikePattern(s string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + replacer.Replace(s) + "%"
}

func buildAuditLogWhere(filter AuditLogFilter) (string, []any) {
	var clauses []string
	var args []any

	if kw := strings.TrimSpace(filter.Keyword); kw != "" {
		pattern := escapeLikePattern(strings.ToLower(kw))
		clauses = append(clauses, `(LOWER(username) LIKE ? ESCAPE '\' OR LOWER(action) LIKE ? ESCAPE '\' OR LOWER(target_type) LIKE ? ESCAPE '\' OR LOWER(target_name) LIKE ? ESCAPE '\' OR LOWER(client_ip) LIKE ? ESCAPE '\' OR LOWER(detail_json) LIKE ? ESCAPE '\')`)
		for i := 0; i < 6; i++ {
			args = append(args, pattern)
		}
	}
	if action := strings.TrimSpace(filter.Action); action != "" {
		clauses = append(clauses, "action = ?")
		args = append(args, action)
	}
	if targetType := strings.TrimSpace(filter.TargetType); targetType != "" {
		clauses = append(clauses, "target_type = ?")
		args = append(args, targetType)
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, status)
	}
	if startTime := strings.TrimSpace(filter.StartTime); startTime != "" {
		// created_at is stored by modernc.org/sqlite via time.Time.String() in local time;
		// normalizing the first 19 chars allows safe lexical range comparison.
		clauses = append(clauses, "replace(substr(created_at, 1, 19), 'T', ' ') >= ?")
		args = append(args, startTime)
	}
	if endTime := strings.TrimSpace(filter.EndTime); endTime != "" {
		clauses = append(clauses, "replace(substr(created_at, 1, 19), 'T', ' ') <= ?")
		args = append(args, endTime)
	}

	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

func (r *Repository) ListAuditLogs(limit, offset int, filter AuditLogFilter) ([]*model.AuditLog, int, error) {
	if limit <= 0 {
		limit = 50
	}
	whereSQL, args := buildAuditLogWhere(filter)

	var total int
	if err := r.db.QueryRow("SELECT COUNT(*) FROM audit_logs"+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := r.db.Query(
		"SELECT id, user_id, username, role, action, target_type, target_id, target_name, detail_json, client_ip, status, created_at FROM audit_logs"+whereSQL+" ORDER BY id DESC LIMIT ? OFFSET ?",
		queryArgs...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	logs := make([]*model.AuditLog, 0)
	for rows.Next() {
		l := &model.AuditLog{}
		if err := rows.Scan(&l.ID, &l.UserID, &l.Username, &l.Role, &l.Action, &l.TargetType, &l.TargetID, &l.TargetName, &l.DetailJSON, &l.ClientIP, &l.Status, &l.CreatedAt); err != nil {
			return nil, 0, err
		}
		logs = append(logs, l)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return logs, total, nil
}

func (r *Repository) ListAuditLogFacets() ([]string, []string, error) {
	queryDistinct := func(col string) ([]string, error) {
		rows, err := r.db.Query(fmt.Sprintf("SELECT DISTINCT %s FROM audit_logs WHERE %s != '' ORDER BY %s ASC", col, col, col))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make([]string, 0)
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		return out, rows.Err()
	}

	actions, err := queryDistinct("action")
	if err != nil {
		return nil, nil, err
	}
	targetTypes, err := queryDistinct("target_type")
	if err != nil {
		return nil, nil, err
	}
	return actions, targetTypes, nil
}

// ---- 拓扑布局：位置、机柜增删、快照与撤销恢复 ----

// RackSpacing 机排内相邻机柜的横向间距（单位：机柜格）
const RackSpacing = 1.0

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

func (r *Repository) GetRowByID(id int64) (*model.RoomRow, error) {
	row := r.db.QueryRow("SELECT id, name, sort_order, rack_count, default_u_height, aisle_direction, front_dir, view_side, prefix, pos_x, pos_y, created_at, updated_at FROM room_rows WHERE id = ?", id)
	rr := &model.RoomRow{}
	err := row.Scan(&rr.ID, &rr.Name, &rr.SortOrder, &rr.RackCount, &rr.DefaultUHeight, &rr.AisleDirection, &rr.FrontDir, &rr.ViewSide, &rr.Prefix, &rr.PosX, &rr.PosY, &rr.CreatedAt, &rr.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return rr, nil
}

// GetRowDetail 返回机排及其全部机柜、设备与遥测（机排视角使用）
func (r *Repository) GetRowDetail(id int64) (*model.RoomRow, error) {
	rr, err := r.GetRowByID(id)
	if err != nil {
		return nil, err
	}
	racks, err := r.ListRacksByRowID(id)
	if err != nil {
		return nil, err
	}
	for _, rk := range racks {
		devs, err := r.ListDevicesByRackID(rk.ID)
		if err == nil {
			rk.Devices = devs
		}
	}
	rr.Racks = racks
	return rr, nil
}

func (r *Repository) UpdateRowPosition(id int64, x, y float64) error {
	_, err := r.db.Exec("UPDATE room_rows SET pos_x = ?, pos_y = ?, updated_at = ? WHERE id = ?", x, y, time.Now(), id)
	return err
}

func (r *Repository) UpdateRackPosition(id int64, x, y float64) error {
	_, err := r.db.Exec("UPDATE racks SET rel_x = ?, rel_y = ?, updated_at = ? WHERE id = ?", x, y, time.Now(), id)
	return err
}

// CreateRack 在指定机排末尾追加一个机柜
func (r *Repository) CreateRack(rowID int64, totalU int) (*model.Rack, error) {
	rr, err := r.GetRowByID(rowID)
	if err != nil {
		return nil, fmt.Errorf("机排不存在: %w", err)
	}
	var maxCol int
	_ = r.db.QueryRow("SELECT COALESCE(MAX(col_index), 0) FROM racks WHERE row_id = ?", rowID).Scan(&maxCol)
	col := maxCol + 1
	code := fmt.Sprintf("%s%02d", rr.Prefix, col)
	for {
		var n int
		_ = r.db.QueryRow("SELECT COUNT(*) FROM racks WHERE code = ?", code).Scan(&n)
		if n == 0 {
			break
		}
		col++
		code = fmt.Sprintf("%s%02d", rr.Prefix, col)
	}
	var maxRelX float64
	_ = r.db.QueryRow("SELECT COALESCE(MAX(rel_x), -?) FROM racks WHERE row_id = ?", RackSpacing, rowID).Scan(&maxRelX)
	relX := maxRelX + RackSpacing
	if totalU <= 0 {
		totalU = rr.DefaultUHeight
	}
	if totalU <= 0 {
		totalU = 42
	}
	now := time.Now()
	name := fmt.Sprintf("%s-%02d", rr.Name, col)
	res, err := r.db.Exec("INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '', ?, 0, ?, ?)",
		rowID, col, code, name, totalU, relX, now, now)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	_, _ = r.db.Exec("UPDATE room_rows SET rack_count = (SELECT COUNT(*) FROM racks WHERE row_id = ?), updated_at = ? WHERE id = ?", rowID, now, rowID)
	return &model.Rack{
		ID: id, RowID: rowID, ColIndex: col, Code: code, Name: name,
		TotalU: totalU, RelX: relX, RelY: 0, CreatedAt: now, UpdatedAt: now,
	}, nil
}

func (r *Repository) deleteRackCascade(ex execer, rackID int64) error {
	if _, err := ex.Exec("DELETE FROM device_credentials WHERE device_id IN (SELECT id FROM devices WHERE rack_id = ? AND COALESCE(NULLIF(mount_status, ''), 'mounted') = 'mounted')", rackID); err != nil {
		return err
	}
	if _, err := ex.Exec("DELETE FROM device_telemetry WHERE device_id IN (SELECT id FROM devices WHERE rack_id = ? AND COALESCE(NULLIF(mount_status, ''), 'mounted') = 'mounted')", rackID); err != nil {
		return err
	}
	if _, err := ex.Exec("DELETE FROM devices WHERE rack_id = ? AND COALESCE(NULLIF(mount_status, ''), 'mounted') = 'mounted'", rackID); err != nil {
		return err
	}
	if _, err := ex.Exec("UPDATE devices SET origin_rack_id = NULL WHERE origin_rack_id = ?", rackID); err != nil {
		return err
	}
	_, err := ex.Exec("DELETE FROM racks WHERE id = ?", rackID)
	return err
}

func (r *Repository) DeleteRack(id int64) error {
	var rowID int64
	_ = r.db.QueryRow("SELECT row_id FROM racks WHERE id = ?", id).Scan(&rowID)
	if err := r.deleteRackCascade(r.db, id); err != nil {
		return err
	}
	if rowID > 0 {
		now := time.Now()
		_, _ = r.db.Exec("UPDATE room_rows SET rack_count = (SELECT COUNT(*) FROM racks WHERE row_id = ?), updated_at = ? WHERE id = ?", rowID, now, rowID)
	}
	return nil
}

func (r *Repository) DeleteRoomRow(id int64) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id FROM racks WHERE row_id = ?", id)
	if err != nil {
		return err
	}
	var rackIDs []int64
	for rows.Next() {
		var rid int64
		if err := rows.Scan(&rid); err == nil {
			rackIDs = append(rackIDs, rid)
		}
	}
	rows.Close()
	for _, rid := range rackIDs {
		if err := r.deleteRackCascade(tx, rid); err != nil {
			return err
		}
	}
	if _, err := tx.Exec("DELETE FROM room_rows WHERE id = ?", id); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *Repository) getRackBasic(rackID int64) (*model.Rack, error) {
	row := r.db.QueryRow("SELECT id, row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at FROM racks WHERE id = ?", rackID)
	rk := &model.Rack{}
	err := row.Scan(&rk.ID, &rk.RowID, &rk.ColIndex, &rk.Code, &rk.Name, &rk.TotalU, &rk.Description, &rk.RelX, &rk.RelY, &rk.CreatedAt, &rk.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return rk, nil
}

// SnapshotRack 生成机柜完整快照（含设备、凭据密文、遥测），用于删除后撤销
func (r *Repository) SnapshotRack(rackID int64) (*model.RackSnapshot, error) {
	rk, err := r.getRackBasic(rackID)
	if err != nil {
		return nil, err
	}
	devs, err := r.ListDevicesByRackID(rackID)
	if err != nil {
		return nil, err
	}
	snap := &model.RackSnapshot{Rack: rk, Devices: []*model.DeviceSnapshot{}}
	for _, d := range devs {
		ds := &model.DeviceSnapshot{Device: d, Telemetry: d.Telemetry}
		cred, err := r.GetDeviceCredential(d.ID)
		if err == nil {
			ds.Credential = cred
			ds.BmcPasswordEnc = cred.BmcPasswordEnc
			ds.SSHSecretEnc = cred.SSHSecretEnc
			ds.SpBSSHSecretEnc = cred.SpBSSHSecretEnc
		}
		d.Credential = nil
		snap.Devices = append(snap.Devices, ds)
	}
	return snap, nil
}

func (r *Repository) restoreRackTx(tx *sql.Tx, snap *model.RackSnapshot, rowID int64) (*model.Rack, error) {
	if snap == nil || snap.Rack == nil {
		return nil, errors.New("空的机柜快照")
	}
	rk := snap.Rack
	var n int
	_ = tx.QueryRow("SELECT COUNT(*) FROM racks WHERE code = ?", rk.Code).Scan(&n)
	if n > 0 {
		return nil, fmt.Errorf("机柜编号 %s 已存在，无法恢复", rk.Code)
	}
	now := time.Now()
	res, err := tx.Exec("INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		rowID, rk.ColIndex, rk.Code, rk.Name, rk.TotalU, rk.Description, rk.RelX, rk.RelY, now, now)
	if err != nil {
		return nil, err
	}
	newID, _ := res.LastInsertId()

	for _, ds := range snap.Devices {
		if ds == nil || ds.Device == nil {
			continue
		}
		d := ds.Device
		powerMode := strings.TrimSpace(d.PowerDisplayMode)
		if !model.IsValidPowerDisplayMode(powerMode) {
			powerMode = model.PowerDisplayAuto
		}
		dres, err := tx.Exec(`INSERT INTO devices (
			rack_id, start_u, u_height, type, sub_brand, rear_layout, name, hostname, asset_tag,
			vendor, model, serial_number, mgmt_ip, sp_b_ip, bmc_ip, notes, owner,
			mount_status, estimated_power_watts, power_display_mode, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			newID, d.StartU, d.UHeight, d.Type, d.SubBrand, d.RearLayout, d.Name, d.Hostname, d.AssetTag,
			d.Vendor, d.Model, d.SerialNumber, d.MgmtIP, d.SpBIP, d.BmcIP, d.Notes, d.Owner,
			model.MountStatusMounted, d.EstimatedPowerWatts, powerMode, now, now)
		if err != nil {
			return nil, err
		}
		devID, _ := dres.LastInsertId()

		if ds.Credential != nil {
			c := ds.Credential
			_, err = tx.Exec(`INSERT INTO device_credentials (device_id, bmc_protocol, bmc_port, bmc_user, bmc_password_enc, bmc_insecure_tls, terminal_protocol, ssh_port, ssh_user, ssh_auth_type, ssh_secret_enc, sp_b_ssh_port, sp_b_ssh_user, sp_b_ssh_secret_enc)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				devID, c.BmcProtocol, c.BmcPort, c.BmcUser, ds.BmcPasswordEnc, c.BmcInsecureTLS,
				defaultStr(c.TerminalProtocol, "ssh"), c.SSHPort, c.SSHUser, c.SSHAuthType, ds.SSHSecretEnc,
				c.SpBSSHPort, c.SpBSSHUser, ds.SpBSSHSecretEnc)
			if err != nil {
				return nil, err
			}
		}
		if ds.Telemetry != nil {
			t := ds.Telemetry
			disksJSON, tempsJSON := marshalDetail(t)
			powerSuppliesJSON := marshalPowerSupplies(t.PowerSupplies)
			sviIPsJSON := marshalSVIIPs(t.SVIIPs)
			_, err = tx.Exec(`INSERT INTO device_telemetry (
				device_id, online_status, power_state, health_status, max_temp_c, inlet_temp_c,
				power_watts, power_avg_watts, power_peak_watts, power_capacity_watts,
				power_supplies_json, svi_ips_json,
				cpu_model, cpu_count, memory_gb, disk_count, disk_health_summary,
				firmware_version, os_info, raw_sensors_json, last_collected_at, last_error,
				disk_details_json, temps_json, mcloud_version
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				devID, t.OnlineStatus, t.PowerState, t.HealthStatus, t.MaxTempC, t.InletTempC,
				t.PowerWatts, t.PowerAvgWatts, t.PowerPeakWatts, t.PowerCapacityWatts,
				powerSuppliesJSON, sviIPsJSON,
				t.CPUModel, t.CPUCount, t.MemoryGB, t.DiskCount, t.DiskHealthSummary,
				t.FirmwareVersion, t.OSInfo, t.RawSensorsJSON, t.LastCollectedAt, t.LastError,
				disksJSON, tempsJSON, t.MCloudVersion)
			if err != nil {
				return nil, err
			}
		}
	}
	return &model.Rack{
		ID: newID, RowID: rowID, ColIndex: rk.ColIndex, Code: rk.Code, Name: rk.Name,
		TotalU: rk.TotalU, Description: rk.Description, RelX: rk.RelX, RelY: rk.RelY,
		CreatedAt: now, UpdatedAt: now,
	}, nil
}

func (r *Repository) RestoreRack(snap *model.RackSnapshot) (*model.Rack, error) {
	if snap == nil || snap.Rack == nil {
		return nil, errors.New("空的机柜快照")
	}
	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rk, err := r.restoreRackTx(tx, snap, snap.Rack.RowID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	now := time.Now()
	_, _ = r.db.Exec("UPDATE room_rows SET rack_count = (SELECT COUNT(*) FROM racks WHERE row_id = ?), updated_at = ? WHERE id = ?", rk.RowID, now, rk.RowID)
	return rk, nil
}

func (r *Repository) SnapshotRow(rowID int64) (*model.RowSnapshot, error) {
	rr, err := r.GetRowByID(rowID)
	if err != nil {
		return nil, err
	}
	racks, err := r.ListRacksByRowID(rowID)
	if err != nil {
		return nil, err
	}
	snap := &model.RowSnapshot{Row: rr, Racks: []*model.RackSnapshot{}}
	for _, rk := range racks {
		rs, err := r.SnapshotRack(rk.ID)
		if err == nil {
			snap.Racks = append(snap.Racks, rs)
		}
	}
	return snap, nil
}

func (r *Repository) RestoreRow(snap *model.RowSnapshot) (*model.RoomRow, error) {
	if snap == nil || snap.Row == nil {
		return nil, errors.New("空的机排快照")
	}
	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rr := snap.Row
	now := time.Now()
	res, err := tx.Exec("INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, prefix, pos_x, pos_y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		rr.Name, rr.SortOrder, len(snap.Racks), rr.DefaultUHeight, rr.AisleDirection, rr.Prefix, rr.PosX, rr.PosY, now, now)
	if err != nil {
		return nil, err
	}
	newRowID, _ := res.LastInsertId()
	for _, rs := range snap.Racks {
		if _, err := r.restoreRackTx(tx, rs, newRowID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return r.GetRowByID(newRowID)
}

// ---- 布局批量保存（编辑模式：保存修改） ----

type LayoutRowPos struct {
	ID   int64   `json:"id"`
	PosX float64 `json:"pos_x"`
	PosY float64 `json:"pos_y"`
}

type LayoutRackPos struct {
	ID    int64   `json:"id"`
	RowID int64   `json:"row_id,omitempty"`
	RelX  float64 `json:"rel_x"`
	RelY  float64 `json:"rel_y"`
}

type LayoutRackCreate struct {
	RowID  int64   `json:"row_id"`
	TotalU int     `json:"total_u"`
	RelX   float64 `json:"rel_x"`
	RelY   float64 `json:"rel_y"`
}

type LayoutRackPlace struct {
	RelX float64 `json:"rel_x"`
	RelY float64 `json:"rel_y"`
}

type LayoutRowCreate struct {
	Name      string            `json:"name"`
	Prefix    string            `json:"prefix"`
	Aisle     string            `json:"aisle_direction"`
	FrontDir  string            `json:"front_dir"`
	ViewSide  string            `json:"view_side"`
	DefaultU  int               `json:"default_u_height"`
	SortOrder int               `json:"sort_order"`
	PosX      float64           `json:"pos_x"`
	PosY      float64           `json:"pos_y"`
	Racks     []LayoutRackPlace `json:"racks"`
}

type LayoutApply struct {
	RowPositions  []LayoutRowPos     `json:"row_positions"`
	RackPositions []LayoutRackPos    `json:"rack_positions"`
	RackCreates   []LayoutRackCreate `json:"rack_creates"`
	RowCreates    []LayoutRowCreate  `json:"row_creates"`
	RackDeletes   []int64            `json:"rack_deletes"`
	RowDeletes    []int64            `json:"row_deletes"`
}

func (a LayoutApply) IsEmpty() bool {
	return len(a.RowPositions) == 0 && len(a.RackPositions) == 0 && len(a.RackCreates) == 0 &&
		len(a.RowCreates) == 0 && len(a.RackDeletes) == 0 && len(a.RowDeletes) == 0
}

func (r *Repository) deleteRoomRowTx(tx *sql.Tx, rowID int64) error {
	rows, err := tx.Query("SELECT id FROM racks WHERE row_id = ?", rowID)
	if err != nil {
		return err
	}
	var rackIDs []int64
	for rows.Next() {
		var rid int64
		if err := rows.Scan(&rid); err == nil {
			rackIDs = append(rackIDs, rid)
		}
	}
	rows.Close()
	for _, rid := range rackIDs {
		if err := r.deleteRackCascade(tx, rid); err != nil {
			return err
		}
	}
	_, err = tx.Exec("DELETE FROM room_rows WHERE id = ?", rowID)
	return err
}

func rackCodeTx(tx *sql.Tx, prefix string, startCol int) (string, int) {
	col := startCol
	for {
		code := fmt.Sprintf("%s%02d", prefix, col)
		var n int
		_ = tx.QueryRow("SELECT COUNT(*) FROM racks WHERE code = ?", code).Scan(&n)
		if n == 0 {
			return code, col
		}
		col++
	}
}

// ApplyLayout 在单个事务中应用编辑模式的全部变更，避免分批提交产生中间态。
func (r *Repository) ApplyLayout(a LayoutApply) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	now := time.Now()

	// 1) 删除机排（级联机柜与设备）
	for _, id := range a.RowDeletes {
		if err := r.deleteRoomRowTx(tx, id); err != nil {
			return err
		}
	}

	// 2) 删除机柜
	for _, id := range a.RackDeletes {
		if err := r.deleteRackCascade(tx, id); err != nil {
			return err
		}
	}

	// 3) 新建机排（含新建机柜）
	for _, rc := range a.RowCreates {
		if rc.DefaultU <= 0 {
			rc.DefaultU = 42
		}
		if rc.Aisle == "" {
			rc.Aisle = "cold"
		}
		if rc.FrontDir == "" {
			rc.FrontDir = "up"
		}
		if rc.ViewSide == "" {
			rc.ViewSide = "back"
		}
		res, err := tx.Exec(`INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, front_dir, view_side, prefix, pos_x, pos_y, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			rc.Name, rc.SortOrder, len(rc.Racks), rc.DefaultU, rc.Aisle, rc.FrontDir, rc.ViewSide, rc.Prefix, rc.PosX, rc.PosY, now, now)
		if err != nil {
			return err
		}
		rowID, _ := res.LastInsertId()
		for i, rp := range rc.Racks {
			code, col := rackCodeTx(tx, rc.Prefix, i+1)
			name := fmt.Sprintf("%s-%02d", rc.Name, col)
			_, err := tx.Exec(`INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
				rowID, col, code, name, rc.DefaultU, rp.RelX, rp.RelY, now, now)
			if err != nil {
				return err
			}
		}
	}

	// 4) 新建机柜（挂到已有机排）
	for _, rc := range a.RackCreates {
		var prefix, rowName string
		var defU int
		if err := tx.QueryRow("SELECT prefix, name, default_u_height FROM room_rows WHERE id = ?", rc.RowID).Scan(&prefix, &rowName, &defU); err != nil {
			return fmt.Errorf("机排 %d 不存在: %w", rc.RowID, err)
		}
		var maxCol int
		_ = tx.QueryRow("SELECT COALESCE(MAX(col_index), 0) FROM racks WHERE row_id = ?", rc.RowID).Scan(&maxCol)
		code, col := rackCodeTx(tx, prefix, maxCol+1)
		totalU := rc.TotalU
		if totalU <= 0 {
			totalU = defU
		}
		name := fmt.Sprintf("%s-%02d", rowName, col)
		if _, err := tx.Exec(`INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
			rc.RowID, col, code, name, totalU, rc.RelX, rc.RelY, now, now); err != nil {
			return err
		}
	}

	// 5) 位置更新
	for _, p := range a.RowPositions {
		_, _ = tx.Exec("UPDATE room_rows SET pos_x = ?, pos_y = ?, updated_at = ? WHERE id = ?", p.PosX, p.PosY, now, p.ID)
	}
	for _, p := range a.RackPositions {
		if p.RowID > 0 {
			var exists int
			if err := tx.QueryRow("SELECT COUNT(*) FROM room_rows WHERE id = ?", p.RowID).Scan(&exists); err != nil || exists == 0 {
				return fmt.Errorf("目标机排 %d 不存在", p.RowID)
			}
			if _, err := tx.Exec("UPDATE racks SET row_id = ?, rel_x = ?, rel_y = ?, updated_at = ? WHERE id = ?", p.RowID, p.RelX, p.RelY, now, p.ID); err != nil {
				return err
			}
		} else {
			if _, err := tx.Exec("UPDATE racks SET rel_x = ?, rel_y = ?, updated_at = ? WHERE id = ?", p.RelX, p.RelY, now, p.ID); err != nil {
				return err
			}
		}
	}

	// 6) 同步机柜数量
	if _, err := tx.Exec("UPDATE room_rows SET rack_count = (SELECT COUNT(*) FROM racks WHERE row_id = room_rows.id)"); err != nil {
		return err
	}

	return tx.Commit()
}

func defaultStr(v, fallback string) string {
	if v == "" {
		return fallback
	}
	return v
}

func (r *Repository) ListIgnoredAlerts() ([]model.IgnoredAlert, error) {
	rows, err := r.db.Query(`SELECT alert_key, severity, title, reason, ignored_by, created_at FROM ignored_alerts ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.IgnoredAlert{}
	for rows.Next() {
		var a model.IgnoredAlert
		if err := rows.Scan(&a.AlertKey, &a.Severity, &a.Title, &a.Reason, &a.IgnoredBy, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (r *Repository) IgnoreAlert(item model.IgnoredAlert) error {
	key := strings.TrimSpace(item.AlertKey)
	if key == "" {
		return fmt.Errorf("alert_key 不能为空")
	}
	sev := strings.ToLower(strings.TrimSpace(item.Severity))
	if sev != "warning" {
		return fmt.Errorf("仅支持忽略一般告警（warning），严重告警不可忽略")
	}
	now := time.Now()
	_, err := r.db.Exec(`
		INSERT INTO ignored_alerts (alert_key, severity, title, reason, ignored_by, created_at)
		VALUES (?, 'warning', ?, ?, ?, ?)
		ON CONFLICT(alert_key) DO UPDATE SET
			severity = 'warning',
			title = excluded.title,
			reason = excluded.reason,
			ignored_by = excluded.ignored_by,
			created_at = excluded.created_at`,
		key, strings.TrimSpace(item.Title), strings.TrimSpace(item.Reason), strings.TrimSpace(item.IgnoredBy), now)
	return err
}

func (r *Repository) RestoreIgnoredAlert(alertKey string) error {
	key := strings.TrimSpace(alertKey)
	if key == "" {
		return fmt.Errorf("alert_key 不能为空")
	}
	_, err := r.db.Exec(`DELETE FROM ignored_alerts WHERE alert_key = ?`, key)
	return err
}

func (r *Repository) ListResolvedAlerts() ([]model.ResolvedAlert, error) {
	rows, err := r.db.Query(`SELECT alert_key, fingerprint, severity, title, reason, resolved_by, created_at FROM resolved_alerts ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.ResolvedAlert{}
	for rows.Next() {
		var a model.ResolvedAlert
		if err := rows.Scan(&a.AlertKey, &a.Fingerprint, &a.Severity, &a.Title, &a.Reason, &a.ResolvedBy, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (r *Repository) ResolveAlert(item model.ResolvedAlert) error {
	key := strings.TrimSpace(item.AlertKey)
	if key == "" {
		return fmt.Errorf("alert_key 不能为空")
	}
	fp := strings.TrimSpace(item.Fingerprint)
	if fp == "" {
		fp = strings.TrimSpace(item.Reason)
	}
	now := time.Now()
	_, err := r.db.Exec(`
		INSERT INTO resolved_alerts (alert_key, fingerprint, severity, title, reason, resolved_by, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(alert_key) DO UPDATE SET
			fingerprint = excluded.fingerprint,
			severity = excluded.severity,
			title = excluded.title,
			reason = excluded.reason,
			resolved_by = excluded.resolved_by,
			created_at = excluded.created_at`,
		key, fp, strings.TrimSpace(item.Severity), strings.TrimSpace(item.Title), strings.TrimSpace(item.Reason), strings.TrimSpace(item.ResolvedBy), now)
	return err
}

func (r *Repository) UnresolveAlert(alertKey string) error {
	key := strings.TrimSpace(alertKey)
	if key == "" {
		return fmt.Errorf("alert_key 不能为空")
	}
	_, err := r.db.Exec(`DELETE FROM resolved_alerts WHERE alert_key = ?`, key)
	return err
}
