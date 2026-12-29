package collector

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

type Engine struct {
	repo         *repository.Repository
	pollInterval time.Duration
	stopCh       chan struct{}
	mu           sync.Mutex
	collecting   bool
}

func NewEngine(repo *repository.Repository, intervalSec int) *Engine {
	if intervalSec < 30 {
		intervalSec = 300
	}
	return &Engine{
		repo:         repo,
		pollInterval: time.Duration(intervalSec) * time.Second,
		stopCh:       make(chan struct{}),
	}
}

func (e *Engine) Start() {
	go func() {
		// 启动后 3 秒触发一次初次采集
		select {
		case <-time.After(3 * time.Second):
			e.CollectAll()
		case <-e.stopCh:
			return
		}

		ticker := time.NewTicker(e.pollInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				e.CollectAll()
			case <-e.stopCh:
				return
			}
		}
	}()
}

func (e *Engine) Stop() {
	close(e.stopCh)
}

func (e *Engine) CollectAll() {
	e.mu.Lock()
	if e.collecting {
		e.mu.Unlock()
		return
	}
	e.collecting = true
	e.mu.Unlock()

	defer func() {
		e.mu.Lock()
		e.collecting = false
		e.mu.Unlock()
	}()

	devices, err := e.repo.ListAllDevices()
	if err != nil {
		return
	}

	sem := make(chan struct{}, 10) // 最多并发 10 台
	var wg sync.WaitGroup

	for _, dev := range devices {
		wg.Add(1)
		sem <- struct{}{}
		go func(d *model.Device) {
			defer wg.Done()
			defer func() { <-sem }()
			_ = e.CollectDevice(d.ID)
		}(dev)
	}

	wg.Wait()
}

func (e *Engine) CollectDevice(deviceID int64) error {
	dev, err := e.repo.GetDeviceByID(deviceID)
	if err != nil {
		return err
	}
	// 已下架设备跳过采集
	if dev.MountStatus == model.MountStatusUnmounted {
		return nil
	}
	// 演示设备不参与真实采集，避免覆盖演示遥测数据
	if strings.Contains(dev.Notes, "[demo]") {
		return nil
	}
	cred, bmcPass, sshSecret, spBSSHSecret, _ := e.repo.GetDecryptedDeviceCredentialFull(deviceID)

	telemetry := &model.DeviceTelemetry{
		DeviceID:     deviceID,
		OnlineStatus: "unknown",
		PowerState:   "unknown",
		HealthStatus: "unknown",
	}

	now := time.Now()
	telemetry.LastCollectedAt = &now

	// 1. 如果配置了 BMC，优先尝试带外 (Redfish/IPMI)
	var bmcPort *bmcPortInfo
	if dev.BmcIP != "" && cred != nil {
		if cred.BmcProtocol == "redfish" || cred.BmcProtocol == "" {
			var probe bmcPortInfo
			err = collectRedfish(dev, cred, bmcPass, telemetry, &probe)
			if probe.Mac != "" || len(probe.IPAddresses) > 0 {
				bmcPort = &probe
			}
		} else {
			err = collectIPMIPing(dev, cred, telemetry)
		}
	}

	// 2. 如果配置了 SSH（非 Telnet 协议），通过 SSH 补充探测系统/硬件信息
	if dev.MgmtIP != "" && cred != nil && cred.TerminalProtocol != "telnet" && (cred.SSHUser != "" || sshSecret != "") {
		_ = collectSSH(dev, cred, sshSecret, telemetry, nil)
	}

	// 2b. SAN 存储双控（SP-B）：同步探测第二控制器连通性
	if (dev.Type == model.DeviceTypeStorage || strings.TrimSpace(dev.SpBIP) != "") &&
		strings.TrimSpace(dev.SpBIP) != "" &&
		strings.TrimSpace(dev.SpBIP) != strings.TrimSpace(dev.MgmtIP) {
		collectSANSecondarySP(dev, cred, sshSecret, spBSSHSecret, telemetry)
	}

	// 3. 如果依然未连通（或终端协议为 Telnet），执行基础 TCP 探测确认存活
	if telemetry.OnlineStatus == "unknown" {
		targetIP := dev.MgmtIP
		if targetIP == "" {
			targetIP = dev.SpBIP
		}
		if targetIP == "" {
			targetIP = dev.BmcIP
		}
		if targetIP != "" {
			targetPort := 22
			if dev.MgmtIP != "" && cred != nil {
				if cred.TerminalProtocol == "telnet" {
					targetPort = cred.SSHPort
					if targetPort <= 0 {
						targetPort = 23
					}
				} else if cred.SSHPort > 0 {
					targetPort = cred.SSHPort
				}
			} else if dev.MgmtIP == "" && cred != nil && cred.BmcPort > 0 {
				targetPort = cred.BmcPort
			}
			conn, err := net.DialTimeout("tcp", net.JoinHostPort(targetIP, strconv.Itoa(targetPort)), 2*time.Second)
			if err == nil {
				conn.Close()
				telemetry.OnlineStatus = "online"
				if telemetry.HealthStatus == "unknown" {
					telemetry.HealthStatus = "ok"
				}
			} else {
				telemetry.OnlineStatus = "offline"
				telemetry.LastError = err.Error()
			}
		}
	}

	// 计算总体健康度
	if telemetry.HealthStatus == "unknown" {
		if telemetry.OnlineStatus == "online" {
			telemetry.HealthStatus = "ok"
		} else if telemetry.OnlineStatus == "offline" {
			telemetry.HealthStatus = "critical"
		}
	}

	// 采集仅更新 device_telemetry，不覆盖业务网口与 3D 槽位；仅静默回填服务器带外 BMC 口 MAC/IP
	if bmcPort != nil && dev.Type == model.DeviceTypeServer {
		_, _ = e.repo.BackfillDeviceBMCPort(dev.ID, bmcPort.Mac, bmcPort.SpeedMbps, bmcPort.LinkStatus, bmcPort.IPAddresses)
	}

	return e.repo.UpdateTelemetry(telemetry)
}

