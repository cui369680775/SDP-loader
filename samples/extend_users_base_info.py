import csv
import ipaddress
import random
import re
import secrets
import string

SRC = "samples/users_base_info.csv"
TARGET = 30000
rng = random.Random(20261008)

with open(SRC, newline="", encoding="utf-8-sig") as fh:
    reader = csv.DictReader(fh)
    fieldnames = reader.fieldnames
    rows = list(reader)

used_ips = {r["ipPrivate"] for r in rows}
used_macs = {r["mac"] for r in rows}
used_dev_ids = {r["devId"] for r in rows}
used_tokens = {r["token"] for r in rows}
used_pre_tickets = {r["preTicket"] for r in rows}

# pool of all free 10.3.x.y addresses
pool = []
for third in range(256):
    for host in range(256):
        cand = f"10.3.{third}.{host}"
        if cand not in used_ips:
            pool.append(cand)
rng.shuffle(pool)
assert len(pool) >= TARGET - len(rows), (len(pool), TARGET - len(rows))

def random_ip_public():
    while True:
        a = rng.randint(1, 223)
        # skip common private/reserved first octets to look like internet IPs
        if a in (10, 127) or a >= 224:
            continue
        ip = f"{a}.{rng.randint(0,255)}.{rng.randint(0,255)}.{rng.randint(1,254)}"
        try:
            ipobj = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if ipobj.is_private or ipobj.is_loopback or ipobj.is_multicast or ipobj.is_reserved or ipobj.is_unspecified:
            continue
        return ip

def random_mac():
    # even first octet keeps it unicast & locally-administered, matching the sample
    while True:
        first = rng.choice([0x00, 0x02, 0x04, 0x06, 0x08, 0x0A, 0x0C, 0x0E, 0x10, 0x12])
        mac = first.to_bytes(1, "big") + secrets.token_bytes(5)
        text = ":".join(f"{b:02x}" for b in mac)
        if text not in used_macs:
            used_macs.add(text)
            return text

def random_dev_id():
    alphabet = string.ascii_letters + string.digits
    while True:
        value = "".join(rng.choice(alphabet) for _ in range(32))
        if value not in used_dev_ids:
            used_dev_ids.add(value)
            return value

def random_hex64(used):
    while True:
        value = secrets.token_hex(32)
        if value not in used:
            used.add(value)
            return value

new_rows = []
for n in range(len(rows) + 1, TARGET + 1):
    template = rng.choice(rows)
    row = dict(template)
    row["username"] = f"test{n}"
    row["ipPrivate"] = pool.pop()
    used_ips.add(row["ipPrivate"])
    row["ipPublic"] = random_ip_public()
    row["mac"] = random_mac()
    row["devId"] = random_dev_id()
    row["token"] = random_hex64(used_tokens)
    row["preTicket"] = random_hex64(used_pre_tickets)
    # device/os/identity columns stay from the template row so devType↔os↔osTypeDetails,
    # devName/brandModel wording, cpuArchitecture/brandName and the shared devInfos blob
    # keep the exact row-level invariants of the original data.
    new_rows.append(row)

with open(SRC, "a", newline="", encoding="utf-8") as fh:
    writer = csv.DictWriter(fh, fieldnames=fieldnames, lineterminator="\n")
    writer.writerows(new_rows)

print("appended", len(new_rows), "-> total", len(rows) + len(new_rows))
