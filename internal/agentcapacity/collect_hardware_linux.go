//go:build linux

package agentcapacity

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// enrichHardware 补齐终端管理「资源」列需要的硬件画像：CPU 型号、内存类型与频率、
// 磁盘清单（大小 + SSD/机械）。数据全部来自 /proc 与 /sys，只有内存类型需要
// dmidecode（带 2 秒超时；虚拟机/容器里 DMI 不可读就留空，页面显示「未识别」而不是猜）。
func enrichHardware(snapshot *HostSnapshot) {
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

func readMemoryType() (memoryType string, speedMHz int) {
	path, err := exec.LookPath("dmidecode")
	if err != nil {
		return "", 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "-t", "17").Output()
	if err != nil {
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
		devices = append(devices, DiskDevice{Name: name, SizeBytes: sectors * 512, Rotational: rotational == 1, Model: model})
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