// Redfish 规范采集（兼容浪潮 M5/M6、超聚变、宁畅、海光）
func collectRedfish(dev *model.Device, cred *model.DeviceCredential, password string, t *model.DeviceTelemetry, bmcOut *bmcPortInfo) error {
	port := cred.BmcPort
	if port <= 0 {
		port = 443
	}

	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		DialContext: (&net.Dialer{
			Timeout: 3 * time.Second,
		}).DialContext,
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   6 * time.Second,
	}

	baseURL := fmt.Sprintf("https://%s:%d/redfish/v1", dev.BmcIP, port)

	// GET /redfish/v1/Systems
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, "GET", baseURL+"/Systems", nil)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = err.Error()
		return err
	}
	if cred.BmcUser != "" {
		req.SetBasicAuth(cred.BmcUser, password)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = "Redfish connect failed: " + err.Error()
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		t.OnlineStatus = "online"
		t.LastError = "Redfish auth failed: 401 Unauthorized"
		return fmt.Errorf("redfish 401 unauthorized")
	}

	t.OnlineStatus = "online"

	var systemsCollection struct {
		Members []struct {
			ODataID string `json:"@odata.id"`
		} `json:"Members"`
	}
	body, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(body, &systemsCollection); err == nil && len(systemsCollection.Members) > 0 {
		sysURL := systemsCollection.Members[0].ODataID
		if !strings.HasPrefix(sysURL, "http") {
			sysURL = fmt.Sprintf("https://%s:%d%s", dev.BmcIP, port, sysURL)
		}
		parseRedfishSystem(client, sysURL, cred.BmcUser, password, t)
		// 物理磁盘与存储控制器信息
		parseRedfishStorage(client, fmt.Sprintf("https://%s:%d", dev.BmcIP, port), sysURL, cred.BmcUser, password, t)
	}

	// 探测温度：优先 Chassis/1，失败则从 Chassis 集合取第一个机箱
	chassisURL := fmt.Sprintf("https://%s:%d/redfish/v1/Chassis/1", dev.BmcIP, port)
	thermalURL := chassisURL + "/Thermal"
	if !parseRedfishThermal(client, thermalURL, cred.BmcUser, password, t) {
		if altChassis := firstChassisURL(client, dev.BmcIP, port, cred.BmcUser, password); altChassis != "" {
			chassisURL = altChassis
			parseRedfishThermal(client, chassisURL+"/Thermal", cred.BmcUser, password, t)
		}
	}

	// 探测功耗与电源模块（兼容标准 /Power 与现代 /PowerSubsystem）
	collectRedfishPower(client, baseURL, chassisURL, cred.BmcUser, password, t)

	if bmcOut != nil && dev.Type == model.DeviceTypeServer {
		*bmcOut = readRedfishBMCMAC(client, baseURL, dev.BmcIP, cred.BmcUser, password)
	}

	return nil
}

