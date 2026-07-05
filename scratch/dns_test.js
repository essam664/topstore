const dns = require('dns').promises;

async function check() {
  const hosts = [
    'aws-0-eu-central-1.pooler.supabase.com',
    'aws-1-eu-central-1.pooler.supabase.com',
    'aws-2-eu-central-1.pooler.supabase.com',
    'aws-3-eu-central-1.pooler.supabase.com',
    'aws-0-eu-west-1.pooler.supabase.com',
    'aws-1-eu-west-1.pooler.supabase.com',
    'aws-2-eu-west-1.pooler.supabase.com',
    'aws-3-eu-west-1.pooler.supabase.com',
  ];
  for (const host of hosts) {
    try {
      const ips = await dns.resolve4(host);
      console.log(`${host} -> ${ips.join(', ')}`);
    } catch (err) {
      console.log(`${host} -> NOT FOUND (${err.message})`);
    }
  }
}
check();
