package db

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func getTableColumns(t *testing.T, db *sql.DB, table string) map[string]struct {
	notNull int
	colType string
} {
	t.Helper()
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		t.Fatalf("PRAGMA table_info(%s): %v", table, err)
	}
	defer rows.Close()

	res := make(map[string]struct {
		notNull int
		colType string
	})
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			t.Fatalf("scan table_info(%s): %v", table, err)
		}
		res[name] = struct {
			notNull int
			colType string
		}{notNull: notnull, colType: ctype}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows err table_info(%s): %v", table, err)
	}
	return res
}

func getTableIndexes(t *testing.T, db *sql.DB, table string) map[string]bool {
	t.Helper()
	rows, err := db.Query("PRAGMA index_list(" + table + ")")
	if err != nil {
		t.Fatalf("PRAGMA index_list(%s): %v", table, err)
	}
	defer rows.Close()

	res := make(map[string]bool)
	for rows.Next() {
		var seq int
		var name string
		var unique int
		var origin string
		var partial int
		if err := rows.Scan(&seq, &name, &unique, &origin, &partial); err != nil {
			t.Fatalf("scan index_list(%s): %v", table, err)
		}
		res[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows err index_list(%s): %v", table, err)
	}
	return res
}

func assertForeignKeyCheckClean(t *testing.T, db *sql.DB) {
	t.Helper()
	rows, err := db.Query("PRAGMA foreign_key_check")
	if err != nil {
		t.Fatalf("PRAGMA foreign_key_check: %v", err)
	}
	defer rows.Close()

	count := 0
	for rows.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var fkid int
		_ = rows.Scan(&table, &rowid, &parent, &fkid)
		t.Errorf("foreign_key_check violation: table=%s rowid=%v parent=%s fkid=%d", table, rowid, parent, fkid)
		count++
	}
	if count > 0 {
		t.Fatalf("expected 0 foreign_key_check violations, got %d", count)
	}
}

func assertForeignKeysEnabled(t *testing.T, db *sql.DB) {
	t.Helper()
	var fk int
	if err := db.QueryRow("PRAGMA foreign_keys").Scan(&fk); err != nil {
		t.Fatalf("PRAGMA foreign_keys: %v", err)
	}
	if fk != 1 {
		t.Fatalf("expected PRAGMA foreign_keys = 1, got %d", fk)
	}
}