// redfishGET 简单封装：带 BasicAuth 的 GET，返回 body 与是否成功
func redfishGET(client *http.Client, url, user, pass string) ([]byte, bool) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, false
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, false
	}
	return body, true
}

// firstChassisURL 从 /Chassis 集合里取第一个机箱的 @odata.id
func firstChassisURL(client *http.Client, ip string, port int, user, pass string) string {
	body, ok := redfishGET(client, fmt.Sprintf("https://%s:%d/redfish/v1/Chassis", ip, port), user, pass)
	if !ok {
		return ""
	}
	var coll struct {
		Members []struct {
			ODataID string `json:"@odata.id"`
		} `json:"Members"`
	}
	if json.Unmarshal(body, &coll) != nil || len(coll.Members) == 0 {
		return ""
	}
	id := coll.Members[0].ODataID
	if !strings.HasPrefix(id, "http") {
		id = fmt.Sprintf("https://%s:%d%s", ip, port, id)
	}
	return id
}

// parseRedfishStorage 解析存储控制器与物理磁盘（型号/容量/介质/健康）
func parseRedfishStorage(client *http.Client, base, sysURL, user, pass string, t *model.DeviceTelemetry) {
	// 不同厂商的存储集合路径不一致：标准 /Storage，部分平台 /Storages
	var storageURLs []string
	for _, cand := range []string{sysURL + "/Storage", sysURL + "/Storages"} {
		body, ok := redfishGET(client, cand, user, pass)
		if !ok {
			continue
		}
		refs := odataRefs(body)
		if len(refs) == 0 {
			continue
		}
		for _, r := range refs {
			storageURLs = append(storageURLs, absURL(base, r))
		}
		if len(storageURLs) > 0 {
			break
		}
	}

	var drives []model.DiskDetail
	seen := map[string]bool{}

	collect := func(driveRefs []string) {
		for _, du := range driveRefs {
			if len(drives) >= 128 {
				return
			}
			du = absURL(base, du)
			if seen[du] {
				continue
			}
			seen[du] = true
			d, ok := readDrive(client, du, user, pass)
			if ok {
				drives = append(drives, d)
			}
		}
	}

	for _, su := range storageURLs {
		body, ok := redfishGET(client, su, user, pass)
		if !ok {
			continue
		}
		var ctrl struct {
			Drives []json.RawMessage `json:"Drives"`
			Links  struct {
				Drives []json.RawMessage `json:"Drives"`
			} `json:"Links"`
		}
		if json.Unmarshal(body, &ctrl) != nil {
			continue
		}
		refs := rawToRefs(ctrl.Drives)
		if len(refs) == 0 {
			refs = rawToRefs(ctrl.Links.Drives)
		}
		collect(refs)
	}

	// 兜底：直接从机箱的 Drives 集合读取（部分平台只暴露机箱级磁盘）
	if len(drives) == 0 {
		if body, ok := redfishGET(client, base+"/redfish/v1/Chassis/1/Drives", user, pass); ok {
			collect(odataRefs(body))
		}
	}

	if len(drives) == 0 {
		return
	}
	t.DiskDetails = drives
	t.DiskCount = len(drives)
	t.DiskHealthSummary = diskSummary(drives)
}

