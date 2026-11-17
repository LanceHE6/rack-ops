package repository

import (
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/LanceHE6/rackops/internal/model"
)

// ---------- 端口 ----------

const portSelectCols = `p.id, p.device_id, p.name, p.kind, p.speed_mbps, p.media, p.seq, p.source,
	p.mac, p.adapter, p.link_status, p.note, p.created_at, p.updated_at`

// ListPortsByDevice 返回设备端口及每个端口上的链路（对端可能是库内端口或外部端点）
func (r *Repository) ListPortsByDevice(deviceID int64) ([]model.DevicePort, error) {
	rows, err := r.db.Query(`
		SELECT `+portSelectCols+`,
		       l.id, l.status, l.cable_kind, l.cable_label, l.length_m, l.note,
		       peer.id, peer.name, pd.id, pd.name, pr.id, pr.code, pr.name,
		       CASE WHEN l.a_port_id = p.id THEN l.b_external ELSE '' END
		FROM device_ports p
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
		var linkID, peerPortID, peerDevID sql.NullInt64
		var peerRackID sql.NullInt64
		var status, cableKind, cableLabel, note, peerPortName, peerDevName, peerRackCode, peerRackName, peerExternal sql.NullString
		var lengthM sql.NullFloat64
		if err := rows.Scan(
			&p.ID, &p.DeviceID, &p.Name, &p.Kind, &p.SpeedMbps, &p.Media, &p.Seq, &p.Source,
			&p.Mac, &p.Adapter, &p.LinkStatus, &p.Note, &p.CreatedAt, &p.UpdatedAt,
			&linkID, &status, &cableKind, &cableLabel, &lengthM, &note,
			&peerPortID, &peerPortName, &peerDevID, &peerDevName, &peerRackID, &peerRackCode, &peerRackName, &peerExternal,
		); err != nil {
			return nil, err
		}
		if linkID.Valid {
			v := &model.PortLinkView{
				ID:             linkID.Int64,
				Status:         status.String,
				CableKind:      cableKind.String,
				CableLabel:     cableLabel.String,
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
	err := r.db.QueryRow(`SELECT `+portSelectCols+` FROM device_ports p WHERE p.id = ?`, id).
		Scan(&p.ID, &p.DeviceID, &p.Name, &p.Kind, &p.SpeedMbps, &p.Media, &p.Seq, &p.Source,
			&p.Mac, &p.Adapter, &p.LinkStatus, &p.Note, &p.CreatedAt, &p.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return p, nil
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
		(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, link_status, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.DeviceID, p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Source, p.Mac, p.Adapter, p.LinkStatus, p.Note, now, now)
	if err != nil {
		return nil, fmt.Errorf("端口创建失败（同名端口可能已存在）: %w", err)
	}
	id, _ := res.LastInsertId()
	return r.GetPort(id)
}

// UpdatePort 改名/类型/速率/介质/顺序/备注
func (r *Repository) UpdatePort(id int64, p *model.DevicePort) error {
	_, err := r.db.Exec(`UPDATE device_ports SET name = ?, kind = ?, speed_mbps = ?, media = ?, seq = ?, note = ?, link_status = COALESCE(NULLIF(?, ''), link_status), updated_at = ? WHERE id = ?`,
		p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Note, p.LinkStatus, time.Now(), id)
	if err != nil {
		return fmt.Errorf("端口更新失败（端口名可能重复）: %w", err)
	}
	return nil
}

// DeletePort 删除端口；端口上仍有在用/预留链路时拒绝
func (r *Repository) DeletePort(id int64) error {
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

// DeletePortsByIDs 批量删除端口（整张网卡），任一端口已接线则整体拒绝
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
		var name string
		if err := tx.QueryRow(`SELECT device_id, name FROM device_ports WHERE id = ?`, id).Scan(&devID, &name); err != nil {
			tx.Rollback()
			return 0, fmt.Errorf("端口 %d 不存在", id)
		}
		if devID != deviceID {
			tx.Rollback()
			return 0, fmt.Errorf("端口 %s 不属于该设备", name)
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
			(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, link_status, note, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`,
			deviceID, pname, c.Kind, c.SpeedMbps, c.Media, maxSeq+i+1, model.PortSrcManual,
			name, "unknown", c.Note, now, now); err != nil {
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

// PortSummaries 每台设备的端口总数与已占用数
func (r *Repository) PortSummaries() (map[int64]model.PortSummary, error) {
	rows, err := r.db.Query(`
		SELECT p.device_id, COUNT(*) AS total,
		       SUM(CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END) AS used
		FROM device_ports p
		LEFT JOIN port_links l ON l.status <> 'fault' AND (l.a_port_id = p.id OR l.b_port_id = p.id)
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
	ID         int64    `json:"id"`
	Status     string   `json:"status"`
	CableKind  string   `json:"cable_kind"`
	CableLabel string   `json:"cable_label"`
	LengthM    *float64 `json:"length_m,omitempty"`
	Note       string   `json:"note"`

	APortID     int64  `json:"a_port_id"`
	APortName   string `json:"a_port_name"`
	APortKind   string `json:"a_port_kind"`
	APortSpeed  int    `json:"a_port_speed_mbps"`
	ADeviceID   int64  `json:"a_device_id"`
	ADeviceName string `json:"a_device_name"`
	ARackCode   string `json:"a_rack_code"`
	ARackName   string `json:"a_rack_name"`
	ARackID     int64  `json:"a_rack_id"`
	ARowID      int64  `json:"a_row_id"`
	// 3D 跳线渲染所需的几何信息
	AStartU    int `json:"a_start_u"`
	AUHeight   int `json:"a_u_height"`
	ASeq       int `json:"a_port_seq"`
	APortCount int `json:"a_port_count"`

	BPortID     *int64 `json:"b_port_id,omitempty"`
	BPortName   string `json:"b_port_name"`
	BPortKind   string `json:"b_port_kind"`
	BPortSpeed  int    `json:"b_port_speed_mbps"`
	BDeviceID   *int64 `json:"b_device_id,omitempty"`
	BDeviceName string `json:"b_device_name"`
	BRackCode   string `json:"b_rack_code"`
	BRackName   string `json:"b_rack_name"`
	BRackID     *int64 `json:"b_rack_id,omitempty"`
	BStartU     int    `json:"b_start_u"`
	BUHeight    int    `json:"b_u_height"`
	BSeq        int    `json:"b_port_seq"`
	BPortCount  int    `json:"b_port_count"`
	BExternal   string `json:"b_external"`
}

type LinkFilter struct {
	RowID        int64
	RackID       int64
	DeviceID     int64
	OnlyExternal bool
	Status       string
}

func (r *Repository) ListLinks(f LinkFilter) ([]LinkRow, error) {
	q := `SELECT l.id, l.status, l.cable_kind, l.cable_label, l.length_m, l.note,
		       pa.id, pa.name, pa.kind, pa.speed_mbps, da.id, da.name, ra.code, ra.name, ra.id, ra.row_id,
		       da.start_u, da.u_height, pa.seq, (SELECT COUNT(*) FROM device_ports x WHERE x.device_id = da.id),
		       pb.id, pb.name, pb.kind, pb.speed_mbps, db.id, db.name, rb.code, rb.name, rb.id, l.b_external,
		       COALESCE(db.start_u, 0), COALESCE(db.u_height, 0), COALESCE(pb.seq, 0),
		       COALESCE((SELECT COUNT(*) FROM device_ports y WHERE y.device_id = db.id), 0)
		FROM port_links l
		JOIN device_ports pa ON pa.id = l.a_port_id
		JOIN devices da ON da.id = pa.device_id
		JOIN racks ra ON ra.id = da.rack_id
		LEFT JOIN device_ports pb ON pb.id = l.b_port_id
		LEFT JOIN devices db ON db.id = pb.device_id
		LEFT JOIN racks rb ON rb.id = db.rack_id`
	var conds []string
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
	if len(conds) > 0 {
		q += ` WHERE ` + strings.Join(conds, " AND ")
	}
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
		var bPortID, bDevID, bRackID sql.NullInt64
		var bPortName, bPortKind, bDevName, bRackCode, bRackName, bExternal sql.NullString
		var bSpeed sql.NullInt64
		if err := rows.Scan(&l.ID, &l.Status, &l.CableKind, &l.CableLabel, &lengthM, &l.Note,
			&l.APortID, &l.APortName, &l.APortKind, &l.APortSpeed, &l.ADeviceID, &l.ADeviceName,
			&l.ARackCode, &l.ARackName, &l.ARackID, &l.ARowID,
			&l.AStartU, &l.AUHeight, &l.ASeq, &l.APortCount,
			&bPortID, &bPortName, &bPortKind, &bSpeed, &bDevID, &bDevName, &bRackCode, &bRackName, &bRackID, &bExternal,
			&l.BStartU, &l.BUHeight, &l.BSeq, &l.BPortCount,
		); err != nil {
			return nil, err
		}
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
	if l.CableKind == "" {
		l.CableKind = "other"
	}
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
		(a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		l.APortID, l.BPortID, strings.TrimSpace(l.BExternal), l.CableKind, l.CableLabel, l.LengthM, l.Status, l.Note, now, now)
	if err != nil {
		return nil, fmt.Errorf("建链失败: %w", err)
	}
	id, _ := res.LastInsertId()
	l.ID = id
	l.CreatedAt, l.UpdatedAt = now, now
	return l, nil
}

func (r *Repository) UpdateLink(id int64, l *model.PortLink) error {
	if err := r.validateLink(l, id); err != nil {
		return err
	}
	_, err := r.db.Exec(`UPDATE port_links SET a_port_id = ?, b_port_id = ?, b_external = ?, cable_kind = ?,
		cable_label = ?, length_m = ?, status = ?, note = ?, updated_at = ? WHERE id = ?`,
		l.APortID, l.BPortID, strings.TrimSpace(l.BExternal), l.CableKind, l.CableLabel, l.LengthM, l.Status, l.Note, time.Now(), id)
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
	err := r.db.QueryRow(`SELECT id, a_port_id, b_port_id, b_external, cable_kind, cable_label, length_m, status, note, created_at, updated_at
		FROM port_links WHERE id = ?`, id).
		Scan(&l.ID, &l.APortID, &bPort, &l.BExternal, &l.CableKind, &l.CableLabel, &lengthM, &l.Status, &l.Note, &l.CreatedAt, &l.UpdatedAt)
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

// UpsertCollectedPorts 用采集结果补齐/更新端口（不清除手工端口，不删除已消失端口）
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
		_, err := tx.Exec(`INSERT INTO device_ports
			(device_id, name, kind, speed_mbps, media, seq, source, mac, adapter, link_status, note, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
			ON CONFLICT(device_id, name) DO UPDATE SET
				kind = excluded.kind,
				speed_mbps = excluded.speed_mbps,
				media = excluded.media,
				seq = CASE WHEN device_ports.seq = 0 THEN excluded.seq ELSE device_ports.seq END,
				mac = excluded.mac,
				adapter = CASE WHEN excluded.adapter <> '' THEN excluded.adapter ELSE device_ports.adapter END,
				link_status = excluded.link_status,
				updated_at = excluded.updated_at`,
			deviceID, p.Name, p.Kind, p.SpeedMbps, p.Media, p.Seq, p.Source, p.Mac, p.Adapter, p.LinkStatus, now, now)
		if err != nil {
			return n, err
		}
		n++
	}
	// 清掉本次采集未返回、且未连线的旧采集端口（硬件换卡/改名后不残留）
	if len(ports) > 0 {
		names := make([]string, 0, len(ports))
		for _, p := range ports {
			names = append(names, "'"+strings.ReplaceAll(p.Name, "'", "")+"'")
		}
		if _, err := tx.Exec(`DELETE FROM device_ports
			WHERE device_id = ? AND source IN ('ssh','redfish')
			  AND name NOT IN (`+strings.Join(names, ",")+`)
			  AND id NOT IN (SELECT a_port_id FROM port_links UNION SELECT b_port_id FROM port_links WHERE b_port_id IS NOT NULL)`,
			deviceID); err != nil {
			return n, err
		}
	}

	// 采集成功时清掉尚未连线的模板端口，避免与真实端口并列成两套
	if _, err := tx.Exec(`DELETE FROM device_ports
		WHERE device_id = ? AND source = 'template'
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
type PortGeomRow struct {
	ID         int64  `json:"id"`
	DeviceID   int64  `json:"device_id"`
	DeviceName string `json:"device_name"`
	DeviceType string `json:"device_type"`
	RackID     int64  `json:"rack_id"`
	StartU     int    `json:"start_u"`
	UHeight    int    `json:"u_height"`
	TotalU     int    `json:"total_u"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Media      string `json:"media"`
	Seq        int    `json:"seq"`
	SpeedMbps  int    `json:"speed_mbps"`
	LinkStatus string `json:"link_status"`
}

// ListAllPorts 返回全部端口及其所属设备/机柜几何信息（3D 视图按网卡建模端口用）
func (r *Repository) ListAllPorts() ([]PortGeomRow, error) {
	rows, err := r.db.Query(`
		SELECT p.id, p.device_id, d.name, COALESCE(d.type, 'other'), r.id, d.start_u, d.u_height, r.total_u,
		       p.name, p.kind, COALESCE(p.media, ''), COALESCE(p.seq, 0), COALESCE(p.link_status, 'unknown'),
		       COALESCE(p.speed_mbps, 0)
		FROM device_ports p
		JOIN devices d ON d.id = p.device_id
		JOIN racks r ON r.id = d.rack_id
		ORDER BY p.device_id, p.seq, p.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PortGeomRow{}
	for rows.Next() {
		var x PortGeomRow
		if err := rows.Scan(&x.ID, &x.DeviceID, &x.DeviceName, &x.DeviceType, &x.RackID, &x.StartU, &x.UHeight, &x.TotalU,
			&x.Name, &x.Kind, &x.Media, &x.Seq, &x.LinkStatus, &x.SpeedMbps); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
