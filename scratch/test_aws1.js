const { Client } = require('pg');

async function check() {
  const hosts = [
    'aws-1-eu-central-1.pooler.supabase.com',
    'aws-1-eu-west-1.pooler.supabase.com'
  ];
  for (const host of hosts) {
    console.log("Testing:", host);
    const client = new Client({
      host: host,
      port: 5432,
      database: 'postgres',
      user: 'postgres.dmqibhtecmttuzaayrwx',
      password: 'Lwlw2buPtVCkuby1',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 5000
    });
    try {
      await client.connect();
      console.log(`SUCCESS connected to ${host}!`);
      await client.end();
      process.exit(0);
    } catch (err) {
      console.log(`Failed for ${host}: ${err.message}`);
    }
  }
}
check();
