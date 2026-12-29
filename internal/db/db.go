package db

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	_ "modernc.org/sqlite"

	"github.com/LanceHE6/rackops/internal/crypto"
)

func InitDB(dbPath string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, fmt.Errorf("failed to open sqlite db: %w", err)
	}

	db.SetMaxOpenConns(1) // SQLite 单写入者模式，避免 database locked
	db.SetMaxIdleConns(1)

	if err := createTables(db); err != nil {
		return nil, err
	}

	if err := migrateSchema(db); err != nil {
		return nil, err
	}

	if err := seedPortTemplates(db); err != nil {
		return nil, err
	}

	if err := initDefaultData(db); err != nil {
		return nil, err
	}

	return db, nil
}

func createTables(db *sql.DB) error {
	schema := `
	CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT UNIQUE NOT NULL,
		display_name TEXT NOT NULL DEFAULT '',
		department TEXT NOT NULL DEFAULT '',
		password_hash TEXT NOT NULL,
		role TEXT NOT NULL DEFAULT 'viewer',
		enabled INTEGER NOT NULL DEFAULT 1,
		permissions_json TEXT NOT NULL DEFAULT '',
		token_version INTEGER NOT NULL DEFAULT 1,
		last_login_at DATETIME,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS room_rows (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		sort_order INTEGER NOT NULL DEFAULT 0,
		rack_count INTEGER NOT NULL DEFAULT 0,
		default_u_height INTEGER NOT NULL DEFAULT 42,
		aisle_direction TEXT NOT NULL DEFAULT 'cold',
		front_dir TEXT NOT NULL DEFAULT 'up',
		view_side TEXT NOT NULL DEFAULT 'back',
		prefix TEXT NOT NULL DEFAULT '',
		pos_x REAL NOT NULL DEFAULT 0,
		pos_y REAL NOT NULL DEFAULT 0,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS racks (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		row_id INTEGER NOT NULL REFERENCES room_rows(id) ON DELETE CASCADE,
		col_index INTEGER NOT NULL,
		code TEXT NOT NULL UNIQUE,
		name TEXT NOT NULL,
		total_u INTEGER NOT NULL DEFAULT 42,
		description TEXT NOT NULL DEFAULT '',
		rel_x REAL NOT NULL DEFAULT 0,
		rel_y REAL NOT NULL DEFAULT 0,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS devices (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		rack_id INTEGER REFERENCES racks(id) ON DELETE SET NULL,
		start_u INTEGER NOT NULL DEFAULT 0,
		u_height INTEGER NOT NULL DEFAULT 1,
		type TEXT NOT NULL DEFAULT 'server',
		sub_brand TEXT NOT NULL DEFAULT 'other',
		rear_layout TEXT NOT NULL DEFAULT '',
		name TEXT NOT NULL,
		hostname TEXT NOT NULL DEFAULT '',
		asset_tag TEXT NOT NULL DEFAULT '',
		vendor TEXT NOT NULL DEFAULT '',
		model TEXT NOT NULL DEFAULT '',
		serial_number TEXT NOT NULL DEFAULT '',
		mgmt_ip TEXT NOT NULL DEFAULT '',
		sp_b_ip TEXT NOT NULL DEFAULT '',
		bmc_ip TEXT NOT NULL DEFAULT '',
		notes TEXT NOT NULL DEFAULT '',
		owner TEXT NOT NULL DEFAULT '',
		mount_status TEXT NOT NULL DEFAULT 'mounted',
		unmounted_at DATETIME,
		unmount_note TEXT NOT NULL DEFAULT '',
		origin_rack_id INTEGER,
		origin_rack_code TEXT NOT NULL DEFAULT '',
		origin_row_name TEXT NOT NULL DEFAULT '',
		origin_start_u INTEGER NOT NULL DEFAULT 0,
		estimated_power_watts REAL,
		power_display_mode TEXT NOT NULL DEFAULT 'auto',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS device_credentials (
		device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
		bmc_protocol TEXT NOT NULL DEFAULT 'redfish',
		bmc_port INTEGER NOT NULL DEFAULT 443,
		bmc_user TEXT NOT NULL DEFAULT '',
		bmc_password_enc TEXT NOT NULL DEFAULT '',
		bmc_insecure_tls INTEGER NOT NULL DEFAULT 1,
		terminal_protocol TEXT NOT NULL DEFAULT 'ssh',
		ssh_port INTEGER NOT NULL DEFAULT 22,
		ssh_user TEXT NOT NULL DEFAULT 'root',
		ssh_auth_type TEXT NOT NULL DEFAULT 'password',
		ssh_secret_enc TEXT NOT NULL DEFAULT '',
		sp_b_ssh_port INTEGER NOT NULL DEFAULT 0,
		sp_b_ssh_user TEXT NOT NULL DEFAULT '',
		sp_b_ssh_secret_enc TEXT NOT NULL DEFAULT ''
	);

	CREATE TABLE IF NOT EXISTS device_telemetry (
		device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
		online_status TEXT NOT NULL DEFAULT 'unknown',
		power_state TEXT NOT NULL DEFAULT 'unknown',
		health_status TEXT NOT NULL DEFAULT 'unknown',
		max_temp_c REAL,
		inlet_temp_c REAL,
		power_watts REAL,
		power_avg_watts REAL,
		power_peak_watts REAL,
		power_capacity_watts REAL,
		power_supplies_json TEXT NOT NULL DEFAULT '',
		svi_ips_json TEXT NOT NULL DEFAULT '',
		cpu_model TEXT NOT NULL DEFAULT '',
		cpu_count INTEGER NOT NULL DEFAULT 0,
		memory_gb INTEGER NOT NULL DEFAULT 0,
		disk_count INTEGER NOT NULL DEFAULT 0,
		disk_health_summary TEXT NOT NULL DEFAULT '',
		firmware_version TEXT NOT NULL DEFAULT '',
		os_info TEXT NOT NULL DEFAULT '',
		raw_sensors_json TEXT NOT NULL DEFAULT '',
		last_collected_at DATETIME,
		last_error TEXT NOT NULL DEFAULT ''
	);

	CREATE TABLE IF NOT EXISTS tags (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		color TEXT NOT NULL DEFAULT '#38bdf8',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS device_tags (
		device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
		tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
		PRIMARY KEY (device_id, tag_id)
	);

	CREATE TABLE IF NOT EXISTS audit_logs (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL DEFAULT 0,
		username TEXT NOT NULL,
		role TEXT NOT NULL DEFAULT 'viewer',
		action TEXT NOT NULL,
		target_type TEXT NOT NULL,
		target_id INTEGER NOT NULL DEFAULT 0,
		target_name TEXT NOT NULL DEFAULT '',
		detail_json TEXT NOT NULL DEFAULT '',
		client_ip TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL DEFAULT 'success',
		created_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS app_meta (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL DEFAULT ''
	);

	CREATE TABLE IF NOT EXISTS device_bond_groups (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		kind TEXT NOT NULL DEFAULT 'bond',
		mode TEXT NOT NULL DEFAULT '',
		mlag_id TEXT NOT NULL DEFAULT '',
		link_status TEXT NOT NULL DEFAULT 'unknown',
		speed_mbps INTEGER NOT NULL DEFAULT 0,
		ip_addrs_json TEXT NOT NULL DEFAULT '',
		members_json TEXT NOT NULL DEFAULT '',
		active_slave TEXT NOT NULL DEFAULT '',
		source TEXT NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL,
		UNIQUE(device_id, name)
	);

	CREATE TABLE IF NOT EXISTS device_ports (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		kind TEXT NOT NULL DEFAULT 'unknown',
		speed_mbps INTEGER NOT NULL DEFAULT 0,
		media TEXT NOT NULL DEFAULT 'copper',
		seq INTEGER NOT NULL DEFAULT 0,
		source TEXT NOT NULL DEFAULT 'manual',
		mac TEXT NOT NULL DEFAULT '',
		adapter TEXT NOT NULL DEFAULT '',
		slot TEXT NOT NULL DEFAULT '',
		link_status TEXT NOT NULL DEFAULT 'unknown',
		note TEXT NOT NULL DEFAULT '',
		ip_addrs_json TEXT NOT NULL DEFAULT '',
		bond_group_id INTEGER REFERENCES device_bond_groups(id) ON DELETE SET NULL,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL,
		UNIQUE(device_id, name)
	);

	CREATE TABLE IF NOT EXISTS port_links (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		a_port_id INTEGER NOT NULL REFERENCES device_ports(id) ON DELETE CASCADE,
		b_port_id INTEGER REFERENCES device_ports(id) ON DELETE CASCADE,
		b_external TEXT NOT NULL DEFAULT '',
		cable_kind TEXT NOT NULL DEFAULT 'other',
		cable_label TEXT NOT NULL DEFAULT '',
		length_m REAL,
		status TEXT NOT NULL DEFAULT 'up',
		network_plane TEXT NOT NULL DEFAULT '',
		vlan TEXT NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS network_topology_positions (
		node_key TEXT NOT NULL,
		layout_mode TEXT NOT NULL DEFAULT 'tier',
		x REAL NOT NULL,
		y REAL NOT NULL,
		updated_at DATETIME NOT NULL,
		PRIMARY KEY (node_key, layout_mode)
	);

	CREATE TABLE IF NOT EXISTS device_port_templates (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		device_type TEXT NOT NULL,
		name_pattern TEXT NOT NULL,
		kind TEXT NOT NULL DEFAULT 'rj45',
		speed_mbps INTEGER NOT NULL DEFAULT 1000,
		media TEXT NOT NULL DEFAULT 'copper',
		qty INTEGER NOT NULL DEFAULT 0,
		seq_start INTEGER NOT NULL DEFAULT 1,
		UNIQUE(device_type, name_pattern, kind, speed_mbps)
	);

	CREATE TABLE IF NOT EXISTS resolved_alerts (
		alert_key TEXT PRIMARY KEY,
		fingerprint TEXT NOT NULL DEFAULT '',
		severity TEXT NOT NULL DEFAULT '',
		title TEXT NOT NULL DEFAULT '',
		reason TEXT NOT NULL DEFAULT '',
		resolved_by TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL
	);

	CREATE TABLE IF NOT EXISTS ignored_alerts (
		alert_key TEXT PRIMARY KEY,
		severity TEXT NOT NULL DEFAULT 'warning',
		title TEXT NOT NULL DEFAULT '',
		reason TEXT NOT NULL DEFAULT '',
		ignored_by TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL
	);

	-- 索引（新增列对应的索引在 migrateSchema 中补齐，避免旧库在 ALTER TABLE 前报错）
	CREATE INDEX IF NOT EXISTS idx_racks_row_id ON racks(row_id);
	CREATE INDEX IF NOT EXISTS idx_devices_rack_id ON devices(rack_id);
	CREATE INDEX IF NOT EXISTS idx_devices_mgmt_ip ON devices(mgmt_ip);
	CREATE INDEX IF NOT EXISTS idx_devices_bmc_ip ON devices(bmc_ip);
	CREATE INDEX IF NOT EXISTS idx_devices_asset_tag ON devices(asset_tag);
	CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
	CREATE INDEX IF NOT EXISTS idx_device_bond_groups_device ON device_bond_groups(device_id);
	CREATE INDEX IF NOT EXISTS idx_device_ports_device ON device_ports(device_id);
	CREATE INDEX IF NOT EXISTS idx_port_links_a ON port_links(a_port_id);
	CREATE INDEX IF NOT EXISTS idx_port_links_b ON port_links(b_port_id);
	-- 端口占用唯一（故障链路视为已断，不占口）
	CREATE UNIQUE INDEX IF NOT EXISTS uq_port_links_a_active ON port_links(a_port_id) WHERE status <> 'fault';
	CREATE UNIQUE INDEX IF NOT EXISTS uq_port_links_b_active ON port_links(b_port_id) WHERE b_port_id IS NOT NULL AND status <> 'fault';
	`
	_, err := db.Exec(schema)
	return err
}