// readDrive 解析单块物理磁盘
func readDrive(client *http.Client, url, user, pass string) (model.DiskDetail, bool) {
	body, ok := redfishGET(client, url, user, pass)
	if !ok {
		return model.DiskDetail{}, false
	}
	var drive struct {
		ID            string `json:"Id"`
		Name          string `json:"Name"`
		Model         string `json:"Model"`
		Manufacturer  string `json:"Manufacturer"`
		SerialNumber  string `json:"SerialNumber"`
		CapacityBytes int64  `json:"CapacityBytes"`
		MediaType     string `json:"MediaType"`
		Protocol      string `json:"Protocol"`
		RotationRPM   int    `json:"RotationSpeedRPM"`
		Location      any    `json:"Location"`
		Status        struct {
			Health string `json:"Health"`
			State  string `json:"State"`
		} `json:"Status"`
	}
	if json.Unmarshal(body, &drive) != nil {
		return model.DiskDetail{}, false
	}
	if drive.ID == "" && drive.Model == "" && drive.CapacityBytes == 0 {
		return model.DiskDetail{}, false
	}

	dd := model.DiskDetail{
		Name:   drive.ID,
		Model:  strings.TrimSpace(drive.Model),
		Serial: strings.TrimSpace(drive.SerialNumber),
		SizeGB: int(drive.CapacityBytes / 1000000000),
		Health: drive.Status.Health,
	}
	if dd.Name == "" {
		dd.Name = drive.Name
	}
	// 部分平台不报型号，用厂商补位，避免列表里全是“未知”
	if dd.Model == "" {
		dd.Model = strings.TrimSpace(drive.Manufacturer)
	}
	media := strings.ToUpper(strings.TrimSpace(drive.MediaType))
	switch {
	case strings.Contains(media, "SSD"):
		dd.Media = "SSD"
	case strings.Contains(media, "HDD"):
		dd.Media = "HDD"
	case drive.RotationRPM > 0:
		dd.Media = "HDD"
	case drive.CapacityBytes > 0:
		dd.Media = "SSD"
	}
	return dd, true
}

// odataRefs 从集合响应里取出成员引用（成员可能是字符串或对象）
func odataRefs(body []byte) []string {
	var coll struct {
		Members []json.RawMessage `json:"Members"`
	}
	if json.Unmarshal(body, &coll) != nil {
		return nil
	}
	return rawToRefs(coll.Members)
}

func rawToRefs(raw []json.RawMessage) []string {
	var out []string
	for _, r := range raw {
		var s string
		if json.Unmarshal(r, &s) == nil && s != "" {
			out = append(out, s)
			continue
		}
		var obj struct {
			ODataID string `json:"@odata.id"`
		}
		if json.Unmarshal(r, &obj) == nil && obj.ODataID != "" {
			out = append(out, obj.ODataID)
		}
	}
	return out
}

// absURL 把相对 @odata.id 拼成绝对地址（自动避免 /redfish/v1 重复拼接）
func absURL(base, ref string) string {
	if ref == "" {
		return ""
	}
	if strings.HasPrefix(ref, "http") {
		return ref
	}
	cleanBase := strings.TrimRight(base, "/")
	if strings.HasPrefix(ref, "/redfish/") && strings.HasSuffix(cleanBase, "/redfish/v1") {
		cleanBase = strings.TrimSuffix(cleanBase, "/redfish/v1")
	}
	if !strings.HasPrefix(ref, "/") {
		return cleanBase + "/" + ref
	}
	return cleanBase + ref
}

func diskSummary(drives []model.DiskDetail) string {
	byKey := map[string]int{}
	order := []string{}
	for _, d := range drives {
		size := ""
		if d.SizeGB >= 1000 {
			size = fmt.Sprintf("%.1gTB", float64(d.SizeGB)/1000)
		} else {
			size = fmt.Sprintf("%dGB", d.SizeGB)
		}
		key := strings.TrimSpace(size + " " + d.Media)
		if byKey[key] == 0 {
			order = append(order, key)
		}
		byKey[key]++
	}
	parts := make([]string, 0, len(order))
	for _, k := range order {
		parts = append(parts, fmt.Sprintf("%d*%s", byKey[k], k))
	}
	return fmt.Sprintf("%d 块 · %s", len(drives), strings.Join(parts, " + "))
}

// parseLsblkSize 把 lsblk 的 SIZE 文本（如 8T / 1.92T / 500G）换算为 GB
func parseLsblkSize(s string) int {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	unit := s[len(s)-1]
	if unit < '0' || unit > '9' {
		s = s[:len(s)-1]
	} else {
		unit = 'G'
	}
	val, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil {
		return 0
	}
	switch unit {
	case 'T', 't':
		return int(val * 1000)
	case 'G', 'g':
		return int(val)
	case 'M', 'm':
		return int(val / 1000)
	}
	return 0
}

