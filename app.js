const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const path = require('path');
const db = require('./db');
const { sendEmail, transporter } = require('./email');
const logger = require('./logger');
require('dotenv').config();

// Prevent server crashes due to uncaught rejections or exceptions
process.on('uncaughtException', (err) => {
  logger.logError(err, null, 'UNCAUGHT_EXCEPTION');
});

process.on('unhandledRejection', (reason, promise) => {
  logger.logError(reason, null, 'UNHANDLED_REJECTION');
});

// Auto-create user_reports table on startup
db.query(`
  CREATE TABLE IF NOT EXISTS user_reports (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255),
    email VARCHAR(255),
    subject VARCHAR(255) NOT NULL,
    description TEXT NOT NULL,
    status VARCHAR(50) DEFAULT 'open',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )
`).then(() => {
  console.log('user_reports table verified/created.');
}).catch(err => {
  console.error('Error creating user_reports table:', err);
});

const app = express();
const PORT = process.env.PORT || 3000;

// Setup template engine & static folders
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Setup Sessions
app.use(session({
  secret: process.env.SESSION_SECRET || 'topstore_default_secret',
  resave: false,
  saveUninitialized: true,
  cookie: { maxAge: 1000 * 60 * 60 * 24 } // 24 Hours
}));

// SECURITY MIDDLEWARE & AUDIT LOGGER
// Logs all events, captures attacks (suspicious queries/etc.) and stores in database.
app.use(async (req, res, next) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const user = req.session.user || null;
  const userId = user ? user.id : null;

  // Attack detection patterns (SQL Injection, Path Traversal)
  const suspiciousPatterns = [
    /UNION\s+SELECT/i,
    /SELECT\s+.*\s+FROM/i,
    /INSERT\s+INTO/i,
    /UPDATE\s+.*\s+SET/i,
    /DELETE\s+FROM/i,
    /DROP\s+TABLE/i,
    /--/i,
    /'\s*OR\s*'\d+'\s*=\s*'\d+/i,
    /\/\.\.\//, // Path Traversal
    /etc\/passwd/i
  ];

  const requestPayload = JSON.stringify(req.query) + JSON.stringify(req.body) + req.url;
  const isSuspicious = suspiciousPatterns.some(pattern => pattern.test(requestPayload));

  if (isSuspicious) {
    console.warn(`[ALERT] Suspicious activity detected from IP: ${ip} on URL: ${req.url}`);
    
    // Log security event to database
    try {
      await db.query(
        `INSERT INTO logs (event_type, user_id, description, ip_address) 
         VALUES ('security', $1, $2, $3)`,
        [userId, `Tentativo di attacco rilevato sul payload: ${req.url.substring(0, 100)}`, ip]
      );
    } catch (err) {
      console.error('Error logging security event:', err);
    }

    return res.status(403).send("<h1>Accesso Negato: Rilevato traffico insolito.</h1>");
  }

  next();
});

// GLOBAL SETTINGS INJECTOR & MAINTENANCE INTERCEPTOR
app.use(async (req, res, next) => {
  try {
    const settingsRes = await db.query('SELECT key, value FROM settings');
    const settings = {};
    settingsRes.rows.forEach(row => {
      settings[row.key] = row.value;
    });

    // Check if site is closed but maintenance timer has expired
    let isClosed = settings.is_site_closed === 'true';
    if (isClosed && settings.maintenance_end_time) {
      const endTime = new Date(settings.maintenance_end_time).getTime();
      if (Date.now() >= endTime) {
        // Automatically reopen the site in DB
        await db.query("UPDATE settings SET value = 'false' WHERE key = 'is_site_closed'");
        isClosed = false;
        settings.is_site_closed = 'false';
      }
    }

    // Save settings globally for EJS render
    res.locals.settings = settings;
    res.locals.siteName = settings.site_name || 'TOPstore';
    res.locals.supportEmail = process.env.SUPPORT_EMAIL || 'TOPstore@net-shopping.com';
    res.locals.siteRules = settings.site_rules || '';
    
    // Inject user info to EJS layouts
    res.locals.user = req.session.user || null;

    const isControlPanelRoute = req.url.startsWith('/admin') || req.url.startsWith('/login/a/d/_/mm77') || req.url.startsWith('/status');
    const isLogout = req.url === '/logout';

    if (isClosed && !isControlPanelRoute && !isLogout) {
      return res.render('maintenance', {
        reason: settings.site_close_reason,
        imageUrl: settings.site_close_image,
        supportEmail: res.locals.supportEmail,
        maintenanceEndTime: settings.maintenance_end_time || ''
      });
    }

    next();
  } catch (err) {
    console.error('Error fetching global settings:', err);
    next();
  }
});

// DISABLED PRODUCT LINKS INTERCEPTOR
app.use(async (req, res, next) => {
  if (req.url.startsWith('/product/')) {
    const slug = req.url.split('/')[2];
    const disabledLinks = res.locals.settings.disabled_links || '';
    const disabledSlugs = disabledLinks.split(',').map(s => s.trim().toLowerCase());

    if (slug && disabledSlugs.includes(slug.toLowerCase())) {
      console.warn(`[WARNING] Attempt to access blocked product link: ${slug}`);
      return res.status(403).send("<h1>Questo prodotto non è temporaneamente disponibile.</h1>");
    }
  }
  next();
});

// ================= CUSTOMER ROUTES =================

