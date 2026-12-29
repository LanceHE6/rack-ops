package repository

import (
	"database/sql"
	"fmt"
	"math"
	"net"
	"sort"
	"strings"
	"time"

	"github.com/LanceHE6/rackops/internal/model"
)

type NetworkTopologyFilter struct {
	RowID        int64
	RackID       int64
	DeviceType   string
	Subnet       string
	NetworkPlane string
	Status       string
	Query        string
}

func (f NetworkTopologyFilter) HasAny() bool {
	return f.RowID > 0 ||
		f.RackID > 0 ||
		strings.TrimSpace(f.DeviceType) != "" ||
		strings.TrimSpace(f.Subnet) != "" ||
		strings.TrimSpace(f.NetworkPlane) != "" ||
		strings.TrimSpace(f.Status) != "" ||
		strings.TrimSpace(f.Query) != ""
}

// ExtractDeviceSubnets 按顺序从 mgmt_ip / sp_b_ip / bmc_ip 解析合法 IPv4 并去重生成 /24 网段字符串。
func ExtractDeviceSubnets(mgmtIP, spBIP, bmcIP string) []string {
	out := make([]string, 0, 3)
	seen := make(map[string]struct{}, 3)
	for _, raw := range []string{mgmtIP, spBIP, bmcIP} {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		ip := net.ParseIP(s)
		if ip == nil {
			continue
		}
		v4 := ip.To4()
		if v4 == nil {
			continue
		}
		cidr := fmt.Sprintf("%d.%d.%d.0/24", v4[0], v4[1], v4[2])
		if _, ok := seen[cidr]; !ok {
			seen[cidr] = struct{}{}
			out = append(out, cidr)
		}
	}
	return out
}

// DeriveSwitchTier 按 §4.1 规则确定性推导交换机层级（core / access）。
func DeriveSwitchTier(name, hostname string, connectedToExternal bool, otherSwitchCount int) string {
	ln := strings.ToLower(name)
	lh := strings.ToLower(hostname)
	for _, kw := range []string{"core", "spine", "核心", "汇聚"} {
		if strings.Contains(ln, kw) || strings.Contains(lh, kw) {
			return "core"
		}
	}
	if connectedToExternal || otherSwitchCount >= 2 {
		return "core"
	}
	return "access"
}

// DeriveNodeTier 按 §4.1 规则推导节点层级（external / core / access / endpoint）。
func DeriveNodeTier(kind, devType, name, hostname string, connectedToExternal bool, otherSwitchCount int) string {
	if kind == "external" {
		return "external"
	}
	if devType == string(model.DeviceTypeSwitch) {
		return DeriveSwitchTier(name, hostname, connectedToExternal, otherSwitchCount)
	}
	return "endpoint"
}

func isPortNameOrSlot(portName, portSlot, target string) bool {
	return strings.EqualFold(strings.TrimSpace(portSlot), target) ||
		strings.EqualFold(strings.TrimSpace(portName), target)
}

// DeriveLinkNetworkPlane 按 §4.1 规则确定性推导链路网络平面。
func DeriveLinkNetworkPlane(
	storedPlane string,
	hasBPort bool,
	aPortName, aPortSlot, bPortName, bPortSlot string,
	aDevType, aSubBrand, bDevType, bSubBrand string,
) string {
	p := strings.TrimSpace(storedPlane)
	if model.IsValidNetworkPlane(p) {
		return p
	}
	if !hasBPort {
		return model.NetworkPlaneUplink
	}
	if isPortNameOrSlot(aPortName, aPortSlot, "bmc") || isPortNameOrSlot(bPortName, bPortSlot, "bmc") {
		return model.NetworkPlaneBMC
	}
	if isPortNameOrSlot(aPortName, aPortSlot, "mgmt") || isPortNameOrSlot(bPortName, bPortSlot, "mgmt") {
		return model.NetworkPlaneMgmt
	}
	if aDevType == string(model.DeviceTypeStorage) || bDevType == string(model.DeviceTypeStorage) ||
		strings.EqualFold(strings.TrimSpace(aSubBrand), "brocade") || strings.EqualFold(strings.TrimSpace(bSubBrand), "brocade") {
		return model.NetworkPlaneStorage
	}
	if aDevType == string(model.DeviceTypeSwitch) && bDevType == string(model.DeviceTypeSwitch) {
		return model.NetworkPlaneUplink
	}
	return model.NetworkPlaneBusiness
}