// parseLSBLKPairLine 解析 `lsblk -P` 单行 KEY="VALUE" 键值对
func parseLSBLKPairLine(line string) map[string]string {
	res := map[string]string{}
	i := 0
	n := len(line)
	for i < n {
		for i < n && (line[i] == ' ' || line[i] == '\t') {
			i++
		}
		if i >= n {
			break
		}
		eq := strings.IndexByte(line[i:], '=')
		if eq <= 0 {
			break
		}
		key := line[i : i+eq]
		i += eq + 1
		if i >= n || line[i] != '"' {
			break
		}
		i++ // skip opening quote
		var val strings.Builder
		for i < n && line[i] != '"' {
			if line[i] == '\\' && i+1 < n {
				i++
			}
			val.WriteByte(line[i])
			i++
		}
		if i < n && line[i] == '"' {
			i++
		}
		res[key] = strings.TrimSpace(val.String())
	}
	return res
}

// isRemoteOrNonLocalDisk 判断 lsblk 块设备是否为多路径 LUN、SAN(FC/iSCSI/NVMe-oF)、USB 或虚拟块设备
func isRemoteOrNonLocalDisk(name, tran, subsystems string, mpathSlaves map[string]bool) bool {
	if mpathSlaves[name] {
		return true
	}
	ln := strings.ToLower(name)
	for _, prefix := range []string{"loop", "ram", "zram", "rbd", "nbd", "drbd", "dm-", "md", "sr", "fd"} {
		if strings.HasPrefix(ln, prefix) {
			return true
		}
	}
	lt := strings.ToLower(strings.TrimSpace(tran))
	switch lt {
	case "iscsi", "fc", "fcoe", "srp", "usb", "rdma", "nvme-fc", "nvme-tcp", "nvme-rdma":
		return true
	}
	ls := strings.ToLower(strings.TrimSpace(subsystems))
	for _, remoteSub := range []string{"nvme-fabrics", "iscsi", "fc", "fcoe", "usb", "rbd", "nbd", "srp", "rdma"} {
		if strings.Contains(ls, remoteSub) {
			return true
		}
	}
	return false
}

// parseLocalLSBLKDisks 解析 lsblk -P 与多路径标记输出，仅保留服务器本地物理磁盘
func parseLocalLSBLKDisks(raw string) []model.DiskDetail {
	lsblkPart, mpathPart, _ := strings.Cut(raw, "___MPATH___")
	mpathSlaves := map[string]bool{}
	for _, line := range strings.Split(mpathPart, "\n") {
		if n := strings.TrimSpace(line); n != "" {
			mpathSlaves[n] = true
		}
	}

	var disks []model.DiskDetail
	for _, line := range strings.Split(lsblkPart, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		kv := parseLSBLKPairLine(line)
		if kv["TYPE"] != "disk" {
			continue
		}
		name := kv["NAME"]
		if name == "" || isRemoteOrNonLocalDisk(name, kv["TRAN"], kv["SUBSYSTEMS"], mpathSlaves) {
			continue
		}
		media := ""
		switch kv["ROTA"] {
		case "0":
			media = "SSD"
		case "1":
			media = "HDD"
		}
		disks = append(disks, model.DiskDetail{
			Name:   name,
			Model:  kv["MODEL"],
			SizeGB: parseLsblkSize(kv["SIZE"]),
			Media:  media,
		})
	}
	return disks
}

func parseRedfishSystem(client *http.Client, url, user, pass string, t *model.DeviceTelemetry) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return
	}
	defer resp.Body.Close()

	var data struct {
		PowerState string `json:"PowerState"`
		Status     struct {
			Health     string `json:"Health"`
			HealthRoll string `json:"HealthRollup"`
			State      string `json:"State"`
		} `json:"Status"`
		Manufacturer     string `json:"Manufacturer"`
		Model            string `json:"Model"`
		SerialNumber     string `json:"SerialNumber"`
		ProcessorSummary struct {
			Count int    `json:"Count"`
			Model string `json:"Model"`
		} `json:"ProcessorSummary"`
		MemorySummary struct {
			TotalSystemMemoryGiB int `json:"TotalSystemMemoryGiB"`
		} `json:"MemorySummary"`
		BiosVersion string `json:"BiosVersion"`
	}

	body, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(body, &data); err != nil {
		return
	}

	if data.PowerState != "" {
		t.PowerState = strings.ToLower(data.PowerState)
	}
	health := strings.ToLower(data.Status.Health)
	if health == "" {
		health = strings.ToLower(data.Status.HealthRoll)
	}
	switch health {
	case "ok":
		t.HealthStatus = "ok"
	case "warning":
		t.HealthStatus = "warning"
	case "critical":
		t.HealthStatus = "critical"
	}

	if data.ProcessorSummary.Count > 0 {
		t.CPUCount = data.ProcessorSummary.Count
	}
	if data.ProcessorSummary.Model != "" {
		t.CPUModel = data.ProcessorSummary.Model
	}
	if data.MemorySummary.TotalSystemMemoryGiB > 0 {
		t.MemoryGB = data.MemorySummary.TotalSystemMemoryGiB
	}
	if data.BiosVersion != "" {
		t.FirmwareVersion = data.BiosVersion
	}
}

