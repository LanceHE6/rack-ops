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

// ---- 标签管理 ----

func (r *Repository) ListTags() ([]*model.Tag, error) {
	rows, err := r.db.Query(`
		SELECT t.id, t.name, t.color, t.created_at, t.updated_at,
		       (SELECT COUNT(*) FROM device_tags dt WHERE dt.tag_id = t.id) AS device_count
		FROM tags t
		ORDER BY t.name ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tags []*model.Tag = []*model.Tag{}
	for rows.Next() {
		t := &model.Tag{}
		if err := rows.Scan(&t.ID, &t.Name, &t.Color, &t.CreatedAt, &t.UpdatedAt, &t.DeviceCount); err != nil {
			return nil, err
		}
		tags = append(tags, t)
	}
	return tags, nil
}

func (r *Repository) CreateTag(name, color string) (*model.Tag, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, fmt.Errorf("标签名称不能为空")
	}
	if color == "" {
		color = "#38bdf8"
	}
	now := time.Now()
	res, err := r.db.Exec(`INSERT INTO tags (name, color, created_at, updated_at) VALUES (?, ?, ?, ?)`, name, color, now, now)
	if err != nil {
		return nil, fmt.Errorf("创建标签失败（名称可能重复）: %w", err)
	}
	id, _ := res.LastInsertId()
	return &model.Tag{ID: id, Name: name, Color: color, CreatedAt: now, UpdatedAt: now}, nil
}

func (r *Repository) UpdateTag(id int64, name, color string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("标签名称不能为空")
	}
	if color == "" {
		color = "#38bdf8"
	}
	_, err := r.db.Exec(`UPDATE tags SET name = ?, color = ?, updated_at = ? WHERE id = ?`, name, color, time.Now(), id)
	return err
}

func (r *Repository) DeleteTag(id int64) error {
	_, err := r.db.Exec(`DELETE FROM tags WHERE id = ?`, id)
	return err
}

// SetDeviceTags 覆盖式设置设备标签
func (r *Repository) SetDeviceTags(deviceID int64, tagIDs []int64) error {
	tx, err := r.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM device_tags WHERE device_id = ?`, deviceID); err != nil {
		return err
	}
	for _, tid := range tagIDs {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO device_tags (device_id, tag_id) VALUES (?, ?)`, deviceID, tid); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// attachDeviceTags 为一批设备补充标签（一次查询，避免 N+1）
func (r *Repository) attachDeviceTags(devices []*model.Device) {
	if len(devices) == 0 {
		return
	}
	in := idList(devices)
	rows, err := r.db.Query(`
		SELECT dt.device_id, t.id, t.name, t.color
		FROM device_tags dt JOIN tags t ON t.id = dt.tag_id
		WHERE dt.device_id IN (` + in + `)
		ORDER BY t.name ASC`)
	if err != nil {
		return
	}
	defer rows.Close()
	byDevice := map[int64][]*model.Tag{}
	for rows.Next() {
		var devID int64
		t := &model.Tag{}
		if err := rows.Scan(&devID, &t.ID, &t.Name, &t.Color); err != nil {
			continue
		}
		byDevice[devID] = append(byDevice[devID], t)
	}
	for _, d := range devices {
		if tags, ok := byDevice[d.ID]; ok {
			d.Tags = tags
		}
	}
}

// attachDetailTelemetry 补充磁盘清单、逐项温度、功耗明细、SVI IP 与 MCloud 版本，并计算有效功耗
func (r *Repository) attachDetailTelemetry(devices []*model.Device) {
	if len(devices) == 0 {
		return
	}
	defer func() {
		for _, dev := range devices {
			dev.HydratePower()
		}
	}()

	in := idList(devices)
	rows, err := r.db.Query(`
		SELECT device_id,
		       COALESCE(disk_details_json,''), COALESCE(temps_json,''), COALESCE(mcloud_version,''),
		       power_watts, power_avg_watts, power_peak_watts, power_capacity_watts,
		       COALESCE(power_supplies_json,''), COALESCE(svi_ips_json,'')
		FROM device_telemetry
		WHERE device_id IN (` + in + `)`)
	if err != nil {
		return
	}
	defer rows.Close()

	type detail struct {
		disks, temps, mcloud               string
		powerWatts, powerAvg, powerPeak    sql.NullFloat64
		powerCapacity                      sql.NullFloat64
		powerSuppliesJSON, sviIPsJSON      string
	}
	byDevice := map[int64]detail{}
	for rows.Next() {
		var devID int64
		var d detail
		if err := rows.Scan(
			&devID, &d.disks, &d.temps, &d.mcloud,
			&d.powerWatts, &d.powerAvg, &d.powerPeak, &d.powerCapacity,
			&d.powerSuppliesJSON, &d.sviIPsJSON,
		); err != nil {
			continue
		}
		byDevice[devID] = d
	}
	for _, dev := range devices {
		if dev.Telemetry == nil {
			continue
		}
		d, ok := byDevice[dev.ID]
		if !ok {
			continue
		}
		if d.disks != "" {
			var list []model.DiskDetail
			if json.Unmarshal([]byte(d.disks), &list) == nil {
				dev.Telemetry.DiskDetails = list
			}
		}
		if d.temps != "" {
			var list []model.TempReading
			if json.Unmarshal([]byte(d.temps), &list) == nil {
				dev.Telemetry.Temps = list
			}
		}
		if d.mcloud != "" {
			dev.Telemetry.MCloudVersion = d.mcloud
		}
		if d.powerWatts.Valid {
			v := d.powerWatts.Float64
			dev.Telemetry.PowerWatts = &v
		}
		if d.powerAvg.Valid {
			v := d.powerAvg.Float64
			dev.Telemetry.PowerAvgWatts = &v
		}
		if d.powerPeak.Valid {
			v := d.powerPeak.Float64
			dev.Telemetry.PowerPeakWatts = &v
		}
		if d.powerCapacity.Valid {
			v := d.powerCapacity.Float64
			dev.Telemetry.PowerCapacityWatts = &v
		}
		if d.powerSuppliesJSON != "" {
			var list []model.PowerSupplyDetail
			if json.Unmarshal([]byte(d.powerSuppliesJSON), &list) == nil {
				dev.Telemetry.PowerSupplies = list
			}
		}
		if d.sviIPsJSON != "" {
			var list []model.SVIIP
			if json.Unmarshal([]byte(d.sviIPsJSON), &list) == nil {
				dev.Telemetry.SVIIPs = list
			}
		}
	}
}

// UpdateDeviceMCloudVersion 单独更新设备的 MCloud 版本（用于环境探测后立即同步到列表徽标）
func (r *Repository) UpdateDeviceMCloudVersion(deviceID int64, mcloudVersion string) error {
	_, err := r.db.Exec(`
		INSERT INTO device_telemetry (device_id, online_status, power_state, health_status, mcloud_version)
		VALUES (?, 'unknown', 'unknown', 'unknown', ?)
		ON CONFLICT(device_id) DO UPDATE SET mcloud_version = excluded.mcloud_version`,
		deviceID, mcloudVersion)
	return err
}

// UpdateDeviceSVIIPs 单独更新交换机等设备的三层 SVI / VLANIF IP 列表
func (r *Repository) UpdateDeviceSVIIPs(deviceID int64, sviIPs []model.SVIIP) error {
	sviJSON := marshalSVIIPs(sviIPs)
	_, err := r.db.Exec(`
		INSERT INTO device_telemetry (device_id, online_status, power_state, health_status, svi_ips_json)
		VALUES (?, 'unknown', 'unknown', 'unknown', ?)
		ON CONFLICT(device_id) DO UPDATE SET svi_ips_json = excluded.svi_ips_json`,
		deviceID, sviJSON)
	return err
}

func idList(devices []*model.Device) string {
	parts := make([]string, 0, len(devices))
	for _, d := range devices {
		parts = append(parts, strconv.FormatInt(d.ID, 10))
	}
	return strings.Join(parts, ",")
}

// marshalDetail 把磁盘与温度序列化成 JSON（供 UpdateTelemetry 写入）
func marshalDetail(t *model.DeviceTelemetry) (string, string) {
	disks, temps := "", ""
	if len(t.DiskDetails) > 0 {
		if b, err := json.Marshal(t.DiskDetails); err == nil {
			disks = string(b)
		}
	}
	if len(t.Temps) > 0 {
		if b, err := json.Marshal(t.Temps); err == nil {
			temps = string(b)
		}
	}
	return disks, temps
}

func marshalPowerSupplies(list []model.PowerSupplyDetail) string {
	if len(list) == 0 {
		return ""
	}
	b, err := json.Marshal(list)
	if err != nil {
		return ""
	}
	return string(b)
}

func marshalSVIIPs(list []model.SVIIP) string {
	if len(list) == 0 {
		return ""
	}
	b, err := json.Marshal(list)
	if err != nil {
		return ""
	}
	return string(b)
}

// tagIDsForDevice 供详情接口返回标签 ID 列表
func (r *Repository) tagIDsForDevice(deviceID int64) []int64 {
	var ids []int64
	rows, err := r.db.Query(`SELECT tag_id FROM device_tags WHERE device_id = ?`, deviceID)
	if err != nil {
		return ids
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	return ids
}

var _ = sql.ErrNoRows
