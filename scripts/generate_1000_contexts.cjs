const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const csvPath = path.resolve(__dirname, '../samples/users_base_info.csv');
const outPath = path.resolve(__dirname, 'user_contexts_1000.jsonl');

const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(l => l.trim());
const header = lines[0].split(',');
const dataLines = lines.slice(1, 1001); // 1000 users

console.log(`Processing ${dataLines.length} users from CSV...`);

function post(apiPath, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request('https://192.168.91.243:60001' + apiPath, {
      method: 'POST',
      rejectUnauthorized: false,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      }
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch(e) { resolve(b); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function loginUser(row) {
  const sessionId = crypto.randomUUID();
  const devInfo = {
    osVersion: row.osVersion,
    osName: row.osName,
    os: row.os,
    devType: row.devType,
    devName: row.devName,
    brand: row.brand,
    isRoot: row.isRoot,
    mac: row.mac
  };
  const riskData = {
    ipPrivate: row.ipPrivate,
    ipController: '192.168.91.243:60001',
    ipPublic: row.ipPublic,
    userId: row.username,
    agentVersion: row.agentVersion,
    devId: row.devId,
    devInfo
  };
  const r1 = await post('/controller/authn/authInfo', { riskData, extData: { sessionId } });
  if (r1?.code !== '0') throw new Error(`authInfo: ${r1?.msg || 'failed'}`);
  const r2 = await post('/controller/authn/mfa', {
    riskData,
    extData: { authType: 'PASSWORD', sessionId, token: '', principal: row.username }
  });
  if (r2?.code !== '0' || !r2?.data?.preTicket) throw new Error(`mfa: ${r2?.msg || 'failed'}`);
  const r3 = await post('/controller/authn/login', {
    riskData,
    extData: {
      token: '',
      isSecondAuth: 0,
      authn: { authType: 'PASSWORD', preTicket: r2.data.preTicket, credentials: { code: row.code } },
      devInfoExt: { cpuArchitecture: row.cpuArchitecture, brandName: row.brandName, brandModel: row.brandModel }
    }
  });
  if (r3?.code !== '0' || !r3?.data?.token) throw new Error(`login: ${r3?.msg || 'failed'}`);
  return r3.data.token;
}

(async () => {
  const parsedRows = [];
  for (let i = 0; i < dataLines.length; i++) {
    const cols = dataLines[i].split(',');
    const row = {};
    header.forEach((h, idx) => {
      row[h] = cols[idx];
    });
    parsedRows.push(row);
  }

  console.log(`Logging in ${parsedRows.length} users with fresh tokens (concurrency 25)...`);
  const t0 = Date.now();
  let completed = 0;
  let successCount = 0;
  let idx = 0;

  async function worker() {
    while (idx < parsedRows.length) {
      const cur = idx++;
      const row = parsedRows[cur];
      try {
        const freshToken = await loginUser(row);
        row.token = freshToken;
        successCount++;
      } catch (err) {
        // keep existing token if login fails
      }
      completed++;
      if (completed % 200 === 0 || completed === parsedRows.length) {
        console.log(`  Progress: ${completed}/${parsedRows.length} (${successCount} fresh tokens)...`);
      }
    }
  }

  const workers = [];
  const concurrency = 25;
  for (let w = 0; w < concurrency; w++) workers.push(worker());
  await Promise.all(workers);

  const loginElapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`Login complete in ${loginElapsed}s: ${successCount}/${parsedRows.length} obtained fresh tokens.`);

  const outputLines = [];
  for (let i = 0; i < parsedRows.length; i++) {
    const row = parsedRows[i];
    const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
    const privKey = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16).toString('base64');
    const pubKey = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

    const subnet = Math.floor(i / 250) + 1;
    const host = (i % 250) + 1;
    const vip4 = `10.11.${subnet}.${host}/32`;

    const record = {
      username: row.username,
      devId: row.devId,
      token: row.token,
      csv: {
        ...row
      },
      control: {
        token: row.token,
        ipController: '192.168.91.243:60001'
      },
      wireguard: {
        private_key: privKey,
        public_key: pubKey,
        peer_public_key: 'gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=',
        endpoint: '192.168.91.243:60002',
        address: vip4,
        allowed_ips: '10.255.255.1/32,192.168.91.0/24,192.0.2.10/32',
        gateway_tunnel_ip: '10.255.255.1',
        mtu: '1420',
        dns: '10.255.255.53'
      }
    };

    outputLines.push(JSON.stringify(record));
  }

  fs.writeFileSync(outPath, outputLines.join('\n') + '\n', 'utf8');
  console.log(`Wrote ${outputLines.length} user contexts to ${outPath}`);
})();
