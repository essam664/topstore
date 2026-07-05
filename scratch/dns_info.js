const dns = require('dns').promises;

async function check() {
  const host = 'db.dmqibhtecmttuzaayrwx.supabase.co';
  console.log("Resolving DNS records for:", host);
  try {
    const cname = await dns.resolveCname(host);
    console.log("CNAME:", cname);
  } catch (err) {
    console.log("No CNAME found:", err.message);
  }

  try {
    const aaaa = await dns.resolve6(host);
    console.log("AAAA:", aaaa);
  } catch (err) {
    console.log("No AAAA found:", err.message);
  }

  try {
    const srv = await dns.resolveSrv(host);
    console.log("SRV:", srv);
  } catch (err) {
    console.log("No SRV found:", err.message);
  }

  try {
    const txt = await dns.resolveTxt(host);
    console.log("TXT:", txt);
  } catch (err) {
    console.log("No TXT found:", err.message);
  }
}

check();
