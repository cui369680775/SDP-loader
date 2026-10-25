//go:build linux

package agentcapacity

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// enrichHardware 补齐终端管理「资源」列需要的硬件画像：CPU 型号、内存类型与频率、
// 磁盘清单（大小 + SSD/机械）。数据全部来自 /proc 与 /sys，只有内存类型需要
// dmidecode（带 2 秒超时；虚拟机/容器里 DMI 不可读就留空，页面显示「未识别」而不是猜）。
func enrichHardware(snapshot *HostSnapshot) {
	snapshot.OSName, snapshot.OSVersion, snapshot.OSPrettyName, snapshot.KernelRelease = readOSProfile()
	snapshot.CPUModel = readCPUModel()
	snapshot.MemoryType, snapshot.MemorySpeedMHz = readMemoryType()
	snapshot.DiskDevices = readDiskDevices()
	for _, device := range snapshot.DiskDevices {
		snapshot.DiskTotalBytes += device.SizeBytes
	}
}

// readCPUModel 从 /proc/cpuinfo 取第一行 model name。
func readCPUModel() string {
	data, err := os.ReadFile("/proc/cpuinfo")
	if err != nil {
		return ""
	}
	return parseCPUModel(string(data))
}

func parseCPUModel(cpuinfo string) string {
	for _, line := range strings.Split(cpuinfo, "\n") {
		key, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		switch strings.TrimSpace(strings.ToLower(key)) {
		case "model name", "hardware", "cpu model":
			if model := strings.TrimSpace(value); model != "" {
				return model
			}
		}
	}
	return ""
}

// 内存类型是出厂硬件常量，进程生命周期内不会变；dmidecode 需要读取
// /dev/mem 或 /sys/firmware/dmi，普通账号会被拒（并可能耗满超时），而
// HostSnapshot 按轮询周期反复采集，因此只探测一次并缓存（含失败结果）。
var memoryTypeOnce sync.Once
var cachedMemoryType string
var cachedMemorySpeedMHz int

func readMemoryType() (memoryType string, speedMHz int) {
	memoryTypeOnce.Do(func() {
		cachedMemoryType, cachedMemorySpeedMHz = probeMemoryType()
	})
	return cachedMemoryType, cachedMemorySpeedMHz
}

func probeMemoryType() (memoryType string, speedMHz int) {
	path, err := exec.LookPath("dmidecode")
	if err != nil {
		return "", 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "-t", "17").Output()
	// 非 root 时 dmidecode 可能先输出一堆 Permission denied 再非 0 退出，
	// 只要没解析出合法 Type 就按「拿不到」处理，不把噪声当数据。
	if err != nil && len(out) == 0 {
		return "", 0
	}
	return parseDmiMemoryType(string(out))
}

func parseDmiMemoryType(dmi string) (memoryType string, speedMHz int) {
	for _, line := range strings.Split(dmi, "\n") {
		fields := strings.SplitN(line, ":", 2)
		if len(fields) < 2 {
			continue
		}
		key := strings.TrimSpace(strings.ToLower(fields[0]))
		value := strings.TrimSpace(fields[1])
		switch key {
		case "type":
			if memoryType == "" && isMemoryTypeLabel(value) {
				memoryType = value
			}
		case "speed":
			if speedMHz == 0 {
				if parts := strings.Fields(value); len(parts) > 0 {
					if parsed, err := strconv.Atoi(parts[0]); err == nil {
						speedMHz = parsed
					}
				}
			}
		}
	}
	return memoryType, speedMHz
}

func isMemoryTypeLabel(value string) bool {
	upper := strings.ToUpper(value)
	return strings.HasPrefix(upper, "DDR") || strings.HasPrefix(upper, "SDRAM")
}

// readDiskDevices 枚举 /sys/block 下的真实磁盘：跳过 loop/ram/sr/fd（虚拟与光驱），
// 大小按 512 字节扇区换算，rotational=1 判机械盘，0 判 SSD/NVMe。
func readDiskDevices() []DiskDevice {
	entries, err := os.ReadDir("/sys/block")
	if err != nil {
		return nil
	}
	devices := make([]DiskDevice, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if !isPhysicalDiskName(name) {
			continue
		}
		sectors, err := readUintFile(filepath.Join("/sys/block", name, "size"))
		if err != nil || sectors == 0 {
			continue
		}
		rotational := 1
		if value, err := readUintFile(filepath.Join("/sys/block", name, "queue/rotational")); err == nil {
			rotational = int(value)
		}
		model := ""
		if data, err := os.ReadFile(filepath.Join("/sys/block", name, "device/model")); err == nil {
			model = strings.TrimSpace(string(data))
		}
		devices = append(devices, DiskDevice{
			Name:       name,
			SizeBytes:  sectors * 512,
			Rotational: rotational == 1,
			Model:      model,
			MediaType:  classifyDiskMedia(model, rotational == 1),
		})
	}
	return devices
}