func metaGet(db *sql.DB, key string) (string, bool) {
	var v string
	err := db.QueryRow("SELECT value FROM app_meta WHERE key = ?", key).Scan(&v)
	if err != nil {
		return "", false
	}
	return v, true
}

func metaSet(db *sql.DB, key, value string) {
	_, _ = db.Exec("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value)
}

// migrateSchema 为旧版本数据库补齐结构与布局坐标列，并一次性回填默认布局
func migrateSchema(db *sql.DB) error {
	structuralChanged := false
	addColumn := func(table, col, def string) error {
		rows, err := db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
		if err != nil {
			return err
		}
		exists := false
		for rows.Next() {
			var cid int
			var name, ctype string
			var notnull int
			var dflt sql.NullString
			var pk int
			if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil && name == col {
				exists = true
			}
		}
		rows.Close()
		if !exists {
			if _, err = db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, col, def)); err != nil {
				return err
			}
			structuralChanged = true
		}
		return nil
	}

	// 1. 先补齐旧版 devices 表的历史可选列（重建前确保列齐备）
	if err := addColumn("devices", "rear_layout", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("devices", "sp_b_ip", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("devices", "owner", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}

	// 2. 重建 devices 表以支持 rack_id 可空、ON DELETE SET NULL、上下架状态及功耗字段
	rebuiltDevices, err := migrateDevicesTableForMountAndPower(db)
	if err != nil {
		return err
	}
	if rebuiltDevices {
		structuralChanged = true
	}
	deviceIndexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_devices_rack_id ON devices(rack_id)",
		"CREATE INDEX IF NOT EXISTS idx_devices_mgmt_ip ON devices(mgmt_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_bmc_ip ON devices(bmc_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_asset_tag ON devices(asset_tag)",
		"CREATE INDEX IF NOT EXISTS idx_devices_sp_b_ip ON devices(sp_b_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_mount_status ON devices(mount_status)",
	}
	for _, stmt := range deviceIndexes {
		if _, err := db.Exec(stmt); err != nil {
			return err
		}
	}

	// 3. 确保 device_bond_groups 表与索引存在（先于 device_ports.bond_group_id 外键列）
	if _, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS device_bond_groups (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			kind TEXT NOT NULL DEFAULT 'bond',
			mode TEXT NOT NULL DEFAULT '',
			mlag_id TEXT NOT NULL DEFAULT '',
			link_status TEXT NOT NULL DEFAULT 'unknown',
			speed_mbps INTEGER NOT NULL DEFAULT 0,
			ip_addrs_json TEXT NOT NULL DEFAULT '',
			members_json TEXT NOT NULL DEFAULT '',
			active_slave TEXT NOT NULL DEFAULT '',
			source TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT '',
			created_at DATETIME NOT NULL,
			updated_at DATETIME NOT NULL,
			UNIQUE(device_id, name)
		)`); err != nil {
		return err
	}
	if _, err := db.Exec("CREATE INDEX IF NOT EXISTS idx_device_bond_groups_device ON device_bond_groups(device_id)"); err != nil {
		return err
	}

	if err := addColumn("device_credentials", "terminal_protocol", "TEXT NOT NULL DEFAULT 'ssh'"); err != nil {
		return err
	}
	if err := addColumn("room_rows", "pos_x", "REAL NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := addColumn("room_rows", "pos_y", "REAL NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	// 机柜正面在平面图上的朝向（up/down/left/right）与 3D 默认观察侧（front/back）
	if err := addColumn("room_rows", "front_dir", "TEXT NOT NULL DEFAULT 'up'"); err != nil {
		return err
	}
	if err := addColumn("device_ports", "slot", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_ports", "ip_addrs_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_ports", "bond_group_id", "INTEGER REFERENCES device_bond_groups(id) ON DELETE SET NULL"); err != nil {
		return err
	}
	if _, err := db.Exec("CREATE INDEX IF NOT EXISTS idx_device_ports_bond_group ON device_ports(bond_group_id)"); err != nil {
		return err
	}
	if err := addColumn("device_credentials", "sp_b_ssh_port", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := addColumn("device_credentials", "sp_b_ssh_user", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_credentials", "sp_b_ssh_secret_enc", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}

	// 为所有未建立 BMC 管理网口的服务器补齐一个默认 BMC 端口（绑定左下 BMC 槽位）
	now := time.Now()
	if _, err := db.Exec(`
		INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
		SELECT d.id, 'BMC', 'rj45', 1000, 'copper', 0, 'template', '', 'BMC', 'BMC', 'unknown', '带外管理网口', ?, ?
		FROM devices d
		WHERE d.type = 'server'
		  AND NOT EXISTS (
		    SELECT 1 FROM device_ports p
		    WHERE p.device_id = d.id AND (LOWER(p.name) = 'bmc' OR p.slot = 'BMC')
		  )`, now, now); err != nil {
		return err
	}

	// 为所有未建立 MGMT 带外管理口的交换机补齐一个默认 MGMT 端口
	if _, err := db.Exec(`
		INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
		SELECT d.id, 'MGMT', 'rj45', 1000, 'copper', 0, 'template', '', 'MGMT', 'MGMT', 'unknown', '带外管理网口', ?, ?
		FROM devices d
		WHERE d.type = 'switch'
		  AND NOT EXISTS (
		    SELECT 1 FROM device_ports p
		    WHERE p.device_id = d.id AND (LOWER(p.name) = 'mgmt' OR p.slot = 'MGMT')
		  )`, now, now); err != nil {
		return err
	}
	if err := addColumn("room_rows", "view_side", "TEXT NOT NULL DEFAULT 'back'"); err != nil {
		return err
	}
	if err := addColumn("racks", "rel_x", "REAL NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := addColumn("racks", "rel_y", "REAL NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	// 明细遥测：物理磁盘清单、逐项温度传感器、功耗与 SVI IP
	if err := addColumn("device_telemetry", "disk_details_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "temps_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "mcloud_version", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "power_watts", "REAL"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "power_avg_watts", "REAL"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "power_peak_watts", "REAL"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "power_capacity_watts", "REAL"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "power_supplies_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("device_telemetry", "svi_ips_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("port_links", "network_plane", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("port_links", "vlan", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("users", "display_name", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("users", "department", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("users", "permissions_json", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := addColumn("users", "token_version", "INTEGER NOT NULL DEFAULT 1"); err != nil {
		return err
	}
	if err := addColumn("users", "last_login_at", "DATETIME"); err != nil {
		return err
	}

	if _, done := metaGet(db, "layout_v1"); !done {
		// 旧数据默认布局：机排纵向间隔 3 格，机柜横向间隔 1 格（紧邻）
		_, _ = db.Exec(`UPDATE room_rows SET pos_y = (sort_order - 1) * 3 WHERE pos_x = 0 AND pos_y = 0`)
		_, _ = db.Exec(`UPDATE racks SET rel_x = (col_index - 1) * 1.0 WHERE rel_x = 0 AND rel_y = 0`)
		metaSet(db, "layout_v1", "1")
	}

	// 严格网格归一：所有机排/机柜坐标吸附到整数格，机柜按列连续排列
	if _, done := metaGet(db, "grid_snap_v1"); !done {
		_, _ = db.Exec(`UPDATE room_rows SET pos_x = ROUND(pos_x), pos_y = ROUND(pos_y)`)
		rows, err := db.Query("SELECT id FROM room_rows ORDER BY sort_order, id")
		if err == nil {
			var rowIDs []int64
			for rows.Next() {
				var id int64
				if err := rows.Scan(&id); err == nil {
					rowIDs = append(rowIDs, id)
				}
			}
			_ = rows.Close()
			for _, rowID := range rowIDs {
				rks, err := db.Query("SELECT id FROM racks WHERE row_id = ? ORDER BY rel_x, col_index, id", rowID)
				if err != nil {
					continue
				}
				var rackIDs []int64
				for rks.Next() {
					var id int64
					if err := rks.Scan(&id); err == nil {
						rackIDs = append(rackIDs, id)
					}
				}
				_ = rks.Close()
				for i, rackID := range rackIDs {
					_, _ = db.Exec("UPDATE racks SET rel_x = ?, rel_y = 0 WHERE id = ?", float64(i), rackID)
				}
			}
		}
		metaSet(db, "grid_snap_v1", "1")
	}

	// 设备 U 位重叠修复：历史数据可能存在同柜设备 U 区间重叠（视图中表现为互相穿插），
	// 这里一次性把冲突设备挪到最近的空闲 U 位，避免再次出现穿模。
	if _, done := metaGet(db, "device_u_fix_v1"); !done {
		rackRows, err := db.Query("SELECT id, total_u FROM racks")
		if err == nil {
			type rackInfo struct {
				id    int64
				total int
			}
			var racks []rackInfo
			for rackRows.Next() {
				var id int64
				var total int
				if err := rackRows.Scan(&id, &total); err == nil {
					racks = append(racks, rackInfo{id, total})
				}
			}
			_ = rackRows.Close()
			for _, rk := range racks {
				total := rk.total
				if total <= 0 {
					total = 42
				}
				devRows, err := db.Query("SELECT id, start_u, u_height FROM devices WHERE rack_id = ? ORDER BY start_u, id", rk.id)
				if err != nil {
					continue
				}
				type dv struct {
					id, s, h int
				}
				var devs []dv
				for devRows.Next() {
					var d dv
					if err := devRows.Scan(&d.id, &d.s, &d.h); err == nil {
						devs = append(devs, d)
					}
				}
				_ = devRows.Close()
				occupied := map[int]bool{}
				for _, d := range devs {
					if d.h < 1 {
						d.h = 1
					}
					s := d.s
					if s < 1 {
						s = 1
					}
					for s+d.h-1 <= total && uOverlaps(occupied, s, d.h) {
						s++
					}
					if s+d.h-1 > total {
						s = 1
						for s+d.h-1 <= total && uOverlaps(occupied, s, d.h) {
							s++
						}
					}
					if s+d.h-1 > total {
						continue
					}
					for u := s; u < s+d.h; u++ {
						occupied[u] = true
					}
					if s != d.s {
						_, _ = db.Exec("UPDATE devices SET start_u = ? WHERE id = ?", s, d.id)
					}
				}
			}
		}
		metaSet(db, "device_u_fix_v1", "1")
	}

	if structuralChanged {
		if err := checkForeignKeysDB(db); err != nil {
			return err
		}
	}
	return nil
}

// migrateDevicesTableForMountAndPower 检测并在需要时安全重建 devices 表：
// 使 rack_id 可空且 ON DELETE SET NULL，同时补齐上下架与功耗字段。
func migrateDevicesTableForMountAndPower(db *sql.DB) (bool, error) {
	rows, err := db.Query("PRAGMA table_info(devices)")
	if err != nil {
		return false, fmt.Errorf("inspect devices table_info: %w", err)
	}
	cols := make(map[string]bool)
	rackIDNotNull := false
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			rows.Close()
			return false, fmt.Errorf("scan devices table_info: %w", err)
		}
		cols[name] = true
		if name == "rack_id" && notnull == 1 {
			rackIDNotNull = true
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return false, err
	}
	rows.Close()

	requiredCols := []string{
		"rear_layout",
		"sp_b_ip",
		"owner",
		"mount_status",
		"unmounted_at",
		"unmount_note",
		"origin_rack_id",
		"origin_rack_code",
		"origin_row_name",
		"origin_start_u",
		"estimated_power_watts",
		"power_display_mode",
	}
	missingCol := false
	for _, c := range requiredCols {
		if !cols[c] {
			missingCol = true
			break
		}
	}

	var tableSQL string
	if err := db.QueryRow("SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'devices'").Scan(&tableSQL); err != nil {
		return false, fmt.Errorf("inspect devices sqlite_master: %w", err)
	}
	hasCascade := strings.Contains(strings.ToUpper(tableSQL), "ON DELETE CASCADE")

	if !rackIDNotNull && !missingCol && !hasCascade {
		return false, nil
	}

	colExpr := func(col, fallback string) string {
		if cols[col] {
			return col
		}
		return fallback
	}
	coalesceTextExpr := func(col, def string) string {
		if cols[col] {
			return fmt.Sprintf("COALESCE(%s, '%s')", col, def)
		}
		return fmt.Sprintf("'%s'", def)
	}
	nonEmptyTextExpr := func(col, def string) string {
		if cols[col] {
			return fmt.Sprintf("COALESCE(NULLIF(%s, ''), '%s')", col, def)
		}
		return fmt.Sprintf("'%s'", def)
	}
	coalesceIntExpr := func(col string, def int) string {
		if cols[col] {
			return fmt.Sprintf("COALESCE(%s, %d)", col, def)
		}
		return fmt.Sprintf("%d", def)
	}

	copySQL := fmt.Sprintf(`
		INSERT INTO devices_new (
			id, rack_id, start_u, u_height, type, sub_brand, rear_layout,
			name, hostname, asset_tag, vendor, model, serial_number,
			mgmt_ip, sp_b_ip, bmc_ip, notes, owner,
			mount_status, unmounted_at, unmount_note,
			origin_rack_id, origin_rack_code, origin_row_name, origin_start_u,
			estimated_power_watts, power_display_mode,
			created_at, updated_at
		)
		SELECT
			id, rack_id, %s, u_height, type, sub_brand, %s,
			name, hostname, asset_tag, vendor, model, serial_number,
			mgmt_ip, %s, bmc_ip, notes, %s,
			%s, %s, %s,
			%s, %s, %s, %s,
			%s, %s,
			created_at, updated_at
		FROM devices`,
		coalesceIntExpr("start_u", 0),
		coalesceTextExpr("rear_layout", ""),
		coalesceTextExpr("sp_b_ip", ""),
		coalesceTextExpr("owner", ""),
		nonEmptyTextExpr("mount_status", "mounted"),
		colExpr("unmounted_at", "NULL"),
		coalesceTextExpr("unmount_note", ""),
		colExpr("origin_rack_id", "NULL"),
		coalesceTextExpr("origin_rack_code", ""),
		coalesceTextExpr("origin_row_name", ""),
		coalesceIntExpr("origin_start_u", 0),
		colExpr("estimated_power_watts", "NULL"),
		nonEmptyTextExpr("power_display_mode", "auto"),
	)

	if err := rebuildDevicesTable(db, copySQL); err != nil {
		return false, err
	}

	metaSet(db, "devices_mount_power_v1", "1")
	return true, nil
}

func rebuildDevicesTable(db *sql.DB, copySQL string) error {
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire sqlite conn for devices rebuild: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return fmt.Errorf("disable foreign_keys before devices rebuild: %w", err)
	}
	fkRestored := false
	defer func() {
		if !fkRestored {
			_, _ = conn.ExecContext(ctx, "PRAGMA foreign_keys = ON")
		}
	}()

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin tx for devices rebuild: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, "DROP TABLE IF EXISTS devices_new"); err != nil {
		return fmt.Errorf("drop stale devices_new: %w", err)
	}

	createNewSQL := `
		CREATE TABLE devices_new (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			rack_id INTEGER REFERENCES racks(id) ON DELETE SET NULL,
			start_u INTEGER NOT NULL DEFAULT 0,
			u_height INTEGER NOT NULL DEFAULT 1,
			type TEXT NOT NULL DEFAULT 'server',
			sub_brand TEXT NOT NULL DEFAULT 'other',
			rear_layout TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL,
			hostname TEXT NOT NULL DEFAULT '',
			asset_tag TEXT NOT NULL DEFAULT '',
			vendor TEXT NOT NULL DEFAULT '',
			model TEXT NOT NULL DEFAULT '',
			serial_number TEXT NOT NULL DEFAULT '',
			mgmt_ip TEXT NOT NULL DEFAULT '',
			sp_b_ip TEXT NOT NULL DEFAULT '',
			bmc_ip TEXT NOT NULL DEFAULT '',
			notes TEXT NOT NULL DEFAULT '',
			owner TEXT NOT NULL DEFAULT '',
			mount_status TEXT NOT NULL DEFAULT 'mounted',
			unmounted_at DATETIME,
			unmount_note TEXT NOT NULL DEFAULT '',
			origin_rack_id INTEGER,
			origin_rack_code TEXT NOT NULL DEFAULT '',
			origin_row_name TEXT NOT NULL DEFAULT '',
			origin_start_u INTEGER NOT NULL DEFAULT 0,
			estimated_power_watts REAL,
			power_display_mode TEXT NOT NULL DEFAULT 'auto',
			created_at DATETIME NOT NULL,
			updated_at DATETIME NOT NULL
		)`
	if _, err := tx.ExecContext(ctx, createNewSQL); err != nil {
		return fmt.Errorf("create devices_new: %w", err)
	}

	if _, err := tx.ExecContext(ctx, copySQL); err != nil {
		return fmt.Errorf("copy devices rows into devices_new: %w", err)
	}

	// CRITICAL: DROP TABLE devices BEFORE ALTER TABLE devices_new RENAME TO devices
	// so SQLite does NOT rewrite child table FK definitions to a temporary table name.
	if _, err := tx.ExecContext(ctx, "DROP TABLE devices"); err != nil {
		return fmt.Errorf("drop old devices table: %w", err)
	}

	if _, err := tx.ExecContext(ctx, "ALTER TABLE devices_new RENAME TO devices"); err != nil {
		return fmt.Errorf("rename devices_new to devices: %w", err)
	}

	indexStmts := []string{
		"CREATE INDEX IF NOT EXISTS idx_devices_rack_id ON devices(rack_id)",
		"CREATE INDEX IF NOT EXISTS idx_devices_mgmt_ip ON devices(mgmt_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_bmc_ip ON devices(bmc_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_asset_tag ON devices(asset_tag)",
		"CREATE INDEX IF NOT EXISTS idx_devices_sp_b_ip ON devices(sp_b_ip)",
		"CREATE INDEX IF NOT EXISTS idx_devices_mount_status ON devices(mount_status)",
	}
	for _, stmt := range indexStmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("recreate devices index: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit devices rebuild: %w", err)
	}

	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = ON"); err != nil {
		return fmt.Errorf("re-enable foreign_keys after devices rebuild: %w", err)
	}
	fkRestored = true

	if err := checkForeignKeysConn(ctx, conn); err != nil {
		return err
	}
	return nil
}

type queryContexter interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func checkForeignKeysDB(db *sql.DB) error {
	return checkForeignKeysConn(context.Background(), db)
}

func checkForeignKeysConn(ctx context.Context, q queryContexter) error {
	rows, err := q.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("run PRAGMA foreign_key_check: %w", err)
	}
	defer rows.Close()

	var violations []string
	for rows.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var fkid int
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			return fmt.Errorf("scan PRAGMA foreign_key_check: %w", err)
		}
		violations = append(violations, fmt.Sprintf("table=%s rowid=%v parent=%s fkid=%d", table, rowid.Int64, parent, fkid))
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate PRAGMA foreign_key_check: %w", err)
	}
	if len(violations) > 0 {
		return fmt.Errorf("sqlite foreign_key_check failed (%d violations): %s", len(violations), strings.Join(violations, "; "))
	}
	return nil
}

// uOverlaps 判断 [start, start+height-1] 是否与已占用 U 位冲突
func uOverlaps(occupied map[int]bool, start, height int) bool {
	for u := start; u < start+height; u++ {
		if occupied[u] {
			return true
		}
	}
	return false
}

func initDefaultData(db *sql.DB) error {
	var count int
	err := db.QueryRow("SELECT COUNT(*) FROM users").Scan(&count)
	if err != nil {
		return err
	}
	now := time.Now()
	if count == 0 {
		hash, _ := crypto.HashPassword("admin123")
		_, err = db.Exec(`INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
			VALUES (?, ?, 'admin', 1, ?, ?)`, "admin", hash, now, now)
		if err != nil {
			return err
		}
	}

	var rowCount int
	err = db.QueryRow("SELECT COUNT(*) FROM room_rows").Scan(&rowCount)
	if err != nil {
		return err
	}
	if rowCount == 0 {
		initSampleLayout(db, now)
	}

	seedDemoData(db, now)
	seedDemoTopologyLinks(db, now)
	return nil
}

func initSampleLayout(db *sql.DB, now time.Time) {
	rows := []struct {
		name      string
		prefix    string
		rackCount int
	}{
		{"A排", "A", 4},
		{"B排", "B", 4},
	}

	for i, r := range rows {
		posY := float64(i) * 3
		res, err := db.Exec(`INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, prefix, pos_x, pos_y, created_at, updated_at)
			VALUES (?, ?, ?, 42, 'cold', ?, 0, ?, ?, ?)`, r.name, i+1, r.rackCount, r.prefix, posY, now, now)
		if err != nil {
			continue
		}
		rowID, _ := res.LastInsertId()
		for c := 1; c <= r.rackCount; c++ {
			code := fmt.Sprintf("%s%02d", r.prefix, c)
			rackName := fmt.Sprintf("%s排-%02d号机柜", r.prefix, c)
			relX := float64(c - 1)
			_, _ = db.Exec(`INSERT INTO racks (row_id, col_index, code, name, total_u, description, rel_x, rel_y, created_at, updated_at)
				VALUES (?, ?, ?, ?, 42, '', ?, 0, ?, ?)`, rowID, c, code, rackName, relX, now, now)
		}
	}
}

// seedDemoData 首次启动时填充演示设备与遥测，让拓扑视图开箱即有真实感数据。
// 演示设备 notes 带 [demo] 标记，采集器会自动跳过，不会被轮询覆盖。
func seedDemoData(db *sql.DB, now time.Time) {
	if _, done := metaGet(db, "demo_seed_v1"); done {
		return
	}
	var devCount int
	_ = db.QueryRow("SELECT COUNT(*) FROM devices").Scan(&devCount)
	if devCount >= 5 {
		metaSet(db, "demo_seed_v1", "skip")
		return
	}

	type demoDev struct {
		rackCode               string
		startU, uHeight        int
		devType, subBrand      string
		name, hostname         string
		vendor, model          string
		mgmtIP, bmcIP          string
		online, health         string
		maxTemp, inletTemp     float64
		cpu                    string
		cpuCount, memGB, disks int
		osInfo                 string
	}

	demo := []demoDev{
		// A01 核心网络 + K8s 控制面
		{"A01", 42, 1, "switch", "h3c", "H3C-S6800-Core-A", "core-sw-a", "华三", "S6800-54QT", "192.168.10.2", "", "online", "ok", 41, 28, "", 0, 0, 0, "Comware V7.1.070"},
		{"A01", 40, 1, "switch", "centec", "Centec-V580-TOR-A", "tor-a", "盛科", "CTC7132", "192.168.10.3", "", "online", "ok", 38, 27, "", 0, 0, 0, "SONiC 202311"},
		{"A01", 36, 2, "server", "inspur_m6", "K8s-Master-01", "k8s-master-01", "浪潮", "NF5280M6", "192.168.20.11", "172.16.20.11", "online", "ok", 46, 24, "Intel Xeon Gold 6330", 2, 256, 2, "Ubuntu 22.04.4 LTS"},
		{"A01", 32, 2, "server", "xfusion", "K8s-Master-02", "k8s-master-02", "超聚变", "FusionServer 2288H V6", "192.168.20.12", "172.16.20.12", "online", "ok", 44, 23, "Intel Xeon Gold 6330", 2, 256, 2, "Ubuntu 22.04.4 LTS"},
		{"A01", 28, 2, "server", "inspur_m5", "K8s-Master-03", "k8s-master-03", "浪潮", "NF5280M5", "192.168.20.13", "172.16.20.13", "online", "ok", 47, 25, "Intel Xeon Silver 4314", 2, 128, 2, "Ubuntu 22.04.4 LTS"},
		// A02 计算节点
		{"A02", 42, 1, "switch", "h3c", "H3C-S6800-TOR-B", "tor-b", "华三", "S6800-54QT", "192.168.10.4", "", "online", "ok", 40, 28, "", 0, 0, 0, "Comware V7.1.070"},
		{"A02", 38, 2, "server", "inspur_m6", "K8s-Worker-01", "k8s-worker-01", "浪潮", "NF5280M6", "192.168.20.21", "172.16.20.21", "online", "ok", 52, 24, "Intel Xeon Gold 6338", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A02", 34, 2, "server", "inspur_m6", "K8s-Worker-02", "k8s-worker-02", "浪潮", "NF5280M6", "192.168.20.22", "172.16.20.22", "online", "ok", 55, 25, "Intel Xeon Gold 6338", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A02", 30, 2, "server", "netrix", "K8s-Worker-03", "k8s-worker-03", "宁畅", "R620 G40", "192.168.20.23", "172.16.20.23", "online", "ok", 51, 24, "Intel Xeon Gold 6348", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A02", 26, 2, "server", "hygon", "K8s-Worker-04", "k8s-worker-04", "中科可控", "海光 C86 平台", "192.168.20.24", "172.16.20.24", "online", "ok", 49, 23, "Hygon C86 7390", 2, 256, 4, "Kylin V10 SP3"},
		{"A02", 22, 2, "server", "inspur_m5", "K8s-Worker-05", "k8s-worker-05", "浪潮", "NF5280M5", "192.168.20.25", "172.16.20.25", "online", "ok", 58, 26, "Intel Xeon Silver 4314", 2, 256, 4, "Ubuntu 22.04.4 LTS"},
		// A03 计算 + AI（含一台高温告警）
		{"A03", 42, 1, "switch", "centec", "Centec-V580-TOR-C", "tor-c", "盛科", "CTC7132", "192.168.10.5", "", "online", "ok", 39, 27, "", 0, 0, 0, "SONiC 202311"},
		{"A03", 38, 2, "server", "xfusion", "K8s-Worker-06", "k8s-worker-06", "超聚变", "FusionServer 2288H V6", "192.168.20.26", "172.16.20.26", "online", "ok", 53, 24, "Intel Xeon Gold 6338", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A03", 34, 2, "server", "inspur_m6", "K8s-Worker-07", "k8s-worker-07", "浪潮", "NF5280M6", "192.168.20.27", "172.16.20.27", "online", "warning", 74, 31, "Intel Xeon Gold 6338", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A03", 30, 2, "server", "netrix", "K8s-Worker-08", "k8s-worker-08", "宁畅", "R620 G40", "192.168.20.28", "172.16.20.28", "online", "ok", 50, 24, "Intel Xeon Gold 6348", 2, 512, 4, "Ubuntu 22.04.4 LTS"},
		{"A03", 26, 2, "server", "hygon", "AI-Train-01", "ai-train-01", "中科可控", "海光 C86 平台", "192.168.20.29", "172.16.20.29", "online", "ok", 61, 27, "Hygon C86 7390", 2, 512, 8, "Kylin V10 SP3"},
		// A04 SAN 存储
		{"A04", 42, 1, "switch", "brocade", "Brocade-G620-SAN-A", "san-fc-a", "博科", "G620", "192.168.10.6", "", "online", "ok", 36, 26, "", 0, 0, 0, "Fabric OS 9.1"},
		{"A04", 36, 4, "storage", "san", "MacrosSAN-Head-A", "san-head-a", "宏杉", "MS5000G2", "192.168.30.11", "172.16.30.11", "online", "ok", 42, 25, "", 0, 0, 24, "MacroSAN OS 3.2"},
		{"A04", 30, 4, "storage", "san", "MacrosSAN-Head-B", "san-head-b", "宏杉", "MS5000G2", "192.168.30.12", "172.16.30.12", "online", "ok", 43, 25, "", 0, 0, 24, "MacroSAN OS 3.2"},
		{"A04", 24, 2, "server", "inspur_m5", "Ceph-MON-01", "ceph-mon-01", "浪潮", "NF5280M5", "192.168.20.31", "172.16.20.31", "online", "ok", 45, 24, "Intel Xeon Silver 4314", 2, 128, 12, "Ubuntu 22.04.4 LTS"},
		// B01 Ceph OSD
		{"B01", 42, 1, "switch", "h3c", "H3C-S6800-TOR-D", "tor-d", "华三", "S6800-54QT", "192.168.10.7", "", "online", "ok", 41, 28, "", 0, 0, 0, "Comware V7.1.070"},
		{"B01", 38, 2, "server", "inspur_m6", "Ceph-OSD-01", "ceph-osd-01", "浪潮", "NF5280M6", "192.168.20.41", "172.16.20.41", "online", "ok", 48, 24, "Intel Xeon Silver 4316", 2, 256, 12, "Ubuntu 22.04.4 LTS"},
		{"B01", 34, 2, "server", "inspur_m6", "Ceph-OSD-02", "ceph-osd-02", "浪潮", "NF5280M6", "192.168.20.42", "172.16.20.42", "online", "ok", 49, 24, "Intel Xeon Silver 4316", 2, 256, 12, "Ubuntu 22.04.4 LTS"},
		{"B01", 30, 2, "server", "netrix", "Ceph-OSD-03", "ceph-osd-03", "宁畅", "R620 G40", "192.168.20.43", "172.16.20.43", "online", "ok", 47, 23, "Intel Xeon Silver 4316", 2, 256, 12, "Ubuntu 22.04.4 LTS"},
		// B02 Ceph + 备份（含一台离线）
		{"B02", 42, 1, "switch", "centec", "Centec-V580-TOR-E", "tor-e", "盛科", "CTC7132", "192.168.10.8", "", "online", "ok", 38, 27, "", 0, 0, 0, "SONiC 202311"},
		{"B02", 38, 2, "server", "xfusion", "Ceph-OSD-04", "ceph-osd-04", "超聚变", "FusionServer 2288H V6", "192.168.20.44", "172.16.20.44", "online", "ok", 50, 24, "Intel Xeon Silver 4316", 2, 256, 12, "Ubuntu 22.04.4 LTS"},
		{"B02", 34, 2, "server", "inspur_m5", "Ceph-OSD-05", "ceph-osd-05", "浪潮", "NF5280M5", "192.168.20.45", "172.16.20.45", "offline", "critical", 0, 0, "Intel Xeon Silver 4314", 2, 256, 12, "Ubuntu 22.04.4 LTS"},
		{"B02", 30, 2, "server", "hygon", "Backup-Server-01", "backup-01", "中科可控", "海光 C86 平台", "192.168.20.46", "172.16.20.46", "online", "ok", 44, 23, "Hygon C86 7390", 2, 128, 16, "Kylin V10 SP3"},
		// B03 存储扩展 + 虚拟化
		{"B03", 42, 1, "switch", "brocade", "Brocade-G620-SAN-B", "san-fc-b", "博科", "G620", "192.168.10.9", "", "online", "ok", 35, 26, "", 0, 0, 0, "Fabric OS 9.1"},
		{"B03", 36, 4, "storage", "san", "MacrosSAN-Expand-01", "san-exp-01", "宏杉", "MS2000G2 扩展柜", "192.168.30.13", "", "online", "ok", 40, 25, "", 0, 0, 60, "MacroSAN OS 3.2"},
		{"B03", 28, 2, "server", "inspur_m6", "VM-Host-01", "vm-host-01", "浪潮", "NF5280M6", "192.168.20.51", "172.16.20.51", "online", "ok", 54, 25, "Intel Xeon Gold 6348", 2, 768, 6, "VMware ESXi 8.0"},
		{"B03", 24, 2, "server", "inspur_m6", "VM-Host-02", "vm-host-02", "浪潮", "NF5280M6", "192.168.20.52", "172.16.20.52", "online", "ok", 56, 25, "Intel Xeon Gold 6348", 2, 768, 6, "VMware ESXi 8.0"},
		// B04 接入 + 动环
		{"B04", 42, 1, "switch", "h3c", "H3C-S5560-Access", "access-sw", "华三", "S5560-30C-EI", "192.168.10.10", "", "online", "ok", 35, 26, "", 0, 0, 0, "Comware V7.1.070"},
		{"B04", 1, 2, "other", "other", "UPS-Monitor-01", "ups-mon", "动环监控", "EMS-200", "192.168.10.20", "", "online", "ok", 30, 25, "", 0, 0, 0, "EMS Linux 2.4"},
	}

	for _, d := range demo {
		var rackID int64
		err := db.QueryRow("SELECT id FROM racks WHERE code = ?", d.rackCode).Scan(&rackID)
		if err != nil {
			continue
		}
		serial := fmt.Sprintf("DEMO-%s-%02d", d.rackCode, d.startU)
		res, err := db.Exec(`INSERT INTO devices (rack_id, start_u, u_height, type, sub_brand, name, hostname, asset_tag, vendor, model, serial_number, mgmt_ip, bmc_ip, notes, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			rackID, d.startU, d.uHeight, d.devType, d.subBrand, d.name, d.hostname,
			fmt.Sprintf("ZC-%s-%02d", d.rackCode, d.startU), d.vendor, d.model, serial,
			d.mgmtIP, d.bmcIP, "[demo] 演示设备，采集器自动跳过", now, now)
		if err != nil {
			continue
		}
		devID, _ := res.LastInsertId()

		var maxTemp, inletTemp any
		if d.maxTemp > 0 {
			maxTemp = d.maxTemp
		}
		if d.inletTemp > 0 {
			inletTemp = d.inletTemp
		}
		power := "on"
		if d.online == "offline" {
			power = "unknown"
		}
		diskSummary := ""
		if d.disks > 0 {
			diskSummary = fmt.Sprintf("%d 块磁盘正常", d.disks)
		}
		lastErr := ""
		if d.online == "offline" {
			lastErr = "SSH/BMC 探测超时（演示数据）"
		}
		_, _ = db.Exec(`INSERT INTO device_telemetry (device_id, online_status, power_state, health_status, max_temp_c, inlet_temp_c, cpu_model, cpu_count, memory_gb, disk_count, disk_health_summary, firmware_version, os_info, raw_sensors_json, last_collected_at, last_error)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', ?, ?)`,
			devID, d.online, power, d.health, maxTemp, inletTemp,
			d.cpu, d.cpuCount, d.memGB, d.disks, diskSummary, d.osInfo, now, lastErr)
	}
	metaSet(db, "demo_seed_v1", "1")
}

