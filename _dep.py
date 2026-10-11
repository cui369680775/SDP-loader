import paramiko, hashlib
d=r"D:\性能脚本优化\quic-loader\dist\sdp-agent-v0.6.8-amd64"
c=paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect("192.168.91.201",username="xindun",password="Qaz@123..",timeout=15,look_for_keys=False,allow_agent=False)
sftp=c.open_sftp()
for name in ["quic-remote-agent","manifest.json"]:
    sftp.put(d+"\\"+name,"/tmp/"+name)
    print("uploaded",name)
sftp.close()
cmd="""echo %s | sudo -S -p '' bash -c '
install -m 0755 /tmp/quic-remote-agent /opt/quic-remote/quic-remote-agent
install -m 0644 /tmp/manifest.json /opt/quic-remote/manifest.json
systemctl restart sdp-perf-agent.service
' 2>&1; sleep 3; systemctl is-active sdp-perf-agent.service"""
i,o,e=c.exec_command(cmd,timeout=90)
print(o.read().decode(errors="replace")); print(e.read().decode(errors="replace")[:200])