func (r *Repository) GetNetworkTopology(filter NetworkTopologyFilter) (*model.NetworkTopologyResponse, error) {
	// 1. 全量机排与机柜（用于 facets）
	rowFacets := make([]model.NetworkTopologyRowFacet, 0)
	rowRows, err := r.db.Query(`SELECT id, name FROM room_rows ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	for rowRows.Next() {
		var rf model.NetworkTopologyRowFacet
		if err := rowRows.Scan(&rf.ID, &rf.Name); err != nil {
			rowRows.Close()
			return nil, err
		}
		rowFacets = append(rowFacets, rf)
	}
	if err := rowRows.Err(); err != nil {
		rowRows.Close()
		return nil, err
	}
	rowRows.Close()

	rackFacets := make([]model.NetworkTopologyRackFacet, 0)
	rackRows, err := r.db.Query(`
		SELECT r.id, r.code, r.name, r.row_id, rr.name
		FROM racks r
		JOIN room_rows rr ON rr.id = r.row_id
		ORDER BY rr.sort_order ASC, r.col_index ASC, r.id ASC`)
	if err != nil {
		return nil, err
	}
	for rackRows.Next() {
		var rkf model.NetworkTopologyRackFacet
		if err := rackRows.Scan(&rkf.ID, &rkf.Code, &rkf.Name, &rkf.RowID, &rkf.RowName); err != nil {
			rackRows.Close()
			return nil, err
		}
		rackFacets = append(rackFacets, rkf)
	}
	if err := rackRows.Err(); err != nil {
		rackRows.Close()
		return nil, err
	}
	rackRows.Close()

	// 2. 加载持久化位置
	posMap := make(map[string]map[string]model.NetworkTopologyPosition)
	posRows, err := r.db.Query(`SELECT node_key, layout_mode, x, y FROM network_topology_positions`)
	if err != nil {
		return nil, err
	}
	for posRows.Next() {
		var nk, mode string
		var x, y float64
		if err := posRows.Scan(&nk, &mode, &x, &y); err != nil {
			posRows.Close()
			return nil, err
		}
		if posMap[nk] == nil {
			posMap[nk] = make(map[string]model.NetworkTopologyPosition)
		}
		posMap[nk][mode] = model.NetworkTopologyPosition{X: x, Y: y}
	}
	if err := posRows.Err(); err != nil {
		posRows.Close()
		return nil, err
	}
	posRows.Close()

	// 3. 加载端口汇总及设备端口名集合（供 q 搜索匹配）
	portSums, err := r.PortSummaries()
	if err != nil {
		return nil, err
	}
	devPortNames := make(map[int64][]string)
	pNameRows, err := r.db.Query(`
		SELECT p.device_id, p.name
		FROM device_ports p
		JOIN devices d ON d.id = p.device_id
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		ORDER BY p.seq ASC, p.id ASC`)
	if err != nil {
		return nil, err
	}
	for pNameRows.Next() {
		var devID int64
		var pName string
		if err := pNameRows.Scan(&devID, &pName); err != nil {
			pNameRows.Close()
			return nil, err
		}
		devPortNames[devID] = append(devPortNames[devID], strings.ToLower(pName))
	}
	if err := pNameRows.Err(); err != nil {
		pNameRows.Close()
		return nil, err
	}
	pNameRows.Close()

	// 4. 加载全部设备节点
	devTags := make(map[int64][]*model.Tag)
	tagRows, err := r.db.Query(`
		SELECT dt.device_id, t.id, t.name, t.color
		FROM device_tags dt
		JOIN tags t ON t.id = dt.tag_id
		ORDER BY t.name ASC`)
	if err != nil {
		return nil, err
	}
	for tagRows.Next() {
		var devID int64
		tg := &model.Tag{}
		if err := tagRows.Scan(&devID, &tg.ID, &tg.Name, &tg.Color); err != nil {
			tagRows.Close()
			return nil, err
		}
		devTags[devID] = append(devTags[devID], tg)
	}
	if err := tagRows.Err(); err != nil {
		tagRows.Close()
		return nil, err
	}
	tagRows.Close()

	devRows, err := r.db.Query(`
		SELECT d.id, d.name, d.hostname, d.type, d.sub_brand, d.vendor, d.model,
		       rr.id, rr.name, r.id, r.code, r.name, d.start_u, d.u_height,
		       d.mgmt_ip, COALESCE(d.sp_b_ip, ''), d.bmc_ip,
		       COALESCE(t.online_status, 'unknown'), COALESCE(t.health_status, 'unknown')
		FROM devices d
		JOIN racks r ON r.id = d.rack_id
		JOIN room_rows rr ON rr.id = r.row_id
		LEFT JOIN device_telemetry t ON t.device_id = d.id
		WHERE COALESCE(NULLIF(d.mount_status, ''), 'mounted') = 'mounted'
		ORDER BY rr.sort_order ASC, r.col_index ASC, d.start_u DESC, d.id ASC`)
	if err != nil {
		return nil, err
	}
	deviceNodes := make([]model.NetworkTopologyNode, 0)
	subnetSet := make(map[string]struct{})
	for devRows.Next() {
		var n model.NetworkTopologyNode
		if err := devRows.Scan(
			&n.DeviceID, &n.Name, &n.Hostname, &n.DeviceType, &n.SubBrand, &n.Vendor, &n.Model,
			&n.RowID, &n.RowName, &n.RackID, &n.RackCode, &n.RackName, &n.StartU, &n.UHeight,
			&n.MgmtIP, &n.SpBIP, &n.BmcIP,
			&n.OnlineStatus, &n.HealthStatus,
		); err != nil {
			devRows.Close()
			return nil, err
		}
		n.Key = fmt.Sprintf("dev:%d", n.DeviceID)
		n.Kind = "device"
		n.Subnets = ExtractDeviceSubnets(n.MgmtIP, n.SpBIP, n.BmcIP)
		for _, s := range n.Subnets {
			subnetSet[s] = struct{}{}
		}
		if sum, ok := portSums[n.DeviceID]; ok {
			n.PortTotal = sum.Total
			n.PortUsed = sum.Used
		}
		if tags := devTags[n.DeviceID]; tags != nil {
			n.Tags = tags
		} else {
			n.Tags = []*model.Tag{}
		}
		if pos := posMap[n.Key]; pos != nil {
			n.Positions = pos
		} else {
			n.Positions = map[string]model.NetworkTopologyPosition{}
		}
		deviceNodes = append(deviceNodes, n)
	}
	if err := devRows.Err(); err != nil {
		devRows.Close()
		return nil, err
	}
	devRows.Close()

	// 5. 加载全部在架链路并聚合外部节点与交换机直连图（用于 tier 推导）
	linkRows, err := r.db.Query(`
		SELECT l.id,
		       pa.id, pa.name, pa.kind, pa.speed_mbps, pa.media, COALESCE(pa.slot, ''), COALESCE(pa.ip_addrs_json, ''),
		       ba.id, ba.name, ba.kind, ba.mode, COALESCE(ba.mlag_id, ''), ba.link_status, ba.speed_mbps,
		       da.id, da.type, da.sub_brand,
		       l.b_port_id, pb.name, pb.kind, pb.speed_mbps, pb.media, COALESCE(pb.slot, ''), COALESCE(pb.ip_addrs_json, ''),
		       bb.id, bb.name, bb.kind, bb.mode, COALESCE(bb.mlag_id, ''), bb.link_status, bb.speed_mbps,
		       db.id, db.type, db.sub_brand,
		       l.b_external, l.cable_kind, l.cable_label, l.length_m, l.status,
		       COALESCE(l.network_plane, ''), COALESCE(l.vlan, ''), l.note
		FROM port_links l
		JOIN device_ports pa ON pa.id = l.a_port_id
		LEFT JOIN device_bond_groups ba ON ba.id = pa.bond_group_id
		JOIN devices da ON da.id = pa.device_id
		LEFT JOIN device_ports pb ON pb.id = l.b_port_id
		LEFT JOIN device_bond_groups bb ON bb.id = pb.bond_group_id
		LEFT JOIN devices db ON db.id = pb.device_id
		WHERE COALESCE(NULLIF(da.mount_status, ''), 'mounted') = 'mounted'
		  AND (db.id IS NULL OR COALESCE(NULLIF(db.mount_status, ''), 'mounted') = 'mounted')
		ORDER BY l.id ASC`)
	if err != nil {
		return nil, err
	}

	allLinks := make([]model.NetworkTopologyLink, 0)
	extNameSet := make(map[string]struct{})
	switchExtConn := make(map[int64]bool)
	switchPeerSet := make(map[int64]map[int64]struct{})
	planeSet := make(map[string]struct{})
	cableSet := make(map[string]struct{})
	statusSet := make(map[string]struct{})

	for linkRows.Next() {
		var (
			id                                           int64
			aPortID                                      int64
			aPortName, aPortKind, aPortMedia, aPortSlot  string
			aPortIPJSON                                  string
			aPortSpeed                                   int
			baID, baSpeed                                sql.NullInt64
			baName, baKind, baMode, baMlagID, baStatus   sql.NullString
			aDevID                                       int64
			aDevType, aSubBrand                          string
			bPortID, bDevID                              sql.NullInt64
			bPortName, bPortKind, bPortMedia, bPortSlot  sql.NullString
			bPortIPJSON                                  sql.NullString
			bPortSpeed                                   sql.NullInt64
			bbID, bbSpeed                                sql.NullInt64
			bbName, bbKind, bbMode, bbMlagID, bbStatus   sql.NullString
			bDevType, bSubBrand                          sql.NullString
			bExternal, cableKind, cableLabel, status     string
			storedPlane, vlan, note                      string
			lengthM                                      sql.NullFloat64
		)
		if err := linkRows.Scan(
			&id,
			&aPortID, &aPortName, &aPortKind, &aPortSpeed, &aPortMedia, &aPortSlot, &aPortIPJSON,
			&baID, &baName, &baKind, &baMode, &baMlagID, &baStatus, &baSpeed,
			&aDevID, &aDevType, &aSubBrand,
			&bPortID, &bPortName, &bPortKind, &bPortSpeed, &bPortMedia, &bPortSlot, &bPortIPJSON,
			&bbID, &bbName, &bbKind, &bbMode, &bbMlagID, &bbStatus, &bbSpeed,
			&bDevID, &bDevType, &bSubBrand,
			&bExternal, &cableKind, &cableLabel, &lengthM, &status,
			&storedPlane, &vlan, &note,
		); err != nil {
			linkRows.Close()
			return nil, err
		}

		normExt := strings.TrimSpace(bExternal)
		sourceKey := fmt.Sprintf("dev:%d", aDevID)
		var targetKey string
		if bPortID.Valid && bDevID.Valid {
			targetKey = fmt.Sprintf("dev:%d", bDevID.Int64)
		} else if normExt != "" {
			targetKey = "ext:" + normExt
			extNameSet[normExt] = struct{}{}
		} else {
			continue
		}

		plane := DeriveLinkNetworkPlane(
			storedPlane,
			bPortID.Valid,
			aPortName, aPortSlot, bPortName.String, bPortSlot.String,
			aDevType, aSubBrand, bDevType.String, bSubBrand.String,
		)

		tl := model.NetworkTopologyLink{
			ID:             id,
			SourceKey:      sourceKey,
			TargetKey:      targetKey,
			APortID:        aPortID,
			APortName:      aPortName,
			APortKind:      aPortKind,
			APortSpeedMbps: aPortSpeed,
			APortMedia:     aPortMedia,
			APortIPs:       parsePortIPs(aPortIPJSON),
			ABondGroup:     buildPortBondBrief(baID, baName, baKind, baMode, baMlagID, baStatus, baSpeed),
			BPortName:      bPortName.String,
			BPortKind:      bPortKind.String,
			BPortSpeedMbps: int(bPortSpeed.Int64),
			BPortMedia:     bPortMedia.String,
			BExternal:      normExt,
			CableKind:      cableKind,
			CableLabel:     cableLabel,
			Status:         status,
			NetworkPlane:   plane,
			VLAN:           vlan,
			Note:           note,
		}
		if bPortID.Valid {
			v := bPortID.Int64
			tl.BPortID = &v
			tl.BPortIPs = parsePortIPs(bPortIPJSON.String)
			tl.BBondGroup = buildPortBondBrief(bbID, bbName, bbKind, bbMode, bbMlagID, bbStatus, bbSpeed)
		}
		if lengthM.Valid {
			v := lengthM.Float64
			tl.LengthM = &v
		}
		allLinks = append(allLinks, tl)

		if plane != "" {
			planeSet[plane] = struct{}{}
		}
		if cableKind != "" {
			cableSet[cableKind] = struct{}{}
		}
		if status != "" {
			statusSet[status] = struct{}{}
		}

		// 非故障链路用于推导交换机核心/接入层级
		if status != model.LinkStatusFault {
			if !bPortID.Valid {
				if aDevType == string(model.DeviceTypeSwitch) {
					switchExtConn[aDevID] = true
				}
			} else if bDevID.Valid && aDevType == string(model.DeviceTypeSwitch) && bDevType.String == string(model.DeviceTypeSwitch) && bDevID.Int64 != aDevID {
				if switchPeerSet[aDevID] == nil {
					switchPeerSet[aDevID] = make(map[int64]struct{})
				}
				switchPeerSet[aDevID][bDevID.Int64] = struct{}{}
				if switchPeerSet[bDevID.Int64] == nil {
					switchPeerSet[bDevID.Int64] = make(map[int64]struct{})
				}
				switchPeerSet[bDevID.Int64][aDevID] = struct{}{}
			}
		}
	}
	if err := linkRows.Err(); err != nil {
		linkRows.Close()
		return nil, err
	}
	linkRows.Close()

	// 6. 填充设备节点 tier
	for i := range deviceNodes {
		n := &deviceNodes[i]
		n.Tier = DeriveNodeTier(n.Kind, n.DeviceType, n.Name, n.Hostname, switchExtConn[n.DeviceID], len(switchPeerSet[n.DeviceID]))
	}

	// 7. 构造外部节点列表（按名称排序，确定性输出）
	extNames := sortedKeys(extNameSet)
	externalNodes := make([]model.NetworkTopologyNode, 0, len(extNames))
	for _, name := range extNames {
		key := "ext:" + name
		pos := posMap[key]
		if pos == nil {
			pos = map[string]model.NetworkTopologyPosition{}
		}
		externalNodes = append(externalNodes, model.NetworkTopologyNode{
			Key:        key,
			Kind:       "external",
			DeviceID:   0,
			Name:       name,
			DeviceType: "external",
			Tier:       "external",
			Subnets:    []string{},
			Tags:       []*model.Tag{},
			Positions:  pos,
		})
	}

	allNodes := make([]model.NetworkTopologyNode, 0, len(deviceNodes)+len(externalNodes))
	allNodes = append(allNodes, deviceNodes...)
	allNodes = append(allNodes, externalNodes...)

	facets := model.NetworkTopologyFacets{
		Rows:          rowFacets,
		Racks:         rackFacets,
		Subnets:       sortedKeys(subnetSet),
		NetworkPlanes: sortedKeys(planeSet),
		CableKinds:    sortedKeys(cableSet),
		Statuses:      sortedKeys(statusSet),
	}

	// 8. 按过滤条件裁剪子图
	nodes, links := filterNetworkTopologyGraph(allNodes, allLinks, devPortNames, filter)
	stats := computeNetworkTopologyStats(nodes, links)

	return &model.NetworkTopologyResponse{
		Nodes:  nodes,
		Links:  links,
		Facets: facets,
		Stats:  stats,
	}, nil
}

func filterNetworkTopologyGraph(
	allNodes []model.NetworkTopologyNode,
	allLinks []model.NetworkTopologyLink,
	devPortNames map[int64][]string,
	filter NetworkTopologyFilter,
) ([]model.NetworkTopologyNode, []model.NetworkTopologyLink) {
	devType := strings.TrimSpace(filter.DeviceType)
	subnet := strings.TrimSpace(filter.Subnet)
	plane := strings.TrimSpace(filter.NetworkPlane)
	status := strings.TrimSpace(filter.Status)
	q := strings.ToLower(strings.TrimSpace(filter.Query))

	hasAny := filter.RowID > 0 || filter.RackID > 0 || devType != "" || subnet != "" || plane != "" || status != "" || q != ""
	if !hasAny {
		return allNodes, allLinks
	}

	nodeByKey := make(map[string]model.NetworkTopologyNode, len(allNodes))
	for _, n := range allNodes {
		nodeByKey[n.Key] = n
	}

	passesStructEndpoint := func(n model.NetworkTopologyNode) bool {
		if n.Kind == "external" {
			return devType == "" || devType == "external"
		}
		if filter.RowID > 0 && n.RowID != filter.RowID {
			return false
		}
		if filter.RackID > 0 && n.RackID != filter.RackID {
			return false
		}
		if devType != "" && n.DeviceType != devType {
			return false
		}
		if subnet != "" && !stringSliceContains(n.Subnets, subnet) {
			return false
		}
		return true
	}

	nodeMatchesQ := func(n model.NetworkTopologyNode) bool {
		if q == "" {
			return true
		}
		if strings.Contains(strings.ToLower(n.Name), q) ||
			strings.Contains(strings.ToLower(n.Hostname), q) ||
			strings.Contains(strings.ToLower(n.MgmtIP), q) ||
			strings.Contains(strings.ToLower(n.SpBIP), q) ||
			strings.Contains(strings.ToLower(n.BmcIP), q) ||
			strings.Contains(strings.ToLower(n.RackCode), q) ||
			strings.Contains(strings.ToLower(n.RackName), q) ||
			strings.Contains(strings.ToLower(n.RowName), q) {
			return true
		}
		for _, tg := range n.Tags {
			if strings.Contains(strings.ToLower(tg.Name), q) {
				return true
			}
		}
		if n.Kind == "device" {
			for _, pn := range devPortNames[n.DeviceID] {
				if strings.Contains(pn, q) {
					return true
				}
			}
		}
		return false
	}

	linkMatchesOwnQ := func(l model.NetworkTopologyLink) bool {
		if q == "" {
			return true
		}
		if strings.Contains(strings.ToLower(l.CableLabel), q) ||
			strings.Contains(strings.ToLower(l.APortName), q) ||
			strings.Contains(strings.ToLower(l.BPortName), q) ||
			strings.Contains(strings.ToLower(l.BExternal), q) ||
			strings.Contains(strings.ToLower(l.VLAN), q) {
			return true
		}
		if l.ABondGroup != nil && strings.Contains(strings.ToLower(l.ABondGroup.Name), q) {
			return true
		}
		if l.BBondGroup != nil && strings.Contains(strings.ToLower(l.BBondGroup.Name), q) {
			return true
		}
		for _, ip := range l.APortIPs {
			if strings.Contains(strings.ToLower(ip.IP), q) || strings.Contains(strings.ToLower(ip.Via), q) {
				return true
			}
		}
		for _, ip := range l.BPortIPs {
			if strings.Contains(strings.ToLower(ip.IP), q) || strings.Contains(strings.ToLower(ip.Via), q) {
				return true
			}
		}
		return false
	}

	candidateLinks := make([]model.NetworkTopologyLink, 0)
	linkedKeys := make(map[string]bool)
	for _, l := range allLinks {
		if plane != "" && l.NetworkPlane != plane {
			continue
		}
		if status != "" && l.Status != status {
			continue
		}
		src, okSrc := nodeByKey[l.SourceKey]
		dst, okDst := nodeByKey[l.TargetKey]
		if !okSrc || !okDst {
			continue
		}
		if !passesStructEndpoint(src) || !passesStructEndpoint(dst) {
			continue
		}
		if q != "" && !((nodeMatchesQ(src) && nodeMatchesQ(dst)) || linkMatchesOwnQ(l)) {
			continue
		}
		candidateLinks = append(candidateLinks, l)
		linkedKeys[l.SourceKey] = true
		linkedKeys[l.TargetKey] = true
	}

	hasLinkScopeFilter := plane != "" || status != ""
	filteredNodes := make([]model.NetworkTopologyNode, 0, len(allNodes))
	keptNodeKeys := make(map[string]bool, len(allNodes))

	for _, n := range allNodes {
		if n.Kind == "external" {
			if !passesStructEndpoint(n) {
				continue
			}
			// 仅当显式指定 device_type=external 且无其它位置/网段/链路条件冲突时，允许无链路保留
			explicitExtOnly := devType == "external" && filter.RowID == 0 && filter.RackID == 0 && subnet == "" && !hasLinkScopeFilter
			if explicitExtOnly {
				if q != "" && !nodeMatchesQ(n) && !linkedKeys[n.Key] {
					continue
				}
			} else {
				if !linkedKeys[n.Key] {
					continue
				}
			}
		} else {
			if !passesStructEndpoint(n) {
				continue
			}
			if hasLinkScopeFilter && !linkedKeys[n.Key] {
				continue
			}
			if q != "" && !nodeMatchesQ(n) && !linkedKeys[n.Key] {
				continue
			}
		}
		filteredNodes = append(filteredNodes, n)
		keptNodeKeys[n.Key] = true
	}

	// 强制执行引用完整性：绝不返回悬空端点链路
	filteredLinks := make([]model.NetworkTopologyLink, 0, len(candidateLinks))
	for _, l := range candidateLinks {
		if keptNodeKeys[l.SourceKey] && keptNodeKeys[l.TargetKey] {
			filteredLinks = append(filteredLinks, l)
		}
	}

	return filteredNodes, filteredLinks
}

func computeNetworkTopologyStats(nodes []model.NetworkTopologyNode, links []model.NetworkTopologyLink) model.NetworkTopologyStats {
	stats := model.NetworkTopologyStats{
		TotalNodes: len(nodes),
		TotalLinks: len(links),
	}
	incident := make(map[string]bool, len(nodes))
	for _, l := range links {
		incident[l.SourceKey] = true
		incident[l.TargetKey] = true
		switch l.Status {
		case model.LinkStatusUp:
			stats.UpLinks++
		case model.LinkStatusReserved:
			stats.ReservedLinks++
		case model.LinkStatusFault:
			stats.FaultLinks++
		}
	}
	for _, n := range nodes {
		if n.Kind == "external" {
			stats.ExternalNodes++
		} else {
			stats.DeviceNodes++
			if !incident[n.Key] {
				stats.IsolatedDevices++
			}
		}
	}
	return stats
}

func sortedKeys(m map[string]struct{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func stringSliceContains(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

// SaveNetworkTopologyLayout 在单事务中持久化网络拓扑节点自定义位置。
func (r *Repository) SaveNetworkTopologyLayout(layoutMode string, positions []model.NetworkTopologyLayoutPosition) (int, error) {
	if layoutMode != "tier" && layoutMode != "rack" {
		return 0, fmt.Errorf("无效的布局模式 %q，仅支持 tier 或 rack", layoutMode)
	}
	for i, p := range positions {
		if strings.TrimSpace(p.NodeKey) == "" {
			return 0, fmt.Errorf("positions[%d].node_key 不能为空", i)
		}
		if math.IsNaN(p.X) || math.IsInf(p.X, 0) || math.IsNaN(p.Y) || math.IsInf(p.Y, 0) {
			return 0, fmt.Errorf("positions[%d] 坐标必须为有限数值", i)
		}
	}

	tx, err := r.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	now := time.Now()
	saved := 0
	for _, p := range positions {
		nk := strings.TrimSpace(p.NodeKey)
		if _, err := tx.Exec(`
			INSERT INTO network_topology_positions (node_key, layout_mode, x, y, updated_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(node_key, layout_mode) DO UPDATE SET
				x = excluded.x,
				y = excluded.y,
				updated_at = excluded.updated_at`,
			nk, layoutMode, p.X, p.Y, now); err != nil {
			return 0, err
		}
		saved++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return saved, nil
}

// ResetNetworkTopologyLayout 清空指定布局模式（或全部模式）下的持久化坐标。
func (r *Repository) ResetNetworkTopologyLayout(layoutMode string) error {
	mode := strings.TrimSpace(layoutMode)
	if mode == "" {
		_, err := r.db.Exec(`DELETE FROM network_topology_positions`)
		return err
	}
	if mode != "tier" && mode != "rack" {
		return fmt.Errorf("无效的布局模式 %q，仅支持 tier 或 rack", mode)
	}
	_, err := r.db.Exec(`DELETE FROM network_topology_positions WHERE layout_mode = ?`, mode)
	return err
}