// Home Page
app.get('/', async (req, res) => {
  try {
    const categoryFilter = req.query.category || 'all';
    const searchQuery = req.query.search || '';
    const userId = req.session.user ? req.session.user.id : null;

    // Fetch Banners (incorporate product details if needed)
    const bannersRes = await db.query(`
      SELECT b.*, p.product_url as link_product_url 
      FROM banners b
      LEFT JOIN products p ON b.link_product_id = p.id
      ORDER BY b.created_at DESC
    `);

    // Fetch Categories
    const categoriesRes = await db.query('SELECT * FROM categories ORDER BY name');

    // Build Products Query with avg rating & favorite indicator
    let queryText = `
      SELECT p.*, c.name as category_name,
             COALESCE(AVG(r.rating), 0) as avg_rating,
             COUNT(r.id) as review_count,
             EXISTS(SELECT 1 FROM favorites f WHERE f.product_id = p.id AND f.user_id = $1) as is_favorite
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN reviews r ON r.product_id = p.id
      WHERE p.status = 'active'
    `;
    const params = [userId];

    if (categoryFilter !== 'all') {
      params.push(categoryFilter);
      queryText += ` AND p.category_id = $${params.length}`;
    }

    if (searchQuery) {
      params.push(`%${searchQuery}%`);
      queryText += ` AND (p.name ILIKE $${params.length} OR p.description ILIKE $${params.length})`;
    }

    queryText += ` GROUP BY p.id, c.name ORDER BY p.is_featured DESC, p.created_at DESC`;

    const productsRes = await db.query(queryText, params);

    res.render('home', {
      banners: bannersRes.rows,
      categories: categoriesRes.rows,
      products: productsRes.rows,
      selectedCategory: categoryFilter,
      searchQuery: searchQuery
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Product Detail Page
app.get('/product/:product_url', async (req, res) => {
  try {
    const slug = req.params.product_url;
    const userId = req.session.user ? req.session.user.id : null;

    const prodRes = await db.query(`
      SELECT p.*, c.name as category_name,
             COALESCE(AVG(r.rating), 0) as avg_rating,
             COUNT(r.id) as review_count
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN reviews r ON r.product_id = p.id
      WHERE p.product_url = $1 AND p.status = 'active'
      GROUP BY p.id, c.name
    `, [slug]);

    if (prodRes.rows.length === 0) {
      return res.status(404).send('<h1>Prodotto non trovato</h1>');
    }

    const product = prodRes.rows[0];

    // Mock sizes & colors if not explicit in DB
    // Admin can toggle displaying sizes and colors
    // We add virtual fields for sizes & colors based on categories for rich styling
    product.sizes = ['S', 'M', 'L', 'XL', 'XXL'];
    product.colors = ['#000000', '#ffffff', '#3b82f6', '#ef4444', '#10b981'];

    // Fetch reviews
    const reviewsRes = await db.query(`
      SELECT r.*, u.full_name as user_name 
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      WHERE r.product_id = $1
      ORDER BY r.created_at DESC
    `, [product.id]);

    res.render('product', {
      product: product,
      reviews: reviewsRes.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Checkout Page
app.get('/checkout', async (req, res) => {
  try {
    const userId = req.session.user ? req.session.user.id : null;
    let addresses = [];

    if (userId) {
      const addrRes = await db.query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
      addresses = addrRes.rows;
    }

    res.render('checkout', {
      addresses: addresses
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Submit Checkout
app.post('/checkout/submit', async (req, res) => {
  try {
    const { address_id, full_name, phone, alt_phone, email, payment_method, cart_data, coupon_code } = req.body;
    const userId = req.session.user ? req.session.user.id : null;
    const items = JSON.parse(cart_data);

    if (!items || items.length === 0) {
      return res.status(400).send('Il carrello è vuoto.');
    }

    // Get Address details
    let fullAddress = 'Inserito Manualmente';
    if (address_id) {
      const addrRes = await db.query('SELECT full_address FROM addresses WHERE id = $1', [address_id]);
      if (addrRes.rows.length > 0) {
        fullAddress = addrRes.rows[0].full_address;
      }
    }

    // Calculate subtotal and discount
    let total = 0;
    items.forEach(item => {
      total += parseFloat(item.price) * parseInt(item.quantity);
    });

    let discount = 0;
    if (coupon_code) {
      const couponRes = await db.query('SELECT * FROM coupons WHERE code = $1 AND is_active = true', [coupon_code.toUpperCase()]);
      if (couponRes.rows.length > 0) {
        const coupon = couponRes.rows[0];
        if (coupon.discount_type === 'percentage') {
          discount = (total * parseFloat(coupon.discount_value)) / 100;
        } else {
          discount = parseFloat(coupon.discount_value);
        }
      }
    }

    const finalAmount = Math.max(0, total - discount);
    const orderNumber = 'ORD-' + Math.random().toString(36).substring(2, 8).toUpperCase();

    // Insert order as pending payment
    const orderInsert = await db.query(`
      INSERT INTO orders (user_id, order_number, total_amount, discount_amount, final_amount, status, payment_status, payment_method, full_address, phone, alt_phone, email, full_name)
      VALUES ($1, $2, $3, $4, $5, 'processing', 'pending', $6, $7, $8, $9, $10, $11)
      RETURNING id
    `, [userId, orderNumber, total, discount, finalAmount, payment_method, fullAddress, phone, alt_phone, email, full_name]);

    const orderId = orderInsert.rows[0].id;

    // Insert order items
    for (const item of items) {
      await db.query(`
        INSERT INTO order_items (order_id, product_id, quantity, price, size, color)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [orderId, item.id, item.quantity, item.price, item.size || null, item.color || null]);
    }

    // Redirect to PayPal simulator
    res.redirect(`/payment/paypal/${orderNumber}?method=${payment_method}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Render PayPal Simulation page
app.get('/payment/paypal/:order_number', async (req, res) => {
  try {
    const orderNum = req.params.order_number;
    const paymentMethod = req.query.method || 'paypal';

    const orderRes = await db.query('SELECT * FROM orders WHERE order_number = $1', [orderNum]);
    if (orderRes.rows.length === 0) {
      return res.status(404).send('Ordine non trovato');
    }

    res.render('paypal_mock', {
      order: orderRes.rows[0],
      paymentMethod: paymentMethod
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// Complete PayPal Payment (Callback)
app.post('/payment/paypal/complete', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  try {
    const { order_number, payment_method } = req.body;
    const txId = 'TXN-' + Math.random().toString(36).substring(2, 10).toUpperCase();

    // Update order status
    await db.query(`
      UPDATE orders 
      SET payment_status = 'paid', paypal_order_id = $1, status = 'processing', updated_at = CURRENT_TIMESTAMP
      WHERE order_number = $2
    `, [txId, order_number]);

    // Fetch order details for email
    const orderRes = await db.query('SELECT * FROM orders WHERE order_number = $1', [order_number]);
    const order = orderRes.rows[0];

    // Log payment audit event
    await db.query(`
      INSERT INTO logs (event_type, user_id, description, ip_address)
      VALUES ('payment', $1, $2, $3)
    `, [order.user_id, `Pagamento completato per ordine ${order_number}. Transazione ID: ${txId}`, ip]);

    // Increment email sent count in settings (for admin logs/profile)
    await db.query(`
      INSERT INTO settings (key, value)
      VALUES ('emails_sent_count', '1')
      ON CONFLICT (key) DO UPDATE SET value = (settings.value::int + 1)::text
    `);

    // Send email notification to user
    await sendEmail({
      to: order.email,
      subject: `Conferma Ordine ${order_number} - TOPstore`,
      html: `
        <div style="font-family: sans-serif; padding: 20px; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px;">
          <h2 style="color: #0284c7; border-bottom: 2px solid #0284c7; padding-bottom: 10px;">Grazie per il tuo ordine!</h2>
          <p>Ciao <strong>${order.full_name}</strong>,</p>
          <p>Il pagamento per il tuo ordine <strong>${order_number}</strong> è stato ricevuto con successo.</p>
          <p><strong>Metodo di Pagamento:</strong> ${payment_method.toUpperCase()}</p>
          <p><strong>Totale Pagato:</strong> €${parseFloat(order.final_amount).toFixed(2)}</p>
          <p><strong>Indirizzo Spedizione:</strong><br>${order.full_address}</p>
          <div style="margin: 30px 0; text-align: center;">
            <a href="http://${req.headers.host}/track?order=${order_number}" style="background-color: #0284c7; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold;">Traccia il tuo Ordine</a>
          </div>
          <p style="font-size: 12px; color: #888; border-top: 1px solid #eee; padding-top: 15px;">Questo messaggio è stato inviato automaticamente da TOPstore. Per qualsiasi supporto contatta TOPstore@net-shopping.com</p>
        </div>
      `
    });

    res.redirect(`/checkout/success?order=${order_number}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// Checkout Success Page
app.get('/checkout/success', (req, res) => {
  res.render('payment_success', {
    orderNumber: req.query.order || ''
  });
});

// Track Order Page
app.get('/track', async (req, res) => {
  try {
    const orderNum = req.query.order || '';
    let order = null;
    let orderItems = [];
    let userOrders = [];

    const userId = req.session.user ? req.session.user.id : null;

    if (orderNum) {
      const orderRes = await db.query('SELECT * FROM orders WHERE order_number = $1', [orderNum]);
      if (orderRes.rows.length > 0) {
        order = orderRes.rows[0];

        // Security check: If order has user_id, it must belong to current user (unless admin/owner)
        if (order.user_id && order.user_id !== userId) {
          const isAdmin = req.session.user && (req.session.user.user_type === 'admin' || req.session.user.user_type === 'owner');
          if (!isAdmin) {
            return res.status(403).send('<h1>Accesso Negato</h1><p>Questo ordine appartiene ad un altro utente.</p><a href="/track">Torna al tracciamento</a>');
          }
        }
        
        const itemsRes = await db.query(`
          SELECT oi.*, p.name, p.images 
          FROM order_items oi
          JOIN products p ON oi.product_id = p.id
          WHERE oi.order_id = $1
        `, [order.id]);
        
        orderItems = itemsRes.rows.map(item => {
          return {
            ...item,
            image: item.images && item.images.length > 0 ? item.images[0] : 'https://placehold.co/100x100/e2e8f0/0f172a'
          };
        });
      }
    } else if (userId) {
      // Fetch user's orders if logged in and no order is explicitly tracked
      const userOrdsRes = await db.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
      userOrders = userOrdsRes.rows;
    }

    res.render('track', {
      orderNumber: orderNum,
      order: order,
      orderItems: orderItems,
      userOrders: userOrders
    });
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Server Error');
  }
});

// Support / FAQ Page
app.get('/support', async (req, res) => {
  res.render('support', {
    faqs: null // Optional loaded dynamically, falls back to EJS static array
  });
});

// Save user address
app.post('/addresses/add', async (req, res) => {
  try {
    const { title, full_address, is_manual, location_data } = req.body;
    const userId = req.session.user ? req.session.user.id : null;

    if (!userId) {
      return res.status(401).json({ error: 'Devi essere loggato.' });
    }

    await db.query(`
      INSERT INTO addresses (user_id, title, full_address, is_manual, location_data)
      VALUES ($1, $2, $3, $4, $5)
    `, [userId, title, full_address, is_manual === 'true', location_data || null]);

    if (req.xhr || req.headers.accept.indexOf('json') > -1) {
      res.json({ success: true });
    } else {
      res.redirect('/profile');
    }
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Delete user address
app.post('/addresses/delete/:id', async (req, res) => {
  try {
    const addrId = req.params.id;
    const userId = req.session.user ? req.session.user.id : null;

    if (!userId) return res.status(401).send('Unauthorized');

    await db.query('DELETE FROM addresses WHERE id = $1 AND user_id = $2', [addrId, userId]);
    res.redirect('/profile');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Verify Coupon
app.post('/coupons/verify', async (req, res) => {
  try {
    const { code, subtotal } = req.body;
    const userId = req.session.user ? req.session.user.id : null;

    const couponRes = await db.query('SELECT * FROM coupons WHERE code = $1 AND is_active = true', [code.toUpperCase()]);
    
    if (couponRes.rows.length === 0) {
      return res.status(400).json({ success: false, message: 'Coupon non valido.' });
    }

    const coupon = couponRes.rows[0];

    // Check expire date
    if (coupon.expire_date && new Date(coupon.expire_date) < new Date()) {
      return res.status(400).json({ success: false, message: 'Questo coupon è scaduto.' });
    }

    // Check usage limit
    if (coupon.usage_limit && coupon.used_count >= coupon.usage_limit) {
      return res.status(400).json({ success: false, message: 'Questo coupon ha raggiunto il limite massimo di utilizzi.' });
    }

    // Check min purchase
    if (parseFloat(subtotal) < parseFloat(coupon.min_purchase)) {
      return res.status(400).json({ success: false, message: `La spesa minima per questo coupon è €${parseFloat(coupon.min_purchase).toFixed(2)}` });
    }

    // Check user restriction
    if (coupon.user_id && coupon.user_id !== userId) {
      return res.status(400).json({ success: false, message: 'Questo coupon è riservato ad un altro utente.' });
    }

    // Calculate discount
    let discountAmount = 0;
    if (coupon.discount_type === 'percentage') {
      discountAmount = (parseFloat(subtotal) * parseFloat(coupon.discount_value)) / 100;
    } else {
      discountAmount = parseFloat(coupon.discount_value);
    }

    res.json({
      success: true,
      discount_amount: discountAmount
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Toggle Favorite AJAX
app.post('/favorites/toggle', async (req, res) => {
  try {
    const { product_id } = req.body;
    const userId = req.session.user ? req.session.user.id : null;

    if (!userId) {
      return res.status(401).json({ error: 'Autenticazione richiesta.' });
    }

    const checkFav = await db.query('SELECT * FROM favorites WHERE user_id = $1 AND product_id = $2', [userId, product_id]);
    
    if (checkFav.rows.length > 0) {
      // Remove favorite
      await db.query('DELETE FROM favorites WHERE user_id = $1 AND product_id = $2', [userId, product_id]);
      res.json({ is_favorite: false });
    } else {
      // Add favorite
      await db.query('INSERT INTO favorites (user_id, product_id) VALUES ($1, $2)', [userId, product_id]);
      res.json({ is_favorite: true });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Favorites Page
app.get('/favorites', async (req, res) => {
  try {
    const userId = req.session.user ? req.session.user.id : null;
    if (!userId) return res.redirect('/login');

    const favsRes = await db.query(`
      SELECT p.*, c.name as category_name, true as is_favorite 
      FROM favorites f
      JOIN products p ON f.product_id = p.id
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE f.user_id = $1
      ORDER BY f.created_at DESC
    `, [userId]);

    res.render('favorites', {
      products: favsRes.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Add Review Route
app.post('/reviews/add', async (req, res) => {
  try {
    const { product_id, rating, comment, order_number } = req.body;
    const userId = req.session.user ? req.session.user.id : null;

    if (!userId) return res.status(401).send('Sign in required');

    await db.query(`
      INSERT INTO reviews (product_id, user_id, rating, comment)
      VALUES ($1, $2, $3, $4)
    `, [product_id, parseInt(rating), comment, userId]);

    res.redirect(`/track?order=${order_number}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Profile View
app.get('/profile', async (req, res) => {
  try {
    const userId = req.session.user ? req.session.user.id : null;
    if (!userId) return res.redirect('/login');

    const addrRes = await db.query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
    const ordsRes = await db.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [userId]);

    res.render('profile', {
      addresses: addrRes.rows,
      orders: ordsRes.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Customer Authentication
app.get('/login', (req, res) => {
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  try {
    const { email, password } = req.body;
    const userRes = await db.query('SELECT * FROM users WHERE email = $1', [email]);

    if (userRes.rows.length === 0) {
      return res.render('login', { error: 'Credenziali non valide.' });
    }

    const user = userRes.rows[0];

    // Check account status
    if (user.status === 'temp_blocked' || user.status === 'perm_blocked') {
      return res.render('login', { error: `Questo account è sospeso (${user.status}). Contatta il supporto.` });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.render('login', { error: 'Credenziali non valide.' });
    }

    // Success
    req.session.user = {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      user_type: user.user_type,
      phone: user.phone,
      alt_phone: user.alt_phone,
      serial_number: user.serial_number
    };

    // Log login
    await db.query(`
      INSERT INTO logs (event_type, user_id, description, ip_address)
      VALUES ('login', $1, $2, $3)
    `, [user.id, `Accesso effettuato con successo.`, ip]);

    res.redirect('/');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

app.get('/register', (req, res) => {
  res.render('register', { error: null });
});

app.post('/register', async (req, res) => {
  try {
    const { full_name, email, password, phone, alt_phone } = req.body;
    
    // Check if email exists
    const checkUser = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (checkUser.rows.length > 0) {
      return res.render('register', { error: 'Questa e-mail è già registrata.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    // Serial number is hashed user email and timestamp
    const serial = 'SN-' + bcrypt.hashSync(email + Date.now(), 5).substring(7, 22).toUpperCase();

    const insertUser = await db.query(`
      INSERT INTO users (email, password, full_name, phone, alt_phone, user_type, status, serial_number)
      VALUES ($1, $2, $3, $4, $5, 'user', 'active', $6)
      RETURNING id, email, full_name, user_type, serial_number
    `, [email, hashedPassword, full_name, phone, alt_phone || null, serial]);

    const newUser = insertUser.rows[0];

    req.session.user = {
      id: newUser.id,
      email: newUser.email,
      full_name: newUser.full_name,
      user_type: newUser.user_type,
      phone: phone,
      alt_phone: alt_phone || null,
      serial_number: newUser.serial_number
    };

    res.redirect('/');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

app.get('/logout', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const user = req.session.user;
  if (user) {
    try {
      await db.query(`
        INSERT INTO logs (event_type, user_id, description, ip_address)
        VALUES ('logout', $1, $2, $3)
      `, [user.id, `Disconnessione effettuata.`, ip]);
    } catch (err) {
      console.error(err);
    }
  }
  req.session.destroy(() => {
    res.redirect('/');
  });
});


// ================= ADMIN ROUTING =================

// Admin Login GET
app.get('/login/a/d/_/mm77', (req, res) => {
  res.render('admin/login', { error: null });
});

// Admin Login POST
app.post('/login/a/d/_/mm77', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  try {
    const { email, password } = req.body;
    const userRes = await db.query('SELECT * FROM users WHERE email = $1', [email]);

    if (userRes.rows.length === 0) {
      return res.render('admin/login', { error: 'Accesso negato.' });
    }

    const user = userRes.rows[0];

    if (user.user_type !== 'admin' && user.user_type !== 'owner') {
      return res.render('admin/login', { error: 'Privilegi insufficienti.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.render('admin/login', { error: 'Password errata.' });
    }

    // Admin Session Setup
    req.session.user = {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      user_type: user.user_type,
      serial_number: user.serial_number
    };

    // Log Login
    await db.query(`
      INSERT INTO logs (event_type, user_id, description, ip_address)
      VALUES ('login', $1, $2, $3)
    `, [user.id, `Admin Panel Login Success`, ip]);

    res.redirect('/admin/dashboard');
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
});

// Admin Authorization Middleware
const requireAdmin = (req, res, next) => {
  const user = req.session.user;
  if (!user || (user.user_type !== 'admin' && user.user_type !== 'owner')) {
    return res.status(401).send('<h1>Accesso Non Autorizzato</h1><a href="/">Torna alla home</a>');
  }
  next();
};

const requireOwner = (req, res, next) => {
  const user = req.session.user;
  if (!user || user.user_type !== 'owner') {
    return res.status(403).send('<h1>Accesso Negato</h1><p>Solo il proprietario (Owner) può eseguire questa azione.</p><a href="/admin/dashboard">Torna alla dashboard</a>');
  }
  next();
};

app.use('/admin', requireAdmin);

// Admin Dashboard Tabs router
app.get('/admin/dashboard', async (req, res) => {
  try {
    const tab = req.query.tab || 'stats';

    // 1. Dashboard statistics
    const salesRes = await db.query(`SELECT COALESCE(SUM(final_amount), 0) as total FROM orders WHERE payment_status = 'paid'`);
    const ordersCount = await db.query(`SELECT COUNT(*) as count FROM orders`);
    const usersCount = await db.query(`SELECT COUNT(*) as count FROM users`);
    const productsCount = await db.query(`SELECT COUNT(*) as count FROM products`);

    const stats = {
      totalRevenue: parseFloat(salesRes.rows[0].total),
      totalOrders: parseInt(ordersCount.rows[0].count),
      totalUsers: parseInt(usersCount.rows[0].count),
      totalProducts: parseInt(productsCount.rows[0].count)
    };

    // Fetch lists
    const recentOrders = await db.query(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 5`);
    const orders = await db.query(`SELECT * FROM orders ORDER BY created_at DESC`);
    const users = await db.query(`SELECT * FROM users ORDER BY created_at DESC`);
    const products = await db.query(`
      SELECT p.*, c.name as category_name 
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      ORDER BY p.created_at DESC
    `);
    const categories = await db.query('SELECT * FROM categories ORDER BY name');
    
    // Coupons with user email mapping
    const coupons = await db.query(`
      SELECT c.*, u.email as user_email 
      FROM coupons c
      LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.created_at DESC
    `);

    // Banners with product names
    const banners = await db.query(`
      SELECT b.*, p.name as link_product_name 
      FROM banners b
      LEFT JOIN products p ON b.link_product_id = p.id
      ORDER BY b.created_at DESC
    `);

    // Fetch system logs and security event logs
    const logs = await db.query('SELECT l.*, u.email as user_email FROM logs l LEFT JOIN users u ON l.user_id = u.id ORDER BY l.created_at DESC LIMIT 50');
    const securityLogs = await db.query("SELECT * FROM logs WHERE event_type = 'security' OR event_type = 'system' ORDER BY created_at DESC");

    // Fetch user reports
    const userReports = await db.query('SELECT * FROM user_reports ORDER BY created_at DESC');

    // Fetch server errors from errors.log
    const serverErrors = logger.getRecentErrors(50);

    // Email send count stats
    const emailSentSetting = await db.query("SELECT value FROM settings WHERE key = 'emails_sent_count'");
    const emailStats = {
      emailsSent: emailSentSetting.rows.length > 0 ? parseInt(emailSentSetting.rows[0].value) : 0
    };

    // Parse payment methods
    const activePaymentMethods = (res.locals.settings.active_payment_methods || 'paypal,card').split(',');

    res.render('admin/dashboard', {
      tab,
      stats,
      recentOrders: recentOrders.rows,
      orders: orders.rows,
      users: users.rows,
      products: products.rows,
      categories: categories.rows,
      coupons: coupons.rows,
      banners: banners.rows,
      logs: logs.rows,
      securityLogs: securityLogs.rows,
      emailStats,
      activePaymentMethods,
      userReports: userReports.rows,
      serverErrors
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Admin Server Error');
  }
});

// Admin API endpoints for AJAX modals
app.get('/admin/orders/details/:id', async (req, res) => {
  try {
    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
    if (orderRes.rows.length === 0) return res.status(404).send('Not Found');

    const itemsRes = await db.query(`
      SELECT oi.*, p.name, p.images 
      FROM order_items oi
      JOIN products p ON oi.product_id = p.id
      WHERE oi.order_id = $1
    `, [req.params.id]);

    const items = itemsRes.rows.map(it => ({
      ...it,
      image: it.images && it.images.length > 0 ? it.images[0] : 'https://placehold.co/40x40/e2e8f0/0f172a'
    }));

    res.render('admin/order_details', {
      order: orderRes.rows[0],
      items: items
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin API User details modal
app.get('/admin/users/details/:id', async (req, res) => {
  try {
    const userRes = await db.query('SELECT * FROM users WHERE id = $1', [req.params.id]);
    if (userRes.rows.length === 0) return res.status(404).send('Not Found');

    const ordersRes = await db.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [req.params.id]);
    const addrRes = await db.query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY created_at DESC', [req.params.id]);

    // Calculate user spend stats
    let totalSpent = 0;
    ordersRes.rows.forEach(o => {
      if (o.payment_status === 'paid') totalSpent += parseFloat(o.final_amount);
    });

    res.render('admin/user_details', {
      targetUser: userRes.rows[0],
      orders: ordersRes.rows,
      addresses: addrRes.rows,
      stats: {
        orderCount: ordersRes.rows.length,
        totalSpent
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Update Order Status
app.post('/admin/orders/update-status/:id', async (req, res) => {
  try {
    const { status } = req.body;
    await db.query('UPDATE orders SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [status, req.params.id]);
    
    // Fetch details to email user
    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
    const order = orderRes.rows[0];

    // Increment email count
    await db.query(`UPDATE settings SET value = (settings.value::int + 1)::text WHERE key = 'emails_sent_count'`);

    // Send email alert to user
    let statusLabel = 'in elaborazione';
    if (status === 'received') statusLabel = 'ricevuto';
    if (status === 'shipping') statusLabel = 'affidato al corriere (in viaggio)';
    if (status === 'delivered') statusLabel = 'consegnato con successo';

    await sendEmail({
      to: order.email,
      subject: `Aggiornamento Stato Ordine ${order.order_number} - TOPstore`,
      text: `Il tuo ordine ${order.order_number} è ora ${statusLabel}.`,
      html: `<p>Gentile cliente, lo stato del tuo ordine <strong>${order.order_number}</strong> è stato aggiornato a: <strong>${statusLabel.toUpperCase()}</strong>.</p>`
    });

    res.redirect('/admin/dashboard?tab=orders');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Cancel Order
app.post('/admin/orders/cancel', async (req, res) => {
  try {
    const { order_id, reason } = req.body;
    
    await db.query('UPDATE orders SET status = \'cancelled\', cancellation_reason = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [reason, order_id]);
    
    const orderRes = await db.query('SELECT * FROM orders WHERE id = $1', [order_id]);
    const order = orderRes.rows[0];

    // Increment email count
    await db.query(`UPDATE settings SET value = (settings.value::int + 1)::text WHERE key = 'emails_sent_count'`);

    // Send cancellation email
    await sendEmail({
      to: order.email,
      subject: `Ordine Annullato ${order.order_number} - TOPstore`,
      html: `
        <p>Gentile cliente, ti comunichiamo che il tuo ordine <strong>${order.order_number}</strong> è stato annullato.</p>
        <p><strong>Motivo dell'annullamento:</strong> ${reason}</p>
        <p>Per qualsiasi domanda, contatta il supporto al: TOPstore@net-shopping.com</p>
      `
    });

    res.redirect('/admin/dashboard?tab=orders');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Users actions
app.post('/admin/users/update-role/:id', requireOwner, async (req, res) => {
  try {
    const targetId = parseInt(req.params.id);
    if (targetId === req.session.user.id) {
      return res.status(400).send('Non puoi cambiare il tuo stesso ruolo.');
    }
    await db.query('UPDATE users SET user_type = $1 WHERE id = $2', [req.body.user_type, req.params.id]);
    res.redirect('/admin/dashboard?tab=users');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

app.get('/admin/users/block/:id/:type', async (req, res) => {
  try {
    const targetId = parseInt(req.params.id);
    if (targetId === req.session.user.id) {
      return res.status(400).send('Non puoi bloccare te stesso.');
    }

    const targetUserRes = await db.query('SELECT * FROM users WHERE id = $1', [targetId]);
    if (targetUserRes.rows.length === 0) {
      return res.status(404).send('Utente non trovato');
    }
    const targetUser = targetUserRes.rows[0];

    // Protect owners and admins
    if (targetUser.user_type === 'owner') {
      return res.status(403).send('Impossibile bloccare l\'account Owner.');
    }
    if (targetUser.user_type === 'admin' && req.session.user.user_type !== 'owner') {
      return res.status(403).send('Accesso negato. Solo il proprietario può bloccare un amministratore.');
    }

    const status = req.params.type === 'temp' ? 'temp_blocked' : 'perm_blocked';
    await db.query('UPDATE users SET status = $1 WHERE id = $2', [status, req.params.id]);
    res.redirect('/admin/dashboard?tab=users');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

app.get('/admin/users/unblock/:id', async (req, res) => {
  try {
    const targetId = parseInt(req.params.id);
    const targetUserRes = await db.query('SELECT * FROM users WHERE id = $1', [targetId]);
    if (targetUserRes.rows.length === 0) {
      return res.status(404).send('Utente non trovato');
    }
    const targetUser = targetUserRes.rows[0];

    // Only owner can unblock other admins/owners
    if (targetUser.user_type === 'admin' || targetUser.user_type === 'owner') {
      if (req.session.user.user_type !== 'owner') {
        return res.status(403).send('Accesso negato. Solo il proprietario può sbloccare un amministratore.');
      }
    }

    await db.query('UPDATE users SET status = \'active\' WHERE id = $1', [req.params.id]);
    res.redirect('/admin/dashboard?tab=users');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

// Admin manual user email composer
app.post('/admin/users/send-email', async (req, res) => {
  try {
    const { email, subject, message } = req.body;
    await sendEmail({
      to: email,
      subject: subject,
      text: message,
      html: `<p>${message.replace(/\n/g, '<br>')}</p>`
    });
    // Increment email count
    await db.query(`UPDATE settings SET value = (settings.value::int + 1)::text WHERE key = 'emails_sent_count'`);

    res.redirect('/admin/dashboard?tab=users');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Products actions
app.post('/admin/products/add', async (req, res) => {
  try {
    const { name, description, price, discount, stock_count, category_id, image1, image2, image3, product_url, is_featured } = req.body;
    const images = [image1, image2, image3].filter(Boolean);

    await db.query(`
      INSERT INTO products (name, description, price, discount, stock_count, category_id, images, product_url, is_featured)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [name, description, parseFloat(price), parseFloat(discount || 0.0), parseInt(stock_count), parseInt(category_id), images, product_url, is_featured === 'true']);

    res.redirect('/admin/dashboard?tab=products');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

app.get('/admin/products/toggle-status/:id', async (req, res) => {
  try {
    await db.query('UPDATE products SET status = CASE WHEN status = \'active\' THEN \'disabled\' ELSE \'active\' END WHERE id = $1', [req.params.id]);
    res.redirect('/admin/dashboard?tab=products');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

app.get('/admin/products/delete/:id', async (req, res) => {
  try {
    await db.query('DELETE FROM products WHERE id = $1', [req.params.id]);
    res.redirect('/admin/dashboard?tab=products');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Categories actions
app.post('/admin/categories/add', async (req, res) => {
  try {
    await db.query('INSERT INTO categories (name) VALUES ($1)', [req.body.name]);
    res.redirect('/admin/dashboard?tab=products');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Coupon actions
app.post('/admin/coupons/add', async (req, res) => {
  try {
    const { code, discount_type, discount_value, min_purchase, user_email, usage_limit, expire_date } = req.body;
    let userId = null;

    if (user_email) {
      const userRes = await db.query('SELECT id FROM users WHERE email = $1', [user_email]);
      if (userRes.rows.length > 0) userId = userRes.rows[0].id;
    }

    await db.query(`
      INSERT INTO coupons (code, discount_type, discount_value, min_purchase, user_id, usage_limit, expire_date)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [code.toUpperCase(), discount_type, parseFloat(discount_value), parseFloat(min_purchase || 0), userId, usage_limit ? parseInt(usage_limit) : null, expire_date || null]);

    res.redirect('/admin/dashboard?tab=coupons');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

app.get('/admin/coupons/delete/:id', async (req, res) => {
  try {
    await db.query('DELETE FROM coupons WHERE id = $1', [req.params.id]);
    res.redirect('/admin/dashboard?tab=coupons');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Banner actions
app.post('/admin/banners/add', async (req, res) => {
  try {
    const { image_url, title, price_text, link_product_id, send_notification } = req.body;
    
    const bannerInsert = await db.query(`
      INSERT INTO banners (image_url, title, price_text, link_product_id)
      VALUES ($1, $2, $3, $4)
      RETURNING id
    `, [image_url, title, price_text, parseInt(link_product_id)]);

    // Broadcast email notification to all registered users
    if (send_notification === 'true') {
      const usersRes = await db.query('SELECT email, full_name FROM users');
      const prodRes = await db.query('SELECT name, product_url FROM products WHERE id = $1', [link_product_id]);
      const product = prodRes.rows[0];

      for (const targetUser of usersRes.rows) {
        await db.query(`UPDATE settings SET value = (settings.value::int + 1)::text WHERE key = 'emails_sent_count'`);
        await sendEmail({
          to: targetUser.email,
          subject: `Nuova Offerta Esclusiva: ${title} - TOPstore`,
          html: `
            <div style="font-family:sans-serif; text-align:center; padding:20px; border:1px solid #e0e0e0; border-radius:8px; max-width:500px; margin:0 auto;">
              <h2 style="color:#0284c7;">${title}</h2>
              <p>Ciao ${targetUser.full_name}, c'è una nuova incredibile offerta su TOPstore!</p>
              <div style="margin:20px 0;">
                <img src="${image_url}" alt="${title}" style="max-width:100%; border-radius:8px; height:180px; object-fit:cover;">
              </div>
              <p>Scopri il prodotto collegato: <strong>${product.name}</strong></p>
              <a href="http://${req.headers.host}/product/${product.product_url}" style="background-color:#0284c7; color:white; padding:10px 20px; text-decoration:none; font-weight:bold; border-radius:4px; display:inline-block; margin-top:10px;">Visualizza Offerta</a>
            </div>
          `
        });
      }
    }

    res.redirect('/admin/dashboard?tab=banners');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

app.get('/admin/banners/delete/:id', async (req, res) => {
  try {
    await db.query('DELETE FROM banners WHERE id = $1', [req.params.id]);
    res.redirect('/admin/dashboard?tab=banners');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin settings controllers
app.post('/admin/settings/general', async (req, res) => {
  try {
    const { site_name, site_rules, disabled_links } = req.body;
    await db.query("UPDATE settings SET value = $1 WHERE key = 'site_name'", [site_name]);
    await db.query("UPDATE settings SET value = $1 WHERE key = 'site_rules'", [site_rules]);
    
    // Set disabled links key
    await db.query(`
      INSERT INTO settings (key, value)
      VALUES ('disabled_links', $1)
      ON CONFLICT (key) DO UPDATE SET value = $1
    `, [disabled_links]);

    res.redirect('/admin/dashboard?tab=settings');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

app.post('/admin/settings/close-site', async (req, res) => {
  try {
    const { is_site_closed, site_close_reason, site_close_image, maintenance_minutes } = req.body;
    const closedVal = is_site_closed === 'true' ? 'true' : 'false';

    await db.query("UPDATE settings SET value = $1 WHERE key = 'is_site_closed'", [closedVal]);
    await db.query("UPDATE settings SET value = $1 WHERE key = 'site_close_reason'", [site_close_reason]);
    await db.query("UPDATE settings SET value = $1 WHERE key = 'site_close_image'", [site_close_image]);

    let endTime = '';
    if (closedVal === 'true' && maintenance_minutes) {
      const minutes = parseInt(maintenance_minutes) || 5;
      endTime = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    }
    
    await db.query(`
      INSERT INTO settings (key, value)
      VALUES ('maintenance_end_time', $1)
      ON CONFLICT (key) DO UPDATE SET value = $1
    `, [endTime]);

    await db.query(`
      INSERT INTO settings (key, value)
      VALUES ('maintenance_minutes', $1)
      ON CONFLICT (key) DO UPDATE SET value = $1
    `, [maintenance_minutes || '5']);

    res.redirect('/admin/dashboard?tab=settings');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

app.post('/admin/settings/payments', async (req, res) => {
  try {
    const methods = req.body.payment_methods;
    const methodsStr = Array.isArray(methods) ? methods.join(',') : (methods || '');
    await db.query("UPDATE settings SET value = $1 WHERE key = 'active_payment_methods'", [methodsStr]);
    res.redirect('/admin/dashboard?tab=payments');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

// Admin Profile actions
app.post('/admin/profile/change-password', async (req, res) => {
  try {
    const user = req.session.user;
    const { new_password } = req.body;
    const hashed = await bcrypt.hash(new_password, 10);

    await db.query('UPDATE users SET password = $1 WHERE id = $2', [hashed, user.id]);
    res.redirect('/admin/dashboard?tab=profile');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

// User Status Page
app.get('/status', async (req, res) => {
  let dbHealthy = false;
  let mailHealthy = false;

  try {
    const dbTest = await db.query('SELECT 1');
    if (dbTest.rows.length > 0) dbHealthy = true;
  } catch (err) {
    dbHealthy = false;
  }

  try {
    if (transporter && typeof transporter.verify === 'function') {
      await transporter.verify();
      mailHealthy = true;
    } else {
      mailHealthy = !!(process.env.EMAIL_USER && process.env.EMAIL_PASS);
    }
  } catch (err) {
    mailHealthy = false;
  }

  res.render('status', {
    dbHealthy,
    mailHealthy,
    success: req.query.success === 'true'
  });
});

app.post('/status/report', async (req, res) => {
  try {
    const { name, email, subject, description } = req.body;
    await db.query(`
      INSERT INTO user_reports (name, email, subject, description)
      VALUES ($1, $2, $3, $4)
    `, [name, email, subject, description]);

    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    await db.query(`
      INSERT INTO logs (event_type, description, ip_address)
      VALUES ($1, $2, $3)
    `, ['system', `Nuovo report utente inviato da ${email}: ${subject}`, ip]);

    res.redirect('/status?success=true');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

// Admin Reports management
app.post('/admin/reports/resolve/:id', async (req, res) => {
  try {
    await db.query("UPDATE user_reports SET status = 'resolved' WHERE id = $1", [req.params.id]);
    res.redirect('/admin/dashboard?tab=reports');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});

app.get('/admin/reports/delete/:id', async (req, res) => {
  try {
    await db.query("DELETE FROM user_reports WHERE id = $1", [req.params.id]);
    res.redirect('/admin/dashboard?tab=reports');
  } catch (err) {
    logger.logError(err, req);
    res.status(500).send('Error');
  }
});


// Start server
app.listen(PORT, () => {
  console.log(`TOPstore server is running on http://localhost:${PORT}`);
});
