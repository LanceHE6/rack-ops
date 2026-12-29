package repository

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/LanceHE6/rackops/internal/model"
)

func parsePortIPs(raw string) []model.PortIPAddress {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	var ips []model.PortIPAddress
	if err := json.Unmarshal([]byte(s), &ips); err != nil || len(ips) == 0 {
		return nil
	}
	return ips
}

func marshalPortIPs(ips []model.PortIPAddress) string {
	if len(ips) == 0 {
		return ""
	}
	b, err := json.Marshal(ips)
	if err != nil {
		return ""
	}
	return string(b)
}

func parseStringSlice(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(s), &out); err != nil || len(out) == 0 {
		return nil
	}
	return out
}

func marshalStringSlice(list []string) string {
	if len(list) == 0 {
		return ""
	}
	b, err := json.Marshal(list)
	if err != nil {
		return ""
	}
	return string(b)
}

func buildPortBondBrief(
	id sql.NullInt64,
	name, kind, mode, mlagID, linkStatus sql.NullString,
	speed sql.NullInt64,
) *model.PortBondBrief {
	if !id.Valid {
		return nil
	}
	return &model.PortBondBrief{
		ID:         id.Int64,
		Name:       name.String,
		Kind:       kind.String,
		Mode:       mode.String,
		MlagID:     mlagID.String,
		LinkStatus: linkStatus.String,
		SpeedMbps:  int(speed.Int64),
	}
}

// ---------- 端口 ----------

const portSelectCols = `p.id, p.device_id, p.name, p.kind, p.speed_mbps, p.media, p.seq, p.source,
	p.mac, p.adapter, COALESCE(p.slot, ''), p.link_status, p.note,
	COALESCE(p.ip_addrs_json, ''), p.bond_group_id,
	p.created_at, p.updated_at`