func parseRedfishThermal(client *http.Client, url, user, pass string, t *model.DeviceTelemetry) bool {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return false
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return false
	}
	defer resp.Body.Close()

	var data struct {
		Temperatures []struct {
			Name           string   `json:"Name"`
			MemberID       string   `json:"MemberId"`
			ReadingCelsius *float64 `json:"ReadingCelsius"`
			Status         struct {
				Health string `json:"Health"`
			} `json:"Status"`
		} `json:"Temperatures"`
	}

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err := json.Unmarshal(body, &data); err != nil || len(data.Temperatures) == 0 {
		return false
	}

	var maxTemp float64
	var foundMax bool
	var inletTemp *float64
	for _, temp := range data.Temperatures {
		if temp.ReadingCelsius == nil {
			continue
		}
		val := *temp.ReadingCelsius
		if val <= 0 || val > 150 {
			continue // 过滤未接入/异常传感器
		}
		name := strings.TrimSpace(temp.Name)
		if name == "" {
			name = temp.MemberID
		}
		group := tempGroup(name)
		t.Temps = append(t.Temps, model.TempReading{
			Name:   name,
			Value:  val,
			Group:  group,
			Status: temp.Status.Health,
		})
		if !foundMax || val > maxTemp {
			maxTemp = val
			foundMax = true
		}
		if group == "inlet" && inletTemp == nil {
			v := val
			inletTemp = &v
		}
	}

	if !foundMax {
		return false
	}
	t.MaxTempC = &maxTemp
	t.InletTempC = inletTemp
	if maxTemp >= 75 {
		t.HealthStatus = "critical"
	} else if maxTemp >= 60 && t.HealthStatus != "critical" {
		t.HealthStatus = "warning"
	}
	return true
}

// tempGroup 按传感器名称归类：进风、出风、CPU、内存、电源、主板、其他
// 注意先匹配电源/存储/内存等子部件，避免 PS1 Inlet Temp、M.2_Inlet_Temp、CPU1 MEM Temp 被误归到机箱进风口或 CPU。
func tempGroup(name string) string {
	n := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(name, "_", " "), "-", " "))
	switch {
	case strings.Contains(n, "psu") || strings.Contains(n, "power supply") || strings.Contains(n, "pwr") ||
		strings.HasPrefix(n, "ps1 ") || strings.HasPrefix(n, "ps2 ") || strings.Contains(n, " ps1 ") || strings.Contains(n, " ps2 "):
		return "psu"
	case strings.Contains(n, "m.2") || strings.Contains(n, "m2 ") || strings.Contains(n, "nvme") || strings.Contains(n, "hdd") || strings.Contains(n, "ssd"):
		return "other"
	case strings.Contains(n, "dimm") || strings.Contains(n, "memory") || strings.Contains(n, " mem") || strings.Contains(n, "dram") || strings.Contains(n, "vddq"):
		return "memory"
	case strings.Contains(n, "inlet") || strings.Contains(n, "intake") || strings.Contains(n, "ambient"):
		return "inlet"
	case strings.Contains(n, "exhaust") || strings.Contains(n, "outlet"):
		return "exhaust"
	case strings.Contains(n, "cpu") || strings.Contains(n, "processor") || strings.Contains(n, "proc"):
		return "cpu"
	case strings.Contains(n, "board") || strings.Contains(n, "system") || strings.Contains(n, "main") || strings.Contains(n, "chipset"):
		return "board"
	}
	return "other"
}

