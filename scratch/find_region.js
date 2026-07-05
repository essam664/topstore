const dns = require('dns').promises;
const { Client } = require('pg');

const regions = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-west-3',
  'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1',
  'sa-east-1', 'ca-central-1', 'ap-south-1'
];

async function probe() {
  console.log("Probing Supabase pooler regions...");
  for (const region of regions) {
    const host = `aws-0-${region}.pooler.supabase.com`;
    try {
      const ips = await dns.resolve4(host);
      if (ips && ips.length > 0) {
        console.log(`Found IPv4 for ${region}: ${ips.join(', ')}`);
        
        // Try connecting to pg
        const client = new Client({
          host: host,
          port: 5432,
          database: 'postgres',
          user: 'postgres.dmqibhtecmttuzaayrwx',
          password: 'Lwlw2buPtVCkuby1',
          ssl: { rejectUnauthorized: false },
          connectionTimeoutMillis: 3000
        });
        
        try {
          await client.connect();
          console.log(`SUCCESS! Connected via pooler in region: ${region}`);
          await client.end();
          process.exit(0);
        } catch (connErr) {
          console.log(`Connection failed for region ${region}: ${connErr.message}`);
        }
      }
    } catch (err) {
      // Hostname not found or resolve failed, ignore
    }
  }
  console.log("Probe finished. No successful pooler found.");
}

probe();
