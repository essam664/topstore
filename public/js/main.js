document.addEventListener('DOMContentLoaded', () => {
  // Cart state
  let cart = JSON.parse(localStorage.getItem('topstore_cart')) || [];
  updateCartBadge();

  // Elements
  const cartToggleBtn = document.getElementById('cart-toggle-btn');
  const cartPanel = document.getElementById('cart-panel');
  const cartOverlay = document.getElementById('cart-overlay');
  const closeCartBtn = document.getElementById('close-cart');
  const cartItemsContainer = document.querySelector('.cart-items');
  const cartTotalVal = document.getElementById('cart-total-val');
  const searchInput = document.getElementById('search-input');
  const searchBtn = document.getElementById('search-btn');

  // Open/Close Cart
  if (cartToggleBtn && cartPanel && cartOverlay) {
    cartToggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      renderCart();
      cartPanel.classList.add('open');
      cartOverlay.style.display = 'block';
    });
  }

  const closeCart = () => {
    if (cartPanel && cartOverlay) {
      cartPanel.classList.remove('open');
      cartOverlay.style.display = 'none';
    }
  };

  if (closeCartBtn) closeCartBtn.addEventListener('click', closeCart);
  if (cartOverlay) cartOverlay.addEventListener('click', closeCart);

  // Search Logic
  if (searchBtn && searchInput) {
    searchBtn.addEventListener('click', () => {
      const q = searchInput.value.trim();
      if (q) {
        window.location.href = `/?search=${encodeURIComponent(q)}`;
      }
    });
    searchInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        const q = searchInput.value.trim();
        if (q) {
          window.location.href = `/?search=${encodeURIComponent(q)}`;
        }
      }
    });
  }

  // 3D Slider logic
  const slides = document.querySelectorAll('.slide-card');
  let currentSlide = 0;

  function showSlide(index) {
    if (!slides.length) return;
    slides.forEach(slide => {
      slide.className = 'slide-card';
    });

    currentSlide = (index + slides.length) % slides.length;
    slides[currentSlide].classList.add('active');

    const nextIndex = (currentSlide + 1) % slides.length;
    const prevIndex = (currentSlide - 1 + slides.length) % slides.length;

    if (slides[nextIndex]) slides[nextIndex].classList.add('next');
    if (slides[prevIndex]) slides[prevIndex].classList.add('prev');
  }

  const prevSlideBtn = document.querySelector('.prev-btn');
  const nextSlideBtn = document.querySelector('.next-btn');

  if (prevSlideBtn && nextSlideBtn) {
    prevSlideBtn.addEventListener('click', () => showSlide(currentSlide - 1));
    nextSlideBtn.addEventListener('click', () => showSlide(currentSlide + 1));
    showSlide(0); // Initialize first slide
  }

  // Cart operations
  window.addToCart = function(productId, name, price, image, size = null, color = null) {
    const qty = 1;
    const existing = cart.find(item => item.id === productId && item.size === size && item.color === color);

    if (existing) {
      existing.quantity += 1;
    } else {
      cart.push({ id: productId, name, price: parseFloat(price), image, size, color, quantity: qty });
    }

    localStorage.setItem('topstore_cart', JSON.stringify(cart));
    updateCartBadge();
    
    // Animate Cart Icon
    const badge = document.querySelector('.nav-icon-btn .badge');
    if (badge) {
      badge.classList.remove('animate-pulse');
      void badge.offsetWidth; // trigger reflow
      badge.classList.add('animate-pulse');
    }

    // Optional toast notification in Italian
    showNotification(`Prodotto aggiunto al carrello!`);
  };

  function updateCartBadge() {
    const badge = document.querySelector('.nav-icon-btn .badge');
    if (badge) {
      const count = cart.reduce((acc, item) => acc + item.quantity, 0);
      badge.textContent = count;
      badge.style.display = count > 0 ? 'flex' : 'none';
    }
  }

  function renderCart() {
    if (!cartItemsContainer) return;
    
    if (cart.length === 0) {
      cartItemsContainer.innerHTML = `<div style="text-align:center; padding: 40px 0; color:var(--text-gray);">
        <i class="fa-solid fa-cart-shopping" style="font-size: 40px; margin-bottom:12px; opacity:0.5;"></i>
        <p>Il tuo carrello è vuoto.</p>
      </div>`;
      if (cartTotalVal) cartTotalVal.textContent = '€0.00';
      const checkoutBtn = document.querySelector('.cart-checkout-btn');
      if (checkoutBtn) checkoutBtn.style.display = 'none';
      return;
    }

    const checkoutBtn = document.querySelector('.cart-checkout-btn');
    if (checkoutBtn) checkoutBtn.style.display = 'flex';

    cartItemsContainer.innerHTML = '';
    let total = 0;

    cart.forEach((item, index) => {
      total += item.price * item.quantity;
      const meta = [item.size ? `Taglia: ${item.size}` : '', item.color ? `Colore: ${item.color}` : ''].filter(Boolean).join(', ');
      
      const itemEl = document.createElement('div');
      itemEl.className = 'cart-item';
      itemEl.innerHTML = `
        <div class="cart-item-img">
          <img src="${item.image || '/images/tshirt-placeholder.png'}" alt="${item.name}">
        </div>
        <div class="cart-item-details">
          <h4 class="cart-item-name">${item.name}</h4>
          ${meta ? `<p class="cart-item-meta">${meta}</p>` : ''}
          <div class="price-row" style="margin-top: 8px;">
            <span class="cart-item-price">€${(item.price * item.quantity).toFixed(2)}</span>
            <div class="qty-controls">
              <button class="qty-btn" onclick="updateQty(${index}, -1)">-</button>
              <span class="qty-val">${item.quantity}</span>
              <button class="qty-btn" onclick="updateQty(${index}, 1)">+</button>
            </div>
          </div>
        </div>
        <button class="remove-item" onclick="removeFromCart(${index})">
          <i class="fa-solid fa-trash-can"></i>
        </button>
      `;
      cartItemsContainer.appendChild(itemEl);
    });

    if (cartTotalVal) {
      cartTotalVal.textContent = `€${total.toFixed(2)}`;
    }
  }

  window.updateQty = function(index, delta) {
    cart[index].quantity += delta;
    if (cart[index].quantity <= 0) {
      cart.splice(index, 1);
    }
    localStorage.setItem('topstore_cart', JSON.stringify(cart));
    updateCartBadge();
    renderCart();
  };

  window.removeFromCart = function(index) {
    cart.splice(index, 1);
    localStorage.setItem('topstore_cart', JSON.stringify(cart));
    updateCartBadge();
    renderCart();
    showNotification('Prodotto rimosso dal carrello.');
  };

  // Toast Notification
  function showNotification(message) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.style.cssText = 'position:fixed; bottom:24px; left:24px; z-index:9999; display:flex; flex-direction:column; gap:8px;';
      document.body.appendChild(container);
    }
    
    const toast = document.createElement('div');
    toast.style.cssText = 'background:rgba(15, 23, 42, 0.9); color:white; padding:12px 24px; border-radius:8px; backdrop-filter:blur(8px); box-shadow:0 10px 20px rgba(0,0,0,0.1); font-weight:500; font-size:14px; opacity:0; transform:translateY(20px); transition:all 0.3s cubic-bezier(0.4, 0, 0.2, 1); display:flex; align-items:center; gap:8px;';
    toast.innerHTML = `<i class="fa-solid fa-circle-check" style="color:#38bdf8;"></i> ${message}`;
    container.appendChild(toast);
    
    // Animate in
    setTimeout(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateY(0)';
    }, 10);
    
    // Animate out
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-20px)';
      setTimeout(() => {
        toast.remove();
      }, 300);
    }, 3000);
  }

  // Favorites toggle API
  window.toggleFavorite = async function(productId, element) {
    try {
      const response = await fetch(`/favorites/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: productId })
      });
      const data = await response.json();
      if (response.ok) {
        if (data.is_favorite) {
          element.classList.add('active');
          element.querySelector('i').className = 'fa-solid fa-heart';
          showNotification('Aggiunto ai preferiti!');
        } else {
          element.classList.remove('active');
          element.querySelector('i').className = 'fa-regular fa-heart';
          showNotification('Rimosso dai preferiti.');
        }
      } else {
        if (response.status === 401) {
          showNotification('Effettua il login per aggiungere ai preferiti.');
        } else {
          showNotification('Errore durante l\'operazione.');
        }
      }
    } catch (err) {
      console.error(err);
      showNotification('Errore di connessione.');
    }
  };
});