func collectIPMIPing(dev *model.Device, cred *model.DeviceCredential, t *model.DeviceTelemetry) error {
	port := cred.BmcPort
	if port <= 0 {
		port = 623
	}
	// UDP 端口简单连通性测试 (RMCP 协议端口)
	conn, err := net.DialTimeout("udp", net.JoinHostPort(dev.BmcIP, strconv.Itoa(port)), 2*time.Second)
	if err != nil {
		t.OnlineStatus = "offline"
		t.LastError = "IPMI UDP unconnectable: " + err.Error()
		return err
	}
	_ = conn.Close()
	t.OnlineStatus = "online"
	return nil
}

func dialSSHClient(ip string, port int, user, authType, secret string, timeout time.Duration) (*ssh.Client, error) {
	if port <= 0 {
		port = 22
	}
	var authMethods []ssh.AuthMethod
	if authType == "key" {
		signer, err := ssh.ParsePrivateKey([]byte(secret))
		if err == nil {
			authMethods = append(authMethods, ssh.PublicKeys(signer))
		}
	}
	if len(authMethods) == 0 && secret != "" {
		authMethods = append(authMethods,
			ssh.Password(secret),
			ssh.KeyboardInteractive(func(u, instr string, qs []string, echos []bool) ([]string, error) {
				ans := make([]string, len(qs))
				for i := range qs {
					ans[i] = secret
				}
				return ans, nil
			}),
		)
	}
	sshConfig := &ssh.ClientConfig{
		User:            user,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         timeout,
	}
	return ssh.Dial("tcp", net.JoinHostPort(strings.TrimSpace(ip), strconv.Itoa(port)), sshConfig)
}

func appendTelemetryError(t *model.DeviceTelemetry, msg string) {
	if msg == "" {
		return
	}
	if t.LastError == "" {
		t.LastError = msg
	} else if !strings.Contains(t.LastError, msg) {
		t.LastError = t.LastError + " | " + msg
	}
}

func collectSANSecondarySP(dev *model.Device, cred *model.DeviceCredential, sshSecret, spBSSHSecret string, t *model.DeviceTelemetry) {
	spBIP := strings.TrimSpace(dev.SpBIP)
	if spBIP == "" {
		return
	}
	port, user, authType, secret := cred.ResolveSSHCreds("sp2", sshSecret, spBSSHSecret)
	var probeErr error
	if cred != nil && cred.TerminalProtocol != "telnet" && (user != "" || secret != "") {
		client, err := dialSSHClient(spBIP, port, user, authType, secret, 4*time.Second)
		if err == nil {
			defer client.Close()
			t.OnlineStatus = "online"
			if t.PowerState == "unknown" {
				t.PowerState = "on"
			}
			// 若 SP-A 未采集到磁盘/OS 信息，从 SP-B 补全
			if t.DiskCount == 0 {
				collectLinuxSSH(client, t)
			}
			return
		}
		probeErr = err
	} else {
		conn, err := net.DialTimeout("tcp", net.JoinHostPort(spBIP, strconv.Itoa(port)), 2*time.Second)
		if err == nil {
			conn.Close()
			t.OnlineStatus = "online"
			if t.PowerState == "unknown" {
				t.PowerState = "on"
			}
			return
		}
		probeErr = err
	}
	if probeErr != nil {
		appendTelemetryError(t, "SP-2(" + spBIP + ")不可达: " + probeErr.Error())
		if t.OnlineStatus == "online" && (t.HealthStatus == "unknown" || t.HealthStatus == "ok") {
			t.HealthStatus = "warning"
		}
	}
}

func collectSSH(dev *model.Device, cred *model.DeviceCredential, secret string, t *model.DeviceTelemetry, onConnected func(*ssh.Client)) error {
	port, user, authType, pass := cred.ResolveSSHCreds("sp1", secret, "")
	client, err := dialSSHClient(dev.MgmtIP, port, user, authType, pass, 4*time.Second)
	if err != nil {
		sshErr := "SSH dial failed: " + err.Error()
		if t.OnlineStatus != "online" {
			t.OnlineStatus = "offline"
		}
		appendTelemetryError(t, sshErr)
		return err
	}
	defer client.Close()

	t.OnlineStatus = "online"
	if t.PowerState == "unknown" {
		t.PowerState = "on"
	}
	if onConnected != nil {
		onConnected(client)
	}

	// 针对不同类型设备执行特征探针
	switch dev.Type {
	case model.DeviceTypeSwitch:
		// 盛科 / 华三 / 博科特征探测
		collectSwitchSSH(client, dev, t)
	default:
		// Linux 服务器：探测磁盘、CPU、操作系统
		collectLinuxSSH(client, t)
	}

	return nil
}