// ListPortsByDevice 返回设备端口及每个端口上的链路与聚合组信息（对端可能是库内端口或外部端点）
func (r *Repository) ListPortsByDevice(deviceID int64) ([]model.DevicePort, error) {
	rows, err := r.db.Query(`
		SELECT `+portSelectCols+`,
		       bg.id, bg.name, bg.kind, bg.mode, COALESCE(bg.mlag_id, ''), bg.link_status, bg.speed_mbps,
		       l.id, l.status, l.cable_kind, l.cable_label, l.length_m, COALESCE(l.network_plane, ''), COALESCE(l.vlan, ''), l.note,
		       peer.id, peer.name, pd.id, pd.name, pr.id, pr.code, pr.name,
		       CASE WHEN l.a_port_id = p.id THEN l.b_external ELSE '' END
		FROM device_ports p
		LEFT JOIN device_bond_groups bg ON bg.id = p.bond_group_id
		LEFT JOIN port_links l ON l.status <> 'fault' AND (l.a_port_id = p.id OR l.b_port_id = p.id)
		LEFT JOIN device_ports peer ON peer.id = CASE WHEN l.a_port_id = p.id THEN l.b_port_id ELSE l.a_port_id END
		LEFT JOIN devices pd ON pd.id = peer.device_id
		LEFT JOIN racks pr ON pr.id = pd.rack_id
		WHERE p.device_id = ?
		ORDER BY p.seq ASC, p.name ASC`, deviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.DevicePort{}
	for rows.Next() {
		var p model.DevicePort
		var ipAddrsJSON string
		var bondGroupID, bgID, bgSpeed sql.NullInt64
		var bgName, bgKind, bgMode, bgMlagID, bgLinkStatus sql.NullString
		var linkID, peerPortID, peerDevID sql.NullInt64
		var peerRackID sql.NullInt64
		var status, cableKind, cableLabel, netPlane, vlan, note, peerPortName, peerDevName, peerRackCode, peerRackName, peerExternal sql.NullString
		var lengthM sql.NullFloat64
		if err := rows.Scan(
			&p.ID, &p.DeviceID, &p.Name, &p.Kind, &p.SpeedMbps, &p.Media, &p.Seq, &p.Source,
			&p.Mac, &p.Adapter, &p.Slot, &p.LinkStatus, &p.Note,
			&ipAddrsJSON, &bondGroupID,
			&p.CreatedAt, &p.UpdatedAt,
			&bgID, &bgName, &bgKind, &bgMode, &bgMlagID, &bgLinkStatus, &bgSpeed,
			&linkID, &status, &cableKind, &cableLabel, &lengthM, &netPlane, &vlan, &note,
			&peerPortID, &peerPortName, &peerDevID, &peerDevName, &peerRackID, &peerRackCode, &peerRackName, &peerExternal,
		); err != nil {
			return nil, err
		}
		p.IPAddresses = parsePortIPs(ipAddrsJSON)
		if bondGroupID.Valid {
			id := bondGroupID.Int64
			p.BondGroupID = &id
		}
		p.BondGroup = buildPortBondBrief(bgID, bgName, bgKind, bgMode, bgMlagID, bgLinkStatus, bgSpeed)
		if linkID.Valid {
			v := &model.PortLinkView{
				ID:             linkID.Int64,
				Status:         status.String,
				CableKind:      cableKind.String,
				CableLabel:     cableLabel.String,
				NetworkPlane:   netPlane.String,
				VLAN:           vlan.String,
				Note:           note.String,
				PeerPortName:   peerPortName.String,
				PeerDeviceName: peerDevName.String,
				PeerRackCode:   peerRackCode.String,
				PeerRackName:   peerRackName.String,
				PeerExternal:   peerExternal.String,
			}
			if peerPortID.Valid {
				id := peerPortID.Int64
				v.PeerPortID = &id
			}
			if peerDevID.Valid {
				id := peerDevID.Int64
				v.PeerDeviceID = &id
			}
			if peerRackID.Valid {
				id := peerRackID.Int64
				v.PeerRackID = &id
			}
			if lengthM.Valid {
				m := lengthM.Float64
				v.LengthM = &m
			}
			p.Link = v
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (r *Repository) GetPort(id int64) (*model.DevicePort, error) {
	p := &model.DevicePort{}
	var ipAddrsJSON string
	var bondGroupID, bgID, bgSpeed sql.NullInt64
	var bgName, bgKind, bgMode, bgMlagID, bgLinkStatus sql.NullString
	err := r.db.QueryRow(`
		SELECT `+portSelectCols+`,
		       bg.id, bg.name, bg.kind, bg.mode, COALESCE(bg.mlag_id, ''), bg.link_status, bg.speed_mbps
		FROM device_ports p
		LEFT JOIN device_bond_groups bg ON bg.id = p.bond_group_id
		WHERE p.id = ?`, id).
		Scan(&p.ID, &p.DeviceID, &p.Name, &p.Kind, &p.SpeedMbps, &p.Media, &p.Seq, &p.Source,
			&p.Mac, &p.Adapter, &p.Slot, &p.LinkStatus, &p.Note,
			&ipAddrsJSON, &bondGroupID,
			&p.CreatedAt, &p.UpdatedAt,
			&bgID, &bgName, &bgKind, &bgMode, &bgMlagID, &bgLinkStatus, &bgSpeed)
	if err != nil {
		return nil, err
	}
	p.IPAddresses = parsePortIPs(ipAddrsJSON)
	if bondGroupID.Valid {
		bid := bondGroupID.Int64
		p.BondGroupID = &bid
	}
	p.BondGroup = buildPortBondBrief(bgID, bgName, bgKind, bgMode, bgMlagID, bgLinkStatus, bgSpeed)
	return p, nil
}

// ListBondGroupsByDevice 返回设备的全部端口聚合组（无记录时返回空切片）
func (r *Repository) ListBondGroupsByDevice(deviceID int64) ([]model.DeviceBondGroup, error) {
	rows, err := r.db.Query(`
		SELECT id, device_id, name, kind, mode, COALESCE(mlag_id, ''), link_status, speed_mbps,
		       COALESCE(ip_addrs_json, ''), COALESCE(members_json, ''), COALESCE(active_slave, ''),
		       COALESCE(source, ''), COALESCE(note, ''), created_at, updated_at
		FROM device_bond_groups
		WHERE device_id = ?
		ORDER BY name ASC, id ASC`, deviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.DeviceBondGroup{}
	for rows.Next() {
		var b model.DeviceBondGroup
		var ipJSON, membersJSON string
		if err := rows.Scan(
			&b.ID, &b.DeviceID, &b.Name, &b.Kind, &b.Mode, &b.MlagID, &b.LinkStatus, &b.SpeedMbps,
			&ipJSON, &membersJSON, &b.ActiveSlave, &b.Source, &b.Note, &b.CreatedAt, &b.UpdatedAt,
		); err != nil {
			return nil, err
		}
		b.IPAddresses = parsePortIPs(ipJSON)
		b.Members = parseStringSlice(membersJSON)
		out = append(out, b)
	}
	return out, rows.Err()
}

// UpsertDeviceBonds 事务性更新设备聚合组，并重新关联成员端口的 bond_group_id
func (r *Repository) UpsertDeviceBonds(deviceID int64, bonds []model.DeviceBondGroup) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	now := time.Now()
	type upsertedBond struct {
		id      int64
		members []string
	}
	keepNames := make([]string, 0, len(bonds))
	upserted := make([]upsertedBond, 0, len(bonds))

	for _, b := range bonds {
		name := strings.TrimSpace(b.Name)
		if name == "" {
			continue
		}
		kind := strings.TrimSpace(b.Kind)
		if kind == "" {
			kind = "bond"
		}
		linkStatus := strings.TrimSpace(b.LinkStatus)
		if linkStatus == "" {
			linkStatus = "unknown"
		}
		ipJSON := marshalPortIPs(b.IPAddresses)
		membersJSON := marshalStringSlice(b.Members)

		if _, err := tx.Exec(`
			INSERT INTO device_bond_groups (
				device_id, name, kind, mode, mlag_id, link_status, speed_mbps,
				ip_addrs_json, members_json, active_slave, source, note, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(device_id, name) DO UPDATE SET
				kind = excluded.kind,
				mode = excluded.mode,
				mlag_id = excluded.mlag_id,
				link_status = excluded.link_status,
				speed_mbps = excluded.speed_mbps,
				ip_addrs_json = excluded.ip_addrs_json,
				members_json = excluded.members_json,
				active_slave = excluded.active_slave,
				source = excluded.source,
				note = excluded.note,
				updated_at = excluded.updated_at`,
			deviceID, name, kind, strings.TrimSpace(b.Mode), strings.TrimSpace(b.MlagID), linkStatus, b.SpeedMbps,
			ipJSON, membersJSON, strings.TrimSpace(b.ActiveSlave), strings.TrimSpace(b.Source), strings.TrimSpace(b.Note), now, now); err != nil {
			return err
		}

		var bgID int64
		if err := tx.QueryRow(`SELECT id FROM device_bond_groups WHERE device_id = ? AND name = ?`, deviceID, name).Scan(&bgID); err != nil {
			return err
		}
		keepNames = append(keepNames, name)
		upserted = append(upserted, upsertedBond{id: bgID, members: b.Members})
	}

	if len(keepNames) == 0 {
		if _, err := tx.Exec(`DELETE FROM device_bond_groups WHERE device_id = ?`, deviceID); err != nil {
			return err
		}
	} else {
		placeholders := make([]string, len(keepNames))
		args := make([]any, 0, len(keepNames)+1)
		args = append(args, deviceID)
		for i, n := range keepNames {
			placeholders[i] = "?"
			args = append(args, n)
		}
		if _, err := tx.Exec(`DELETE FROM device_bond_groups WHERE device_id = ? AND name NOT IN (`+strings.Join(placeholders, ",")+`)`, args...); err != nil {
			return err
		}
	}

	if _, err := tx.Exec(`UPDATE device_ports SET bond_group_id = NULL WHERE device_id = ?`, deviceID); err != nil {
		return err
	}

	for _, ub := range upserted {
		for _, member := range ub.members {
			m := strings.TrimSpace(member)
			if m == "" {
				continue
			}
			if _, err := tx.Exec(`UPDATE device_ports SET bond_group_id = ? WHERE device_id = ? AND LOWER(name) = LOWER(?)`, ub.id, deviceID, m); err != nil {
				return err
			}
		}
	}

	return tx.Commit()
}

// CreatePort 新增单个端口
func (r *Repository) CreatePort(p *model.DevicePort) (*model.DevicePort, error) {
	now := time.Now()
	if p.Name == "" {
		return nil, fmt.Errorf("端口名不能为空")
	}
	if p.Kind == "" {
		p.Kind = model.PortKindUnknown
	}
	if p.Media == "" {
		p.Media = model.PortMediaCopper
	}
	if p.Source == "" {
		p.Source = model.PortSrcManual
	}
	if p.LinkStatus == "" {
		p.LinkStatus = "unknown"
	}
	res, err := r.db.Exec(`INSERT INTO device_ports
		(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.DeviceID, p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Source, p.Mac, p.Adapter, p.Slot, p.LinkStatus, p.Note, now, now)
	if err != nil {
		return nil, fmt.Errorf("端口创建失败（同名端口可能已存在）: %w", err)
	}
	id, _ := res.LastInsertId()
	return r.GetPort(id)
}

// UpdatePort 改名/类型/速率/介质/顺序/备注
func (r *Repository) UpdatePort(id int64, p *model.DevicePort) error {
	_, err := r.db.Exec(`UPDATE device_ports SET name = ?, kind = ?, speed_mbps = ?, media = ?, seq = ?, slot = ?, note = ?, link_status = COALESCE(NULLIF(?, ''), link_status), updated_at = ? WHERE id = ?`,
		p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Slot, p.Note, p.LinkStatus, time.Now(), id)
	if err != nil {
		return fmt.Errorf("端口更新失败（端口名可能重复）: %w", err)
	}
	return nil
}

// protectedMgmtPortMsg 若为默认带外管理口（服务器 BMC / 交换机 MGMT），返回禁止删除提示
func protectedMgmtPortMsg(devType, name, slot string) string {
	n := strings.TrimSpace(name)
	s := strings.TrimSpace(slot)
	if devType == string(model.DeviceTypeServer) && (strings.EqualFold(n, "BMC") || s == "BMC") {
		return "服务器默认 BMC 管理网口不能被删除"
	}
	if devType == string(model.DeviceTypeSwitch) && (strings.EqualFold(n, "MGMT") || s == "MGMT") {
		return "交换机默认 MGMT 带外管理网口不能被删除"
	}
	return ""
}

// DeletePort 删除端口；默认带外管理口及仍有在用/预留链路的端口拒绝删除
func (r *Repository) DeletePort(id int64) error {
	var devType, name, slot string
	if err := r.db.QueryRow(`
		SELECT COALESCE(d.type, ''), p.name, COALESCE(p.slot, '')
		FROM device_ports p JOIN devices d ON d.id = p.device_id
		WHERE p.id = ?`, id).Scan(&devType, &name, &slot); err == nil {
		if msg := protectedMgmtPortMsg(devType, name, slot); msg != "" {
			return fmt.Errorf("%s", msg)
		}
	}
	var cnt int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM port_links WHERE status <> 'fault' AND (a_port_id = ? OR b_port_id = ?)`, id, id).Scan(&cnt); err != nil {
		return err
	}
	if cnt > 0 {
		return fmt.Errorf("端口上还有 %d 条链路，请先断开再删除", cnt)
	}
	_, err := r.db.Exec(`DELETE FROM device_ports WHERE id = ?`, id)
	return err
}

// DeletePortsByIDs 批量删除端口（整张网卡），含受保护 BMC 端口或已接线端口则整体拒绝
func (r *Repository) DeletePortsByIDs(deviceID int64, ids []int64) (int, error) {
	if len(ids) == 0 {
		return 0, fmt.Errorf("未选择端口")
	}
	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, id := range ids {
		var devID int64
		var devType, name, slot string
		if err := tx.QueryRow(`
			SELECT p.device_id, COALESCE(d.type, ''), p.name, COALESCE(p.slot, '')
			FROM device_ports p JOIN devices d ON d.id = p.device_id
			WHERE p.id = ?`, id).Scan(&devID, &devType, &name, &slot); err != nil {
			tx.Rollback()
			return 0, fmt.Errorf("端口 %d 不存在", id)
		}
		if devID != deviceID {
			tx.Rollback()
			return 0, fmt.Errorf("端口 %s 不属于该设备", name)
		}
		if msg := protectedMgmtPortMsg(devType, name, slot); msg != "" {
			tx.Rollback()
			return 0, fmt.Errorf("%s", msg)
		}
		var linked int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM port_links WHERE status <> 'fault' AND (a_port_id = ? OR b_port_id = ?)`, id, id).Scan(&linked); err != nil {
			tx.Rollback()
			return 0, err
		}
		if linked > 0 {
			tx.Rollback()
			return 0, fmt.Errorf("端口 %s 上还有链路，请先断开后再删除", name)
		}
		if _, err := tx.Exec(`DELETE FROM device_ports WHERE id = ?`, id); err != nil {
			tx.Rollback()
			return 0, err
		}
		deleted++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return deleted, nil
}

// PortCardSpec 新增一张网卡：按数量批量生成端口
type PortCardSpec struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	SpeedMbps int    `json:"speed_mbps"`
	Media     string `json:"media"`
	Count     int    `json:"count"`
	SeqStart  int    `json:"seq_start"`
	Naming    string `json:"naming"` // f：网卡名+f序号（NIC1f0）；plain：网卡名+序号（GE1）
	Slot      string `json:"slot"`
	Note      string `json:"note"`
}

// CreatePortCard 按网卡批量建端口（一个事务，全部成功或全部回滚）
func (r *Repository) CreatePortCard(deviceID int64, c PortCardSpec) ([]string, error) {
	name := strings.TrimSpace(c.Name)
	if name == "" {
		return nil, fmt.Errorf("网卡名称不能为空")
	}
	if c.Count <= 0 || c.Count > 128 {
		return nil, fmt.Errorf("端口数量需在 1~128 之间")
	}
	if c.Kind == "" {
		c.Kind = model.PortKindUnknown
	}
	if c.Media == "" {
		c.Media = model.PortMediaCopper
	}
	// 起始序号：从该网卡已有端口之后接着排，避免重名
	var maxSeq int
	_ = r.db.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM device_ports WHERE device_id = ?`, deviceID).Scan(&maxSeq)

	tx, err := r.db.Begin()
	if err != nil {
		return nil, err
	}
	now := time.Now()
	created := make([]string, 0, c.Count)
	for i := 0; i < c.Count; i++ {
		var pname string
		if c.Naming == "plain" {
			pname = fmt.Sprintf("%s%d", name, c.SeqStart+i)
		} else {
			pname = fmt.Sprintf("%sf%d", name, c.SeqStart+i)
		}
		if _, err := tx.Exec(`INSERT INTO device_ports
			(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)`,
			deviceID, pname, c.Kind, c.SpeedMbps, c.Media, maxSeq+i+1, model.PortSrcManual,
			name, strings.TrimSpace(c.Slot), "unknown", c.Note, now, now); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("端口 %s 创建失败（同名端口可能已存在）", pname)
		}
		created = append(created, pname)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return created, nil
}

// GeneratePortsFromTemplate 按设备类型模板批量生成端口，返回新增数量
func (r *Repository) GeneratePortsFromTemplate(deviceID int64) (int, error) {
	var devType string
	if err := r.db.QueryRow(`SELECT type FROM devices WHERE id = ?`, deviceID).Scan(&devType); err != nil {
		return 0, fmt.Errorf("设备不存在: %w", err)
	}
	rows, err := r.db.Query(`SELECT id, device_type, name_pattern, kind, speed_mbps, media, qty, seq_start
		FROM device_port_templates WHERE device_type = ? ORDER BY id`, devType)
	if err != nil {
		return 0, err
	}
	var tpls []model.PortTemplate
	for rows.Next() {
		var t model.PortTemplate
		if err := rows.Scan(&t.ID, &t.DeviceType, &t.NamePattern, &t.Kind, &t.SpeedMbps, &t.Media, &t.Qty, &t.SeqStart); err != nil {
			rows.Close()
			return 0, err
		}
		tpls = append(tpls, t)
	}
	rows.Close()

	now := time.Now()
	created := 0
	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	for _, t := range tpls {
		for i := 0; i < t.Qty; i++ {
			name := strings.ReplaceAll(t.NamePattern, "{n}", strconv.Itoa(i+1))
			res, err := tx.Exec(`INSERT INTO device_ports
				(device_id, name, kind, speed_mbps, media, seq, source, link_status, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, 'template', 'unknown', ?, ?)
				ON CONFLICT(device_id, name) DO NOTHING`,
				deviceID, name, t.Kind, t.SpeedMbps, t.Media, t.SeqStart+i, now, now)
			if err != nil {
				return created, err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				created++
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return created, err
	}
	return created, nil
}

// ListPortTemplates 端口模板列表
func (r *Repository) ListPortTemplates() ([]model.PortTemplate, error) {
	rows, err := r.db.Query(`SELECT id, device_type, name_pattern, kind, speed_mbps, media, qty, seq_start FROM device_port_templates ORDER BY device_type, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.PortTemplate{}
	for rows.Next() {
		var t model.PortTemplate
		if err := rows.Scan(&t.ID, &t.DeviceType, &t.NamePattern, &t.Kind, &t.SpeedMbps, &t.Media, &t.Qty, &t.SeqStart); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// PortSummaries 每台在架设备的端口总数与已占用数
func (r *Repository) PortSummaries() (map[int64]model.PortSummary, error) {
	rows, err := r.db.Query(`
		SELECT p.device_id, COUNT(*) AS total,
		       SUM(CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END) AS used
		FROM device_ports p
		JOIN devices d ON d.id = p.device_id
		LEFT JOIN port_links l ON l.status <> 'fault' AND (l.a_port_id = p.id OR l.b_port_id = p.id)
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		GROUP BY p.device_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]model.PortSummary{}
	for rows.Next() {
		var s model.PortSummary
		if err := rows.Scan(&s.DeviceID, &s.Total, &s.Used); err != nil {
			return nil, err
		}
		out[s.DeviceID] = s
	}
	return out, rows.Err()
}

// ---------- 链路 ----------

// LinkRow 接线清单行（两端信息）
type LinkRow struct {
	ID           int64    `json:"id"`
	Status       string   `json:"status"`
	CableKind    string   `json:"cable_kind"`
	CableLabel   string   `json:"cable_label"`
	LengthM      *float64 `json:"length_m,omitempty"`
	NetworkPlane string   `json:"network_plane"`
	VLAN         string   `json:"vlan"`
	Note         string   `json:"note"`

	APortID     int64                 `json:"a_port_id"`
	APortName   string                `json:"a_port_name"`
	APortKind   string                `json:"a_port_kind"`
	APortSpeed  int                   `json:"a_port_speed_mbps"`
	APortIPs    []model.PortIPAddress `json:"a_port_ips,omitempty"`
	ABondGroup  *model.PortBondBrief  `json:"a_bond_group,omitempty"`
	ADeviceID   int64                 `json:"a_device_id"`
	ADeviceName string                `json:"a_device_name"`
	ARackCode   string                `json:"a_rack_code"`
	ARackName   string                `json:"a_rack_name"`
	ARackID     int64                 `json:"a_rack_id"`
	ARowID      int64                 `json:"a_row_id"`
	// 3D 跳线渲染所需的几何信息
	AStartU    int `json:"a_start_u"`
	AUHeight   int `json:"a_u_height"`
	ASeq       int `json:"a_port_seq"`
	APortCount int `json:"a_port_count"`

	BPortID     *int64                `json:"b_port_id,omitempty"`
	BPortName   string                `json:"b_port_name"`
	BPortKind   string                `json:"b_port_kind"`
	BPortSpeed  int                   `json:"b_port_speed_mbps"`
	BPortIPs    []model.PortIPAddress `json:"b_port_ips,omitempty"`
	BBondGroup  *model.PortBondBrief  `json:"b_bond_group,omitempty"`
	BDeviceID   *int64                `json:"b_device_id,omitempty"`
	BDeviceName string                `json:"b_device_name"`
	BRackCode   string                `json:"b_rack_code"`
	BRackName   string                `json:"b_rack_name"`
	BRackID     *int64                `json:"b_rack_id,omitempty"`
	BStartU     int                   `json:"b_start_u"`
	BUHeight    int                   `json:"b_u_height"`
	BSeq        int                   `json:"b_port_seq"`
	BPortCount  int                   `json:"b_port_count"`
	BExternal   string                `json:"b_external"`
	CreatedAt   time.Time             `json:"created_at"`
}

type LinkFilter struct {
	RowID        int64
	RackID       int64
	DeviceID     int64
	OnlyExternal bool
	Status       string
}

func (r *Repository) ListLinks(f LinkFilter) ([]LinkRow, error) {
	q := `SELECT l.id, l.status, l.cable_kind, l.cable_label, l.length_m, COALESCE(l.network_plane, ''), COALESCE(l.vlan, ''), l.note,
		       pa.id, pa.name, pa.kind, pa.speed_mbps, COALESCE(pa.ip_addrs_json, ''),
		       ba.id, ba.name, ba.kind, ba.mode, COALESCE(ba.mlag_id, ''), ba.link_status, ba.speed_mbps,
		       da.id, da.name, ra.code, ra.name, ra.id, ra.row_id,
		       da.start_u, da.u_height, pa.seq, (SELECT COUNT(*) FROM device_ports x WHERE x.device_id = da.id),
		       pb.id, pb.name, pb.kind, pb.speed_mbps, COALESCE(pb.ip_addrs_json, ''),
		       bb.id, bb.name, bb.kind, bb.mode, COALESCE(bb.mlag_id, ''), bb.link_status, bb.speed_mbps,
		       db.id, db.name, rb.code, rb.name, rb.id, l.b_external,
		       COALESCE(db.start_u, 0), COALESCE(db.u_height, 0), COALESCE(pb.seq, 0),
		       COALESCE((SELECT COUNT(*) FROM device_ports y WHERE y.device_id = db.id), 0),
		       l.created_at
		FROM port_links l
		JOIN device_ports pa ON pa.id = l.a_port_id
		LEFT JOIN device_bond_groups ba ON ba.id = pa.bond_group_id
		JOIN devices da ON da.id = pa.device_id
		JOIN racks ra ON ra.id = da.rack_id
		LEFT JOIN device_ports pb ON pb.id = l.b_port_id
		LEFT JOIN device_bond_groups bb ON bb.id = pb.bond_group_id
		LEFT JOIN devices db ON db.id = pb.device_id
		LEFT JOIN racks rb ON rb.id = db.rack_id`
	conds := []string{
		`COALESCE(NULLIF(da.mount_status, ''), 'mounted') = 'mounted'`,
		`(db.id IS NULL OR COALESCE(NULLIF(db.mount_status, ''), 'mounted') = 'mounted')`,
	}
	var args []any
	if f.RowID > 0 {
		conds = append(conds, `(ra.row_id = ? OR rb.row_id = ?)`)
		args = append(args, f.RowID, f.RowID)
	}
	if f.RackID > 0 {
		conds = append(conds, `(ra.id = ? OR rb.id = ?)`)
		args = append(args, f.RackID, f.RackID)
	}
	if f.DeviceID > 0 {
		conds = append(conds, `(da.id = ? OR db.id = ?)`)
		args = append(args, f.DeviceID, f.DeviceID)
	}
	if f.OnlyExternal {
		conds = append(conds, `l.b_port_id IS NULL`)
	}
	if f.Status != "" {
		conds = append(conds, `l.status = ?`)
		args = append(args, f.Status)
	}
	q += ` WHERE ` + strings.Join(conds, " AND ")
	q += ` ORDER BY l.id DESC`

	rows, err := r.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LinkRow{}
	for rows.Next() {
		var l LinkRow
		var lengthM sql.NullFloat64
		var aIPJSON, bIPJSON string
		var baID, baSpeed, bbID, bbSpeed sql.NullInt64
		var baName, baKind, baMode, baMlagID, baLinkStatus sql.NullString
		var bbName, bbKind, bbMode, bbMlagID, bbLinkStatus sql.NullString
		var bPortID, bDevID, bRackID sql.NullInt64
		var bPortName, bPortKind, bDevName, bRackCode, bRackName, bExternal sql.NullString
		var bSpeed sql.NullInt64
		if err := rows.Scan(&l.ID, &l.Status, &l.CableKind, &l.CableLabel, &lengthM, &l.NetworkPlane, &l.VLAN, &l.Note,
			&l.APortID, &l.APortName, &l.APortKind, &l.APortSpeed, &aIPJSON,
			&baID, &baName, &baKind, &baMode, &baMlagID, &baLinkStatus, &baSpeed,
			&l.ADeviceID, &l.ADeviceName,
			&l.ARackCode, &l.ARackName, &l.ARackID, &l.ARowID,
			&l.AStartU, &l.AUHeight, &l.ASeq, &l.APortCount,
			&bPortID, &bPortName, &bPortKind, &bSpeed, &bIPJSON,
			&bbID, &bbName, &bbKind, &bbMode, &bbMlagID, &bbLinkStatus, &bbSpeed,
			&bDevID, &bDevName, &bRackCode, &bRackName, &bRackID, &bExternal,
			&l.BStartU, &l.BUHeight, &l.BSeq, &l.BPortCount, &l.CreatedAt,
		); err != nil {
			return nil, err
		}
		l.APortIPs = parsePortIPs(aIPJSON)
		l.ABondGroup = buildPortBondBrief(baID, baName, baKind, baMode, baMlagID, baLinkStatus, baSpeed)
		if lengthM.Valid {
			m := lengthM.Float64
			l.LengthM = &m
		}
		if bPortID.Valid {
			id := bPortID.Int64
			l.BPortID = &id
			l.BPortName = bPortName.String
			l.BPortKind = bPortKind.String
			l.BPortSpeed = int(bSpeed.Int64)
			l.BPortIPs = parsePortIPs(bIPJSON)
			l.BBondGroup = buildPortBondBrief(bbID, bbName, bbKind, bbMode, bbMlagID, bbLinkStatus, bbSpeed)
		}
		if bDevID.Valid {
			id := bDevID.Int64
			l.BDeviceID = &id
			l.BDeviceName = bDevName.String
		}
		if bRackID.Valid {
			id := bRackID.Int64
			l.BRackID = &id
			l.BRackCode = bRackCode.String
			l.BRackName = bRackName.String
		}
		l.BExternal = bExternal.String
		out = append(out, l)
	}
	return out, rows.Err()
}

// 端口是否被在用/预留链路占用（fault 视为已断）
func (r *Repository) portBusy(portID, excludeLinkID int64) (bool, error) {
	var cnt int
	err := r.db.QueryRow(`SELECT COUNT(*) FROM port_links
		WHERE status <> 'fault' AND id <> ? AND (a_port_id = ? OR b_port_id = ?)`, excludeLinkID, portID, portID).Scan(&cnt)
	return cnt > 0, err
}

func (r *Repository) validateLink(l *model.PortLink, excludeLinkID int64) error {
	if l.APortID <= 0 {
		return fmt.Errorf("本端端口必填")
	}
	if l.BPortID == nil && strings.TrimSpace(l.BExternal) == "" {
		return fmt.Errorf("请选择对端端口，或填写外部端点描述")
	}
	if l.Status == "" {
		l.Status = model.LinkStatusUp
	}
	if !model.IsValidLinkStatus(l.Status) {
		return fmt.Errorf("无效的链路状态，允许值: up/reserved/fault")
	}
	if l.CableKind == "" {
		l.CableKind = "other"
	}
	l.NetworkPlane = strings.TrimSpace(l.NetworkPlane)
	if l.NetworkPlane != "" && !model.IsValidNetworkPlane(l.NetworkPlane) {
		return fmt.Errorf("无效的网络平面，允许值: business/mgmt/bmc/storage/uplink")
	}
	l.VLAN = strings.TrimSpace(l.VLAN)
	if _, err := r.GetPort(l.APortID); err != nil {
		return fmt.Errorf("本端端口不存在: %w", err)
	}
	busy, err := r.portBusy(l.APortID, excludeLinkID)
	if err != nil {
		return err
	}
	if busy {
		return fmt.Errorf("本端端口已被其他链路占用")
	}
	if l.BPortID != nil {
		if *l.BPortID == l.APortID {
			return fmt.Errorf("不能把端口连到自己")
		}
		if _, err := r.GetPort(*l.BPortID); err != nil {
			return fmt.Errorf("对端端口不存在: %w", err)
		}
		busy, err := r.portBusy(*l.BPortID, excludeLinkID)
		if err != nil {
			return err
		}
		if busy {
			return fmt.Errorf("对端端口已被其他链路占用")
		}
	}
	return nil
}

func (r *Repository) CreateLink(l *model.PortLink) (*model.PortLink, error) {
	if err := r.validateLink(l, 0); err != nil {
		return nil, err
	}
	now := time.Now()
	res, err := r.db.Exec(`INSERT INTO port_links
		(a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, network_plane, vlan, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		l.APortID, l.BPortID, strings.TrimSpace(l.BExternal), l.CableKind, l.CableLabel, l.LengthM, l.Status, l.NetworkPlane, l.VLAN, l.Note, now, now)
	if err != nil {
		return nil, fmt.Errorf("建链失败: %w", err)
	}
	id, _ := res.LastInsertId()
	l.ID = id
	l.CreatedAt, l.UpdatedAt = now, now
	return l, nil
}

// LinkPatch 可选部分更新字段：nil 表示保留库内原值，非 nil 空串表示清空
type LinkPatch struct {
	NetworkPlane *string
	VLAN         *string
}

func (r *Repository) UpdateLink(id int64, l *model.PortLink, patches ...LinkPatch) error {
	if len(patches) > 0 {
		var curPlane, curVLAN string
		if err := r.db.QueryRow(`SELECT COALESCE(network_plane, ''), COALESCE(vlan, '') FROM port_links WHERE id = ?`, id).
			Scan(&curPlane, &curVLAN); err != nil {
			return fmt.Errorf("链路不存在: %w", err)
		}
		p := patches[0]
		if p.NetworkPlane != nil {
			l.NetworkPlane = *p.NetworkPlane
		} else {
			l.NetworkPlane = curPlane
		}
		if p.VLAN != nil {
			l.VLAN = *p.VLAN
		} else {
			l.VLAN = curVLAN
		}
	}
	if err := r.validateLink(l, id); err != nil {
		return err
	}
	_, err := r.db.Exec(`UPDATE port_links SET a_port_id = ?, b_port_id = ?, b_external = ?, cable_kind = ?,
		cable_label = ?, length_m = ?, status = ?, network_plane = ?, vlan = ?, note = ?, updated_at = ? WHERE id = ?`,
		l.APortID, l.BPortID, strings.TrimSpace(l.BExternal), l.CableKind, l.CableLabel, l.LengthM, l.Status, l.NetworkPlane, l.VLAN, l.Note, time.Now(), id)
	return err
}

func (r *Repository) DeleteLink(id int64) error {
	_, err := r.db.Exec(`DELETE FROM port_links WHERE id = ?`, id)
	return err
}

func (r *Repository) GetLink(id int64) (*model.PortLink, error) {
	l := &model.PortLink{}
	var bPort sql.NullInt64
	var lengthM sql.NullFloat64
	err := r.db.QueryRow(`SELECT id, a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, COALESCE(network_plane, ''), COALESCE(vlan, ''), note, created_at, updated_at
		FROM port_links WHERE id = ?`, id).
		Scan(&l.ID, &l.APortID, &bPort, &l.BExternal, &l.CableKind, &l.CableLabel, &lengthM, &l.Status, &l.NetworkPlane, &l.VLAN, &l.Note, &l.CreatedAt, &l.UpdatedAt)
	if err != nil {
		return nil, err
	}
	if bPort.Valid {
		v := bPort.Int64
		l.BPortID = &v
	}
	if lengthM.Valid {
		m := lengthM.Float64
		l.LengthM = &m
	}
	return l, nil
}

// UpsertCollectedPorts 用采集结果补齐/更新端口（保留手工非空 MAC，支持 IP 刷新）
func (r *Repository) UpsertCollectedPorts(deviceID int64, ports []model.DevicePort) (int, error) {
	if len(ports) == 0 {
		return 0, nil
	}
	now := time.Now()
	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	n := 0
	for _, p := range ports {
		ipJSON := marshalPortIPs(p.IPAddresses)
		_, err := tx.Exec(`INSERT INTO device_ports
			(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, link_status, note, ip_addrs_json, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
			ON CONFLICT(device_id, name) DO UPDATE SET
				kind = excluded.kind,
				speed_mbps = excluded.speed_mbps,
				media = excluded.media,
				seq = CASE WHEN device_ports.seq = 0 THEN excluded.seq ELSE device_ports.seq END,
				mac = CASE
					WHEN device_ports.source = 'manual' AND device_ports.mac <> '' THEN device_ports.mac
					WHEN excluded.mac <> '' THEN excluded.mac
					ELSE device_ports.mac
				END,
				adapter = CASE WHEN excluded.adapter <> '' THEN excluded.adapter ELSE device_ports.adapter END,
				link_status = excluded.link_status,
				ip_addrs_json = CASE
					WHEN excluded.source IN ('ssh', 'telnet') THEN excluded.ip_addrs_json
					WHEN excluded.ip_addrs_json <> '' THEN excluded.ip_addrs_json
					ELSE device_ports.ip_addrs_json
				END,
				updated_at = excluded.updated_at`,
			deviceID, p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Source, p.Mac, p.Adapter, p.LinkStatus, ipJSON, now, now)
		if err != nil {
			return n, err
		}
		n++
	}
	// 清掉本次采集未返回、且未连线的旧采集端口（硬件换卡/改名后不残留）
	if len(ports) > 0 {
		placeholders := make([]string, len(ports))
		args := make([]any, 0, len(ports)+1)
		args = append(args, deviceID)
		for i, p := range ports {
			placeholders[i] = "?"
			args = append(args, p.Name)
		}
		if _, err := tx.Exec(`DELETE FROM device_ports
			WHERE device_id = ? AND source IN ('ssh','redfish','telnet')
			  AND name NOT IN (`+strings.Join(placeholders, ",")+`)
			  AND id NOT IN (SELECT a_port_id FROM port_links UNION SELECT b_port_id FROM port_links WHERE b_port_id IS NOT NULL)`,
			args...); err != nil {
			return n, err
		}
	}

	// 采集成功时清掉尚未连线的普通模板端口（保留默认 BMC/MGMT 带外管理口），避免与真实端口并列成两套
	if _, err := tx.Exec(`DELETE FROM device_ports
		WHERE device_id = ? AND source = 'template'
		  AND COALESCE(slot, '') NOT IN ('BMC', 'MGMT')
		  AND UPPER(name) NOT IN ('BMC', 'MGMT')
		  AND id NOT IN (SELECT a_port_id FROM port_links UNION SELECT b_port_id FROM port_links WHERE b_port_id IS NOT NULL)`,
		deviceID); err != nil {
		return n, err
	}
	if err := tx.Commit(); err != nil {
		return n, err
	}
	return n, nil
}

// PortGeomRow 3D 视图渲染端口所需的几何信息（端口 + 设备 + 机柜）
// UpdatePortCardSpec 批量更新已有网卡的属性（不改动端口名称）
type UpdatePortCardSpec struct {
	PortIDs   []int64 `json:"port_ids"`
	Adapter   *string `json:"adapter"`
	Kind      string  `json:"kind"`
	SpeedMbps int     `json:"speed_mbps"`
	Media     string  `json:"media"`
	Slot      *string `json:"slot"`
}

// UpdatePortsCard 批量更新指定网卡下所有端口的型号/类型/速率/介质/槽位
func (r *Repository) UpdatePortsCard(deviceID int64, spec UpdatePortCardSpec) (int, error) {
	if len(spec.PortIDs) == 0 {
		return 0, nil
	}
	if spec.Slot != nil {
		cleanSlot := strings.TrimSpace(*spec.Slot)
		if strings.EqualFold(cleanSlot, "BMC") || strings.EqualFold(cleanSlot, "MGMT") {
			return 0, fmt.Errorf("%s 槽位不可用于普通网卡", strings.ToUpper(cleanSlot))
		}
	}

	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	now := time.Now()
	total := 0
	for _, pid := range spec.PortIDs {
		var curName, curSlot, curAdapter, curKind, curMedia string
		var curSpeed int
		err := tx.QueryRow(`SELECT name, COALESCE(slot,''), COALESCE(adapter,''), kind, COALESCE(media,''), COALESCE(speed_mbps,0)
			FROM device_ports WHERE id = ? AND device_id = ?`, pid, deviceID).
			Scan(&curName, &curSlot, &curAdapter, &curKind, &curMedia, &curSpeed)
		if err != nil {
			return total, fmt.Errorf("端口 %d 不存在或不属于该设备", pid)
		}

		isLocked := strings.EqualFold(curSlot, "BMC") || strings.EqualFold(curName, "BMC") ||
			strings.EqualFold(curSlot, "MGMT") || strings.EqualFold(curName, "MGMT")

		nextAdapter := curAdapter
		if spec.Adapter != nil {
			nextAdapter = strings.TrimSpace(*spec.Adapter)
		}
		nextKind := curKind
		if strings.TrimSpace(spec.Kind) != "" {
			nextKind = strings.TrimSpace(spec.Kind)
		}
		nextSpeed := curSpeed
		if spec.SpeedMbps > 0 {
			nextSpeed = spec.SpeedMbps
		}
		nextMedia := curMedia
		if strings.TrimSpace(spec.Media) != "" {
			nextMedia = strings.TrimSpace(spec.Media)
		}
		nextSlot := curSlot
		if spec.Slot != nil && !isLocked {
			nextSlot = strings.TrimSpace(*spec.Slot)
		}

		if _, err := tx.Exec(`UPDATE device_ports
			SET adapter = ?, kind = ?, speed_mbps = ?, media = ?, slot = ?, updated_at = ?
			WHERE id = ? AND device_id = ?`,
			nextAdapter, nextKind, nextSpeed, nextMedia, nextSlot, now, pid, deviceID); err != nil {
			return total, err
		}
		total++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return total, nil
}

// AssignPortsSlot 批量设置同一网卡/一组端口的物理卡槽
func (r *Repository) AssignPortsSlot(deviceID int64, portIDs []int64, slot string) (int, error) {
	if len(portIDs) == 0 {
		return 0, nil
	}
	slot = strings.TrimSpace(slot)
	now := time.Now()
	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	n := 0
	for _, id := range portIDs {
		res, err := tx.Exec(`UPDATE device_ports SET slot = ?, updated_at = ? WHERE id = ? AND device_id = ?`, slot, now, id, deviceID)
		if err != nil {
			return 0, err
		}
		aff, _ := res.RowsAffected()
		n += int(aff)
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return n, nil
}

type PortGeomRow struct {
	ID               int64  `json:"id"`
	DeviceID         int64  `json:"device_id"`
	DeviceName       string `json:"device_name"`
	DeviceType       string `json:"device_type"`
	DeviceSubBrand   string `json:"device_sub_brand"`
	DeviceVendor     string `json:"device_vendor"`
	DeviceRearLayout string `json:"device_rear_layout"`
	RackID           int64  `json:"rack_id"`
	StartU           int    `json:"start_u"`
	UHeight          int    `json:"u_height"`
	TotalU           int    `json:"total_u"`
	Name             string `json:"name"`
	Kind             string `json:"kind"`
	Media            string `json:"media"`
	Seq              int    `json:"seq"`
	Adapter          string `json:"adapter"`
	Slot             string `json:"slot"`
	Mac              string `json:"mac,omitempty"`
	RackCode         string `json:"rack_code,omitempty"`
	SpeedMbps        int    `json:"speed_mbps"`
	LinkStatus       string `json:"link_status"`
}

// ListAllPorts 返回全部在架设备端口及其所属设备/机柜几何信息（3D 视图按网卡建模端口用）
func (r *Repository) ListAllPorts() ([]PortGeomRow, error) {
	rows, err := r.db.Query(`
		SELECT p.id, p.device_id, d.name, COALESCE(d.type, 'other'), COALESCE(d.sub_brand, 'other'), COALESCE(d.vendor, ''), COALESCE(d.rear_layout, ''),
		       r.id, d.start_u, d.u_height, r.total_u,
		       p.name, p.kind, COALESCE(p.media, ''), COALESCE(p.seq, 0), COALESCE(p.adapter, ''), COALESCE(p.slot, ''), COALESCE(p.mac, ''), COALESCE(r.code, ''), COALESCE(p.link_status, 'unknown'),
		       COALESCE(p.speed_mbps, 0)
		FROM device_ports p
		JOIN devices d ON d.id = p.device_id
		JOIN racks r ON r.id = d.rack_id
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		ORDER BY p.device_id, p.seq, p.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PortGeomRow{}
	for rows.Next() {
		var x PortGeomRow
		if err := rows.Scan(&x.ID, &x.DeviceID, &x.DeviceName, &x.DeviceType, &x.DeviceSubBrand, &x.DeviceVendor, &x.DeviceRearLayout,
			&x.RackID, &x.StartU, &x.UHeight, &x.TotalU,
			&x.Name, &x.Kind, &x.Media, &x.Seq, &x.Adapter, &x.Slot, &x.Mac, &x.RackCode, &x.LinkStatus, &x.SpeedMbps); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// ApplyDiscoveredLinkItem 单条待应用的自动发现连线项
type ApplyDiscoveredLinkItem struct {
	APortID         int64  `json:"a_port_id"`
	BPortID         int64  `json:"b_port_id"`
	CableKind       string `json:"cable_kind"`
	CableLabel      string `json:"cable_label"`
	Note            string `json:"note"`
	ReplaceExisting bool   `json:"replace_existing"`
}

// ApplyDiscoveredResult 批量应用自动发现连线的结果统计
type ApplyDiscoveredResult struct {
	Created         int      `json:"created"`
	Replaced        int      `json:"replaced"`
	SkippedExisting int      `json:"skipped_existing"`
	SkippedConflict int      `json:"skipped_conflict"`
	Errors          []string `json:"errors,omitempty"`
}

// ApplyDiscoveredLinks 在单个事务中批量生成或覆盖替换自动发现的网线链路
func (r *Repository) ApplyDiscoveredLinks(items []ApplyDiscoveredLinkItem, status string) (ApplyDiscoveredResult, error) {
	var res ApplyDiscoveredResult
	if len(items) == 0 {
		return res, nil
	}
	if status == "" {
		status = model.LinkStatusUp
	}

	tx, err := r.db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	portExists := func(id int64) (bool, error) {
		var cnt int
		err := tx.QueryRow(`SELECT COUNT(*) FROM device_ports WHERE id = ?`, id).Scan(&cnt)
		return cnt > 0, err
	}

	now := time.Now()
	batchUsed := map[int64]bool{}
	for _, it := range items {
		if it.APortID <= 0 || it.BPortID <= 0 || it.APortID == it.BPortID {
			res.Errors = append(res.Errors, fmt.Sprintf("无效端口对 (%d, %d)", it.APortID, it.BPortID))
			continue
		}
		if batchUsed[it.APortID] || batchUsed[it.BPortID] {
			res.SkippedConflict++
			continue
		}
		okA, err := portExists(it.APortID)
		if err != nil {
			return res, err
		}
		okB, err := portExists(it.BPortID)
		if err != nil {
			return res, err
		}
		if !okA || !okB {
			res.Errors = append(res.Errors, fmt.Sprintf("端口不存在 (%d, %d)", it.APortID, it.BPortID))
			continue
		}

		rows, err := tx.Query(`SELECT id, a_port_id, COALESCE(b_port_id, 0) FROM port_links
			WHERE status <> 'fault' AND (a_port_id IN (?, ?) OR b_port_id IN (?, ?))`,
			it.APortID, it.BPortID, it.APortID, it.BPortID)
		if err != nil {
			return res, err
		}
		type existRow struct {
			id   int64
			a, b int64
		}
		var conflicts []existRow
		alreadySame := false
		for rows.Next() {
			var er existRow
			if err := rows.Scan(&er.id, &er.a, &er.b); err != nil {
				rows.Close()
				return res, err
			}
			if (er.a == it.APortID && er.b == it.BPortID) || (er.a == it.BPortID && er.b == it.APortID) {
				alreadySame = true
			} else {
				conflicts = append(conflicts, er)
			}
		}
		rows.Close()

		if alreadySame && len(conflicts) == 0 {
			res.SkippedExisting++
			batchUsed[it.APortID] = true
			batchUsed[it.BPortID] = true
			continue
		}
		if len(conflicts) > 0 && !it.ReplaceExisting {
			res.SkippedConflict++
			continue
		}

		replacedThis := false
		for _, c := range conflicts {
			if _, err := tx.Exec(`DELETE FROM port_links WHERE id = ?`, c.id); err != nil {
				return res, err
			}
			replacedThis = true
		}
		if alreadySame {
			res.SkippedExisting++
			batchUsed[it.APortID] = true
			batchUsed[it.BPortID] = true
			continue
		}

		cable := strings.TrimSpace(it.CableKind)
		if cable == "" {
			cable = "other"
		}
		bID := it.BPortID
		if _, err := tx.Exec(`INSERT INTO port_links
			(a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, note, created_at, updated_at)
			VALUES (?, ?, '', ?, ?, NULL, ?, ?, ?, ?)`,
			it.APortID, bID, cable, strings.TrimSpace(it.CableLabel), status, strings.TrimSpace(it.Note), now, now); err != nil {
			return res, fmt.Errorf("建链失败 (%d-%d): %w", it.APortID, it.BPortID, err)
		}
		batchUsed[it.APortID] = true
		batchUsed[it.BPortID] = true
		if replacedThis {
			res.Replaced++
		} else {
			res.Created++
		}
	}

	if err := tx.Commit(); err != nil {
		return res, err
	}
	return res, nil
}

type PortReadinessSummary struct {
	TotalHosts           int     `json:"total_hosts"`
	MissingBMCMacHosts   int     `json:"missing_bmc_mac_hosts"`
	MissingNICMacHosts   int     `json:"missing_nic_mac_hosts"`
	MissingAnyMacDevices []int64 `json:"missing_any_mac_device_ids"`
}

// BackfillDeviceBMCMAC 仅更新/补齐服务器带外 BMC 端口的 MAC 与状态，不影响其他网口及手工 3D 槽位
func (r *Repository) BackfillDeviceBMCMAC(deviceID int64, mac string, speedMbps int, linkStatus string) (bool, error) {
	return r.BackfillDeviceBMCPort(deviceID, mac, speedMbps, linkStatus, nil)
}

// BackfillDeviceBMCPort 更新/补齐服务器带外 BMC 端口的 MAC、状态与 IP 列表（保留手工非空 MAC）
func (r *Repository) BackfillDeviceBMCPort(deviceID int64, mac string, speedMbps int, linkStatus string, ips []model.PortIPAddress) (bool, error) {
	mac = strings.TrimSpace(mac)
	ipJSON := marshalPortIPs(ips)
	if mac == "" && ipJSON == "" {
		return false, nil
	}

	var portID int64
	var curMac, curSource, curStatus, curIPJSON string
	var curSpeed int
	err := r.db.QueryRow(`
		SELECT id, COALESCE(mac, ''), COALESCE(source, ''), speed_mbps, COALESCE(link_status, 'unknown'), COALESCE(ip_addrs_json, '')
		FROM device_ports
		WHERE device_id = ? AND (slot = 'BMC' OR LOWER(name) = 'bmc')
		ORDER BY id ASC LIMIT 1`, deviceID).Scan(&portID, &curMac, &curSource, &curSpeed, &curStatus, &curIPJSON)

	now := time.Now()
	if err == sql.ErrNoRows {
		sp := speedMbps
		if sp <= 0 {
			sp = 1000
		}
		ls := strings.TrimSpace(linkStatus)
		if ls == "" {
			ls = "up"
		}
		_, insErr := r.db.Exec(`
			INSERT INTO device_ports (device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, slot, link_status, note, ip_addrs_json, created_at, updated_at)
			VALUES (?, 'BMC', 'rj45', ?, 'copper', 0, 'redfish', ?, 'BMC', 'BMC', ?, '带外管理网口', ?, ?, ?)`,
			deviceID, sp, mac, ls, ipJSON, now, now)
		return insErr == nil, insErr
	}
	if err != nil {
		return false, err
	}

	// 手工维护过的非空 MAC 不强行覆盖；模板占位或历史 Redfish 采集口允许刷新
	manualMACLocked := strings.TrimSpace(curMac) != "" && curSource == "manual"

	newMac := curMac
	newSpeed := curSpeed
	newStatus := curStatus
	newSource := curSource
	if !manualMACLocked {
		if mac != "" && (strings.TrimSpace(curMac) == "" || !strings.EqualFold(strings.TrimSpace(curMac), mac)) {
			newMac = mac
		}
		if speedMbps > 0 && curSpeed <= 0 {
			newSpeed = speedMbps
		}
		if linkStatus != "" && linkStatus != "unknown" {
			newStatus = linkStatus
		}
		if mac != "" && (curSource == "" || curSource == "template") {
			newSource = "redfish"
		}
	}

	newIPJSON := curIPJSON
	if ipJSON != "" {
		newIPJSON = ipJSON
	}

	if newMac == curMac && newSpeed == curSpeed && newStatus == curStatus && newSource == curSource && newIPJSON == curIPJSON {
		return false, nil
	}
	_, upErr := r.db.Exec(`
		UPDATE device_ports
		SET mac = ?, speed_mbps = ?, link_status = ?, source = ?, ip_addrs_json = ?, updated_at = ?
		WHERE id = ?`,
		newMac, newSpeed, newStatus, newSource, newIPJSON, now, portID)
	return upErr == nil, upErr
}

// GetPortReadinessSummary 统计在架主机（服务器/存储）业务网口及 BMC 端口 MAC 补全情况
func (r *Repository) GetPortReadinessSummary() (*PortReadinessSummary, error) {
	rows, err := r.db.Query(`
		SELECT d.id, d.type, COALESCE(d.mgmt_ip, ''), COALESCE(d.sp_b_ip, ''), COALESCE(d.bmc_ip, ''), COALESCE(d.notes, ''),
		       SUM(CASE WHEN (p.slot = 'BMC' OR LOWER(p.name) = 'bmc') AND TRIM(COALESCE(p.mac, '')) <> '' THEN 1 ELSE 0 END) as bmc_mac_cnt,
		       SUM(CASE WHEN NOT (COALESCE(p.slot, '') IN ('BMC', 'MGMT') OR LOWER(p.name) IN ('bmc', 'mgmt'))
		                 AND TRIM(COALESCE(p.mac, '')) <> '' THEN 1 ELSE 0 END) as nic_mac_cnt
		FROM devices d
		LEFT JOIN device_ports p ON p.device_id = d.id
		WHERE d.type IN ('server', 'storage') AND COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		GROUP BY d.id
		ORDER BY d.id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	sum := &PortReadinessSummary{
		MissingAnyMacDevices: make([]int64, 0),
	}
	for rows.Next() {
		var id int64
		var devType, mgmtIP, spBIP, bmcIP, notes string
		var bmcMacCnt, nicMacCnt int
		if err := rows.Scan(&id, &devType, &mgmtIP, &spBIP, &bmcIP, &notes, &bmcMacCnt, &nicMacCnt); err != nil {
			return nil, err
		}
		if strings.Contains(notes, "[demo]") {
			continue
		}
		hasMgmt := strings.TrimSpace(mgmtIP) != "" || strings.TrimSpace(spBIP) != ""
		hasBMC := strings.TrimSpace(bmcIP) != ""
		if !hasMgmt && !hasBMC {
			continue
		}
		sum.TotalHosts++
		needSync := false
		if devType == string(model.DeviceTypeServer) && hasBMC && bmcMacCnt == 0 {
			sum.MissingBMCMacHosts++
			needSync = true
		}
		if hasMgmt && nicMacCnt == 0 {
			sum.MissingNICMacHosts++
			needSync = true
		}
		if needSync {
			sum.MissingAnyMacDevices = append(sum.MissingAnyMacDevices, id)
		}
	}
	return sum, rows.Err()
}
