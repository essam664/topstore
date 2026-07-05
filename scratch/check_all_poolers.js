const dns = require('dns').promises;
const { Client } = require('pg');

const regions = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3',
  'ap-south-1', 'ap-south-2', 'ap-southeast-1', 'ap-southeast-2',
  'ca-central-1', 'eu-central-1', 'eu-central-2', 'eu-west-1',
  'eu-west-2', 'eu-west-3', 'eu-north-1', 'eu-south-1', 'eu-south-2',
  'me-central-1', 'me-south-1', 'sa-east-1', 'af-south-1'
];

async function probe() {
  console.log("Probing ALL Supabase pooler regions...");
  for (const region of regions) {
    const host = `aws-0-${region}.pooler.supabase.com`;
    try {
      const ips = await dns.resolve4(host);
      if (ips && ips.length > 0) {
        // Try connecting to pg on 5432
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
          console.log(`SUCCESS on port 5432 for region: ${region}`);
          await client.end();
          process.exit(0);
        } catch (connErr) {
          // If the error is password auth failed, it means the tenant was found!
          if (connErr.message.includes('password authentication failed') || connErr.message.includes('database') || connErr.message.includes('auth')) {
            console.log(`TENANT FOUND in region ${region} but auth error: ${connErr.message}`);
          } else {
            // Check if we can try port 6543 (transaction pooler)
            const client6543 = new Client({
              host: host,
              port: 6543,
              database: 'postgres',
              user: 'postgres.dmqibhtecmttuzaayrwx',
              password: 'Lwlw2buPtVCkuby1',
              ssl: { rejectUnauthorized: false },
              connectionTimeoutMillis: 3000
            });
            try {
              await client6543.connect();
              console.log(`SUCCESS on port 6543 for region: ${region}`);
              await client6543.end();
              process.exit(0);
            } catch (err6543) {
              if (err6543.message.includes('password authentication failed') || err6543.message.includes('database') || err6543.message.includes('auth')) {
                console.log(`TENANT FOUND on 6543 in region ${region} but auth error: ${err6543.message}`);
              } else {
                // Not found
              }
            }
          }
        }
      }
    } catch (err) {
      // dns fail, skip
    }
  }
  console.log("Probe finished.");
}

probe();