func collectLinuxSSH(client *ssh.Client, t *model.DeviceTelemetry) {
	// 物理磁盘明细：仅当 Redfish 带外未采集到物理盘时，才用 OS 视图兜底，
	// 且严格过滤多路径 / FC / iSCSI / NVMe-oF 等远端 LUN，只保留服务器本地物理硬盘。
	if t.DiskCount == 0 {
		cmd := `lsblk -d -P -o NAME,TYPE,TRAN,SUBSYSTEMS,SIZE,ROTA,MODEL 2>/dev/null; echo "___MPATH___"; ` +
			`for b in /sys/block/*; do [ -d "$b/holders" ] || continue; n=$(basename "$b"); ` +
			`for dm in "$b"/holders/dm-*; do [ -r "$dm/dm/uuid" ] || continue; ` +
			`case "$(cat "$dm/dm/uuid" 2>/dev/null)" in mpath-*) echo "$n"; break ;; esac; done; done`
		if out, err := runSSHCommandWithTimeout(context.Background(), client, cmd, envCommandTimeout); err == nil || strings.TrimSpace(out) != "" {
			disks := parseLocalLSBLKDisks(out)
			if len(disks) > 0 {
				t.DiskDetails = disks
				t.DiskCount = len(disks)
				t.DiskHealthSummary = diskSummary(disks) + "（OS 视图）"
			}
		}
	}

	// 探测 OS 信息
	session, err := client.NewSession()
	if err == nil {
		out, _ := session.Output("cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2 | tr -d '\"'")
		session.Close()
		osStr := strings.TrimSpace(string(out))
		if osStr != "" {
			t.OSInfo = osStr
		}
	}

	// 探测 MCloud 版本与 OEM 类型（供服务器列表徽标展示）
	if out, err := runSSHCommandWithTimeout(context.Background(), client, cmdProbeMCloud, envCommandTimeout); err == nil || (!isTimeoutError(err) && strings.TrimSpace(out) != "") {
		if v := parseMCloudVersionOutput(out); v != "" {
			oem := ""
			if confOut, confErr := runSSHCommandWithTimeout(context.Background(), client, cmdProbeMCloudConf, envCommandTimeout); confErr == nil || (!isTimeoutError(confErr) && strings.TrimSpace(confOut) != "") {
				oem = parseMCloudOEMOutput(confOut)
			}
			t.MCloudVersion = formatMCloudVersion(v, oem)
		}
	}

	// 探测 CPU 和内存如果 Redfish 没拿到
	if t.CPUModel == "" {
		session, err = client.NewSession()
		if err == nil {
			out, _ := session.Output("grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2")
			session.Close()
			t.CPUModel = strings.TrimSpace(string(out))
		}
	}
	if t.MemoryGB == 0 {
		session, err = client.NewSession()
		if err == nil {
			out, _ := session.Output("grep MemTotal /proc/meminfo 2>/dev/null | awk '{print int($2/1024/1024)}'")
			session.Close()
			if mem, err := strconv.Atoi(strings.TrimSpace(string(out))); err == nil && mem > 0 {
				t.MemoryGB = mem
			}
		}
	}
}

func collectSwitchSSH(client *ssh.Client, dev *model.Device, t *model.DeviceTelemetry) {
	// 执行 display version (华三) 或 show version (盛科/博科)
	cmd := "display version"
	if dev.SubBrand == "centec" || dev.SubBrand == "brocade" {
		cmd = "show version"
	}
	session, err := client.NewSession()
	if err == nil {
		out, _ := session.Output(cmd)
		session.Close()
		text := string(out)
		if len(text) > 0 {
			lines := strings.Split(text, "\n")
			if len(lines) > 0 {
				t.OSInfo = strings.TrimSpace(lines[0])
			}
		}
	}
}