func TestInitDBFresh(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "fresh.db")
	db, err := InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB(fresh) failed: %v", err)
	}
	defer db.Close()

	assertForeignKeysEnabled(t, db)
	assertForeignKeyCheckClean(t, db)

	// Verify devices columns and rack_id nullability
	devCols := getTableColumns(t, db, "devices")
	rackCol, ok := devCols["rack_id"]
	if !ok {
		t.Fatalf("devices.rack_id column missing")
	}
	if rackCol.notNull != 0 {
		t.Fatalf("devices.rack_id notnull = %d, want 0 (nullable)", rackCol.notNull)
	}
	for _, col := range []string{
		"rear_layout", "mount_status", "unmounted_at", "unmount_note",
		"origin_rack_id", "origin_rack_code", "origin_row_name", "origin_start_u",
		"estimated_power_watts", "power_display_mode",
	} {
		if _, ok := devCols[col]; !ok {
			t.Errorf("devices missing expected column %q", col)
		}
	}

	var devDDL string
	if err := db.QueryRow("SELECT sql FROM sqlite_master WHERE type='table' AND name='devices'").Scan(&devDDL); err != nil {
		t.Fatalf("query devices DDL: %v", err)
	}
	upperDDL := strings.ToUpper(devDDL)
	if !strings.Contains(upperDDL, "ON DELETE SET NULL") {
		t.Fatalf("devices DDL should contain ON DELETE SET NULL, got: %s", devDDL)
	}
	if strings.Contains(upperDDL, "ON DELETE CASCADE") {
		t.Fatalf("devices DDL must not contain ON DELETE CASCADE, got: %s", devDDL)
	}

	// Verify all 6 indexes on devices
	devIdxs := getTableIndexes(t, db, "devices")
	for _, idx := range []string{
		"idx_devices_rack_id",
		"idx_devices_mgmt_ip",
		"idx_devices_bmc_ip",
		"idx_devices_asset_tag",
		"idx_devices_sp_b_ip",
		"idx_devices_mount_status",
	} {
		if !devIdxs[idx] {
			t.Errorf("devices missing index %q", idx)
		}
	}

	// Verify device_telemetry new columns
	telCols := getTableColumns(t, db, "device_telemetry")
	for _, col := range []string{
		"power_watts", "power_avg_watts", "power_peak_watts",
		"power_capacity_watts", "power_supplies_json", "svi_ips_json",
	} {
		if _, ok := telCols[col]; !ok {
			t.Errorf("device_telemetry missing column %q", col)
		}
	}

	// Verify device_bond_groups table and index
	bondCols := getTableColumns(t, db, "device_bond_groups")
	for _, col := range []string{
		"id", "device_id", "name", "kind", "mode", "mlag_id",
		"link_status", "speed_mbps", "ip_addrs_json", "members_json",
		"active_slave", "source", "note", "created_at", "updated_at",
	} {
		if _, ok := bondCols[col]; !ok {
			t.Errorf("device_bond_groups missing column %q", col)
		}
	}
	bondIdxs := getTableIndexes(t, db, "device_bond_groups")
	if !bondIdxs["idx_device_bond_groups_device"] {
		t.Errorf("device_bond_groups missing index idx_device_bond_groups_device")
	}

	// Verify device_ports new columns and index
	portCols := getTableColumns(t, db, "device_ports")
	for _, col := range []string{"slot", "ip_addrs_json", "bond_group_id"} {
		if _, ok := portCols[col]; !ok {
			t.Errorf("device_ports missing column %q", col)
		}
	}
	portIdxs := getTableIndexes(t, db, "device_ports")
	if !portIdxs["idx_device_ports_bond_group"] {
		t.Errorf("device_ports missing index idx_device_ports_bond_group")
	}
}

