const Queek = window.Queek;
Queek.on('cart:change', (cart) => {
  document.documentElement.dataset.cartCount = String(cart.item_count);
});
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-demo-toggle]')) Queek.open('cart');
});
