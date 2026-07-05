const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function initDb() {
  console.log("Initializing database (dropping existing tables first)...");
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Drop tables to prevent conflicts
    await client.query(`
      DROP TABLE IF EXISTS reviews, favorites, order_items, orders, products, categories, coupons, addresses, users, banners, logs, settings CASCADE;
    `);

    // Create USERS table
    await client.query(`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        full_name VARCHAR(255),
        phone VARCHAR(50),
        alt_phone VARCHAR(50),
        user_type VARCHAR(50) DEFAULT 'user', -- 'admin', 'owner', 'user'
        status VARCHAR(50) DEFAULT 'active', -- 'active', 'temp_blocked', 'perm_blocked'
        serial_number VARCHAR(255) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create ADDRESSES table
    await client.query(`
      CREATE TABLE addresses (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(100),
        full_address TEXT NOT NULL,
        is_manual BOOLEAN DEFAULT true,
        location_data TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create CATEGORIES table
    await client.query(`
      CREATE TABLE categories (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create PRODUCTS table
    await client.query(`
      CREATE TABLE products (
        id SERIAL PRIMARY KEY,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        price DECIMAL(10,2) NOT NULL,
        discount DECIMAL(10,2) DEFAULT 0.00,
        stock_count INTEGER DEFAULT 0,
        images TEXT[] DEFAULT '{}',
        product_url VARCHAR(255) UNIQUE NOT NULL,
        is_featured BOOLEAN DEFAULT false,
        status VARCHAR(50) DEFAULT 'active', -- 'active', 'disabled'
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create COUPONS table
    await client.query(`
      CREATE TABLE coupons (
        id SERIAL PRIMARY KEY,
        code VARCHAR(100) UNIQUE NOT NULL,
        discount_value DECIMAL(10,2) NOT NULL,
        discount_type VARCHAR(50) NOT NULL, -- 'percentage', 'fixed'
        min_purchase DECIMAL(10,2) DEFAULT 0.00,
        is_active BOOLEAN DEFAULT true,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        usage_limit INTEGER DEFAULT NULL,
        used_count INTEGER DEFAULT 0,
        expire_date DATE DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create ORDERS table
    await client.query(`
      CREATE TABLE orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        order_number VARCHAR(100) UNIQUE NOT NULL,
        total_amount DECIMAL(10,2) NOT NULL,
        discount_amount DECIMAL(10,2) DEFAULT 0.00,
        final_amount DECIMAL(10,2) NOT NULL,
        status VARCHAR(50) DEFAULT 'processing', -- 'processing', 'received', 'shipping', 'delivered', 'cancelled'
        payment_status VARCHAR(50) DEFAULT 'pending', -- 'pending', 'paid', 'failed'
        payment_method VARCHAR(50) DEFAULT 'paypal', -- 'paypal', 'card'
        paypal_order_id VARCHAR(255),
        paypal_payment_id VARCHAR(255),
        full_address TEXT,
        phone VARCHAR(50),
        alt_phone VARCHAR(50),
        email VARCHAR(255),
        full_name VARCHAR(255),
        cancellation_reason TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create ORDER_ITEMS table
    await client.query(`
      CREATE TABLE order_items (
        id SERIAL PRIMARY KEY,
        order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        quantity INTEGER NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        size VARCHAR(50),
        color VARCHAR(50)
      )
    `);

    // Create REVIEWS table
    await client.query(`
      CREATE TABLE reviews (
        id SERIAL PRIMARY KEY,
        product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        rating INTEGER CHECK (rating >= 1 AND rating <= 5),
        comment TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create FAVORITES table
    await client.query(`
      CREATE TABLE favorites (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT unique_user_product_favorite UNIQUE (user_id, product_id)
      )
    `);

    // Create BANNERS table
    await client.query(`
      CREATE TABLE banners (
        id SERIAL PRIMARY KEY,
        image_url VARCHAR(255) NOT NULL,
        link_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        title VARCHAR(255),
        price_text VARCHAR(100),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create LOGS table
    await client.query(`
      CREATE TABLE logs (
        id SERIAL PRIMARY KEY,
        event_type VARCHAR(50) NOT NULL, -- 'payment', 'login', 'logout', 'security', 'system'
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        description TEXT NOT NULL,
        ip_address VARCHAR(100),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create SETTINGS table
    await client.query(`
      CREATE TABLE settings (
        key VARCHAR(255) UNIQUE NOT NULL,
        value TEXT
      )
    `);

    // Seed default categories
    await client.query(`
      INSERT INTO categories (name) 
      VALUES ('Elettronica'), ('Abbigliamento'), ('Accessori')
    `);

    // Seed default settings
    const settings = [
      { key: 'site_name', value: 'TOPstore' },
      { key: 'site_rules', value: 'Politica di Acquisto e Spedizione: 1. I tempi di consegna variano da 3 a 5 giorni lavorativi. 2. I resi sono accettati entro 14 giorni dalla ricezione.' },
      { key: 'is_site_closed', value: 'false' },
      { key: 'site_close_reason', value: '' },
      { key: 'site_close_image', value: '' },
      { key: 'active_payment_methods', value: 'paypal,card' }
    ];
    for (const setting of settings) {
      await client.query(`
        INSERT INTO settings (key, value) 
        VALUES ($1, $2)
      `, [setting.key, setting.value]);
    }

    // Seed admin user
    const adminEmail = process.env.ADMIN_EMAIL || 'topxs687c@g.il';
    const adminPassword = process.env.ADMIN_PASSWORD || 'msnkoybo8rdj@@&89';
    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    const adminSerial = 'SN-' + bcrypt.hashSync(adminEmail + Date.now(), 5).substring(7, 22).toUpperCase();

    await client.query(`
      INSERT INTO users (email, password, full_name, user_type, status, serial_number)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [adminEmail, hashedPassword, 'Admin Owner', 'owner', 'active', adminSerial]);

    await client.query('COMMIT');
    console.log("Database initialized successfully!");
  } catch (err) {
    await client.query('ROLLBACK');
    console.error("Error during database initialization:", err);
  } finally {
    client.release();
  }
}

initDb().then(() => pool.end());
