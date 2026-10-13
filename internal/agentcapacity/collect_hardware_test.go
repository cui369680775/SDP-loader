//go:build linux

package agentcapacity

import "testing"

func TestParseCPUModel(t *testing.T) {
	cpuinfo := "processor\t: 0" + "\n" +
		"model name\t: Intel(R) Xeon(R) Gold 6230R CPU @ 2.10GHz" + "\n" +
		"processor\t: 1" + "\n"
	if got := parseCPUModel(cpuinfo); got != "Intel(R) Xeon(R) Gold 6230R CPU @ 2.10GHz" {
		t.Fatalf("parseCPUModel = %q", got)
	}
	arm := "model name\t: Neoverse-N1" + "\n"
	if got := parseCPUModel(arm); got != "Neoverse-N1" {
		t.Fatalf("parseCPUModel(arm) = %q", got)
	}
	if got := parseCPUModel("processor\t: 0\n"); got != "" {
		t.Fatalf("parseCPUModel(no model) = %q", got)
	}
}

func TestParseDmiMemoryType(t *testing.T) {
	dmi := "Memory Device\nArray Handle: 0x1000\nSize: 16384 MB\nLocator: DIMM0\n" +
		"Type: DDR4\nSpeed: 2933\nConfigured Memory Speed: 2933\n" +
		"Manufacturer: SK Hynix\n"
	memoryType, speed := parseDmiMemoryType(dmi)
	if memoryType != "DDR4" || speed != 2933 {
		t.Fatalf("parseDmiMemoryType = (%q, %d), want (DDR4, 2933)", memoryType, speed)
	}
	if memoryType, speed := parseDmiMemoryType("Handle 0x1100\n"); memoryType != "" || speed != 0 {
		t.Fatalf("parseDmiMemoryType(DMI blocked) = (%q, %d), want empty", memoryType, speed)
	}
	// DMI 里 Type 也可能是 "Unknown"：不能把 Unknown 当作内存类型上报。
	if memoryType, _ := parseDmiMemoryType("Type: Unknown\nSpeed: 0\n"); memoryType != "" {
		t.Fatalf("parseDmiMemoryType(Unknown) = %q, want empty", memoryType)
	}
}

func TestIsPhysicalDiskName(t *testing.T) {
	for _, name := range []string{"sda", "sdb", "vda", "nvme0n1", "md0"} {
		if !isPhysicalDiskName(name) {
			t.Fatalf("%s should count as physical disk", name)
		}
	}
	for _, name := range []string{"loop0", "ram0", "sr0", "zram0", "dm-0", "dm-10"} {
		if isPhysicalDiskName(name) {
			t.Fatalf("%s should be excluded from disks", name)
		}
	}
}

func TestParseOSRelease(t *testing.T) {
	// 麒麟 V10：系统级 /etc/os-release 的典型内容
	kylin := "NAME=\"Kylin Linux Advanced Server\"\n" +
		"VERSION=\"V10 (Halberd)\"\n" +
		"ID=kylin\n" +
		"VERSION_ID=V10\n" +
		"PRETTY_NAME=\"Kylin Linux Advanced Server V10 (Halberd)\"\n"
	fields := parseOSRelease(kylin)
	if fields["NAME"] != "Kylin Linux Advanced Server" || fields["VERSION"] != "V10 (Halberd)" || fields["PRETTY_NAME"] != "Kylin Linux Advanced Server V10 (Halberd)" || fields["VERSION_ID"] != "V10" {
		t.Fatalf("parseOSRelease(kylin) = %#v", fields)
	}

	// CentOS 8.3：未加引号的值 + 单引号值都要能解析
	centos := "NAME=\"CentOS Linux\"\nVERSION='8'\nID=\"centos\"\nVERSION_ID=\"8\"\nPRETTY_NAME=\"CentOS Linux 8 (Core)\"\n"
	fields = parseOSRelease(centos)
	if fields["NAME"] != "CentOS Linux" || fields["VERSION"] != "8" || fields["ID"] != "centos" {
		t.Fatalf("parseOSRelease(centos) = %#v", fields)
	}

	// 注释行与空行必须跳过；反引号包裹按 shell 习惯去壳
	fields = parseOSRelease("# comment\n\nNAME=`Ubuntu`\n")
	if fields["NAME"] != "Ubuntu" {
		t.Fatalf("parseOSRelease(backtick) = %#v", fields)
	}
}