func TestMigrateLegacyDBForMountPowerAndBond(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy.db")

	// Step 1: Manually construct a legacy database matching the OLD schema
	rawDB, err := sql.Open("sqlite", dbPath+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatalf("open legacy sqlite: %v", err)
	}
	legacySchema := `
	CREATE TABLE users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT UNIQUE NOT NULL,
		password_hash TEXT NOT NULL,
		role TEXT NOT NULL DEFAULT 'viewer',
		enabled INTEGER NOT NULL DEFAULT 1,
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE room_rows (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		sort_order INTEGER NOT NULL DEFAULT 0,
		rack_count INTEGER NOT NULL DEFAULT 0,
		default_u_height INTEGER NOT NULL DEFAULT 42,
		aisle_direction TEXT NOT NULL DEFAULT 'cold',
		prefix TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE racks (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		row_id INTEGER NOT NULL REFERENCES room_rows(id) ON DELETE CASCADE,
		col_index INTEGER NOT NULL,
		code TEXT NOT NULL UNIQUE,
		name TEXT NOT NULL,
		total_u INTEGER NOT NULL DEFAULT 42,
		description TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE devices (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
		start_u INTEGER NOT NULL,
		u_height INTEGER NOT NULL DEFAULT 1,
		type TEXT NOT NULL DEFAULT 'server',
		sub_brand TEXT NOT NULL DEFAULT 'other',
		name TEXT NOT NULL,
		hostname TEXT NOT NULL DEFAULT '',
		asset_tag TEXT NOT NULL DEFAULT '',
		vendor TEXT NOT NULL DEFAULT '',
		model TEXT NOT NULL DEFAULT '',
		serial_number TEXT NOT NULL DEFAULT '',
		mgmt_ip TEXT NOT NULL DEFAULT '',
		bmc_ip TEXT NOT NULL DEFAULT '',
		notes TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE device_credentials (
		device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
		bmc_protocol TEXT NOT NULL DEFAULT 'redfish',
		bmc_port INTEGER NOT NULL DEFAULT 443,
		bmc_user TEXT NOT NULL DEFAULT '',
		bmc_password_enc TEXT NOT NULL DEFAULT '',
		bmc_insecure_tls INTEGER NOT NULL DEFAULT 1,
		ssh_port INTEGER NOT NULL DEFAULT 22,
		ssh_user TEXT NOT NULL DEFAULT 'root',
		ssh_auth_type TEXT NOT NULL DEFAULT 'password',
		ssh_secret_enc TEXT NOT NULL DEFAULT ''
	);
	CREATE TABLE device_telemetry (
		device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
		online_status TEXT NOT NULL DEFAULT 'unknown',
		power_state TEXT NOT NULL DEFAULT 'unknown',
		health_status TEXT NOT NULL DEFAULT 'unknown',
		max_temp_c REAL,
		inlet_temp_c REAL,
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
	CREATE TABLE tags (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE,
		color TEXT NOT NULL DEFAULT '#38bdf8',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE device_tags (
		device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
		tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
		PRIMARY KEY (device_id, tag_id)
	);
	CREATE TABLE device_ports (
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
		link_status TEXT NOT NULL DEFAULT 'unknown',
		note TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL,
		UNIQUE(device_id, name)
	);
	CREATE TABLE port_links (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		a_port_id INTEGER NOT NULL REFERENCES device_ports(id) ON DELETE CASCADE,
		b_port_id INTEGER REFERENCES device_ports(id) ON DELETE CASCADE,
		b_external TEXT NOT NULL DEFAULT '',
		cable_kind TEXT NOT NULL DEFAULT 'other',
		cable_label TEXT NOT NULL DEFAULT '',
		length_m REAL,
		status TEXT NOT NULL DEFAULT 'up',
		note TEXT NOT NULL DEFAULT '',
		created_at DATETIME NOT NULL,
		updated_at DATETIME NOT NULL
	);
	CREATE TABLE app_meta (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL DEFAULT ''
	);
	`
	if _, err := rawDB.Exec(legacySchema); err != nil {
		t.Fatalf("create legacy schema: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	// Prevent demo seed from adding unrelated rows
	if _, err := rawDB.Exec("INSERT INTO app_meta (key, value) VALUES ('demo_seed_v1', 'skip'), ('demo_links_v1', 'skip')"); err != nil {
		t.Fatalf("insert meta: %v", err)
	}
	if _, err := rawDB.Exec("INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at) VALUES ('admin', 'hash', 'admin', 1, ?, ?)", now, now); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	res, err := rawDB.Exec("INSERT INTO room_rows (name, sort_order, rack_count, default_u_height, aisle_direction, prefix, created_at, updated_at) VALUES ('A排', 1, 2, 42, 'cold', 'A', ?, ?)", now, now)
	if err != nil {
		t.Fatalf("insert row: %v", err)
	}
	rowID, _ := res.LastInsertId()

	res, err = rawDB.Exec("INSERT INTO racks (row_id, col_index, code, name, total_u, description, created_at, updated_at) VALUES (?, 1, 'A01', 'A排-01', 42, '', ?, ?)", rowID, now, now)
	if err != nil {
		t.Fatalf("insert rack A01: %v", err)
	}
	rack1ID, _ := res.LastInsertId()

	res, err = rawDB.Exec("INSERT INTO racks (row_id, col_index, code, name, total_u, description, created_at, updated_at) VALUES (?, 2, 'A02', 'A排-02', 42, '', ?, ?)", rowID, now, now)
	if err != nil {
		t.Fatalf("insert rack A02: %v", err)
	}
	rack2ID, _ := res.LastInsertId()

	res, err = rawDB.Exec(`INSERT INTO devices (rack_id, start_u, u_height, type, sub_brand, name, hostname, asset_tag, vendor, model, serial_number, mgmt_ip, bmc_ip, notes, created_at, updated_at)
		VALUES (?, 10, 2, 'server', 'inspur_m6', 'Srv-01', 'srv-01', 'ZC-001', '浪潮', 'NF5280M6', 'SN001', '10.0.0.11', '172.16.0.11', 'legacy server', ?, ?)`,
		rack1ID, now, now)
	if err != nil {
		t.Fatalf("insert dev1: %v", err)
	}
	dev1ID, _ := res.LastInsertId()

	res, err = rawDB.Exec(`INSERT INTO devices (rack_id, start_u, u_height, type, sub_brand, name, hostname, asset_tag, vendor, model, serial_number, mgmt_ip, bmc_ip, notes, created_at, updated_at)
		VALUES (?, 42, 1, 'switch', 'h3c', 'Sw-01', 'sw-01', 'ZC-002', '华三', 'S6800', 'SN002', '10.0.0.2', '', 'legacy switch', ?, ?)`,
		rack2ID, now, now)
	if err != nil {
		t.Fatalf("insert dev2: %v", err)
	}
	dev2ID, _ := res.LastInsertId()

	if _, err := rawDB.Exec(`INSERT INTO device_credentials (device_id, bmc_user, ssh_user) VALUES (?, 'admin', 'root')`, dev1ID); err != nil {
		t.Fatalf("insert cred: %v", err)
	}
	if _, err := rawDB.Exec(`INSERT INTO device_telemetry (device_id, online_status, power_state, health_status, max_temp_c) VALUES (?, 'online', 'on', 'ok', 48.5)`, dev1ID); err != nil {
		t.Fatalf("insert telemetry: %v", err)
	}
	res, err = rawDB.Exec(`INSERT INTO tags (name, color, created_at, updated_at) VALUES ('prod', '#22c55e', ?, ?)`, now, now)
	if err != nil {
		t.Fatalf("insert tag: %v", err)
	}
	tagID, _ := res.LastInsertId()
	if _, err := rawDB.Exec(`INSERT INTO device_tags (device_id, tag_id) VALUES (?, ?)`, dev1ID, tagID); err != nil {
		t.Fatalf("insert device_tag: %v", err)
	}
	res, err = rawDB.Exec(`INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, link_status, created_at, updated_at) VALUES (?, 'eth0', 'sfp_plus', 10000, 'fiber', 1, 'manual', 'up', ?, ?)`, dev1ID, now, now)
	if err != nil {
		t.Fatalf("insert port1: %v", err)
	}
	port1ID, _ := res.LastInsertId()
	res, err = rawDB.Exec(`INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, link_status, created_at, updated_at) VALUES (?, 'SFP+1', 'sfp_plus', 10000, 'fiber', 1, 'manual', 'up', ?, ?)`, dev2ID, now, now)
	if err != nil {
		t.Fatalf("insert port2: %v", err)
	}
	port2ID, _ := res.LastInsertId()
	res, err = rawDB.Exec(`INSERT INTO port_links (a_port_id, b_port_id, cable_kind, cable_label, status, created_at, updated_at) VALUES (?, ?, 'om4', 'LBL-01', 'up', ?, ?)`, port1ID, port2ID, now, now)
	if err != nil {
		t.Fatalf("insert port_link: %v", err)
	}
	linkID, _ := res.LastInsertId()

	if err := rawDB.Close(); err != nil {
		t.Fatalf("close raw legacy db: %v", err)
	}

	// Step 2: Run InitDB to trigger migration
	db, err := InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB(legacy) failed: %v", err)
	}

	// Assertion 1: All existing rows and child rows are preserved
	var name, mountStatus, powerMode string
	var gotRackID sql.NullInt64
	if err := db.QueryRow("SELECT name, rack_id, mount_status, power_display_mode FROM devices WHERE id = ?", dev1ID).
		Scan(&name, &gotRackID, &mountStatus, &powerMode); err != nil {
		t.Fatalf("query migrated dev1: %v", err)
	}
	if name != "Srv-01" || !gotRackID.Valid || gotRackID.Int64 != rack1ID || mountStatus != "mounted" || powerMode != "auto" {
		t.Fatalf("unexpected migrated dev1: name=%q rack_id=%v mount_status=%q power_mode=%q", name, gotRackID, mountStatus, powerMode)
	}

	var bmcUser string
	if err := db.QueryRow("SELECT bmc_user FROM device_credentials WHERE device_id = ?", dev1ID).Scan(&bmcUser); err != nil || bmcUser != "admin" {
		t.Fatalf("device_credentials not preserved: user=%q err=%v", bmcUser, err)
	}
	var maxTemp float64
	if err := db.QueryRow("SELECT max_temp_c FROM device_telemetry WHERE device_id = ?", dev1ID).Scan(&maxTemp); err != nil || maxTemp != 48.5 {
		t.Fatalf("device_telemetry not preserved: temp=%v err=%v", maxTemp, err)
	}
	var tagCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM device_tags WHERE device_id = ? AND tag_id = ?", dev1ID, tagID).Scan(&tagCount); err != nil || tagCount != 1 {
		t.Fatalf("device_tags not preserved: count=%d err=%v", tagCount, err)
	}
	var portName string
	if err := db.QueryRow("SELECT name FROM device_ports WHERE id = ?", port1ID).Scan(&portName); err != nil || portName != "eth0" {
		t.Fatalf("device_ports not preserved: name=%q err=%v", portName, err)
	}
	var cableLabel string
	if err := db.QueryRow("SELECT cable_label FROM port_links WHERE id = ?", linkID).Scan(&cableLabel); err != nil || cableLabel != "LBL-01" {
		t.Fatalf("port_links not preserved: label=%q err=%v", cableLabel, err)
	}

	// Assertion 2: devices.rack_id is nullable (notnull == 0) and ON DELETE SET NULL
	devCols := getTableColumns(t, db, "devices")
	if devCols["rack_id"].notNull != 0 {
		t.Fatalf("migrated devices.rack_id notnull = %d, want 0", devCols["rack_id"].notNull)
	}
	var devDDL string
	if err := db.QueryRow("SELECT sql FROM sqlite_master WHERE type='table' AND name='devices'").Scan(&devDDL); err != nil {
		t.Fatalf("query migrated devices DDL: %v", err)
	}
	if !strings.Contains(strings.ToUpper(devDDL), "ON DELETE SET NULL") || strings.Contains(strings.ToUpper(devDDL), "ON DELETE CASCADE") {
		t.Fatalf("unexpected migrated devices DDL: %s", devDDL)
	}

	// Assertion 3: Child table FK definitions STILL reference devices (NOT devices_old / devices_new)
	for _, child := range []string{"device_ports", "device_telemetry", "device_credentials", "device_tags", "device_bond_groups"} {
		var childDDL string
		if err := db.QueryRow("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", child).Scan(&childDDL); err != nil {
			t.Fatalf("query %s DDL: %v", child, err)
		}
		lower := strings.ToLower(childDDL)
		if strings.Contains(lower, "devices_old") || strings.Contains(lower, "devices_new") {
			t.Fatalf("child table %s FK was rewritten to temporary table: %s", child, childDDL)
		}
		if !strings.Contains(lower, "references devices(id)") {
			t.Fatalf("child table %s DDL does not reference devices(id): %s", child, childDDL)
		}
	}

	// Assertion 4: All 6 indexes on devices + new bond indexes exist
	devIdxs := getTableIndexes(t, db, "devices")
	for _, idx := range []string{
		"idx_devices_rack_id",
		"idx_devices_mgmt_ip",
		"idx_devices_bmc_ip",
		"idx_devices_asset_tag",
		"idx_devices_sp_b_ip",
		"idx_devices_mount_status",
	} {
		if !devIdxs[idx] {
			t.Errorf("migrated devices missing index %q", idx)
		}
	}
	if !getTableIndexes(t, db, "device_bond_groups")["idx_device_bond_groups_device"] {
		t.Errorf("missing idx_device_bond_groups_device")
	}
	if !getTableIndexes(t, db, "device_ports")["idx_device_ports_bond_group"] {
		t.Errorf("missing idx_device_ports_bond_group")
	}

	// Assertion 5: PRAGMA foreign_keys = 1 and PRAGMA foreign_key_check = 0 rows
	assertForeignKeysEnabled(t, db)
	assertForeignKeyCheckClean(t, db)

	// Assertion 6: Setting rack_id = NULL works, and deleting a rack sets device.rack_id = NULL (ON DELETE SET NULL) instead of deleting the device
	if _, err := db.Exec("UPDATE devices SET rack_id = NULL, start_u = 0, mount_status = 'unmounted', origin_rack_code = 'A01', origin_start_u = 10 WHERE id = ?", dev1ID); err != nil {
		t.Fatalf("update dev1 to unmounted with NULL rack_id failed: %v", err)
	}
	if _, err := db.Exec("DELETE FROM racks WHERE id = ?", rack1ID); err != nil {
		t.Fatalf("delete rack1 (A01) failed: %v", err)
	}
	// Deleting rack2 (A02) which dev2 still references must SET NULL rather than cascade delete dev2
	if _, err := db.Exec("DELETE FROM racks WHERE id = ?", rack2ID); err != nil {
		t.Fatalf("delete rack2 (A02) failed: %v", err)
	}
	var dev2RackID sql.NullInt64
	var dev2Name string
	if err := db.QueryRow("SELECT name, rack_id FROM devices WHERE id = ?", dev2ID).Scan(&dev2Name, &dev2RackID); err != nil {
		t.Fatalf("dev2 should survive rack deletion with ON DELETE SET NULL, got err: %v", err)
	}
	if dev2Name != "Sw-01" || dev2RackID.Valid {
		t.Fatalf("expected dev2 rack_id to be NULL after rack deletion, got name=%q rack_id=%v", dev2Name, dev2RackID)
	}
	// Verify dev1 still exists too
	var dev1Count int
	if err := db.QueryRow("SELECT COUNT(*) FROM devices WHERE id = ?", dev1ID).Scan(&dev1Count); err != nil || dev1Count != 1 {
		t.Fatalf("dev1 should still exist after rack1 deletion, count=%d err=%v", dev1Count, err)
	}

	// Verify bond_group FK + ON DELETE SET NULL on device_ports
	bRes, err := db.Exec(`INSERT INTO device_bond_groups (device_id, name, kind, mode, link_status, speed_mbps, created_at, updated_at)
		VALUES (?, 'bond0', 'bond', '802.3ad', 'up', 20000, ?, ?)`, dev1ID, now, now)
	if err != nil {
		t.Fatalf("insert bond group: %v", err)
	}
	bondID, _ := bRes.LastInsertId()
	if _, err := db.Exec("UPDATE device_ports SET bond_group_id = ? WHERE id = ?", bondID, port1ID); err != nil {
		t.Fatalf("assign bond_group_id on device_ports: %v", err)
	}
	if _, err := db.Exec("DELETE FROM device_bond_groups WHERE id = ?", bondID); err != nil {
		t.Fatalf("delete bond group: %v", err)
	}
	var gotBondID sql.NullInt64
	if err := db.QueryRow("SELECT bond_group_id FROM device_ports WHERE id = ?", port1ID).Scan(&gotBondID); err != nil || gotBondID.Valid {
		t.Fatalf("expected device_ports.bond_group_id to be NULL after bond delete, got %v (err=%v)", gotBondID, err)
	}
	assertForeignKeyCheckClean(t, db)

	if err := db.Close(); err != nil {
		t.Fatalf("close migrated db: %v", err)
	}

	// Assertion 7: Re-running InitDB a second time is completely idempotent
	db2, err := InitDB(dbPath)
	if err != nil {
		t.Fatalf("second InitDB(legacy) failed: %v", err)
	}
	defer db2.Close()

	assertForeignKeysEnabled(t, db2)
	assertForeignKeyCheckClean(t, db2)
	var totalDevs int
	if err := db2.QueryRow("SELECT COUNT(*) FROM devices").Scan(&totalDevs); err != nil || totalDevs != 2 {
		t.Fatalf("expected 2 devices preserved across idempotent InitDB, got %d (err=%v)", totalDevs, err)
	}
}
