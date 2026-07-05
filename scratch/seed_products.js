const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function seed() {
  console.log("Seeding initial products, reviews, and banners...");
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Get categories mapping
    const cats = await client.query('SELECT * FROM categories');
    const catMap = {};
    cats.rows.forEach(c => {
      catMap[c.name.toLowerCase()] = c.id;
    });

    const abbigliamentoId = catMap['abbigliamento'];
    const elettronicaId = catMap['elettronica'];
    const accessoriId = catMap['accessori'];

    // Insert Products
    const products = [
      {
        category_id: abbigliamentoId,
        name: 'T-shirt Premium Minimal Nero',
        description: 'Una maglietta dal design minimale, realizzata in cotone organico al 100%. Vestibilità confortevole, perfetta per ogni occasione casual. Tessuto resistente ed ecologico.',
        price: 24.99,
        discount: 5.00,
        stock_count: 150,
        images: [
          'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&q=80&w=600',
          'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&q=80&w=600'
        ],
        product_url: 'tshirt-minimal-nero',
        is_featured: true
      },
      {
        category_id: abbigliamentoId,
        name: 'T-shirt Oversized Bianca',
        description: 'T-shirt stile oversize dal look moderno e rilassato. Realizzata in cotone pettinato pesante per una caduta ottimale ed una morbidezza unica sulla pelle.',
        price: 29.99,
        discount: 0.00,
        stock_count: 100,
        images: [
          'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&q=80&w=600'
        ],
        product_url: 'tshirt-oversized-bianca',
        is_featured: false
      },
      {
        category_id: elettronicaId,
        name: 'Cuffie Wireless Premium ANC',
        description: 'Cuffie Bluetooth di qualità superiore con cancellazione attiva del rumore (ANC) intelligente. Autonomia fino a 40 ore, audio ad alta risoluzione e archetto ultra confortevole.',
        price: 129.99,
        discount: 30.00,
        stock_count: 45,
        images: [
          'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&q=80&w=600'
        ],
        product_url: 'cuffie-wireless-premium',
        is_featured: true
      },
      {
        category_id: accessoriId,
        name: 'Portafoglio Slim in Vera Pelle',
        description: 'Portafoglio compatto dal profilo ultrasottile, realizzato artigianalmente in vera pelle italiana. Dotato di schermatura di sicurezza RFID e scomparto per 8 carte.',
        price: 39.99,
        discount: 10.00,
        stock_count: 80,
        images: [
          'https://images.unsplash.com/photo-1627124765135-5667c52f638a?auto=format&fit=crop&q=80&w=600'
        ],
        product_url: 'portafoglio-slim-pelle',
        is_featured: true
      }
    ];

    const prodMap = {};
    for (const p of products) {
      const res = await client.query(`
        INSERT INTO products (category_id, name, description, price, discount, stock_count, images, product_url, is_featured)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (product_url) DO UPDATE 
        SET name = $2, description = $3, price = $4, discount = $5, stock_count = $6, images = $7, is_featured = $9
        RETURNING id
      `, [p.category_id, p.name, p.description, p.price, p.discount, p.stock_count, p.images, p.product_url, p.is_featured]);
      
      prodMap[p.product_url] = res.rows[0].id;
    }

    // Seed Banners linked to products
    const banners = [
      {
        image_url: 'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&q=80&w=600',
        link_product_id: prodMap['tshirt-minimal-nero'],
        title: 'SALDI ESTIVI: T-shirt Minimal in cotone organico',
        price_text: 'a soli €19.99'
      },
      {
        image_url: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&q=80&w=600',
        link_product_id: prodMap['cuffie-wireless-premium'],
        title: 'Cuffie Bluetooth ANC Premium: Suono puro',
        price_text: 'Sconto €30.00 immediato'
      }
    ];

    for (const b of banners) {
      await client.query(`
        INSERT INTO banners (image_url, link_product_id, title, price_text)
        VALUES ($1, $2, $3, $4)
      `, [b.image_url, b.link_product_id, b.title, b.price_text]);
    }

    // Seed some reviews
    const adminUser = await client.query('SELECT id FROM users LIMIT 1');
    if (adminUser.rows.length > 0) {
      const adminId = adminUser.rows[0].id;
      const reviews = [
        {
          product_id: prodMap['tshirt-minimal-nero'],
          user_id: adminId,
          rating: 5,
          comment: 'Maglietta fantastica! Il cotone è morbidissimo e la vestibilità è perfetta.'
        },
        {
          product_id: prodMap['cuffie-wireless-premium'],
          user_id: adminId,
          rating: 4,
          comment: 'La cancellazione del rumore è ottima, la qualità dell\'audio è eccezionale.'
        }
      ];

      for (const r of reviews) {
        await client.query(`
          INSERT INTO reviews (product_id, user_id, rating, comment)
          VALUES ($1, $2, $3, $4)
        `, [r.product_id, r.user_id, r.rating, r.comment]);
      }
    }

    await client.query('COMMIT');
    console.log("Seeding completed successfully!");
  } catch (err) {
    await client.query('ROLLBACK');
    console.error("Error seeding details:", err);
  } finally {
    client.release();
  }
}

seed().then(() => pool.end());