func isPhysicalDiskName(name string) bool {
	for _, prefix := range []string{"loop", "ram", "sr", "fd", "zram", "dm-"} {
		if strings.HasPrefix(name, prefix) {
			return false
		}
	}
	return true
}

func readUintFile(path string) (uint64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	value, err := strconv.ParseUint(strings.TrimSpace(string(data)), 10, 64)
	if err != nil {
		return 0, err
	}
	return value, nil
}

// readOSProfile 读系统发行版信息：/etc/os-release 是 systemd/fhs 的标准位置，
// /usr/lib/os-release 是其替代路径。目标是让页面能区分「麒麟 V10」「CentOS 8.3」
// 这类同名 linux 发行版（只报 GOOS=linux 没有区分度），两个文件普通账号都可读。
// readOSProfile 读系统发行版信息。/etc/os-release 是 systemd/fhs 的事实标准，
// 但并非所有系统都有：老 CentOS 7 只有 /etc/centos-release，Ubuntu 走
// /etc/lsb-release，SUSE 有 /etc/SUSE-release，Debian 有 /etc/debian_version。
// 因此按 os-release → *-release → lsb-release → debian_version 逐级兜底，
// 目标是任何机器都能报出可辨认的系统名，而不是一片空白。
func readOSProfile() (name string, version string, pretty string, kernel string) {
	name, version, pretty = readOSReleaseFiles()
	if name == "" && pretty == "" {
		name, version, pretty = readLegacyReleaseFiles()
	}
	if data, err := os.ReadFile("/proc/sys/kernel/osrelease"); err == nil {
		kernel = strings.TrimSpace(string(data))
	}
	return name, version, pretty, kernel
}

func readOSReleaseFiles() (name string, version string, pretty string) {
	for _, path := range []string{"/etc/os-release", "/usr/lib/os-release"} {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		fields := parseOSRelease(string(data))
		if fields["NAME"] != "" || fields["PRETTY_NAME"] != "" {
			return fields["NAME"], fields["VERSION"], fields["PRETTY_NAME"]
		}
	}
	return "", "", ""
}

func readLegacyReleaseFiles() (name string, version string, pretty string) {
	for _, item := range []struct {
		path string
		name string
	}{
		{"/etc/centos-release", "CentOS Linux"},
		{"/etc/redhat-release", "Red Hat Enterprise Linux"},
		{"/etc/SuSE-release", "SUSE Linux Enterprise Server"},
		{"/etc/system-release", "Linux"},
	} {
		if data, err := os.ReadFile(item.path); err == nil {
			text := strings.TrimSpace(string(data))
			if text != "" {
				return item.name, text, text
			}
		}
	}
	if data, err := os.ReadFile("/etc/lsb-release"); err == nil {
		fields := parseOSRelease(string(data))
		if fields["DISTRIB_ID"] != "" || fields["DISTRIB_DESCRIPTION"] != "" {
			return fields["DISTRIB_ID"], fields["DISTRIB_RELEASE"], fields["DISTRIB_DESCRIPTION"]
		}
	}
	if data, err := os.ReadFile("/etc/debian_version"); err == nil {
		if text := strings.TrimSpace(string(data)); text != "" {
			return "Debian", text, "Debian " + text
		}
	}
	return "", "", ""
}

// parseOSRelease 解析 KEY="value" 格式，兼容带转义引号的单引号值。
func parseOSRelease(content string) map[string]string {
	fields := make(map[string]string)
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if len(value) >= 2 && strings.HasPrefix(value, "`") && strings.HasSuffix(value, "`") {
			value = strings.Trim(value, "`")
		} else if len(value) >= 2 && strings.HasPrefix(value, "'") && strings.HasSuffix(value, "'") {
			value = value[1 : len(value)-1]
		} else if len(value) >= 2 && strings.HasPrefix(value, "\"") && strings.HasSuffix(value, "\"") {
			value = value[1 : len(value)-1]
		}
		fields[key] = value
	}
	return fields
}
