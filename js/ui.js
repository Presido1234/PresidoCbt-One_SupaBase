window.showAuthMessage = (elementId, text, type = 'error') => {
  const element = document.getElementById(elementId);
  if (!element) return;
  element.textContent = text;
  element.className = `alert alert-${type}`;
  element.style.display = 'block';
  clearTimeout(window.authMessageTimer);
  window.authMessageTimer = setTimeout(() => { element.style.display = 'none'; }, 6000);
};

window.escapeHtml = (value = '') => String(value).replace(/[&<>'"]/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
}[character]));

window.showToast = (message, type = 'success', duration = 4000) => {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = String(message);
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 220);
  }, duration);
};

window.confirmDialog = ({
  title = 'Please confirm',
  message = 'This action cannot be undone.',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = true,
} = {}) => new Promise((resolve) => {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay confirm-overlay';
  overlay.style.display = 'flex';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="modal confirm-dialog">
      <div class="modal-header">
        <h3></h3>
        <button class="modal-close" type="button" aria-label="Close dialog">&times;</button>
      </div>
      <div class="modal-body">
        <p></p>
        <div class="confirm-actions">
          <button class="button secondary" type="button" data-cancel></button>
          <button class="button ${danger ? 'danger' : 'primary'}" type="button" data-confirm></button>
        </div>
      </div>
    </div>`;

  overlay.querySelector('h3').textContent = title;
  overlay.querySelector('p').textContent = message;
  overlay.querySelector('[data-cancel]').textContent = cancelText;
  overlay.querySelector('[data-confirm]').textContent = confirmText;

  document.body.appendChild(overlay);
  const cancelButton = overlay.querySelector('[data-cancel]');
  const confirmButton = overlay.querySelector('[data-confirm]');
  const closeButton = overlay.querySelector('.modal-close');
  let settled = false;

  const close = (result) => {
    if (settled) return;
    settled = true;
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
    resolve(result);
  };

  const onKeydown = (event) => {
    if (event.key === 'Escape') close(false);
  };

  cancelButton.addEventListener('click', () => close(false));
  closeButton.addEventListener('click', () => close(false));
  confirmButton.addEventListener('click', () => close(true));
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close(false);
  });
  document.addEventListener('keydown', onKeydown);
  setTimeout(() => cancelButton.focus(), 0);
});
