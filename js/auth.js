async function getCurrentUser() {
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, role, status')
    .eq('id', user.id)
    .maybeSingle();

  return {
    ...user,
    full_name: profile?.full_name || user.user_metadata?.full_name || user.email,
    role: profile?.role || 'student',
    status: profile?.status || 'active',
  };
}

const GMAIL_PATTERN = /^[a-z0-9._%+-]+@gmail\.com$/i;
const PHONE_PATTERN = /^[0-9]{11}$/;

function isValidEmail(value) {
  return GMAIL_PATTERN.test(String(value || '').trim());
}

function isValidPhone(value) {
  return PHONE_PATTERN.test(String(value || '').trim());
}

async function login(email, password) {
  const normalizedEmail = String(email || '').trim();
  if (!isValidEmail(normalizedEmail)) throw new Error('Enter a valid @gmail.com email address.');
  const { error } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password });
  if (error) throw error;
  const user = await getCurrentUser();
  if (user?.status === 'inactive') {
    await supabase.auth.signOut();
    throw new Error('This account is inactive. Contact an administrator.');
  }
  if (user) {
    localStorage.setItem('user', JSON.stringify(user));
    sessionStorage.setItem('cbtSessionActive', 'true');
  }
  return user;
}

async function registerStudent(fullName, email, password, phone) {
  const normalizedName = String(fullName || '').trim();
  const normalizedEmail = String(email || '').trim();
  const normalizedPhone = String(phone || '').trim();
  if (!normalizedName) throw new Error('Enter your full name.');
  if (!isValidEmail(normalizedEmail)) throw new Error('Enter a valid @gmail.com email address.');
  if (normalizedPhone && !isValidPhone(normalizedPhone)) throw new Error('Enter an 11-digit phone number, e.g. 08139394565.');
  if (String(password || '').length < 6) throw new Error('Password must be at least 6 characters.');
  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password,
    options: {
      data: { full_name: normalizedName, role: 'student', phone: normalizedPhone || null },
      emailRedirectTo: window.location.origin + '/index.html',
    },
  });
  if (error) throw error;
  return data;
}

async function forgotPassword(email) {
  const normalizedEmail = String(email || '').trim();
  if (!isValidEmail(normalizedEmail)) throw new Error('Enter a valid @gmail.com email address.');
  const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
    redirectTo: window.location.origin + '/reset-password.html',
  });
  if (error) throw error;
}

async function logout() {
  await supabase.auth.signOut();
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  sessionStorage.removeItem('cbtSessionActive');
  location.href = 'index.html';
}

function portalFor(user) {
  return user?.role === 'admin' ? 'dashboard.html' : 'student.html';
}

function loginPath() {
  return sessionStorage.getItem('cbtSessionActive') === 'true' ? 'session-expired.html' : 'index.html';
}

async function initAuth() {
  const user = await getCurrentUser();
  if (user) {
    localStorage.setItem('user', JSON.stringify(user));
    sessionStorage.setItem('cbtSessionActive', 'true');
  } else {
    localStorage.removeItem('user');
  }
  return user;
}

window.cbtAuth = { login, registerStudent, forgotPassword, logout, initAuth, getCurrentUser, portalFor, loginPath, isValidEmail, isValidPhone };

document.addEventListener('DOMContentLoaded', () => {
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');

  const savedEmail = localStorage.getItem('cbtSavedEmail');
  if (savedEmail) {
    const emailInput = document.getElementById('login-email');
    const saveBox = document.getElementById('save-password');
    if (emailInput && !emailInput.value) emailInput.value = savedEmail;
    if (saveBox) saveBox.checked = true;
  }

  loginForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = loginForm.querySelector('button[type="submit"]');
    const originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = 'Signing in...';
    try {
      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;
      const user = await login(email, password);
      const savePassword = document.getElementById('save-password')?.checked;
      if (savePassword) {
        localStorage.setItem('cbtSavedEmail', email);
        try {
          if (navigator.credentials && window.PasswordCredential) {
            await navigator.credentials.store(new window.PasswordCredential({ id: email, name: user?.full_name || email, password }));
          }
        } catch { }
      } else {
        localStorage.removeItem('cbtSavedEmail');
      }
      location.href = portalFor(user);
    } catch (error) {
      window.showAuthMessage?.('auth-message', error.message || 'Login failed');
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  });

  registerForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = registerForm.querySelector('button[type="submit"]');
    const originalLabel = button.textContent;
    const password = document.getElementById('register-password').value;
    const confirmInput = document.getElementById('register-confirm');
    if (password !== confirmInput.value) {
      confirmInput.setCustomValidity('Passwords do not match.');
      confirmInput.reportValidity();
      confirmInput.addEventListener('input', () => confirmInput.setCustomValidity(''), { once: true });
      return;
    }
    button.disabled = true;
    button.textContent = 'Creating account...';
    try {
      const data = await registerStudent(
        document.getElementById('register-name').value.trim(),
        document.getElementById('register-email').value.trim(),
        password,
        document.getElementById('register-phone').value.trim(),
      );
      if (!data?.session) {
        registerForm.reset();
        window.showAuthMessage?.('auth-message', 'Account created. Check your email to confirm before logging in.', 'success');
        return;
      }
      registerForm.reset();
      window.showAuthMessage?.('auth-message', 'Account created. You can now log in.', 'success');
    } catch (error) {
      window.showAuthMessage?.('auth-message', error.message || 'Registration failed');
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  });

  document.querySelectorAll('[data-toggle-password]').forEach((toggle) => {
    toggle.addEventListener('click', () => {
      const input = document.getElementById(toggle.dataset.togglePassword);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      toggle.textContent = reveal ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', String(reveal));
      toggle.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
    });
  });

  const phoneInput = document.getElementById('register-phone');
  phoneInput?.addEventListener('input', () => {
    phoneInput.value = phoneInput.value.replace(/\D/g, '').slice(0, 11);
  });
});