// seedDemoTopologyLinks 为演示设备幂等填充开箱即用的网络拓扑端口与连线。
// 仅在 demo_links_v1 未设置、demo_seed_v1 == '1' 且当前 port_links 为空时执行，绝不修改存量真实数据库。
func seedDemoTopologyLinks(db *sql.DB, now time.Time) {
	if _, done := metaGet(db, "demo_links_v1"); done {
		return
	}
	seedState, ok := metaGet(db, "demo_seed_v1")
	if !ok || seedState != "1" {
		metaSet(db, "demo_links_v1", "skip")
		return
	}
	var linkCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM port_links").Scan(&linkCount); err != nil || linkCount > 0 {
		metaSet(db, "demo_links_v1", "skip")
		return
	}

	tx, err := db.Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()

	rows, err := tx.Query(`SELECT id, name FROM devices WHERE notes LIKE '%[demo]%'`)
	if err != nil {
		return
	}
	devIDs := make(map[string]int64)
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err == nil {
			devIDs[name] = id
		}
	}
	rows.Close()

	if len(devIDs) == 0 {
		_, _ = tx.Exec("INSERT INTO app_meta (key, value) VALUES ('demo_links_v1', 'skip') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
		_ = tx.Commit()
		return
	}

	portCache := make(map[string]int64)
	ensurePort := func(devName, portName, kind string, speed int, media, slot string, seq int) (int64, bool) {
		cacheKey := devName + "::" + portName
		if pid, ok := portCache[cacheKey]; ok {
			return pid, true
		}
		devID, ok := devIDs[devName]
		if !ok {
			return 0, false
		}
		if _, err := tx.Exec(`
			INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'template', '', '', ?, 'up', '', ?, ?)
			ON CONFLICT(device_id, name) DO NOTHING`,
			devID, portName, kind, speed, media, seq, slot, now, now); err != nil {
			return 0, false
		}
		var pid int64
		if err := tx.QueryRow(`SELECT id FROM device_ports WHERE device_id = ? AND name = ?`, devID, portName).Scan(&pid); err != nil {
			return 0, false
		}
		portCache[cacheKey] = pid
		return pid, true
	}

	type portSpec struct {
		dev, name, kind string
		speed           int
		media, slot     string
		seq             int
	}
	portsToEnsure := []portSpec{
		// Core switch
		{"H3C-S6800-Core-A", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"H3C-S6800-Core-A", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"H3C-S6800-Core-A", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"H3C-S6800-Core-A", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"H3C-S6800-Core-A", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},
		{"H3C-S6800-Core-A", "SFP+6", "sfp_plus", 10000, "fiber", "", 6},
		{"H3C-S6800-Core-A", "SFP+7", "sfp_plus", 10000, "fiber", "", 7},
		{"H3C-S6800-Core-A", "SFP+8", "sfp_plus", 10000, "fiber", "", 8},
		{"H3C-S6800-Core-A", "SFP+9", "sfp_plus", 10000, "fiber", "", 9},
		{"H3C-S6800-Core-A", "MGMT", "rj45", 1000, "copper", "MGMT", 0},

		// TOR & Access switches
		{"Centec-V580-TOR-A", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Centec-V580-TOR-A", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"Centec-V580-TOR-A", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"Centec-V580-TOR-A", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"Centec-V580-TOR-A", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},

		{"H3C-S6800-TOR-B", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"H3C-S6800-TOR-B", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"H3C-S6800-TOR-B", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"H3C-S6800-TOR-B", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"H3C-S6800-TOR-B", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},
		{"H3C-S6800-TOR-B", "SFP+6", "sfp_plus", 10000, "fiber", "", 6},

		{"Centec-V580-TOR-C", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Centec-V580-TOR-C", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"Centec-V580-TOR-C", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"Centec-V580-TOR-C", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"Centec-V580-TOR-C", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},
		{"Centec-V580-TOR-C", "SFP+6", "sfp_plus", 10000, "fiber", "", 6},

		{"H3C-S6800-TOR-D", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"H3C-S6800-TOR-D", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"H3C-S6800-TOR-D", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"H3C-S6800-TOR-D", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"H3C-S6800-TOR-D", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},
		{"H3C-S6800-TOR-D", "SFP+6", "sfp_plus", 10000, "fiber", "", 6},

		{"Centec-V580-TOR-E", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Centec-V580-TOR-E", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"Centec-V580-TOR-E", "SFP+3", "sfp_plus", 10000, "fiber", "", 3},
		{"Centec-V580-TOR-E", "SFP+4", "sfp_plus", 10000, "fiber", "", 4},
		{"Centec-V580-TOR-E", "SFP+5", "sfp_plus", 10000, "fiber", "", 5},

		{"H3C-S5560-Access", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"H3C-S5560-Access", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"H3C-S5560-Access", "GE1", "rj45", 1000, "copper", "", 3},
		{"H3C-S5560-Access", "GE2", "rj45", 1000, "copper", "", 4},
		{"H3C-S5560-Access", "GE3", "rj45", 1000, "copper", "", 5},
		{"H3C-S5560-Access", "GE4", "rj45", 1000, "copper", "", 6},

		// SAN switches
		{"Brocade-G620-SAN-A", "FC1", "lc", 16000, "fiber", "", 1},
		{"Brocade-G620-SAN-A", "FC2", "lc", 16000, "fiber", "", 2},
		{"Brocade-G620-SAN-A", "FC3", "lc", 16000, "fiber", "", 3},
		{"Brocade-G620-SAN-A", "FC4", "lc", 16000, "fiber", "", 4},

		{"Brocade-G620-SAN-B", "FC1", "lc", 16000, "fiber", "", 1},
		{"Brocade-G620-SAN-B", "FC2", "lc", 16000, "fiber", "", 2},
		{"Brocade-G620-SAN-B", "FC3", "lc", 16000, "fiber", "", 3},
		{"Brocade-G620-SAN-B", "FC4", "lc", 16000, "fiber", "", 4},

		// Servers & Storage & Other
		{"K8s-Master-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Master-01", "SFP+2", "sfp_plus", 10000, "fiber", "", 2},
		{"K8s-Master-01", "BMC", "rj45", 1000, "copper", "BMC", 0},
		{"K8s-Master-02", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Master-03", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},

		{"K8s-Worker-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-02", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-03", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-04", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-05", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-06", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-07", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"K8s-Worker-08", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},

		{"AI-Train-01", "SFP28-1", "sfp28", 25000, "fiber", "", 1},
		{"AI-Train-01", "SFP28-2", "sfp28", 25000, "fiber", "", 2},
		{"AI-Train-01", "BMC", "rj45", 1000, "copper", "BMC", 0},

		{"Ceph-MON-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Ceph-OSD-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Ceph-OSD-02", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Ceph-OSD-03", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Ceph-OSD-04", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Ceph-OSD-05", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"Backup-Server-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},

		{"VM-Host-01", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"VM-Host-01", "FC1", "lc", 16000, "fiber", "", 2},
		{"VM-Host-02", "SFP+1", "sfp_plus", 10000, "fiber", "", 1},
		{"VM-Host-02", "FC1", "lc", 16000, "fiber", "", 2},

		{"MacrosSAN-Head-A", "FC1", "lc", 16000, "fiber", "", 1},
		{"MacrosSAN-Head-A", "FC2", "lc", 16000, "fiber", "", 2},
		{"MacrosSAN-Head-A", "SAS-1", "qsfp", 12000, "copper", "", 3},
		{"MacrosSAN-Head-B", "FC1", "lc", 16000, "fiber", "", 1},
		{"MacrosSAN-Head-B", "FC2", "lc", 16000, "fiber", "", 2},
		{"MacrosSAN-Head-B", "SAS-1", "qsfp", 12000, "copper", "", 3},
		{"MacrosSAN-Expand-01", "SAS-1", "qsfp", 12000, "copper", "", 1},
		{"MacrosSAN-Expand-01", "SAS-2", "qsfp", 12000, "copper", "", 2},

		{"UPS-Monitor-01", "GE1", "rj45", 1000, "copper", "", 1},
	}

	for _, ps := range portsToEnsure {
		ensurePort(ps.dev, ps.name, ps.kind, ps.speed, ps.media, ps.slot, ps.seq)
	}

	type linkSpec struct {
		aDev, aPort string
		bDev, bPort string
		bExternal   string
		cableKind   string
		cableLabel  string
		lengthM     float64
		status      string
		plane       string
		vlan        string
		note        string
	}
	linksToSeed := []linkSpec{
		// 核心上联外部路由器（双上联汇聚同一外部节点）
		{"H3C-S6800-Core-A", "SFP+1", "", "", "核心路由器 Core-GW (10.0.0.1)", "om4", "C-EXT-01", 10, "up", "uplink", "", "核心上联主链路"},
		{"H3C-S6800-Core-A", "SFP+2", "", "", "核心路由器 Core-GW (10.0.0.1)", "om4", "C-EXT-02", 10, "up", "uplink", "", "核心上联备链路"},

		// 核心 -> 各机柜接入/ToR 交换机
		{"H3C-S6800-Core-A", "SFP+3", "Centec-V580-TOR-A", "SFP+1", "", "om4", "C-CORE-01", 3, "up", "uplink", "10,20", "核心至 A01 TOR-A"},
		{"H3C-S6800-Core-A", "SFP+4", "H3C-S6800-TOR-B", "SFP+1", "", "om4", "C-CORE-02", 5, "up", "uplink", "10,20", "核心至 A02 TOR-B"},
		{"H3C-S6800-Core-A", "SFP+5", "Centec-V580-TOR-C", "SFP+1", "", "om4", "C-CORE-03", 8, "up", "uplink", "10,20", "核心至 A03 TOR-C"},
		{"H3C-S6800-Core-A", "SFP+6", "H3C-S6800-TOR-D", "SFP+1", "", "om4", "C-CORE-04", 12, "up", "uplink", "10,20", "核心至 B01 TOR-D"},
		{"H3C-S6800-Core-A", "SFP+7", "Centec-V580-TOR-E", "SFP+1", "", "om4", "C-CORE-05", 15, "up", "uplink", "10,20", "核心至 B02 TOR-E"},
		{"H3C-S6800-Core-A", "SFP+8", "H3C-S5560-Access", "SFP+1", "", "om3", "C-CORE-06", 18, "up", "uplink", "10", "核心至 B04 管理接入交换机"},
		{"H3C-S6800-Core-A", "SFP+9", "H3C-S5560-Access", "SFP+2", "", "om3", "C-CORE-RSV", 18, "reserved", "uplink", "10", "预留核心备链路"},

		// A01 K8s 控制面（含双线冗余）
		{"Centec-V580-TOR-A", "SFP+2", "K8s-Master-01", "SFP+1", "", "dac", "C-A01-01A", 2, "up", "business", "20", "K8s-Master-01 主链路"},
		{"Centec-V580-TOR-A", "SFP+3", "K8s-Master-01", "SFP+2", "", "dac", "C-A01-01B", 2, "up", "business", "20", "K8s-Master-01 冗余链路"},
		{"Centec-V580-TOR-A", "SFP+4", "K8s-Master-02", "SFP+1", "", "dac", "C-A01-02", 2, "up", "business", "20", ""},
		{"Centec-V580-TOR-A", "SFP+5", "K8s-Master-03", "SFP+1", "", "dac", "C-A01-03", 2, "up", "business", "20", ""},

		// A02 K8s 计算节点
		{"H3C-S6800-TOR-B", "SFP+2", "K8s-Worker-01", "SFP+1", "", "dac", "C-A02-01", 2, "up", "business", "20", ""},
		{"H3C-S6800-TOR-B", "SFP+3", "K8s-Worker-02", "SFP+1", "", "dac", "C-A02-02", 2, "up", "business", "20", ""},
		{"H3C-S6800-TOR-B", "SFP+4", "K8s-Worker-03", "SFP+1", "", "dac", "C-A02-03", 2, "up", "business", "20", ""},
		{"H3C-S6800-TOR-B", "SFP+5", "K8s-Worker-04", "SFP+1", "", "dac", "C-A02-04", 3, "up", "business", "20", ""},
		{"H3C-S6800-TOR-B", "SFP+6", "K8s-Worker-05", "SFP+1", "", "dac", "C-A02-05", 3, "up", "business", "20", ""},

		// A03 计算 + AI（双上联）
		{"Centec-V580-TOR-C", "SFP+2", "K8s-Worker-06", "SFP+1", "", "om3", "C-A03-01", 2, "up", "business", "20", ""},
		{"Centec-V580-TOR-C", "SFP+3", "K8s-Worker-07", "SFP+1", "", "om3", "C-A03-02", 2, "up", "business", "20", ""},
		{"Centec-V580-TOR-C", "SFP+4", "K8s-Worker-08", "SFP+1", "", "om3", "C-A03-03", 2, "up", "business", "20", ""},
		{"Centec-V580-TOR-C", "SFP+5", "AI-Train-01", "SFP28-1", "", "om4", "C-AI-01A", 3, "up", "business", "20", "AI 训练高速通道 A"},
		{"Centec-V580-TOR-C", "SFP+6", "AI-Train-01", "SFP28-2", "", "om4", "C-AI-01B", 3, "up", "business", "20", "AI 训练高速通道 B"},

		// B01 / B02 Ceph 集群与虚拟化（含 fault 链路）
		{"H3C-S6800-TOR-D", "SFP+2", "Ceph-MON-01", "SFP+1", "", "om3", "C-B01-01", 8, "up", "business", "20", ""},
		{"H3C-S6800-TOR-D", "SFP+3", "Ceph-OSD-01", "SFP+1", "", "om3", "C-B01-02", 2, "up", "business", "20", ""},
		{"H3C-S6800-TOR-D", "SFP+4", "Ceph-OSD-02", "SFP+1", "", "om3", "C-B01-03", 2, "up", "business", "20", ""},
		{"H3C-S6800-TOR-D", "SFP+5", "Ceph-OSD-03", "SFP+1", "", "om3", "C-B01-04", 3, "up", "business", "20", ""},
		{"H3C-S6800-TOR-D", "SFP+6", "VM-Host-02", "SFP+1", "", "om4", "C-B03-02", 6, "up", "business", "20", ""},
		{"Centec-V580-TOR-E", "SFP+2", "Ceph-OSD-04", "SFP+1", "", "om3", "C-B02-01", 2, "up", "business", "20", ""},
		{"Centec-V580-TOR-E", "SFP+3", "Ceph-OSD-05", "SFP+1", "", "om3", "C-B02-02", 2, "fault", "business", "20", "离线告警节点，光链路故障"},
		{"Centec-V580-TOR-E", "SFP+4", "Backup-Server-01", "SFP+1", "", "om3", "C-B02-03", 3, "up", "business", "20", ""},
		{"Centec-V580-TOR-E", "SFP+5", "VM-Host-01", "SFP+1", "", "om4", "C-B03-01", 5, "up", "business", "20", ""},

		// SAN 存储网络（storage 平面，双活冗余）
		{"Brocade-G620-SAN-A", "FC1", "Brocade-G620-SAN-B", "FC1", "", "om4", "C-SAN-ISL", 10, "up", "storage", "", "SAN Fabric ISL"},
		{"Brocade-G620-SAN-A", "FC2", "MacrosSAN-Head-A", "FC1", "", "om4", "C-SAN-HA1", 3, "up", "storage", "", "MacrosSAN-Head-A Fabric-A"},
		{"Brocade-G620-SAN-B", "FC2", "MacrosSAN-Head-A", "FC2", "", "om4", "C-SAN-HA2", 10, "up", "storage", "", "MacrosSAN-Head-A Fabric-B"},
		{"Brocade-G620-SAN-A", "FC3", "MacrosSAN-Head-B", "FC1", "", "om4", "C-SAN-HB1", 3, "up", "storage", "", "MacrosSAN-Head-B Fabric-A"},
		{"Brocade-G620-SAN-B", "FC3", "MacrosSAN-Head-B", "FC2", "", "om4", "C-SAN-HB2", 10, "up", "storage", "", "MacrosSAN-Head-B Fabric-B"},
		{"MacrosSAN-Head-A", "SAS-1", "MacrosSAN-Expand-01", "SAS-1", "", "dac", "C-SAN-EXP1", 8, "up", "storage", "", "扩展柜通道 A"},
		{"MacrosSAN-Head-B", "SAS-1", "MacrosSAN-Expand-01", "SAS-2", "", "dac", "C-SAN-EXP2", 8, "up", "storage", "", "扩展柜通道 B"},
		{"Brocade-G620-SAN-A", "FC4", "VM-Host-01", "FC1", "", "om4", "C-SAN-VM1", 10, "up", "storage", "", "VM-Host-01 FC 存储"},
		{"Brocade-G620-SAN-B", "FC4", "VM-Host-02", "FC1", "", "om4", "C-SAN-VM2", 3, "up", "storage", "", "VM-Host-02 FC 存储"},

		// 带外管理与动环（mgmt & bmc 平面）
		{"H3C-S5560-Access", "GE1", "UPS-Monitor-01", "GE1", "", "cat6", "C-MGMT-01", 2, "up", "mgmt", "10", "动环监控接入"},
		{"H3C-S5560-Access", "GE2", "H3C-S6800-Core-A", "MGMT", "", "cat6", "C-MGMT-02", 15, "up", "mgmt", "10", "核心交换机带外管理"},
		{"H3C-S5560-Access", "GE3", "K8s-Master-01", "BMC", "", "cat6", "C-BMC-01", 15, "up", "bmc", "172", "K8s-Master-01 BMC 带外"},
		{"H3C-S5560-Access", "GE4", "AI-Train-01", "BMC", "", "cat6", "C-BMC-02", 12, "up", "bmc", "172", "AI-Train-01 BMC 带外"},
	}

	for _, ls := range linksToSeed {
		aPortID, okA := portCache[ls.aDev+"::"+ls.aPort]
		if !okA {
			continue
		}
		var bPortID *int64
		if ls.bDev != "" {
			bid, okB := portCache[ls.bDev+"::"+ls.bPort]
			if !okB {
				continue
			}
			bPortID = &bid
		}
		var lenPtr *float64
		if ls.lengthM > 0 {
			v := ls.lengthM
			lenPtr = &v
		}
		if _, err := tx.Exec(`
			INSERT INTO port_links (a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, network_plane, vlan, note, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			aPortID, bPortID, ls.bExternal, ls.cableKind, ls.cableLabel, lenPtr, ls.status, ls.plane, ls.vlan, ls.note, now, now); err != nil {
			return
		}
	}

	if _, err := tx.Exec("INSERT INTO app_meta (key, value) VALUES ('demo_links_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"); err != nil {
		return
	}
	_ = tx.Commit()
}

// seedPortTemplates 预置常见设备的端口模板（幂等，已存在则跳过）
func seedPortTemplates(db *sql.DB) error {
	type tpl struct {
		deviceType string
		pattern    string
		kind       string
		speed      int
		media      string
		qty        int
		seqStart   int
	}
	templates := []tpl{
		// 服务器：2 个 1G 电口 + 2 个 10G 光口
		{"server", "GE{n}", "rj45", 1000, "copper", 2, 1},
		{"server", "SFP+{n}", "sfp_plus", 10000, "fiber", 2, 3},
		// 交换机：24 个 1G 电口 + 4 个 10G 光口
		{"switch", "GE{n}", "rj45", 1000, "copper", 24, 1},
		{"switch", "SFP+{n}", "sfp_plus", 10000, "fiber", 4, 25},
		// 存储：4 个 25G 光口
		{"storage", "SFP28{n}", "sfp28", 25000, "fiber", 4, 1},
		// 其他：2 个 1G 电口
		{"other", "GE{n}", "rj45", 1000, "copper", 2, 1},
	}
	for _, t := range templates {
		_, err := db.Exec(`INSERT INTO device_port_templates (device_type, name_pattern, kind, speed_mbps, media, qty, seq_start)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(device_type, name_pattern, kind, speed_mbps) DO NOTHING`,
			t.deviceType, t.pattern, t.kind, t.speed, t.media, t.qty, t.seqStart)
		if err != nil {
			return err
		}
	}
	return nil
}
