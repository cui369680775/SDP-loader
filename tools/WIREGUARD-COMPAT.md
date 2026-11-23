# WireGuard compat 原地编译

适用：Linux 4.19，不能升级内核；源码版本 1.0.20220627，覆盖 3.10-5.5。

## 1. 先检查精确内核构建树

    uname -r
    ls -ld /lib/modules/$(uname -r)/build /lib/modules/$(uname -r)/source
    command -v gcc make perl tar xz
    rpm -qa | grep -E "kernel-(devel|headers)|gcc|make|elfutils"

build 必须对应 uname -r。缺失时只能补装同版本 kernel-devel/kernel-headers，不能拿另一台机器或不同内核的 .ko 代替。

## 2. 推送文件

在可访问目标机的管理机执行：

    powershell -ExecutionPolicy Bypass -File .\\push-wireguard-compat.ps1

文件落在目标机 /tmp/wireguard-linux-compat-1.0.20220627.tar.xz 和 /tmp/build-wireguard-compat.sh。

## 3. 编译、安装、验证

    sudo bash /tmp/build-wireguard-compat.sh /tmp/sdp-wireguard-build

脚本会检查精确 build、检查工具链、编译模块、安装到 /lib/modules/$(uname -r)、执行 depmod/modprobe，最后创建并删除 wg-build-probe0。

只编译不安装：

    INSTALL_MODULE=0 bash /tmp/build-wireguard-compat.sh /tmp/sdp-wireguard-build

## 4. 失败判定

- missing /lib/modules/.../build：先补精确 kernel-devel/kernel-headers。
- Invalid module format 或 disagrees about version of symbol：停止，说明构建树与运行内核不匹配。
- Operation not permitted：检查 agent 的 root/CAP_NET_ADMIN、/dev/net/tun 和 namespace 权限。

## 5. 验收端口约束

- `iperf3` 和 `mock` 只允许使用被测服务端已配置并由 RBAC 放行的 `10021`、`10022`。
- 排查隧道数据面时，不得改用其他端口反复探测；端口错误会制造与隧道故障相似的超时假象。
