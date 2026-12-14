let socket = null;
let currentStatus = null;
let currentConfig = null;

// ==========================================
// AUTHENTICATION & SECURITY CONTROLLER
// ==========================================
function getAuthToken() {
  try {
    return localStorage.getItem('wicksniper_auth_token');
  } catch {
    return null;
  }
}

// BLACKLIST UI HANDLERS
window.openBlacklistModal = async function () {
  const modal = document.getElementById('blacklist-modal');
  if (modal) modal.classList.add('open');
  await refreshBlacklistList();
};

window.closeBlacklistModal = function () {
  const modal = document.getElementById('blacklist-modal');
  if (modal) modal.classList.remove('open');
};

async function refreshBlacklistList(btnEl) {
  const btn = (btnEl instanceof HTMLElement ? btnEl : null) || document.getElementById('btn-refresh-blacklist');
  if (btn) {
    btn.disabled = true;
    btn.innerText = '⏳ Memuat...';
  }
  const container = document.getElementById('blacklist-list-container');
  try {
    const res = await authFetch('/api/blacklist?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    let list = res;
    if (res && Array.isArray(res.list)) list = res.list;
    if (!Array.isArray(list)) {
      if (container) container.innerHTML = '<div style="padding:12px; color:var(--text-danger);">Gagal memuat daftar blacklist.</div>';
      return;
    }
    if (container) {
      container.innerHTML = '';
      if (list.length === 0) {
        container.innerHTML = '<div style="padding:12px; color:var(--text-muted);">Tidak ada entri blacklist sementara.</div>';
        return;
      }
      list.forEach((entry) => {
        const el = document.createElement('div');
        el.style.display = 'flex';
        el.style.justifyContent = 'space-between';
        el.style.alignItems = 'center';
        el.style.padding = '8px 10px';
        el.style.borderBottom = '1px dashed rgba(255,255,255,0.03)';

        const left = document.createElement('div');
        left.style.display = 'flex';
        left.style.flexDirection = 'column';
        left.innerHTML = `<strong>${entry.symbol}</strong><small style="color:var(--text-muted);">${entry.reason || ''} ${entry.expiresAt ? ' • Expires: ' + new Date(entry.expiresAt).toLocaleString() : ''}</small>`;

        const right = document.createElement('div');
        right.style.display = 'flex';
        right.style.gap = '8px';

        const btnRemove = document.createElement('button');
        btnRemove.className = 'btn btn-danger';
        btnRemove.innerText = 'Remove';
        btnRemove.onclick = async () => {
          if (!confirm(`Remove ${entry.symbol} from blacklist?`)) return;
          try {
            const resp = await authFetch('/api/blacklist/remove', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ symbol: entry.symbol }),
            });
            const j = await resp.json();
            if (!j || !j.success) {
              alert('Gagal menghapus: ' + (j?.message || 'Unknown error'));
              return;
            }
            await refreshBlacklistList();
          } catch (err) {
            alert('Gagal menghapus: ' + err.message);
          }
        };

        right.appendChild(btnRemove);
        el.appendChild(left);
        el.appendChild(right);
        container.appendChild(el);
      });
    }
  } catch (err) {
    if (container) container.innerHTML = `<div style="padding:12px; color:var(--text-danger);">Gagal memuat: ${err.message}</div>`;
  } finally {
    if (btn) {
      btn.innerText = '✅ Terupdate!';
      setTimeout(() => {
        btn.innerText = '🔄 Refresh';
        btn.disabled = false;
      }, 1000);
    }
  }
}

async function blacklistClear() {
  if (!confirm('Clear semua entri blacklist sementara?')) return;
  try {
    await authFetch('/api/blacklist/clear', { method: 'POST' }).then((r) => r.json());
    await refreshBlacklistList();
  } catch (err) {
    alert('Gagal clear: ' + err.message);
  }
}

window.refreshBlacklistList = refreshBlacklistList;

function setAuthToken(token) {
  try {
    localStorage.setItem('wicksniper_auth_token', token);
  } catch {}
}

function clearAuthToken() {
  try {
    localStorage.removeItem('wicksniper_auth_token');
  } catch {}
}

let currentUser = null;
let currentActiveProfileId = 'admin';

function getActiveProfileId() {
  if (currentUser && currentUser.role !== 'ADMIN') {
    return currentUser.id;
  }
  return currentActiveProfileId || (currentUser ? currentUser.id : 'admin');
}
window.getActiveProfileId = getActiveProfileId;

async function authFetch(url, options = {}) {
  const token = getAuthToken();
  const headers = { ...(options.headers || {}) };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const activeProfile = getActiveProfileId();
  if (activeProfile && activeProfile !== 'admin') {
    headers['X-Profile-Id'] = activeProfile;
    if (typeof url === 'string' && !url.includes('profileId=')) {
      url += (url.includes('?') ? '&' : '?') + 'profileId=' + encodeURIComponent(activeProfile);
    }
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && !url.includes('/api/auth/')) {
    showLoginOverlay('Sesi telah berakhir atau tidak valid. Silakan masukkan password kembali.');
  }
  return res;
}

function showLoginOverlay(errMsg = '') {
  const overlay = document.getElementById('login-overlay');
  const errBox = document.getElementById('login-error-msg');
  const userInput = document.getElementById('login-username-input');
  const input = document.getElementById('login-password-input');
  if (overlay) overlay.classList.remove('hidden');
  if (errBox) {
    if (errMsg) {
      errBox.innerText = errMsg;
      errBox.style.display = 'block';
    } else {
      errBox.style.display = 'none';
    }
  }
  if (userInput) {
    userInput.value = '';
    setTimeout(() => {
      userInput.value = '';
      userInput.focus();
    }, 150);
  }
  if (input) {
    input.value = '';
    setTimeout(() => {
      input.value = '';
    }, 150);
  }
}

function hideLoginOverlay() {
  const overlay = document.getElementById('login-overlay');
  const errBox = document.getElementById('login-error-msg');
  if (overlay) overlay.classList.add('hidden');
  if (errBox) errBox.style.display = 'none';
}

function toggleLoginPasswordVisibility() {
  const input = document.getElementById('login-password-input');
  const btn = document.getElementById('login-eye-btn');
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    if (btn) btn.innerText = '🙈';
  } else {
    input.type = 'password';
    if (btn) btn.innerText = '👁️';
  }
}
window.toggleLoginPasswordVisibility = toggleLoginPasswordVisibility;

async function handleLoginSubmit(e) {
  if (e) e.preventDefault();
  const userInput = document.getElementById('login-username-input');
  const input = document.getElementById('login-password-input');
  const btn = document.getElementById('btn-submit-login');
  const btnText = btn?.querySelector('.btn-login-text');
  const btnSpinner = btn?.querySelector('.btn-login-spinner');
  const errBox = document.getElementById('login-error-msg');

  const username = (userInput?.value || '').trim();
  const password = (input?.value || '').trim();
  if (!username) {
    if (errBox) {
      errBox.innerText = 'Harap masukkan username Anda.';
      errBox.style.display = 'block';
    }
    userInput?.focus();
    return;
  }
  if (!password) {
    if (errBox) {
      errBox.innerText = 'Harap masukkan password dashboard.';
      errBox.style.display = 'block';
    }
    input?.focus();
    return;
  }

  if (btn) btn.disabled = true;
  if (btnText) btnText.style.display = 'none';
  if (btnSpinner) btnSpinner.style.display = 'inline-flex';
  if (errBox) errBox.style.display = 'none';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }).then((r) => r.json());

    if (res.success && res.token) {
      setAuthToken(res.token);
      currentUser = res.user || { id: 'admin', username: 'admin', role: 'ADMIN', displayName: 'Administrator' };
      currentActiveProfileId = currentUser.role === 'ADMIN' ? 'admin' : currentUser.id;
      localStorage.setItem('wicksniper_user', JSON.stringify(currentUser));
      currentDailySnapshots = [];
      renderDailySnapshotsTable([]);
      hideLoginOverlay();
      updateAuthUI();
      connectWebSocket();
      fetchInitialData();
    } else {
      if (errBox) {
        errBox.innerText = res.message || 'Username atau password salah!';
        errBox.style.display = 'block';
      }
      if (input) {
        input.select();
        input.focus();
      }
    }
  } catch (err) {
    if (errBox) {
      errBox.innerText = `Gagal terhubung ke server: ${err.message}`;
      errBox.style.display = 'block';
    }
  } finally {
    if (btn) btn.disabled = false;
    if (btnText) btnText.style.display = 'inline-flex';
    if (btnSpinner) btnSpinner.style.display = 'none';
  }
}
window.handleLoginSubmit = handleLoginSubmit;

async function logoutSession() {
  if (!confirm('Kunci terminal dashboard sekarang?')) return;
  try {
    await authFetch('/api/auth/logout', { method: 'POST' });
  } catch {}
  clearAuthToken();
  currentUser = null;
  currentActiveProfileId = 'admin';
  localStorage.removeItem('wicksniper_user');
  showLoginOverlay();
}
window.logoutSession = logoutSession;

function updateAuthUI() {
  const badgeWrap = document.getElementById('user-profile-badge');
  const badgeName = document.getElementById('user-profile-name');
  const profileSwitcherWrap = document.getElementById('profile-switcher-wrap');
  const btnRndLab = document.getElementById('btn-rnd-lab');
  const btnDrawerRndLab = document.getElementById('btn-drawer-rnd-lab');
  const mobDrawerName = document.getElementById('mobile-drawer-user-name');
  const mobDrawerRole = document.getElementById('mobile-drawer-user-role');
  const mobProfileSwitcherWrap = document.getElementById('mobile-drawer-profile-switcher-wrap');

  if (!currentUser) {
    try {
      const stored = localStorage.getItem('wicksniper_user');
      if (stored) currentUser = JSON.parse(stored);
    } catch {}
  }

  if (currentUser) {
    if (badgeWrap && badgeName) {
      badgeName.innerText = `👤 ${currentUser.displayName || currentUser.username}`;
      badgeWrap.style.display = 'inline-flex';
    }
    if (mobDrawerName) mobDrawerName.innerText = currentUser.displayName || currentUser.username;
    if (mobDrawerRole) mobDrawerRole.innerText = currentUser.role === 'ADMIN' ? '👑 Master Administrator' : '🧪 R&D Tester';
    if (mobProfileSwitcherWrap) {
      mobProfileSwitcherWrap.style.display = currentUser.role === 'ADMIN' ? 'block' : 'none';
    }
    if (currentUser.role === 'ADMIN') {
      if (profileSwitcherWrap) profileSwitcherWrap.style.display = 'inline-flex';
      if (btnRndLab) btnRndLab.style.display = 'inline-flex';
      if (btnDrawerRndLab) btnDrawerRndLab.style.display = 'flex';
      loadUserProfilesList();
    } else {
      if (profileSwitcherWrap) profileSwitcherWrap.style.display = 'none';
      if (btnRndLab) btnRndLab.style.display = 'none';
      if (btnDrawerRndLab) btnDrawerRndLab.style.display = 'none';
    }
  }
}
window.updateAuthUI = updateAuthUI;

async function loadUserProfilesList() {
  if (!currentUser || currentUser.role !== 'ADMIN') return;
  try {
    const res = await authFetch('/api/users').then(r => r.json());
    if (res.success && Array.isArray(res.users)) {
      renderProfileSelectDropdown(res.users);
      renderLeaderboardTable(res.users);
    }
  } catch (e) {
    console.warn('Gagal memuat daftar user:', e.message);
  }
}
window.loadUserProfilesList = loadUserProfilesList;

function renderProfileSelectDropdown(users) {
  const select = document.getElementById('active-profile-select');
  const mobSelect = document.getElementById('mobile-active-profile-select');
  const cloneSelect = document.getElementById('new-param-clonefrom');
  const optionsHtml = users.map(u => `
    <option value="${u.id}" ${u.id === currentActiveProfileId ? 'selected' : ''}>
      ${u.role === 'ADMIN' ? '👑' : '🧪'} Profil: ${u.displayName}
    </option>
  `).join('');
  if (select) select.innerHTML = optionsHtml;
  if (mobSelect) mobSelect.innerHTML = optionsHtml;
  if (cloneSelect) {
    cloneSelect.innerHTML = users.map(u => `
      <option value="${u.id}" ${u.id === 'admin' ? 'selected' : ''}>
        ${u.displayName} (@${u.username})
      </option>
    `).join('');
  }
  const countTag = document.getElementById('rnd-profile-count-tag');
  if (countTag) countTag.innerText = `${users.length} Profil`;
}

function updateSettingsProfileBadge() {
  const badge = document.getElementById('settings-active-profile-badge');
  if (!badge) return;
  const activeProfile = getActiveProfileId();
  const select = document.getElementById('active-profile-select');
  const selectedText = select?.options[select.selectedIndex]?.text?.replace(/👑|🧪|Profil:\s*/g, '').trim();
  const profileName = (currentUser && currentUser.role !== 'ADMIN')
    ? (currentUser.displayName || currentUser.username)
    : (selectedText || (activeProfile === 'admin' ? 'admin (Master)' : activeProfile));
  badge.innerText = `Profil Aktif: ${profileName}`;
}
window.updateSettingsProfileBadge = updateSettingsProfileBadge;

function switchActiveProfile(profileId) {
  currentActiveProfileId = profileId || 'admin';
  const select = document.getElementById('active-profile-select');
  const mobSelect = document.getElementById('mobile-active-profile-select');
  if (select) select.value = currentActiveProfileId;
  if (mobSelect) mobSelect.value = currentActiveProfileId;
  closeRndModal();
  updateSettingsProfileBadge();
  currentDailySnapshots = [];
  renderDailySnapshotsTable([]);
  fetchInitialData();
  fetchPaginatedTrades(1);
  fetchPaginatedSpikes(1);
  fetchDailySnapshots();
  fetchCoinPerformance();
  if (socket) {
    try { socket.onclose = null; socket.close(); } catch (e) {}
    socket = null;
  }
  connectWebSocket();
}
window.switchActiveProfile = switchActiveProfile;

function openRndModal() {
  const modal = document.getElementById('modal-rnd-lab');
  if (modal) modal.style.display = 'flex';
  loadUserProfilesList();
}
window.openRndModal = openRndModal;

function closeRndModal() {
  const modal = document.getElementById('modal-rnd-lab');
  if (modal) modal.style.display = 'none';
}
window.closeRndModal = closeRndModal;

function handleRndModalBackdropClick(e) {
  if (e.target && e.target.id === 'modal-rnd-lab') closeRndModal();
}
window.handleRndModalBackdropClick = handleRndModalBackdropClick;

function toggleNewProfileForm() {
  const card = document.getElementById('rnd-new-profile-card');
  if (card) {
    card.style.display = card.style.display === 'none' ? 'block' : 'none';
    if (card.style.display === 'block') {
      document.getElementById('new-user-username')?.focus();
    }
  }
}
window.toggleNewProfileForm = toggleNewProfileForm;

async function handleCreateProfileSubmit(e) {
  if (e) e.preventDefault();
  const username = document.getElementById('new-user-username')?.value?.trim();
  const password = document.getElementById('new-user-password')?.value?.trim();
  const displayName = document.getElementById('new-user-displayname')?.value?.trim();
  const initialBalance = parseFloat(document.getElementById('new-user-balance')?.value || '1000');
  const cloneFromProfileId = document.getElementById('new-param-clonefrom')?.value || 'admin';
  const spikeMin = parseFloat(document.getElementById('new-param-spikemin')?.value || '2.0');
  const tp = parseFloat(document.getElementById('new-param-tp')?.value || '1.5');
  const sl = parseFloat(document.getElementById('new-param-sl')?.value || '3.0');
  const leverage = parseInt(document.getElementById('new-param-leverage')?.value || '5', 10);
  const marginPerLayer = parseFloat(document.getElementById('new-param-margin')?.value || '25');
  const errBox = document.getElementById('new-profile-error');
  const submitBtn = document.getElementById('btn-save-new-profile');

  if (!username || !password || !displayName) {
    if (errBox) {
      errBox.innerText = 'Username, password, dan nama tampilan wajib diisi.';
      errBox.style.display = 'block';
    }
    return;
  }

  if (errBox) errBox.style.display = 'none';
  if (submitBtn) submitBtn.disabled = true;

  try {
    const res = await authFetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username,
        password,
        displayName,
        initialBalance,
        cloneFromProfileId,
        configOverrides: {
          leverage,
          scanner: {
            spikeMinPercent: spikeMin,
          },
          exit: {
            takeProfitPct: tp,
            hardStopLossPct: sl,
          },
          grid: {
            marginPerLayerUsdt: marginPerLayer,
          },
        },
      }),
    }).then(r => r.json());

    if (res.success) {
      alert(res.message || 'Profil berhasil dibuat!');
      toggleNewProfileForm();
      document.getElementById('new-user-username').value = '';
      document.getElementById('new-user-password').value = '';
      document.getElementById('new-user-displayname').value = '';
      loadUserProfilesList();
    } else {
      if (errBox) {
        errBox.innerText = res.message || 'Gagal membuat profil.';
        errBox.style.display = 'block';
      }
    }
  } catch (err) {
    if (errBox) {
      errBox.innerText = `Error: ${err.message}`;
      errBox.style.display = 'block';
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}
window.handleCreateProfileSubmit = handleCreateProfileSubmit;

async function deleteUserProfile(userId, username) {
  if (userId === 'admin') {
    alert('Profil master admin tidak dapat dihapus.');
    return;
  }
  if (!confirm(`Yakin ingin menghapus profil '${username}'? Semua data simulasi profil ini akan dihentikan.`)) {
    return;
  }
  try {
    const res = await authFetch(`/api/users/${userId}`, { method: 'DELETE' }).then(r => r.json());
    if (res.success) {
      alert(res.message || 'Profil berhasil dihapus.');
      loadUserProfilesList();
    } else {
      alert(res.message || 'Gagal menghapus profil.');
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}
window.deleteUserProfile = deleteUserProfile;

function renderLeaderboardTable(users) {
  const tbody = document.getElementById('rnd-leaderboard-tbody');
  if (!tbody) return;

  if (!users || users.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 20px; color: var(--text-muted);">Belum ada profil R&D terdaftar.</td></tr>`;
    return;
  }

  tbody.innerHTML = users.map((u) => {
    const isCurrentActive = u.id === currentActiveProfileId;
    const pnlColor = u.todayPnl > 0 ? '#30d158' : u.todayPnl < 0 ? '#ff453a' : '#94a3b8';
    const pnlSign = u.todayPnl > 0 ? '+' : '';
    const wrColor = u.winRate >= 70 ? '#30d158' : u.winRate >= 50 ? '#fbbf24' : '#94a3b8';

    return `
      <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05); ${isCurrentActive ? 'background: rgba(59, 130, 246, 0.08);' : ''}">
        <td style="padding: 10px 12px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 16px;">${u.role === 'ADMIN' ? '👑' : '🧪'}</span>
            <div>
              <div style="font-weight: 700; color: #fff;">${u.displayName}</div>
              <div style="font-size: 11px; color: var(--text-muted);">@${u.username} ${u.role === 'ADMIN' ? '<span class="badge-tag" style="font-size: 9px; padding: 1px 4px;">Master</span>' : ''}</div>
            </div>
          </div>
        </td>
        <td style="padding: 10px 12px;">
          <span class="badge-mode ${u.tradingMode === 'LIVE' ? 'live' : 'paper'}" style="font-size: 10px; padding: 2px 6px;">
            ${u.tradingMode === 'LIVE' ? '⚡ LIVE' : '🧪 PAPER'}
          </span>
        </td>
        <td style="padding: 10px 12px; text-align: right; font-weight: 700; font-family: monospace;">
          $${(u.virtualBalance || 0).toFixed(2)}
        </td>
        <td style="padding: 10px 12px; text-align: right; font-weight: 700; font-family: monospace; color: ${pnlColor};">
          ${pnlSign}$${(u.todayPnl || 0).toFixed(2)} (${pnlSign}${(u.todayPnlPct || 0).toFixed(2)}%)
        </td>
        <td style="padding: 10px 12px; text-align: center; font-weight: 700; font-family: monospace; color: ${wrColor};">
          ${(u.winRate || 0).toFixed(1)}%
        </td>
        <td style="padding: 10px 12px; text-align: center; font-family: monospace;">
          ${u.totalTrades || 0}
        </td>
        <td style="padding: 10px 12px; text-align: center;">
          <span class="tag-counter" style="font-size: 10px; padding: 2px 6px;">${u.activePositionsCount || 0}</span>
        </td>
        <td style="padding: 10px 12px; font-size: 11px;">
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <span style="background: rgba(255,255,255,0.05); padding: 2px 5px; border-radius: 4px;">Spike: ≥${u.keyParams?.spikeMinPercent}%</span>
            <span style="background: rgba(48, 209, 88, 0.1); color: #30d158; padding: 2px 5px; border-radius: 4px;">TP: +${u.keyParams?.takeProfitPct}%</span>
            <span style="background: rgba(255, 69, 58, 0.1); color: #ff453a; padding: 2px 5px; border-radius: 4px;">SL: -${u.keyParams?.stopLossPct}%</span>
            <span style="background: rgba(255,255,255,0.05); padding: 2px 5px; border-radius: 4px;">Lev: ${u.keyParams?.leverage}x</span>
          </div>
        </td>
        <td style="padding: 10px 12px; text-align: center;">
          <div style="display: flex; gap: 6px; justify-content: center; align-items: center;">
            ${isCurrentActive
              ? `<span style="font-size: 11px; color: #60a5fa; font-weight: 700;">🟢 Aktif</span>`
              : `<button type="button" class="btn btn-xs btn-primary" onclick="switchActiveProfile('${u.id}')" style="font-size: 11px; padding: 3px 8px;">Pilih</button>`
            }
            ${u.role !== 'ADMIN'
              ? `<button type="button" class="btn btn-xs btn-danger" onclick="deleteUserProfile('${u.id}', '${u.username}')" style="font-size: 11px; padding: 3px 6px;" title="Hapus profil">🗑️</button>`
              : ''
            }
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function handlePasswordChange() {
  const currentPassword = (document.getElementById('cfg-current-password')?.value || '').trim();
  const newPassword = (document.getElementById('cfg-new-password')?.value || '').trim();
  const confirmPassword = (document.getElementById('cfg-confirm-password')?.value || '').trim();
  const statusEl = document.getElementById('password-change-status');
  const btn = document.getElementById('btn-change-password');

  const showStatus = (text, isSuccess) => {
    if (!statusEl) return;
    statusEl.style.display = 'block';
    statusEl.style.background = isSuccess ? 'rgba(0, 255, 170, 0.12)' : 'rgba(255, 68, 68, 0.12)';
    statusEl.style.border = isSuccess ? '1px solid rgba(0, 255, 170, 0.35)' : '1px solid rgba(255, 68, 68, 0.35)';
    statusEl.style.color = isSuccess ? 'var(--color-green)' : 'var(--color-red)';
    statusEl.innerText = text;
  };

  if (!currentPassword) {
    showStatus('⚠️ Harap masukkan password saat ini.', false);
    return;
  }
  if (!newPassword || newPassword.length < 12) {
    showStatus('⚠️ Password baru minimal 12 karakter.', false);
    return;
  }
  if (newPassword !== confirmPassword) {
    showStatus('⚠️ Konfirmasi password baru tidak cocok!', false);
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerText = '⏳ Menyimpan Password...';
  }

  try {
    const res = await authFetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    }).then((r) => r.json());

    if (res.success) {
      showStatus('✅ ' + (res.message || 'Password berhasil diubah!'), true);
      const curIn = document.getElementById('cfg-current-password');
      const newIn = document.getElementById('cfg-new-password');
      const confIn = document.getElementById('cfg-confirm-password');
      if (curIn) curIn.value = '';
      if (newIn) newIn.value = '';
      if (confIn) confIn.value = '';
    } else {
      showStatus('❌ ' + (res.message || 'Gagal mengubah password'), false);
    }
  } catch (err) {
    showStatus(`❌ Error: ${err.message}`, false);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = '🔑 Simpan & Perbarui Password Dashboard';
    }
  }
}
window.handlePasswordChange = handlePasswordChange;

// Initialize with authentication verification
document.addEventListener('DOMContentLoaded', async () => {
  const token = getAuthToken();
  if (!token) {
    showLoginOverlay();
  } else {
    try {
      const checkRes = await fetch('/api/auth/check', {
        headers: { Authorization: `Bearer ${token}` },
      }).then(r => r.json()).catch(() => null);

      if (checkRes && checkRes.success) {
        currentUser = checkRes.user;
        currentActiveProfileId = currentUser.role === 'ADMIN' ? 'admin' : currentUser.id;
        localStorage.setItem('wicksniper_user', JSON.stringify(currentUser));
        hideLoginOverlay();
        updateAuthUI();
        connectWebSocket();
        fetchInitialData();
      } else {
        clearAuthToken();
        showLoginOverlay('Sesi kedaluwarsa. Silakan masukkan password kembali.');
      }
    } catch {
      // offline fallback
      updateAuthUI();
      connectWebSocket();
      fetchInitialData();
    }
  }

  // CapsLock detector
  const pwInput = document.getElementById('login-password-input');
  const capsAlert = document.getElementById('login-caps-warning');
  if (pwInput && capsAlert) {
    const checkCaps = (e) => {
      if (e.getModifierState && e.getModifierState('CapsLock')) {
        capsAlert.style.display = 'block';
      } else {
        capsAlert.style.display = 'none';
      }
    };
    pwInput.addEventListener('keydown', checkCaps);
    pwInput.addEventListener('keyup', checkCaps);
  }
});

function connectWebSocket() {
  const token = getAuthToken();
  if (!token) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (socket) {
    try { socket.onclose = null; socket.close(); } catch (e) {}
    socket = null;
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const activeProfile = getActiveProfileId();
  const wsUrl = `${protocol}//${location.host}?token=${encodeURIComponent(token)}&profileId=${encodeURIComponent(activeProfile)}`;
  socket = new WebSocket(wsUrl);

  const indicator = document.getElementById('ws-indicator');
  const statusText = document.getElementById('ws-status-text');

  socket.onopen = () => {
    if (indicator) indicator.className = 'status-pill online';
    if (statusText) statusText.innerText = 'TERHUBUNG';
    const drawerWsStatus = document.getElementById('drawer-ws-status');
    if (drawerWsStatus) {
      drawerWsStatus.innerHTML = '<span class="text-green">ONLINE 🟢</span>';
    }
    fetchPaginatedSpikes(1);
    fetchPaginatedTrades(1);
  };

  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      const activeUser = getActiveProfileId();
      if (msg.type === 'STATUS') {
        if (msg.userId === activeUser) {
          renderStatus(msg.data);
        }
      } else if (msg.type === 'CONFIG') {
        if (msg.userId === activeUser) {
          currentConfig = msg.data;
          try {
            localStorage.setItem('wicksniper_config_' + activeUser, JSON.stringify(msg.data));
          } catch (e) {}
          if (currentStatus) renderStatus(currentStatus);

          // Perbarui formulir pengaturan jika modal sedang tertutup atau belum diubah manual oleh pengguna
          const modal = document.getElementById('settings-modal');
          const isModalOpen = modal && modal.classList.contains('open');
          if (!isModalOpen || !isFormModifiedByUser) {
            populateSettingsForm(msg.data);
            isFormModifiedByUser = false;
          }

          // Sinkronkan juga input backtest lab jika sedang tidak diedit aktif oleh user
          const btModal = document.getElementById('backtest-modal');
          const isBtModalOpen = btModal && btModal.style.display === 'flex';
          if (!isBtModalOpen || !_backtestFormModifiedByUser) {
            applyConfigToBacktestInputs(msg.data);
            _backtestFormModifiedByUser = false;
          }
        }
      } else if (msg.type === 'LOG') {
        const logUserId = msg.userId || msg.data?.userId;
        if (logUserId && logUserId !== activeUser) {
          return;
        }
        appendLog(msg.data);
        if (msg.data.level === 'SNIPER') {
          playSpikeAlertSound();
        } else if (msg.data.level === 'SUCCESS' && msg.data.message.includes('POSISI DITUTUP')) {
          playProfitSound();
        }
      } else if (msg.type === 'LOGS') {
        const logs = Array.isArray(msg.data) ? msg.data : [];
        const filtered = logs.filter((l) => !l.userId || l.userId === activeUser);
        renderLogs(filtered);
      }
    } catch (e) {
      console.error('Error parsing WebSocket message:', e);
    }
  };

  socket.onclose = (ev) => {
    if (indicator) indicator.className = 'status-pill offline';
    if (statusText) statusText.innerText = 'TERPUTUS';
    const drawerWsStatus = document.getElementById('drawer-ws-status');
    if (drawerWsStatus) {
      drawerWsStatus.innerHTML = '<span class="text-red">OFFLINE 🔴</span>';
    }
    if (ev?.code !== 4401 && getAuthToken()) {
      setTimeout(connectWebSocket, 3000);
    }
  };
}

// Web Audio Synthesizer (Zero External Assets, 100% Reliable & Offline)
let audioCtx = null;

function getAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
  return audioCtx;
}

function playSpikeAlertSound() {
  try {
    const ctx = getAudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(800, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1400, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {}
}

function playProfitSound() {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    [587.33, 880].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.25, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.01, now + idx * 0.12 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.35);
    });
  } catch {}
}

async function fetchInitialData() {
  const activeUser = getActiveProfileId();
  // Coba muat cache lokal terlebih dahulu untuk kecepatan render
  try {
    // Bersihkan draft tersisa dari versi sebelumnya agar tidak menimpa setting real dari DB
    localStorage.removeItem('wicksniper_settings_draft');
    const cachedCfg = localStorage.getItem('wicksniper_config_' + activeUser);
    if (cachedCfg) {
      currentConfig = JSON.parse(cachedCfg);
      populateSettingsForm(currentConfig);
    }
  } catch (e) {}

  try {
    const [resStatus, resConfig, resLogs] = await Promise.all([
      authFetch('/api/status?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json()),
      authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json()),
      authFetch('/api/logs?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json()),
    ]);
    if (resConfig && !resConfig.message && resConfig.exit) {
      currentConfig = resConfig;
      try {
        localStorage.setItem('wicksniper_config_' + activeUser, JSON.stringify(resConfig));
      } catch (e) {}
      populateSettingsForm(resConfig);
      settingsFormInitialized = true;
      isFormModifiedByUser = false;
      applyConfigToBacktestInputs(resConfig);
      _backtestFormModifiedByUser = false;
    }
    renderStatus(resStatus);
    renderLogs(resLogs);
    fetchDailySnapshots();
    fetchCoinPerformance();
    fetchPaginatedTrades(1);
    measurePingNow();
  } catch (err) {
    console.error('Gagal mengambil data awal:', err);
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatCryptoPrice(val) {
  if (val === null || val === undefined || val === '') return '-';
  const num = Number(val);
  if (isNaN(num)) return String(val);
  if (num === 0) return '0.00';

  const abs = Math.abs(num);
  let decimals = 2;
  if (abs < 0.00001) decimals = 8;
  else if (abs < 0.001) decimals = 7;
  else if (abs < 0.1) decimals = 6;
  else if (abs < 1) decimals = 5;
  else if (abs < 10) decimals = 4;
  else if (abs < 100) decimals = 3;
  else decimals = 2;

  return num.toFixed(decimals);
}

function formatShortUsdt(num) {
  if (!num || isNaN(num)) return '0';
  const n = Number(num);
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toFixed(0);
}

function formatDateTime(val, splitLines = false) {
  if (!val) return '-';
  let ts = val;
  if (typeof val === 'string' && !isNaN(Number(val))) {
    ts = Number(val);
  }
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(val);

  const pad = (n) => String(n).padStart(2, '0');
  const day = pad(d.getDate());
  const month = pad(d.getMonth() + 1);
  const year = d.getFullYear();
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  const seconds = pad(d.getSeconds());

  if (splitLines) {
    return `<div class="datetime-cell"><span class="datetime-date">${day}/${month}/${year}</span><span class="datetime-time text-muted">${hours}:${minutes}:${seconds}</span></div>`;
  }
  return `${day}/${month}/${year} ${hours}:${minutes}:${seconds}`;
}

function formatDurationHms(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds || 0)));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}j ${m}m ${s}s`;
  }
  return `${m}m ${s}s`;
}

function getPosEntryReason(pos) {
  if (!pos) return '';
  if (pos.entryReason) return pos.entryReason;
  if (pos.paramsSnapshot?.entryReason) return pos.paramsSnapshot.entryReason;
  if (pos.paramsSnapshot?.signalReason) return pos.paramsSnapshot.signalReason;
  if (pos.paramsSnapshot?.exhaustionDetail) return `🎯 Top Gainer Exhaustion (${pos.paramsSnapshot.exhaustionDetail})`;

  if (pos.strategyType === 'SMART_MONEY' || pos.paramsSnapshot?.strategy === 'SMART_MONEY' || pos.smartMoneyFlowStatus) {
    const snap = pos.paramsSnapshot || {};
    const flow = pos.smartMoneyFlowStatus || {};
    const isShort = pos.side === 'SHORT';
    const parts = [];

    const wShort = snap.whaleShortRatio ?? flow.whaleShortRatio;
    const wLong = snap.whaleLongRatio ?? flow.whaleLongRatio;
    const rShort = snap.retailShortRatio ?? flow.retailShortRatio;
    const rLong = snap.retailLongRatio ?? flow.retailLongRatio;

    if (isShort && wShort !== undefined) {
      parts.push(`Whale Short ${(wShort * 100).toFixed(1)}%`);
      if (rLong !== undefined) parts.push(`Retail Long ${(rLong * 100).toFixed(1)}%`);
    } else if (!isShort && wLong !== undefined) {
      parts.push(`Whale Long ${(wLong * 100).toFixed(1)}%`);
      if (rShort !== undefined) parts.push(`Retail Short ${(rShort * 100).toFixed(1)}%`);
    }

    const modalPaus = snap.whaleAvgEntry ?? flow.whaleAvgEntry;
    const distPct = snap.whaleDistancePct ?? flow.whaleDistancePct;
    if (modalPaus && modalPaus > 0) {
      const distStr = distPct !== undefined ? ` (Jarak: ${distPct > 0 ? '+' : ''}${distPct.toFixed(1)}%)` : '';
      parts.push(`Modal Paus: $${formatCryptoPrice(modalPaus)}${distStr}`);
    }

    const winrate = snap.whaleWinratePct ?? flow.whaleWinratePct;
    const profitWhales = snap.whaleProfitWhales ?? flow.whaleProfitWhales;
    const totalWhales = snap.whaleTotalWhales ?? flow.whaleTotalWhales;
    if (winrate !== undefined) {
      parts.push(`Laba: ${winrate.toFixed(0)}%${totalWhales ? ` (${profitWhales ?? 0}/${totalWhales})` : ''}`);
    }

    const atrVal = pos.atr ?? snap.atr;
    const atrPctVal = pos.atrPct ?? snap.atrPct;
    if (atrPctVal !== undefined) {
      parts.push(`ATR: ${atrPctVal.toFixed(2)}%${atrVal ? ` ($${formatCryptoPrice(atrVal)})` : ''}`);
    }

    if (parts.length > 0) {
      return parts.join(' | ');
    }
    return 'Smart Money Flow Alignment';
  }
  return '';
}

function formatSmartMoneyReasonChips(rawReason) {
  if (!rawReason) return '';
  const parts = String(rawReason).split(' | ').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return escapeHtml(rawReason);

  return parts.map((part) => {
    let icon = '📌';
    let bg = 'rgba(255, 255, 255, 0.06)';
    let border = 'rgba(255, 255, 255, 0.15)';
    let color = '#f1f2f6';

    if (part.includes('Whale Short')) {
      icon = '🐋';
      bg = 'rgba(255, 69, 58, 0.14)';
      border = 'rgba(255, 69, 58, 0.35)';
      color = '#ff453a';
    } else if (part.includes('Whale Long')) {
      icon = '🐋';
      bg = 'rgba(48, 209, 88, 0.14)';
      border = 'rgba(48, 209, 88, 0.35)';
      color = '#30d158';
    } else if (part.includes('Smart Trader')) {
      icon = '🧠';
      bg = 'rgba(192, 132, 252, 0.14)';
      border = 'rgba(192, 132, 252, 0.35)';
      color = '#c084fc';
    } else if (part.includes('Retail')) {
      icon = '👥';
      bg = 'rgba(255, 159, 10, 0.12)';
      border = 'rgba(255, 159, 10, 0.32)';
      color = '#ff9f0a';
    } else if (part.includes('Modal Paus')) {
      icon = '💼';
      bg = 'rgba(0, 240, 255, 0.12)';
      border = 'rgba(0, 240, 255, 0.32)';
      color = '#00f0ff';
    } else if (part.includes('Laba')) {
      icon = '🩺';
      bg = 'rgba(48, 209, 88, 0.12)';
      border = 'rgba(48, 209, 88, 0.32)';
      color = '#30d158';
    } else if (part.includes('RSI')) {
      icon = '📊';
      bg = 'rgba(191, 90, 242, 0.12)';
      border = 'rgba(191, 90, 242, 0.32)';
      color = '#bf5af2';
    } else if (part.includes('ATR')) {
      icon = '⚡';
      bg = 'rgba(255, 214, 10, 0.12)';
      border = 'rgba(255, 214, 10, 0.32)';
      color = '#ffd60a';
    } else if (part.includes('BTC')) {
      icon = '🛡️';
      bg = 'rgba(245, 158, 11, 0.14)';
      border = 'rgba(245, 158, 11, 0.35)';
      color = '#f59e0b';
    } else if (part.includes('Funding')) {
      icon = '⚡';
      bg = 'rgba(0, 240, 255, 0.12)';
      border = 'rgba(0, 240, 255, 0.35)';
      color = '#00f0ff';
    } else if (part.includes('EMA')) {
      icon = '📈';
      bg = 'rgba(56, 189, 248, 0.12)';
      border = 'rgba(56, 189, 248, 0.35)';
      color = '#38bdf8';
    }

    return `<span class="sm-reason-chip" style="background: ${bg}; border: 1px solid ${border}; color: ${color}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px; display: inline-flex; align-items: center; gap: 4px; line-height: 1.4;">${icon} ${escapeHtml(part)}</span>`;
  }).join(' ');
}

function renderStatus(status) {
  currentStatus = status;
  if (typeof updateDashboardStrategyLayout === 'function') {
    updateDashboardStrategyLayout();
  }

  // 1. Tombol Jalankan / Hentikan
  const btnIcon = document.getElementById('btn-engine-icon');
  const btnText = document.getElementById('btn-engine-text');
  const btnToggle = document.getElementById('btn-toggle-engine');

  if (status.isRunning) {
    btnToggle.className = 'btn btn-danger';
    btnIcon.innerText = '⏹';
    btnText.innerText = 'Hentikan Bot';
  } else {
    btnToggle.className = 'btn btn-primary';
    btnIcon.innerText = '▶';
    btnText.innerText = 'Jalankan Bot';
  }

  // 2. Mode Badge
  const modeBadge = document.getElementById('mode-badge');
  if (status.tradingMode === 'LIVE') {
    modeBadge.className = 'badge-mode live';
    modeBadge.innerText = '🟢 LIVE FUTURES';
    if (typeof status.realBalance === 'number') {
      const availBal = typeof status.liveAvailableBalance === 'number' ? status.liveAvailableBalance : status.realBalance;
      document.getElementById('metric-balance').innerText = `$${status.realBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      document.getElementById('metric-balance-type').innerText = `Saldo Dompet Binance (Tersedia: $${availBal.toFixed(2)})`;
    } else {
      document.getElementById('metric-balance').innerText = `Memuat...`;
      document.getElementById('metric-balance-type').innerText = `Sinkronisasi Saldo Binance...`;
    }
  } else {
    modeBadge.className = 'badge-mode paper';
    modeBadge.innerText = '🧪 PAPER TRADING';
    document.getElementById('metric-balance-type').innerText = 'Mode Virtual Paper';
    document.getElementById('metric-balance').innerText = `$${status.virtualBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  if (!currentDailySnapshots || currentDailySnapshots.length === 0) {
    const balEl = document.getElementById('equity-current-val');
    if (balEl) {
      const b = (status.tradingMode === 'LIVE' ? (status.realBalance || status.liveAvailableBalance) : status.virtualBalance) || 0;
      balEl.textContent = `$${b.toFixed(2)} USDT`;
      balEl.style.color = '#30d158';
    }
    const growthTag = document.getElementById('equity-total-growth');
    if (growthTag) {
      growthTag.textContent = '+0.00%';
      growthTag.style.color = 'var(--color-text-muted, #8e8e93)';
    }
  }

  const resetDemoBtn = document.getElementById('btn-reset-demo');
  if (resetDemoBtn) {
    resetDemoBtn.style.display = status.tradingMode === 'LIVE' ? 'none' : 'inline-flex';
  }

  const drawerResetBtn = document.getElementById('btn-drawer-reset-demo');
  if (drawerResetBtn) {
    drawerResetBtn.style.display = status.tradingMode === 'LIVE' ? 'none' : 'flex';
  }

  const mobileModeChip = document.getElementById('mobile-mode-chip');
  if (mobileModeChip) {
    mobileModeChip.className = status.tradingMode === 'LIVE' ? 'badge-mode live' : 'badge-mode paper';
    mobileModeChip.innerText = status.tradingMode === 'LIVE' ? '🟢 LIVE TRADING' : '🧪 PAPER TRADING';
  }

  const drawerWsStatus = document.getElementById('drawer-ws-status');
  if (drawerWsStatus) {
    if (!status.isRunning) {
      drawerWsStatus.innerHTML = '<span class="text-yellow">PAUSED 🟡</span>';
    } else if (status.wsConnected !== false) {
      drawerWsStatus.innerHTML = '<span class="text-green">ONLINE 🟢</span>';
    } else {
      drawerWsStatus.innerHTML = '<span class="text-red">OFFLINE 🔴</span>';
    }
  }

  // 3. Operational Schedule Indicators
  const schedBadge = document.getElementById('schedule-badge');
  const mobileSchedChip = document.getElementById('mobile-schedule-chip');
  const previewTime = document.getElementById('schedule-preview-time');
  const previewStatus = document.getElementById('schedule-preview-status');

  const sched = status.scheduleStatus;
  if (sched) {
    let badgeClass = 'badge-schedule';
    let dotClass = 'sched-dot';
    let label = '';
    let shortLabel = '';

    if (!sched.enabled) {
      badgeClass += ' disabled';
      dotClass += ' disabled';
      label = `⚡ 24/7 (Jadwal Nonaktif)`;
      shortLabel = `⚡ 24/7`;
    } else if (sched.inWindow) {
      badgeClass += ' active';
      dotClass += ' active';
      const cleanSession = sched.activeSessionName ? sched.activeSessionName.split('(')[0].trim() : 'Prime Time';
      label = `🟢 ${cleanSession} (${sched.currentWibTime})`;
      shortLabel = `🟢 ${cleanSession}`;
    } else if (sched.reason && sched.reason.toLowerCase().includes('akhir pekan')) {
      badgeClass += ' weekend';
      dotClass += ' weekend';
      label = `🏖️ Weekend Standby (${sched.currentWibTime}) • Next: ${sched.nextSessionText || '-'}`;
      shortLabel = `🏖️ Weekend`;
    } else {
      badgeClass += ' standby';
      dotClass += ' standby';
      label = `⏸️ Standby (${sched.currentWibTime}) • Next: ${sched.nextSessionText || '-'}`;
      shortLabel = `⏸️ Standby`;
    }

    if (schedBadge) {
      schedBadge.className = badgeClass;
      schedBadge.title = `Jadwal: ${label}\nKlik untuk atur Jadwal Operasional`;
      schedBadge.innerHTML = `<span class="${dotClass}"></span><span id="schedule-badge-text"><span class="sched-text-full">${label}</span><span class="sched-text-short">${shortLabel}</span></span>`;
    }
    if (mobileSchedChip) {
      mobileSchedChip.className = badgeClass;
      mobileSchedChip.title = `Jadwal: ${label}`;
      mobileSchedChip.innerHTML = `<span class="${dotClass}"></span><span id="mobile-schedule-chip-text">${shortLabel}</span>`;
    }
    if (previewTime) {
      previewTime.innerText = `⏱️ Server: ${sched.currentDayWib}, ${sched.currentWibTime}`;
    }
    if (previewStatus) {
      previewStatus.className = badgeClass;
      previewStatus.innerHTML = `<span class="${dotClass}"></span> ${sched.inWindow ? (sched.activeSessionName || 'Prime Time Aktif') : (sched.reason || 'Standby')}`;
    }
  }

  const dPnl = status.dailyPnl !== undefined ? status.dailyPnl : status.accumulatedPnl;
  const isPosPnl = dPnl >= 0;
  const pnlEl = document.getElementById('metric-pnl');
  pnlEl.innerText = `${isPosPnl ? '+' : ''}$${dPnl.toFixed(2)}`;
  pnlEl.className = `kpi-value ${isPosPnl ? 'text-green' : 'text-red'}`;
  const allTimeSign = status.accumulatedPnl >= 0 ? '+' : '';
  document.getElementById('metric-pnl-sub').innerText = `Hari Ini • Total: ${allTimeSign}$${status.accumulatedPnl.toFixed(2)} (${status.totalTrades} Trade)`;

  const dailyWinRate = status.dailyWinRate !== undefined ? status.dailyWinRate : status.winRate;
  document.getElementById('metric-winrate').innerText = `${dailyWinRate.toFixed(1)}%`;
  const dWins = status.dailyWinsCount !== undefined ? status.dailyWinsCount : Math.round((status.winRate / 100) * status.totalTrades);
  const dLosses = status.dailyLossesCount !== undefined ? status.dailyLossesCount : (status.totalTrades - dWins);
  document.getElementById('metric-winrate-sub').innerText = `Hari Ini: ${dWins}W / ${dLosses}L • Total: ${status.winRate.toFixed(1)}%`;

  document.getElementById('metric-spikes').innerText = status.spikesDetectedToday;
  const totalActiveMargin = (status.activePositions || []).reduce((sum, p) => sum + (p.totalMarginUsed || 0), 0);
  document.getElementById('metric-positions-count').innerText = `${status.activePositionsCount} / ${currentConfig?.grid?.maxConcurrentCoins || 2} Koin Aktif ${status.activePositionsCount > 0 ? `($${totalActiveMargin.toFixed(2)})` : ''}`;
  document.getElementById('metric-leverage').innerText = `${status.leverage || 5}x ${status.marginType === 'ISOLATED' ? 'Iso' : 'Cross'}`;
  const marketDataAgeMs = Number(status.marketDataAgeMs ?? -1);
  const marketDataStale = marketDataAgeMs >= 3000 || marketDataAgeMs < 0;
  const marketDataLabel = marketDataStale ? '⚠️ Data stale' : `${status.ticksPerSecond || 0} tick/s`;
  document.getElementById('radar-pulse-tag').innerText = `Memindai ${status.monitoredCoinsCount || 0} Koin (${marketDataLabel})`;
  document.getElementById('active-count-tag').innerText = `${status.activePositionsCount} Posisi`;

  // Update Mobile Navigation Badges
  const tabPosBadge = document.getElementById('tab-pos-badge');
  if (tabPosBadge) {
    if (status.activePositionsCount > 0) {
      tabPosBadge.style.display = 'inline-flex';
      tabPosBadge.innerText = status.activePositionsCount;
    } else {
      tabPosBadge.style.display = 'none';
    }
  }

  const tabTradesBadge = document.getElementById('tab-trades-badge');
  if (tabTradesBadge) {
    if (status.totalTrades > 0) {
      tabTradesBadge.style.display = 'inline-flex';
      tabTradesBadge.innerText = status.totalTrades > 99 ? '99+' : status.totalTrades;
    } else {
      tabTradesBadge.style.display = 'none';
    }
  }
  
  const activeMarginEl = document.getElementById('active-margin-tag');
  if (activeMarginEl) {
    if (status.activePositionsCount > 0) {
      activeMarginEl.style.display = 'inline-block';
      activeMarginEl.innerText = `Margin Aktif: $${totalActiveMargin.toFixed(2)} USDT`;
    } else {
      activeMarginEl.style.display = 'none';
    }
  }

  const totalFloatingPnl = (status.activePositions || []).reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0);
  const totalFloatingPct = totalActiveMargin > 0 ? (totalFloatingPnl / totalActiveMargin) * 100 : 0;
  const isProfitFloat = totalFloatingPnl >= 0;
  const floatSign = isProfitFloat ? '+' : '';
  const floatColor = isProfitFloat ? '#30d158' : '#ff453a';
  const floatBg = isProfitFloat ? 'rgba(48, 209, 88, 0.14)' : 'rgba(255, 69, 58, 0.14)';
  const floatBorder = isProfitFloat ? 'rgba(48, 209, 88, 0.4)' : 'rgba(255, 69, 58, 0.4)';

  const activeFloatingEl = document.getElementById('active-floating-pnl-tag');
  if (activeFloatingEl) {
    if (status.activePositionsCount > 0) {
      activeFloatingEl.style.display = 'inline-block';
      activeFloatingEl.style.background = floatBg;
      activeFloatingEl.style.borderColor = floatBorder;
      activeFloatingEl.style.color = floatColor;
      activeFloatingEl.innerText = `Floating: ${floatSign}$${totalFloatingPnl.toFixed(2)} (${floatSign}${totalFloatingPct.toFixed(1)}%)`;
    } else {
      activeFloatingEl.style.display = 'none';
    }
  }

  const metricFloatingSub = document.getElementById('metric-floating-sub');
  if (metricFloatingSub) {
    if (status.activePositionsCount > 0) {
      metricFloatingSub.style.display = 'block';
      metricFloatingSub.style.color = floatColor;
      metricFloatingSub.innerText = `Floating: ${floatSign}$${totalFloatingPnl.toFixed(2)} (${floatSign}${totalFloatingPct.toFixed(1)}%)`;
    } else {
      metricFloatingSub.style.display = 'none';
    }
  }

  // Update Equity & Available Margin di kartu Saldo Akun
  const metricEquitySub = document.getElementById('metric-equity-sub');
  if (metricEquitySub) {
    const isLive = status.tradingMode === 'LIVE';
    const walletBal = isLive
      ? (status.realBalance !== undefined && status.realBalance !== null ? status.realBalance : (status.liveAvailableBalance || 0))
      : (status.virtualBalance || 0);
    const equityVal = walletBal + totalFloatingPnl;
    const availMargin = isLive && status.liveAvailableBalance !== undefined
      ? status.liveAvailableBalance
      : Math.max(0, walletBal - totalActiveMargin);

    metricEquitySub.style.display = 'block';
    if (status.activePositionsCount > 0) {
      const eqColor = totalFloatingPnl >= 0 ? '#30d158' : '#ff453a';
      metricEquitySub.innerHTML = `Equity: <span style="color: ${eqColor}; font-weight: 700;">$${equityVal.toFixed(2)}</span> • Bebas: <span style="color: #64d2ff; font-weight: 700;">$${availMargin.toFixed(2)}</span>`;
    } else {
      metricEquitySub.innerHTML = `Bebas: <span style="color: #64d2ff; font-weight: 700;">$${availMargin.toFixed(2)}</span> (Tanpa Beban Margin)`;
    }
  }

  document.getElementById('closed-count-tag').innerText = `${status.totalTrades} Trade`;

  // Render Cooldown Strip
  const cooldownStrip = document.getElementById('cooldown-strip');
  const cooldownTags = document.getElementById('cooldown-list-tags');
  if (cooldownStrip && cooldownTags) {
    const list = status.cooldownCoins || [];
    const now = Date.now();
    const activeCooldowns = list.filter(c => c.until > now);
    const macroHtml = [];
    if (status.macroCooldown?.longUntil && status.macroCooldown.longUntil > now) {
      const mins = Math.max(1, Math.ceil((status.macroCooldown.longUntil - now) / 60000));
      macroHtml.push(`<span style="padding: 2px 8px; background: rgba(239, 68, 68, 0.2); border: 1px solid rgba(239, 68, 68, 0.5); border-radius: 4px; font-weight: 700; color: #ff6b6b;" title="Sinyal LONG ditahan pasca Macro Cut-Loss BTC">🚨 Macro LONG Ditahan (${mins}m)</span>`);
    }
    if (status.macroCooldown?.shortUntil && status.macroCooldown.shortUntil > now) {
      const mins = Math.max(1, Math.ceil((status.macroCooldown.shortUntil - now) / 60000));
      macroHtml.push(`<span style="padding: 2px 8px; background: rgba(239, 68, 68, 0.2); border: 1px solid rgba(239, 68, 68, 0.5); border-radius: 4px; font-weight: 700; color: #ff6b6b;" title="Sinyal SHORT ditahan pasca Macro Cut-Loss BTC">🚨 Macro SHORT Ditahan (${mins}m)</span>`);
    }

    if (activeCooldowns.length > 0 || macroHtml.length > 0) {
      cooldownStrip.style.display = 'flex';
      const coinTags = activeCooldowns.map(c => {
        const remainingSec = Math.max(0, Math.round((c.until - now) / 1000));
        const hours = Math.floor(remainingSec / 3600);
        const mins = Math.floor((remainingSec % 3600) / 60);
        const secs = remainingSec % 60;
        const timeStr = hours > 0
          ? `${hours}j ${String(mins).padStart(2, '0')}m`
          : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        const titleText = hours > 0
          ? `Sisa jeda cooldown: ${hours} jam ${mins} menit`
          : `Sisa jeda cooldown: ${mins} menit ${secs} detik`;
        return `<span style="padding: 2px 8px; background: rgba(255, 170, 0, 0.18); border: 1px solid rgba(255, 170, 0, 0.35); border-radius: 4px; font-weight: 700; color: #ffb84d;" title="${titleText}">${c.symbol} (${timeStr})</span>`;
      }).join('');
      cooldownTags.innerHTML = macroHtml.join('') + coinTags;
    } else {
      cooldownStrip.style.display = 'none';
    }
  }

  // 4. Render BTC Macro Filter
  if (status.btcTrendStatus) {
    renderBtcFilter(status.btcTrendStatus);
  }

  // 4b. Render Anti-Martingale Auto-Ladder Live Status
  const amLadderPill = document.getElementById('am-auto-ladder-live-pill');
  if (amLadderPill && status.antiMartingaleAutoLadder) {
    const am = status.antiMartingaleAutoLadder;
    if (!am.enabled) {
      amLadderPill.innerHTML = `🪜 Auto-Ladder: Standby (Toggle Off)`;
      amLadderPill.style.background = 'rgba(148, 163, 184, 0.12)';
      amLadderPill.style.color = '#94a3b8';
      amLadderPill.style.borderColor = 'rgba(148, 163, 184, 0.3)';
    } else if (am.active) {
      amLadderPill.innerHTML = `🪜 <b>Auto-Ladder: AKTIF</b> (WR 20 Trade: ${am.winRate.toFixed(1)}% &lt; ${am.lowThreshold}%) • De-Risking 50% + BEP`;
      amLadderPill.style.background = 'rgba(48, 209, 88, 0.15)';
      amLadderPill.style.color = '#30d158';
      amLadderPill.style.borderColor = 'rgba(48, 209, 88, 0.4)';
    } else {
      amLadderPill.innerHTML = `🎯 <b>Auto-Ladder: FLAT TP</b> (WR 20 Trade: ${am.winRate.toFixed(1)}% &gt; ${am.highThreshold}%) • Full Profit Run`;
      amLadderPill.style.background = 'rgba(0, 240, 255, 0.12)';
      amLadderPill.style.color = '#00f0ff';
      amLadderPill.style.borderColor = 'rgba(0, 240, 255, 0.3)';
    }
  }

  const headerLadderTag = document.getElementById('am-auto-ladder-header-tag');
  if (headerLadderTag) {
    const isAmStrat = (currentConfig?.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE');
    if (isAmStrat && status.antiMartingaleAutoLadder) {
      const am = status.antiMartingaleAutoLadder;
      headerLadderTag.style.display = 'inline-block';
      if (!am.enabled) {
        headerLadderTag.innerHTML = `🪜 Auto-Ladder: OFF`;
        headerLadderTag.style.background = 'rgba(148, 163, 184, 0.15)';
        headerLadderTag.style.color = '#94a3b8';
        headerLadderTag.style.border = '1px solid rgba(148, 163, 184, 0.3)';
        headerLadderTag.title = `Toggle Auto-Ladder dinonaktifkan di pengaturan`;
      } else if (am.active) {
        headerLadderTag.innerHTML = `🪜 Ladder: AKTIF (${am.winRate.toFixed(0)}% WR)`;
        headerLadderTag.style.background = 'rgba(48, 209, 88, 0.15)';
        headerLadderTag.style.color = '#30d158';
        headerLadderTag.style.border = '1px solid rgba(48, 209, 88, 0.4)';
        headerLadderTag.title = `Auto-Ladder AKTIF karena WR 20 trade (${am.winRate.toFixed(1)}% [${am.totalSample} trade]) < ${am.lowThreshold}% (Tangga 1 de-risking 50% & kunci BEP)`;
      } else {
        headerLadderTag.innerHTML = `🎯 Flat TP (${am.winRate.toFixed(0)}% WR)`;
        headerLadderTag.style.background = 'rgba(0, 240, 255, 0.12)';
        headerLadderTag.style.color = '#00f0ff';
        headerLadderTag.style.border = '1px solid rgba(0, 240, 255, 0.3)';
        headerLadderTag.title = `Auto-Ladder NONAKTIF (Flat TP) karena WR 20 trade (${am.winRate.toFixed(1)}% [${am.totalSample} trade]) > ${am.highThreshold}% (Menahan 100% volume ke target TP penuh)`;
      }
    } else {
      headerLadderTag.style.display = 'none';
    }
  }

  const headerSpikeTag = document.getElementById('am-spike-threshold-header-tag');
  if (headerSpikeTag) {
    const isAmStrat = (currentConfig?.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE');
    if (isAmStrat && status.antiMartingaleSpikeStatus) {
      const sp = status.antiMartingaleSpikeStatus;
      headerSpikeTag.style.display = 'inline-block';
      if (!sp.enabled) {
        headerSpikeTag.innerHTML = `⚡ Spike: ≥${sp.currentThreshold}% (Manual)`;
        headerSpikeTag.style.background = 'rgba(148, 163, 184, 0.12)';
        headerSpikeTag.style.color = '#94a3b8';
        headerSpikeTag.style.border = '1px solid rgba(148, 163, 184, 0.3)';
        headerSpikeTag.title = 'Dynamic Weekend Spike OFF - menggunakan threshold manual config';
      } else {
        const periodColor = sp.isWeekend ? '#ffd60a' : '#2ed573';
        const periodBg = sp.isWeekend ? 'rgba(255, 214, 10, 0.12)' : 'rgba(46, 213, 115, 0.12)';
        const periodBorder = sp.isWeekend ? 'rgba(255, 214, 10, 0.35)' : 'rgba(46, 213, 115, 0.35)';
        headerSpikeTag.innerHTML = `⚡ Spike: ≥+${sp.currentThreshold}% (${sp.periodName} WIB)`;
        headerSpikeTag.style.background = periodBg;
        headerSpikeTag.style.color = periodColor;
        headerSpikeTag.style.border = `1px solid ${periodBorder}`;
        headerSpikeTag.title = `Ambang batas lonjakan spike dinamis aktif: +${sp.currentThreshold}% (${sp.periodName} - ${sp.wibDayName} WIB)`;
      }
    } else {
      headerSpikeTag.style.display = 'none';
    }
  }

  // 4c. Render Anti-Martingale Dynamic Spike Live Status
  const amSpikeBannerPill = document.getElementById('am-dynamic-spike-banner-pill');
  const amSpikeStatusBadge = document.getElementById('am-dynamic-spike-status-badge');
  if (status.antiMartingaleSpikeStatus) {
    const sp = status.antiMartingaleSpikeStatus;
    const periodColor = !sp.enabled ? '#94a3b8' : (sp.isWeekend ? '#ffd60a' : '#2ed573');
    const periodBg = !sp.enabled ? 'rgba(148, 163, 184, 0.12)' : (sp.isWeekend ? 'rgba(255, 214, 10, 0.12)' : 'rgba(46, 213, 115, 0.12)');
    const periodBorder = !sp.enabled ? '1px solid rgba(148, 163, 184, 0.3)' : (sp.isWeekend ? '1px solid rgba(255, 214, 10, 0.35)' : '1px solid rgba(46, 213, 115, 0.35)');

    if (amSpikeBannerPill) {
      if (!sp.enabled) {
        amSpikeBannerPill.innerHTML = `⚡ Dynamic Spike: Standby (Manual ≥+${sp.currentThreshold}%)`;
      } else {
        amSpikeBannerPill.innerHTML = `⚡ <b>Dynamic Spike: ≥+${sp.currentThreshold}%</b> (${sp.periodName} - ${sp.wibDayName} WIB)`;
      }
      amSpikeBannerPill.style.background = periodBg;
      amSpikeBannerPill.style.color = periodColor;
      amSpikeBannerPill.style.border = periodBorder;
    }

    if (amSpikeStatusBadge) {
      if (!sp.enabled) {
        amSpikeStatusBadge.innerHTML = `Manual (≥+${sp.currentThreshold}%)`;
      } else {
        amSpikeStatusBadge.innerHTML = `Aktif: ≥+${sp.currentThreshold}% (${sp.periodName} WIB)`;
      }
      amSpikeStatusBadge.style.background = periodBg;
      amSpikeStatusBadge.style.color = periodColor;
      amSpikeStatusBadge.style.border = periodBorder;
    }
  }

  // 5. Render Pending Signals (2-Stage Execution) & Active Positions
  renderPendingSignals(status.pendingSignals || []);
  renderActivePositions(status.activePositions || []);

  // 6. Render Spikes Radar
  if (radarState.page === 1 && !radarState.symbol && radarState.status === 'ALL') {
    const totalSpikes = typeof status.totalSpikes === 'number' && status.totalSpikes > 0
      ? status.totalSpikes
      : (status.recentSpikes?.length || 0);
    radarState.total = totalSpikes;
    radarState.totalPages = Math.ceil(totalSpikes / radarState.limit) || 1;
    renderSpikesTable((status.recentSpikes || []).slice(0, radarState.limit));
    updateRadarPaginationUI();
  }

  // 7. Render Closed Trades
  if (
    tradesState.page === 1 &&
    !tradesState.symbol &&
    tradesState.outcome === 'ALL' &&
    tradesState.mode === 'ALL' &&
    (!tradesState.strategy || tradesState.strategy === 'ALL')
  ) {
    tradesState.total = status.totalTrades;
    tradesState.totalPages = Math.ceil(status.totalTrades / tradesState.limit) || 1;
    renderClosedTradesTable(status.recentTrades || []);
    updateTradesPaginationUI();
  }

  // 8. Render Daily Snapshots & Equity Chart (hindari menimpa query 30 hari dari DB)
  if ((!currentDailySnapshots || currentDailySnapshots.length === 0) && status.dailySnapshots && status.dailySnapshots.length > 0) {
    renderDailySnapshotsTable(status.dailySnapshots);
  }

  // 9. Render Ping Latency
  if (status.binancePingMs !== undefined && status.binancePingMs > 0) {
    updatePingUI(status.binancePingMs);
  }
}

let lastBtcTrendTs = 0;
let btcSyncCountdownInterval = null;
let isBtcSyncing = false;

function formatBtcCandleDelta(btc, withPrefix = true) {
  if (!btc || btc.changePct === undefined || btc.changePct === null || Number.isNaN(Number(btc.changePct))) {
    return '';
  }
  const c = Number(btc.changePct);
  const sign = c >= 0 ? '+' : '';
  const tf = btc.timeframe || '1h';
  const flag = btc.isFlashDump ? ' ⚠️DUMP' : (btc.isFlashSurge ? ' 🚀SURGE' : '');
  return withPrefix ? `1-Candle Δ (${tf}): ${sign}${c.toFixed(2)}%${flag}` : `${sign}${c.toFixed(2)}%${flag}`;
}

function renderBtcFilter(btc) {
  if (!btc || typeof btc !== 'object') return;

  const card = document.getElementById('btc-filter-card');
  if (!card) return;

  const tf = btc.timeframe || currentConfig?.smartMoney?.btcTrendTimeframe || '1h';
  const period = btc.period || currentConfig?.smartMoney?.btcTrendEmaPeriod || 50;
  const isBullish = btc.trend === 'BULLISH';
  const isBearish = btc.trend === 'BEARISH';
  const isSideways = btc.trend === 'SIDEWAYS';

  // Header quick tag
  const quickTag = document.getElementById('btc-header-quick-tag');
  if (quickTag) {
    quickTag.style.display = 'inline-block';
    const quickSign = isBullish ? '🟢' : (isBearish ? '🔴' : '🟡');
    const priceFmt = btc.btcPrice ? `$${Math.round(btc.btcPrice).toLocaleString('en-US')}` : '$--';
    quickTag.innerText = `BTC: ${priceFmt} ${quickSign}`;
    quickTag.title = `BTC: $${(btc.btcPrice || 0).toFixed(2)} | EMA${period}: $${(btc.ema || 0).toFixed(2)} (${btc.trend})`;
  }

  // 1. Timeframe & Trend Badge
  const tfBadge = document.getElementById('btc-tf-badge');
  if (tfBadge) tfBadge.innerText = `${tf} • EMA ${period}`;

  const trendBadge = document.getElementById('btc-trend-badge');
  if (trendBadge) {
    trendBadge.className = `btc-trend-pill ${isBullish ? 'bullish' : (isBearish ? 'bearish' : 'sideways')}`;
    let badgeText = isBullish ? 'BULLISH 🟢' : (isBearish ? 'BEARISH 🔴' : 'SIDEWAYS 🟡');
    if (isSideways && btc.priorTrend && btc.priorTrend !== 'NONE') {
      badgeText = `SIDEWAYS (${btc.priorTrend}) 🟡`;
    }
    trendBadge.innerHTML = badgeText;
  }

  // 2. Pulse Beacon
  const beacon = document.getElementById('btc-beacon-pulse');
  if (beacon) {
    beacon.className = `btc-beacon-pulse ${isBullish ? 'bullish' : (isBearish ? 'bearish' : 'sideways')}`;
  }

  // 3. Metrics (Harga BTC, EMA, Delta vs EMA, 1-Candle Change)
  const priceValEl = document.getElementById('btc-metric-price');
  if (priceValEl) {
    priceValEl.innerText = btc.btcPrice
      ? `$${btc.btcPrice.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`
      : '$--';
    priceValEl.className = `btc-metric-val font-mono ${isBullish ? 'text-green' : (isBearish ? 'text-red' : 'text-yellow')}`;
  }

  const emaLabelEl = document.getElementById('btc-metric-ema-label');
  if (emaLabelEl) {
    emaLabelEl.innerText = `EMA ${period} (${tf})`;
  }

  const emaValEl = document.getElementById('btc-metric-ema');
  if (emaValEl) {
    emaValEl.innerText = btc.ema
      ? `$${btc.ema.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`
      : '$--';
  }

  // Delta vs EMA
  const diffUsdt = btc.diffUsdt !== undefined ? btc.diffUsdt : ((btc.btcPrice || 0) - (btc.ema || 0));
  const diffPct = btc.diffPct !== undefined ? btc.diffPct : (btc.ema > 0 ? (diffUsdt / btc.ema) * 100 : 0);
  const diffDeltaEl = document.getElementById('btc-metric-delta');
  if (diffDeltaEl) {
    const deltaArrow = diffUsdt >= 0 ? '▲' : '▼';
    const deltaSign = diffUsdt >= 0 ? '+' : '';
    const deltaClass = isBullish ? 'text-green' : (isBearish ? 'text-red' : 'text-yellow');
    diffDeltaEl.innerHTML = `<span class="${deltaClass}" style="font-weight: 700;">${deltaArrow} ${deltaSign}$${Math.abs(diffUsdt).toFixed(1)} (${deltaSign}${diffPct.toFixed(2)}%)</span>`;
  }

  // 1-Candle Change
  const candleValEl = document.getElementById('btc-metric-candle');
  if (candleValEl) {
    const cPct = Number(btc.changePct || 0);
    const cSign = cPct >= 0 ? '+' : '';
    const cColor = cPct >= 0 ? 'text-green' : 'text-red';
    let cHtml = `<span class="${cColor}" style="font-weight: 700;">${cSign}${cPct.toFixed(2)}%</span>`;
    if (btc.isFlashDump) {
      cHtml += ` <span style="background: rgba(255, 51, 102, 0.25); color: #ff3366; font-size: 9.5px; padding: 1px 5px; border-radius: 3px; font-weight: 800; border: 1px solid rgba(255, 51, 102, 0.4);">DUMP ⚠️</span>`;
    } else if (btc.isFlashSurge) {
      cHtml += ` <span style="background: rgba(0, 240, 255, 0.25); color: #00f0ff; font-size: 9.5px; padding: 1px 5px; border-radius: 3px; font-weight: 800; border: 1px solid rgba(0, 240, 255, 0.4);">SURGE 🚀</span>`;
    }
    candleValEl.innerHTML = cHtml;
  }

  // 4. Guard Status Badge & Action Summary
  const summaryEl = document.getElementById('btc-guard-summary');
  const guardBadge = document.getElementById('btc-guard-status-badge');
  const guardLabel = document.getElementById('btc-guard-label');

  const activeCfg = currentConfig || (() => {
    try { return JSON.parse(localStorage.getItem('wicksniper_config_' + getActiveProfileId()) || '{}'); } catch (e) { return {}; }
  })();
  const isAntiMartingaleStrat = activeCfg?.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
  const isWickSniperFree = (activeCfg?.triggerStrategy === 'WICK_SNIPER' || isAntiMartingaleStrat || !activeCfg?.triggerStrategy) && !activeCfg?.scanner?.btcTrendFilterEnabled;

  if (btc.isFlashDump) {
    if (summaryEl) summaryEl.innerHTML = `<b style="color: #ff3366;">⚠️ Flash Dump Pasar:</b> BTC anjlok cepat. Filter memblokir sinyal LONG agar terhindar dari pisau jatuh.`;
    if (guardBadge) guardBadge.className = 'btc-guard-badge danger';
    if (guardLabel) guardLabel.innerText = 'LONG Diblokir (Flash Dump) ⚠️';
  } else if (btc.isFlashSurge) {
    if (summaryEl) {
      summaryEl.innerHTML = isAntiMartingaleStrat
        ? `<b style="color: #00f0ff;">🚀 Flash Surge Pasar:</b> BTC pompa mendadak. 🎯 <b>Anti-Martingale LONG tetap siaga</b> mengikuti momentum lonjakan.`
        : isWickSniperFree
        ? `<b style="color: #00f0ff;">🚀 Flash Surge Pasar:</b> BTC pompa mendadak. 🎯 <b>Wick Sniper tetap siaga</b> memburu sumbu atas (upper wick) saat kenaikan jenuh.`
        : `<b style="color: #00f0ff;">🚀 Flash Surge Pasar:</b> BTC pompa tiba-tiba. Filter memblokir sinyal SHORT agar terhindar dari squeeze.`;
    }
    if (guardBadge) guardBadge.className = 'btc-guard-badge warning';
    if (guardLabel) guardLabel.innerText = isAntiMartingaleStrat ? 'SURGE (Anti-Martingale LONG Siaga) 🚀' : isWickSniperFree ? 'SURGE (Wick Sniper Siaga) 🚀' : 'SHORT Diblokir (Flash Surge) ⚠️';
  } else if (isBullish) {
    const shortStatus = isWickSniperFree ? 'Wick Sniper SHORT Bebas Berburu' : (btc.canShort ? 'SHORT Aman' : 'SHORT Ditahan (Smart Money)');
    if (summaryEl) {
      summaryEl.innerHTML = isAntiMartingaleStrat
        ? `BTC berada di <b style="color: #00e676;">atas EMA ${period}</b> (+${diffPct.toFixed(2)}%). Tren Bullish makro terkonfirmasi. 🚀 <b>Anti-Martingale LONG siap berburu lonjakan naik</b>.`
        : isWickSniperFree
        ? `BTC berada di <b style="color: #00e676;">atas EMA ${period}</b> (+${diffPct.toFixed(2)}%). Tren Bullish makro terkonfirmasi. 🎯 <b>Wick Sniper tetap aktif memburu lonjakan SHORT</b> (Filter makro khusus Smart Money).`
        : `BTC berada di <b style="color: #00e676;">atas EMA ${period}</b> (+${diffPct.toFixed(2)}%). Tren Bullish terkonfirmasi, sinyal LONG aman (${shortStatus}).`;
    }
    if (guardBadge) guardBadge.className = 'btc-guard-badge success';
    if (guardLabel) guardLabel.innerText = isAntiMartingaleStrat ? 'BULLISH (Anti-Martingale LONG Siaga) ✅' : isWickSniperFree ? 'BULLISH (Wick Sniper Siaga) ✅' : 'BULLISH (LONG Aman) ✅';
  } else if (isBearish) {
    const longStatus = btc.canLong ? 'LONG Aman' : 'LONG Ditahan';
    if (summaryEl) summaryEl.innerHTML = `BTC berada di <b style="color: #ff3366;">bawah EMA ${period}</b> (${diffPct.toFixed(2)}%). Tren Bearish terkonfirmasi, sinyal SHORT diizinkan (${longStatus}).`;
    if (guardBadge) guardBadge.className = 'btc-guard-badge warning';
    if (guardLabel) guardLabel.innerText = 'BEARISH (SHORT Aman) ✅';
  } else {
    // SIDEWAYS / BUFFER ZONE
    const deadbandStr = btc.deadbandPct !== undefined ? `±${btc.deadbandPct}%` : '±0.25%';
    const priorTrend = btc.priorTrend;
    if (btc.canLong && !btc.canShort) {
      if (summaryEl) {
        summaryEl.innerHTML = isWickSniperFree
          ? `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%) di atas EMA. 🎯 <b>Wick Sniper aktif memburu lonjakan SHORT</b> (Filter makro khusus Smart Money).`
          : `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%) di atas EMA. 🛡️ Sinyal <b>LONG diizinkan</b>, <b>SHORT Ditahan</b>.`;
      }
      if (guardBadge) guardBadge.className = 'btc-guard-badge success';
      if (guardLabel) guardLabel.innerText = isWickSniperFree ? 'SIDEWAYS (Wick Sniper Siaga) ✅' : `SIDEWAYS (Prior: ${priorTrend || 'BULL'} ➜ LONG Only) ✅`;
    } else if (btc.canShort && !btc.canLong) {
      if (summaryEl) summaryEl.innerHTML = `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%) di bawah EMA. 🛡️ Sinyal <b>SHORT diizinkan</b>, <b>LONG Ditahan</b>.`;
      if (guardBadge) guardBadge.className = 'btc-guard-badge warning';
      if (guardLabel) guardLabel.innerText = `SIDEWAYS (Prior: ${priorTrend || 'BEAR'} ➜ SHORT Only) ⚠️`;
    } else if (!btc.canLong && !btc.canShort) {
      const posNote = diffPct < 0 ? 'di bawah EMA (waspada breakdown ke bearish)' : 'di atas EMA (waspada breakout ke bullish)';
      if (summaryEl) {
        summaryEl.innerHTML = isWickSniperFree
          ? `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%) ${posNote}. 🎯 <b>Wick Sniper aktif memburu lonjakan SHORT</b>.`
          : `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%) ${posNote}. 🛡️ <b>LONG &amp; SHORT Ditahan</b> (menunggu konfirmasi arah).`;
      }
      if (guardBadge) guardBadge.className = isWickSniperFree ? 'btc-guard-badge success' : 'btc-guard-badge danger';
      if (guardLabel) guardLabel.innerText = isWickSniperFree ? 'SIDEWAYS (Wick Sniper Siaga) ✅' : 'SIDEWAYS (Wait / Tahan Posisi) ⛔';
    } else {
      if (summaryEl) summaryEl.innerHTML = `BTC berkonsolidasi di <b style="color: #f59e0b;">zona netral EMA ${period}</b> (${deadbandStr}, Δ: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%). Pasar stabil sideways: sinyal ${isWickSniperFree ? 'Wick Sniper &amp; ' : ''}Smart Money diizinkan.`;
      if (guardBadge) guardBadge.className = 'btc-guard-badge neutral';
      if (guardLabel) guardLabel.innerText = 'SIDEWAYS / NETRAL 🟡';
    }
  }

  lastBtcTrendTs = btc.updatedAt || Date.now();
  startBtcSyncCountdown();
}

function startBtcSyncCountdown() {
  if (btcSyncCountdownInterval) return;
  btcSyncCountdownInterval = setInterval(() => {
    const timerEl = document.getElementById('btc-sync-timer');
    if (!timerEl) return;
    if (isBtcSyncing) {
      timerEl.innerText = 'Sync...';
      return;
    }
    const elapsedSec = Math.floor((Date.now() - lastBtcTrendTs) / 1000);
    const remainSec = Math.max(0, 20 - (elapsedSec % 20));
    timerEl.innerText = `${remainSec}s`;
  }, 1000);
}

async function refreshBtcFilterNow() {
  if (isBtcSyncing) return;
  isBtcSyncing = true;
  const icon = document.getElementById('btc-sync-icon');
  const timer = document.getElementById('btc-sync-timer');
  if (icon) icon.classList.add('btc-spinning');
  if (timer) timer.innerText = 'Sync...';

  try {
    const res = await authFetch('/api/btc-trend?_t=' + Date.now(), { cache: 'no-store' }).then(r => r.json());
    if (res && res.success && res.data) {
      renderBtcFilter(res.data);
    }
  } catch (err) {
    console.error('Gagal memperbarui BTC Trend:', err);
  } finally {
    isBtcSyncing = false;
    if (icon) icon.classList.remove('btc-spinning');
  }
}
window.refreshBtcFilterNow = refreshBtcFilterNow;

function toggleBtcFilterCard() {
  const card = document.getElementById('btc-filter-card');
  const btn = document.getElementById('btn-toggle-btc-card');
  if (!card) return;
  const isHidden = card.style.display === 'none';
  card.style.display = isHidden ? '' : 'none';
  if (btn) btn.innerText = isHidden ? '₿ Lipat' : '₿ Buka';
  try { localStorage.setItem('btc_filter_card_hidden', isHidden ? '0' : '1'); } catch (_) {}
}
window.toggleBtcFilterCard = toggleBtcFilterCard;

try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem('btc_filter_card_hidden') === '1') {
    setTimeout(() => {
      const card = document.getElementById('btc-filter-card');
      const btn = document.getElementById('btn-toggle-btc-card');
      if (card) card.style.display = 'none';
      if (btn) btn.innerText = '₿ Buka';
    }, 50);
  }
} catch (_) {}

function renderPendingSignals(signals) {
  const wrapper = document.getElementById('pending-watchlist-wrapper');
  const container = document.getElementById('pending-watchlist-container');
  const badge = document.getElementById('pending-count-badge');
  if (!wrapper || !container) return;

  if (!signals || signals.length === 0) {
    wrapper.style.display = 'none';
    container.innerHTML = '';
    return;
  }

  wrapper.style.display = 'block';
  if (badge) badge.innerText = `${signals.length} Sinyal Menunggu`;

  container.innerHTML = signals.map(sig => {
    const isLong = (sig.side || '').toUpperCase() === 'LONG';
    const sideBadgeClass = isLong ? 'badge-long' : 'badge-short';
    const sideColor = isLong ? '#10b981' : '#f43f5e';
    const isArmed = sig.status === 'ARMED';

    const ttlMs = Math.max(0, (sig.expiresAt || 0) - Date.now());
    const ttlMin = Math.floor(ttlMs / 60000);
    const ttlSec = Math.floor((ttlMs % 60000) / 1000);
    const ttlStr = ttlMs > 0 ? `${ttlMin}m ${ttlSec}s` : 'Expired';

    const statusBadge = isArmed
      ? `<span class="badge-status armed" style="background: rgba(16, 185, 129, 0.2); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.4); padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 11px;">⚡ ARMED (Menunggu Rebound)</span>`
      : `<span class="badge-status waiting" style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 11px;">⏳ Menunggu Diskon</span>`;

    const reboundPct = sig.currentReboundPct !== undefined ? sig.currentReboundPct : 0;
    const targetRebound = sig.targetReboundPct || 0.15;
    const progressPct = Math.min(100, Math.max(0, (reboundPct / targetRebound) * 100));

    const anchorName = sig.anchorType === 'WHALE_VWAP' ? 'Whale VWAP' : sig.anchorType === 'ATR_OFFSET' ? 'ATR 15m' : 'Target %';
    const extremePrice = isLong ? (sig.lowestPrice ?? sig.currentPrice) : (sig.highestPrice ?? sig.currentPrice);
    const extremeLabel = isLong ? 'Titik Terendah' : 'Titik Tertinggi';

    return `
      <div class="pending-watch-card ${isArmed ? 'armed' : ''}">
        <div class="pending-head-row">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span style="font-size: 15px; font-weight: 800; color: #f8fafc;">${sig.symbol}</span>
            <span class="badge-side ${sideBadgeClass}" style="padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 11px;">${sig.side}</span>
            <span class="badge-tag" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3); font-size: 11px;">${anchorName}</span>
            ${statusBadge}
          </div>
          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 12px; color: #94a3b8; font-weight: 600;">⏱️ Sisa: <b style="color: ${ttlMs < 300000 ? '#fb7185' : '#e2e8f0'};">${ttlStr}</b></span>
            <div style="display: flex; gap: 6px;">
              <button type="button" class="btn btn-sm btn-primary" onclick="window.triggerPendingSignalNow('${sig.symbol}')" style="padding: 3px 10px; font-size: 11.5px; border-radius: 4px;" title="Langsung eksekusi tanpa menunggu pantulan">
                ⚡ Tembak
              </button>
              <button type="button" class="btn btn-sm" onclick="window.cancelPendingSignal('${sig.symbol}')" style="padding: 3px 10px; font-size: 11.5px; border-radius: 4px; background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);" title="Batalkan pending order koin ini">
                ✕ Batal
              </button>
            </div>
          </div>
        </div>

        <div class="pending-metrics-grid">
          <div class="pending-metric-box">
            <span class="pending-metric-label">Harga Sinyal</span>
            <span class="pending-metric-value" style="color: #94a3b8;">$${formatCryptoPrice(sig.signalPrice)}</span>
          </div>
          <div class="pending-metric-box">
            <span class="pending-metric-label">Target Jemputan</span>
            <span class="pending-metric-value" style="color: #38bdf8;">$${formatCryptoPrice(sig.targetEntryPrice)}</span>
          </div>
          <div class="pending-metric-box">
            <span class="pending-metric-label">Harga Live</span>
            <span class="pending-metric-value" style="color: #f8fafc;">$${formatCryptoPrice(sig.currentPrice)}</span>
          </div>
          <div class="pending-metric-box">
            <span class="pending-metric-label">${extremeLabel}</span>
            <span class="pending-metric-value" style="color: ${sideColor};">$${formatCryptoPrice(extremePrice)}</span>
          </div>
          ${sig.whaleAvgEntry ? `
          <div class="pending-metric-box">
            <span class="pending-metric-label">Modal Paus</span>
            <span class="pending-metric-value" style="color: #a855f7;">$${formatCryptoPrice(sig.whaleAvgEntry)}</span>
          </div>` : ''}
          <div class="pending-metric-box">
            <span class="pending-metric-label">Batas Batal (Inval)</span>
            <span class="pending-metric-value" style="color: #fb7185;">$${formatCryptoPrice(sig.invalidationPrice)}</span>
          </div>
        </div>

        <div style="background: rgba(0, 0, 0, 0.2); padding: 8px 10px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.04);">
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px;">
            <span style="color: #94a3b8;">
              ${isArmed ? '⚡ Status ARMED: Mengukur pantulan rebound sebelum konfirmasi eksekusi:' : '⏳ Menunggu harga masuk ke zona diskon jemputan:'}
            </span>
            <span style="font-weight: 700; color: ${isArmed ? (progressPct >= 100 ? '#10b981' : '#38bdf8') : '#94a3b8'};">
              ${isArmed ? `${reboundPct.toFixed(2)}% / ${targetRebound.toFixed(2)}% (+${progressPct.toFixed(0)}%)` : 'Standby Diskon'}
            </span>
          </div>
          <div class="rebound-progress-bar">
            <div class="rebound-progress-fill" style="width: ${isArmed ? progressPct : 0}%;"></div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}
window.renderPendingSignals = renderPendingSignals;

function renderActivePositions(positions) {
  const container = document.getElementById('active-positions-container');
  if (!positions || positions.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🕸️</div>
        <p>Belum ada posisi aktif.</p>
        <small>Bot sedang memindai 300+ koin futures untuk mendeteksi lonjakan harga (spike)...</small>
      </div>
    `;
    return;
  }

  const totalMargin = positions.reduce((sum, p) => sum + (Number(p.totalMarginUsed) || 0), 0);
  const totalVolume = positions.reduce((sum, p) => sum + ((Number(p.totalQty) || 0) * (Number(p.avgEntryPrice) || Number(posPrice(p)) || 0)), 0);
  const totalFloatingPnl = positions.reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0);
  const totalFloatingPct = totalMargin > 0 ? (totalFloatingPnl / totalMargin) * 100 : 0;
  const isProfitTotal = totalFloatingPnl >= 0;
  const pnlHexTotal = isProfitTotal ? '#30d158' : '#ff453a';
  const pnlBgTotal = isProfitTotal ? 'rgba(48, 209, 88, 0.12)' : 'rgba(255, 69, 58, 0.12)';
  const pnlBorderTotal = isProfitTotal ? 'rgba(48, 209, 88, 0.35)' : 'rgba(255, 69, 58, 0.35)';
  const pnlSignTotal = isProfitTotal ? '+' : '';

  function posPrice(p) { return p.currentPrice || 0; }

  const summaryHeaderHtml = `
    <div class="positions-summary-bar" style="background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
      <div style="display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--text-muted, #8e8e93); flex-wrap: wrap;">
        <span style="color: var(--text-primary, #fff); font-weight: 700;">📊 ${positions.length} Posisi Aktif</span>
        <span>•</span>
        <span>Total Margin: <b style="color: var(--text-primary, #fff);">$${totalMargin.toFixed(2)} USDT</b></span>
        <span>•</span>
        <span>Volume: <b style="color: var(--text-primary, #fff);">$${totalVolume.toFixed(1)} USDT</b></span>
      </div>
      <div style="background: ${pnlBgTotal}; border: 1px solid ${pnlBorderTotal}; color: ${pnlHexTotal}; font-size: 13px; font-weight: 700; padding: 4px 12px; border-radius: 6px; display: flex; align-items: center; gap: 6px;">
        <span>Total Floating PnL:</span>
        <span>${pnlSignTotal}$${totalFloatingPnl.toFixed(2)} (${pnlSignTotal}${totalFloatingPct.toFixed(2)}%)</span>
      </div>
    </div>
  `;

  container.innerHTML = summaryHeaderHtml + positions
    .map((pos) => {
      try {
        const isProfit = (pos.unrealizedPnl || 0) >= 0;
      const pnlColor = isProfit ? 'text-green' : 'text-red';
      const pnlSign = isProfit ? '+' : '';
      const isSm = pos.strategyType === 'SMART_MONEY';
      const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' || pos.paramsSnapshot?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE';
      const smMaxHours = Number(pos.paramsSnapshot?.maxHoldHours || currentConfig?.smartMoney?.maxHoldHours || 4);
      let remainingSeconds = Math.max(0, Number(pos.holdRemainingSeconds ?? 0));
      if (remainingSeconds === 0 && pos.openedAt) {
        if (isSm) {
          const deadline = pos.openedAt + smMaxHours * 3600 * 1000;
          remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        } else {
          const maxHoldMinutes = Number(currentConfig?.exit?.maxHoldMinutes || 10);
          const deadline = pos.openedAt + maxHoldMinutes * 60 * 1000 + Number(pos.extendedHoldMs || 0);
          remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        }
      }
      const holdCountdown = formatDurationHms(remainingSeconds);

      let holdAction = '👀 Masih bisa dipantau';
      let holdClass = 'text-cyan';

      if (isSm) {
        if (remainingSeconds <= 0) {
          holdAction = `⏰ Limit ${smMaxHours} jam tercapai`;
          holdClass = 'text-red';
        } else if (remainingSeconds <= 300) {
          holdAction = '⚠️ Batas hold hampir habis';
          holdClass = 'text-red';
        } else if (remainingSeconds <= 1800) {
          holdAction = '⏳ Mendekati batas hold';
          holdClass = 'text-yellow';
        } else {
          holdAction = `Maks ${smMaxHours} jam hold`;
          holdClass = 'text-cyan';
        }
      } else {
        holdAction = pos.holdAction === 'CLOSE_NOW' ? '⚠️ Jangan perpanjang' : '👀 Masih bisa dipantau';
        if (pos.extensionCount && pos.extensionCount > 0) {
          const extSec = currentConfig?.exit?.extendHoldSeconds || 30;
          const maxExt = currentConfig?.exit?.maxHoldExtensions || 6;
          holdAction = `🔄 Diperpanjang +${extSec * pos.extensionCount}s (${pos.extensionCount}/${maxExt})`;
        } else if (currentConfig?.exit?.extendHoldOnRedCandleEnabled && remainingSeconds <= (currentConfig?.exit?.extendHoldSeconds || 30)) {
          holdAction = pos.side === 'LONG'
            ? (pos.candle1mStatus === 'GREEN' ? '📈 Candle 1m Hijau (Siap perpanjang)' : '⏳ Pantau 30s terakhir')
            : (pos.candle1mStatus === 'RED' ? '📉 Candle 1m Merah (Siap perpanjang)' : '⏳ Pantau 30s terakhir');
        }
        holdClass = pos.extensionCount && pos.extensionCount > 0
          ? 'text-green'
          : pos.holdAction === 'CLOSE_NOW' ? 'text-red' : remainingSeconds <= 300 ? 'text-yellow' : 'text-cyan';
      }
      const isDualTp = !isAntiMartingale && !!currentConfig?.exit?.partialTpEnabled;
      const tp1RatioPct = Math.round((currentConfig?.exit?.partialTpRatio || 0.5) * 100);
      const tp2RatioPct = 100 - tp1RatioPct;

      const amStatus = currentStatus?.antiMartingaleAutoLadder;
      const isLadderActivePos = !!pos.isLadderActive || (isAntiMartingale && !!currentConfig?.exit?.antiMartingaleAutoLadderEnabled && !!amStatus?.active);
      const totalLadderSteps = pos.totalLadderSteps ?? (isSm ? (currentConfig?.smartMoney?.ladderSteps || 4) : isAntiMartingale ? (currentConfig?.exit?.antiMartingaleLadderSteps || 2) : (currentConfig?.exit?.ladderSteps || 3));

      let tpStatusBadge = '';
      if (isSm) {
        const smDriver = pos.paramsSnapshot?.signalDriver || currentConfig?.smartMoney?.signalDriver || 'SMART_TRADER';
        const badgeText = smDriver === 'SMART_TRADER' ? '🧠 Smart Trader' : smDriver === 'DUAL_CONFLUENCE' ? '🎯 Confluence' : '🐋 Whale Flow';
        const badgeColor = smDriver === 'SMART_TRADER' ? '#c084fc' : smDriver === 'DUAL_CONFLUENCE' ? '#38bdf8' : '#2ed573';
        const badgeBg = smDriver === 'SMART_TRADER' ? 'rgba(192, 132, 252, 0.15)' : smDriver === 'DUAL_CONFLUENCE' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(46, 213, 115, 0.15)';
        const badgeBorder = smDriver === 'SMART_TRADER' ? 'rgba(192, 132, 252, 0.4)' : smDriver === 'DUAL_CONFLUENCE' ? 'rgba(56, 189, 248, 0.4)' : 'rgba(46, 213, 115, 0.4)';
        tpStatusBadge = `<span class="badge-tag badge-smart-money" style="background: ${badgeBg}; border: 1px solid ${badgeBorder}; color: ${badgeColor}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">${badgeText}</span>`;
      } else if (isAntiMartingale) {
        const baseTpPct = pos.paramsSnapshot?.takeProfitPct ?? currentConfig?.exit?.takeProfitPct ?? 3.0;
        const customTp1Pct = pos.paramsSnapshot?.antiMartingaleLadderTp1Pct ?? currentConfig?.exit?.antiMartingaleLadderTp1Pct ?? 0;
        const liveTp1Pct = (!pos.ladderStepIndex && pos.avgEntryPrice > 0 && pos.targetTpPrice > pos.avgEntryPrice)
          ? Math.round(((pos.targetTpPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 10000) / 100
          : (customTp1Pct > 0 ? customTp1Pct : Math.max(0.8, Math.round(baseTpPct * 0.45 * 100) / 100));
        if (isLadderActivePos && (!pos.ladderStepIndex || pos.ladderStepIndex === 0)) {
          tpStatusBadge = `<span class="badge-tag" style="background: rgba(46, 213, 115, 0.14); border: 1px solid rgba(46, 213, 115, 0.45); color: #2ed573; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🚀 ANTI-MARTINGALE</span> <span class="badge-tag" style="background: rgba(0, 240, 255, 0.15); border: 1px solid rgba(0, 240, 255, 0.4); color: #00f0ff; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🪜 AUTO-LADDER SIAGA (${totalLadderSteps} Tangga • TP1 +${liveTp1Pct}%)</span>`;
        } else if (!isLadderActivePos && (!pos.ladderStepIndex || pos.ladderStepIndex === 0)) {
          tpStatusBadge = `<span class="badge-tag" style="background: rgba(46, 213, 115, 0.14); border: 1px solid rgba(46, 213, 115, 0.45); color: #2ed573; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🚀 ANTI-MARTINGALE</span> <span class="badge-tag" style="background: rgba(46, 213, 115, 0.15); border: 1px solid rgba(46, 213, 115, 0.35); color: #2ed573; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🎯 FLAT TP TUNGGAL</span>`;
        } else {
          tpStatusBadge = `<span class="badge-tag" style="background: rgba(46, 213, 115, 0.14); border: 1px solid rgba(46, 213, 115, 0.45); color: #2ed573; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🚀 ANTI-MARTINGALE</span>`;
        }
      }
      let tpBannerHtml = '';
      const isLong = pos.side === 'LONG';
      const smTpPct = pos.paramsSnapshot?.takeProfitPct || currentConfig?.smartMoney?.takeProfitPct || 1.5;
      const smSlPct = pos.paramsSnapshot?.stopLossPct || currentConfig?.smartMoney?.stopLossPct || 3.0;
      const amBaseTp = pos.paramsSnapshot?.takeProfitPct ?? currentConfig?.exit?.takeProfitPct ?? 3.0;
      const amCustomTp1 = pos.paramsSnapshot?.antiMartingaleLadderTp1Pct ?? currentConfig?.exit?.antiMartingaleLadderTp1Pct ?? 0;
      const amTp1Display = (!pos.ladderStepIndex && pos.avgEntryPrice > 0 && pos.targetTpPrice > pos.avgEntryPrice)
        ? Math.round(((pos.targetTpPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 10000) / 100
        : (amCustomTp1 > 0 ? amCustomTp1 : Math.max(0.8, Math.round(amBaseTp * 0.45 * 100) / 100));

      let slMetricLabel = isSm
        ? `Hard SL (${isLong ? '-' : '+'}${smSlPct}%)`
        : isAntiMartingale
        ? `Hard SL (-${pos.paramsSnapshot?.hardStopLossPct ?? currentConfig?.exit?.hardStopLossPct ?? 1.6}%)`
        : `Hard SL (+${currentConfig?.exit?.hardStopLossPct || 4.5}%)`;
      let slMetricHtml = `<span class="text-red">$${formatCryptoPrice(pos.hardSlPrice)}</span>`;
      let tpMetricLabel = isSm
        ? `Target TP (${isLong ? '-' : '+'}${smTpPct}%)`
        : isAntiMartingale
        ? (isLadderActivePos && (!pos.ladderStepIndex || pos.ladderStepIndex === 0) ? `🎯 Target Tangga 1 (+${amTp1Display}% ➜ BEP)` : `Target TP (+${amBaseTp}%)`)
        : `Target TP (-${currentConfig?.exit?.takeProfitPct || 1.2}%)`;
      let tpMetricHtml = `<span class="text-green">$${formatCryptoPrice(pos.targetTpPrice)}</span>`;

      if (pos.ladderStepIndex && pos.ladderStepIndex > 0) {
        const totalStepsCount = totalLadderSteps;
        const currentStep = pos.ladderStepIndex;
        tpStatusBadge = `<span class="badge-tp-stage-done" style="background: rgba(48, 209, 88, 0.15); border: 1px solid rgba(48, 209, 88, 0.4); color: #30d158; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🪜 TANGGA ${currentStep}/${totalStepsCount} HIT • 🛡️ AUTO BEP AKTIF</span>`;
        tpBannerHtml = `
          <div style="background: linear-gradient(90deg, rgba(48, 209, 88, 0.12), rgba(0, 240, 255, 0.08)); border: 1px dashed rgba(48, 209, 88, 0.35); border-radius: 6px; padding: 7px 12px; margin: 10px 0 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11.5px;">
            <span style="color: #30d158; font-weight: 600;">
              🪜 <b>LADDER UNWINDING (Tangga ${currentStep}/${totalStepsCount}):</b> Cuan terealisasi <b>+${(pos.partialRealizedPnl || 0).toFixed(2)} USDT</b> aman di dompet!
            </span>
            <span style="color: #00f0ff; font-weight: 600;">
              🛡️ Sisa <b>${pos.totalQty} koin</b> memburu Tangga ${currentStep + 1} dengan <b>Auto BEP @ ${formatCryptoPrice(pos.hardSlPrice)}</b>
            </span>
          </div>
        `;
        slMetricLabel = `🛡️ Stop Loss (Auto BEP)`;
        slMetricHtml = `<span style="color: #00f0ff; font-weight: 600;">${formatCryptoPrice(pos.hardSlPrice)} <small style="color: #30d158;">(Zero Risk)</small></span>`;
        tpMetricLabel = `🎯 Target Tangga ${currentStep + 1}`;
        tpMetricHtml = `<span class="text-green"><b>${formatCryptoPrice(pos.targetTpPrice)}</b></span>`;
      } else if (isSm && pos.isAutoBepDone) {
        const bepBuffer = pos.paramsSnapshot?.autoBepBufferPct ?? currentConfig?.smartMoney?.autoBepBufferPct ?? 0.3;
        tpStatusBadge = `<span class="badge-tp-stage-done" style="background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🛡️ AUTO BEP AKTIF (+${bepBuffer}%)</span>`;
        tpBannerHtml = `
          <div style="background: linear-gradient(90deg, rgba(56, 189, 248, 0.12), rgba(46, 213, 115, 0.08)); border: 1px dashed rgba(56, 189, 248, 0.35); border-radius: 6px; padding: 7px 12px; margin: 10px 0 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11.5px;">
            <span style="color: #38bdf8; font-weight: 600;">
              🛡️ <b>SMART MONEY AUTO BEP:</b> SL digeser ke <b>$${formatCryptoPrice(pos.hardSlPrice)}</b> (+${bepBuffer}% buffer profit terkunci)!
            </span>
            <span style="color: #30d158; font-weight: 600;">
              🔒 Risk-Free Trade: Bebas risiko rugi modal!
            </span>
          </div>
        `;
        slMetricLabel = `🛡️ Stop Loss (Auto BEP +${bepBuffer}%)`;
        slMetricHtml = `<span style="color: #38bdf8; font-weight: 600;">$${formatCryptoPrice(pos.hardSlPrice)} <small style="color: #30d158;">(+${bepBuffer}% Risk-Free)</small></span>`;
      } else if (pos.partialTpDone) {
        tpStatusBadge = `<span class="badge-tp-stage-done" style="background: rgba(48, 209, 88, 0.15); border: 1px solid rgba(48, 209, 88, 0.4); color: #30d158; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">✅ TP 1 HIT (+${tp1RatioPct}%) • 🛡️ AUTO BEP AKTIF</span>`;
        tpBannerHtml = `
          <div style="background: linear-gradient(90deg, rgba(48, 209, 88, 0.12), rgba(0, 240, 255, 0.08)); border: 1px dashed rgba(48, 209, 88, 0.35); border-radius: 6px; padding: 7px 12px; margin: 10px 0 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11.5px;">
            <span style="color: #30d158; font-weight: 600;">
              🎯 <b>TP 1 SUDAH TERISI:</b> Cuan Maker <b>+$${(pos.partialRealizedPnl || 0).toFixed(2)} USDT</b> aman di dompet!
            </span>
            <span style="color: #00f0ff; font-weight: 600;">
              🛡️ Sisa <b>${pos.totalQty} koin (${tp2RatioPct}%)</b> memburu TP 2 dengan <b>Auto BEP @ $${formatCryptoPrice(pos.hardSlPrice)}</b>
            </span>
          </div>
        `;
        slMetricLabel = `🛡️ Stop Loss (Auto BEP)`;
        slMetricHtml = `<span style="color: #00f0ff; font-weight: 600;">$${formatCryptoPrice(pos.hardSlPrice)} <small style="color: #30d158;">(Zero Risk)</small></span>`;
        tpMetricLabel = `🎯 Target TP 2 (Sisa ${tp2RatioPct}%)`;
        tpMetricHtml = `<span class="text-green"><b>$${formatCryptoPrice(pos.targetTpPrice)}</b></span>`;
      } else if (isAntiMartingale && isLadderActivePos) {
        const tp1Price = pos.targetTpPrice;
        const tp2Price = pos.targetTp2Price || (pos.avgEntryPrice * (1 + (currentConfig?.exit?.takeProfit2Pct || 3.0) / 100));
        const wrInfo = amStatus?.winRate !== undefined ? ` (WR 20 Trade: ${amStatus.winRate.toFixed(1)}% &lt; ${amStatus.lowThreshold ?? 52}%)` : '';
        tpBannerHtml = `
          <div style="background: linear-gradient(90deg, rgba(0, 240, 255, 0.10), rgba(48, 209, 88, 0.08)); border: 1px dashed rgba(0, 240, 255, 0.4); border-radius: 6px; padding: 8px 12px; margin: 10px 0 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11.5px;">
            <span style="color: #00f0ff; font-weight: 600;">
              🪜 <b>AUTO-LADDER SIAGA (2 Tangga @ 50%)${wrInfo}:</b> De-risking defensif aktif.
            </span>
            <span style="color: #30d158; font-weight: 600;">
              🎯 Tangga 1: <b>$${formatCryptoPrice(tp1Price)}</b> (Cairkan 50% &amp; SL geser BEP) ➜ Tangga 2: <b>$${formatCryptoPrice(tp2Price)}</b>
            </span>
          </div>
        `;
      } else if (isAntiMartingale && !isLadderActivePos) {
        const wrText = amStatus?.enabled && amStatus?.winRate !== undefined ? ` (WR 20 Trade: ${amStatus.winRate.toFixed(1)}% &gt; ${amStatus.highThreshold ?? 60}%)` : '';
        tpBannerHtml = `
          <div style="background: rgba(46, 213, 115, 0.05); border: 1px solid rgba(46, 213, 115, 0.25); border-radius: 6px; padding: 6px 12px; margin: 10px 0 12px; font-size: 11.5px; color: #cbd5e1; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
            <span style="color: #2ed573; font-weight: 600;">
              🎯 <b>MODE FLAT TP TUNGGAL (100% Volume)${wrText}:</b> Menahan posisi hingga target puncak.
            </span>
            <span style="color: #00f0ff; font-weight: 600;">
              Target TP: <b>$${formatCryptoPrice(pos.targetTpPrice)}</b> (+${pos.paramsSnapshot?.takeProfitPct ?? currentConfig?.exit?.takeProfitPct ?? 3.0}%)
            </span>
          </div>
        `;
      } else if (isDualTp) {
        tpStatusBadge = `<span class="badge-tp-stage-dual" style="background: rgba(0, 240, 255, 0.1); border: 1px solid rgba(0, 240, 255, 0.3); color: #00f0ff; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;">🎯 Dual TP: ${tp1RatioPct}% / ${tp2RatioPct}%</span>`;
        tpMetricLabel = `🎯 Target TP 1 (${tp1RatioPct}%)`;
        const tp2DisplayPrice = pos.targetTp2Price ? formatCryptoPrice(pos.targetTp2Price) : formatCryptoPrice(pos.avgEntryPrice * (1 - (currentConfig?.exit?.takeProfit2Pct || (currentConfig?.exit?.takeProfitPct || 1.2) * 2) / 100));
        tpMetricHtml = `<span class="text-green"><b>$${formatCryptoPrice(pos.targetTpPrice)}</b> <small style="color: #00f0ff;">(TP2: $${tp2DisplayPrice})</small></span>`;
      }

      const layersHtml = (pos.layers || [])
        .map((l) => {
          let timeTag = '';
          if (l.filledAt) {
            const dt = new Date(l.filledAt);
            timeTag = ` • ⏱️${dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`;
          }
          const volUsdt = l.volumeUsdt !== undefined ? Number(l.volumeUsdt) : ((Number(l.price || 0) * Number(l.qty || 0)) || (Number(l.marginUsdt || 0) * Number(pos.leverage || 5)));
          const vol24hTag = l.vol24hUsdt ? ` • 🌐Vol24h: $${formatShortUsdt(l.vol24hUsdt)}` : '';
          const rsiTag = l.rsi !== undefined ? ` • 📊RSI ${Number(l.rsi).toFixed(1)}` : '';
          const emaTag = l.emaDesc ? ` • 📉${l.emaDesc}` : (l.ema ? ` • 📉EMA $${formatCryptoPrice(l.ema)} (${l.emaRelation || (l.price >= l.ema ? 'ABOVE' : 'BELOW')})` : '');
          return `<span class="layer-badge ${l.status.toLowerCase()}">L#${l.layerIndex}: $${formatCryptoPrice(l.price)} (${l.status}${timeTag} • $${Number(l.marginUsdt || 0).toFixed(2)} Mgn • $${volUsdt.toFixed(1)} Vol${vol24hTag}${rsiTag}${emaTag})</span>`;
        })
        .join('');

      const smFlow = pos.smartMoneyFlowStatus;
      let smFlowBadgeHtml = '';
      let smReversalBannerHtml = '';
      let modalPausTag = '';
      let whaleHealthTag = '';
      let smartTraderTag = '';

      let btcTag = '';
      const btc = pos.btcTrendStatus || pos.paramsSnapshot?.btcTrendStatus;
      if (btc) {
        const btcTrendColor = btc.trend === 'BULLISH' ? '#30d158' : btc.trend === 'BEARISH' ? '#ff453a' : '#ffd60a';
        const btcTrendBg = btc.trend === 'BULLISH' ? 'rgba(48, 209, 88, 0.12)' : btc.trend === 'BEARISH' ? 'rgba(255, 69, 58, 0.12)' : 'rgba(255, 214, 10, 0.12)';
        const btcTrendBorder = btc.trend === 'BULLISH' ? 'rgba(48, 209, 88, 0.35)' : btc.trend === 'BEARISH' ? 'rgba(255, 69, 58, 0.35)' : 'rgba(255, 214, 10, 0.35)';
        const subTrend = btc.trend === 'SIDEWAYS' && btc.priorTrend && btc.priorTrend !== 'NONE' ? ` [${btc.priorTrend}]` : '';
        const candleDeltaShort = formatBtcCandleDelta(btc, false);
        const candleDeltaFull = formatBtcCandleDelta(btc, true);
        const candleLabel = candleDeltaShort ? ` · 1c ${candleDeltaShort}` : '';
        const candleTitle = candleDeltaFull ? ` | ${candleDeltaFull}` : '';
        btcTag = `<span class="badge-tag" style="background: ${btcTrendBg}; border: 1px solid ${btcTrendBorder}; color: ${btcTrendColor}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;" title="Tren Macro BTC saat Entry: $${Number(btc.btcPrice || 0).toFixed(0)} (${btc.trend}${subTrend} vs EMA $${Number(btc.ema || 0).toFixed(0)})${candleTitle}">🛡️ BTC: ${btc.trend}${subTrend}${candleLabel}</span>`;
      }

      let fundingTag = '';
      const fr = pos.fundingRatePct ?? pos.paramsSnapshot?.fundingRatePct;
      if (fr !== undefined && fr !== null) {
        const frColor = fr < -0.02 ? '#ff453a' : '#00f0ff';
        fundingTag = `<span class="badge-tag" style="background: rgba(0, 240, 255, 0.1); border: 1px solid rgba(0, 240, 255, 0.3); color: ${frColor}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;" title="Funding Rate saat Entry: ${fr >= 0 ? '+' : ''}${Number(fr).toFixed(4)}%">⚡ FR: ${fr >= 0 ? '+' : ''}${Number(fr).toFixed(3)}%</span>`;
      }

      let chg24hTag = '';
      const chg24 = pos.priceChange24hPct ?? pos.marketSnapshot?.priceChange24hPct ?? pos.paramsSnapshot?.priceChange24hPct;
      if (chg24 !== undefined && chg24 !== null) {
        const isUp = Number(chg24) >= 0;
        const chgColor = isUp ? '#30d158' : '#ff453a';
        const chgBg = isUp ? 'rgba(48, 209, 88, 0.12)' : 'rgba(255, 69, 58, 0.12)';
        const chgBorder = isUp ? 'rgba(48, 209, 88, 0.35)' : 'rgba(255, 69, 58, 0.35)';
        chg24hTag = `<span class="badge-tag" style="background: ${chgBg}; border: 1px solid ${chgBorder}; color: ${chgColor}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;" title="Perubahan Harga 24 Jam saat Entry: ${isUp ? '+' : ''}${Number(chg24).toFixed(2)}%">📈 24h: ${isUp ? '+' : ''}${Number(chg24).toFixed(2)}%</span>`;
      }

      const posDriver = pos.paramsSnapshot?.signalDriver || currentConfig?.smartMoney?.signalDriver || 'SMART_TRADER';
      const isSmartTraderDriven = posDriver === 'SMART_TRADER';
      const isWhaleDriven = posDriver === 'WHALE';
      const isDualDriven = posDriver === 'DUAL_CONFLUENCE';

      const stLongRatio = smFlow?.smartTraderLongRatio ?? pos.paramsSnapshot?.smartTraderLongRatio;
      const stShortRatio = smFlow?.smartTraderShortRatio ?? pos.paramsSnapshot?.smartTraderShortRatio;
      if (stLongRatio !== undefined || stShortRatio !== undefined) {
        const isLong = pos.side === 'LONG';
        const myRatio = ((isLong ? stLongRatio : stShortRatio) || 0) * 100;
        const isAligned = (smFlow?.smartTraderAligned ?? pos.paramsSnapshot?.smartTraderAligned) !== undefined
          ? (smFlow?.smartTraderAligned ?? pos.paramsSnapshot?.smartTraderAligned)
          : myRatio >= 50;
        const stColor = isAligned ? '#c084fc' : '#ff453a';
        const stBg = isAligned ? 'rgba(192, 132, 252, 0.12)' : 'rgba(255, 69, 58, 0.12)';
        const stBorder = isAligned ? 'rgba(192, 132, 252, 0.35)' : 'rgba(255, 69, 58, 0.35)';
        const roleLabel = isSmartTraderDriven ? 'Utama' : isDualDriven ? 'Konfluensi' : 'Guard';
        const stIcon = isAligned ? `Searah ✅ (${roleLabel})` : `Beda Arah ⚠️ (${roleLabel})`;
        smartTraderTag = `<span class="badge-tag" style="background: ${stBg}; border: 1px solid ${stBorder}; color: ${stColor}; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;" title="Proporsi Akun Top Trader: ${myRatio.toFixed(1)}% ${pos.side} • Peran: ${roleLabel}">🧠 Smart Trader: ${myRatio.toFixed(0)}% (${stIcon})</span>`;
      }

      if (smFlow) {
        const flowClass = smFlow.reversalDetected ? 'sm-reversal' : smFlow.aligned ? 'sm-aligned' : 'sm-neutral';
        const flowBg = smFlow.reversalDetected
          ? 'background: rgba(255, 69, 58, 0.16); border: 1px solid rgba(255, 69, 58, 0.45); color: #ff453a;'
          : smFlow.aligned
            ? 'background: rgba(48, 209, 88, 0.16); border: 1px solid rgba(48, 209, 88, 0.45); color: #30d158;'
            : 'background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.2); color: #8e8e93;';
        const flowDriverName = isSmartTraderDriven ? 'Smart Trader' : isDualDriven ? 'Dual Confluence' : 'Paus';
        smFlowBadgeHtml = `<span class="badge-tag ${flowClass}" style="${flowBg} padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px; cursor: help;" title="${smFlow.detail || ''} (Murni sebagai analisa arah aliran ${flowDriverName})">${smFlow.label}</span>`;

        if (smFlow.whaleAvgEntry) {
          const distPct = smFlow.whaleDistancePct ?? 0;
          const distSign = distPct > 0 ? '+' : '';
          const distColor = Math.abs(distPct) <= 1.5 ? '#30d158' : Math.abs(distPct) <= 3.0 ? '#ffd60a' : '#ff453a';
          const modalTitle = isSmartTraderDriven ? 'Modal Paus (Guard)' : 'Modal Paus';
          modalPausTag = `<span class="badge-tag" style="background: rgba(255, 159, 10, 0.12); border: 1px solid rgba(255, 159, 10, 0.35); color: #ff9f0a; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px;" title="Harga Masuk Rata-Rata Paus: $${formatCryptoPrice(smFlow.whaleAvgEntry)} (Selisih dari harga: ${distSign}${distPct.toFixed(1)}%)">🐋 ${modalTitle}: $${formatCryptoPrice(smFlow.whaleAvgEntry)} <span style="color: ${distColor};">(${distSign}${distPct.toFixed(1)}%)</span></span>`;
        }

        if (smFlow.whaleWinratePct !== undefined) {
          const winrate = smFlow.whaleWinratePct;
          const winColor = winrate >= 50 ? '#30d158' : '#ff453a';
          const winBg = winrate >= 50 ? 'rgba(48, 209, 88, 0.12)' : 'rgba(255, 69, 58, 0.12)';
          const winBorder = winrate >= 50 ? 'rgba(48, 209, 88, 0.35)' : 'rgba(255, 69, 58, 0.35)';
          const healthTitle = isSmartTraderDriven ? 'Kesehatan Paus (Guard)' : 'Kesehatan Paus';
          }

        if (smFlow.reversalDetected) {
          const oppSide = pos.side === 'LONG' ? 'SHORT' : 'LONG';
          let oppRatio = '0';
          let revDriverLabel = 'PAUS';
          if (isSmartTraderDriven) {
            revDriverLabel = 'SMART TRADER';
            oppRatio = (((pos.side === 'LONG' ? (smFlow.smartTraderShortRatio ?? smFlow.whaleShortRatio) : (smFlow.smartTraderLongRatio ?? smFlow.whaleLongRatio)) || 0) * 100).toFixed(0);
          } else if (isDualDriven) {
            revDriverLabel = 'DUAL CONFLUENCE';
            oppRatio = (((pos.side === 'LONG' ? smFlow.whaleShortRatio : smFlow.whaleLongRatio) || 0) * 100).toFixed(0);
          } else {
            revDriverLabel = 'PAUS';
            oppRatio = (((pos.side === 'LONG' ? smFlow.whaleShortRatio : smFlow.whaleLongRatio) || 0) * 100).toFixed(0);
          }
          smReversalBannerHtml = `
            <div style="background: linear-gradient(90deg, rgba(255, 69, 58, 0.14), rgba(255, 159, 10, 0.08)); border: 1px dashed rgba(255, 69, 58, 0.45); border-radius: 6px; padding: 7px 12px; margin: 8px 0 10px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; font-size: 11.5px;">
              <span style="color: #ff453a; font-weight: 600;">
                ⚠️ <b>ANALISA ALIRAN ${revDriverLabel} BERUBAH ARAH:</b> Dominasi ${revDriverLabel} saat ini berbalik menjadi <b>${oppSide} (${oppRatio}%)</b>!
              </span>
              <span style="color: #ffd60a; font-size: 11px; font-weight: 500;">
                ℹ️ Posisi tetap floating sesuai TP/SL (Tanda analisa pengawasan).
              </span>
            </div>
          `;
        }
      }

      let smEntryReasonBannerHtml = '';
      const reasonText = getPosEntryReason(pos);
      const isExhaustion = pos.strategyType === 'EXHAUSTION_SNIPER' || pos.paramsSnapshot?.strategy === 'EXHAUSTION_SNIPER' || pos.paramsSnapshot?.isExhaustion || pos.isExhaustion || (reasonText && reasonText.includes('Exhaustion'));

      if (isSm && reasonText) {
        smEntryReasonBannerHtml = `
          <div class="sm-entry-reason-banner">
            <span class="sm-reason-title">
              🎯 <span>Alasan Entry:</span>
            </span>
            <div class="sm-reason-chips-wrap">
              ${formatSmartMoneyReasonChips(reasonText)}
            </div>
          </div>
        `;
      } else if (isExhaustion && reasonText) {
        smEntryReasonBannerHtml = `
          <div class="sm-entry-reason-banner" style="border-left: 3px solid #f59e0b; background: rgba(245, 158, 11, 0.08);">
            <span class="sm-reason-title" style="color: #f59e0b;">
              🎯 <span>Exhaustion Sniper (Bypass RSI):</span>
            </span>
            <div style="font-size: 11px; color: #f3f4f6; margin-top: 2px;">
              ${escapeHtml(reasonText)}
            </div>
          </div>
        `;
      }

      const exhaustBadge = isExhaustion ? `<span class="badge-tag" style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.4); color: #f59e0b; font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px;" title="Top Gainer Exhaustion Sniper (Bypass RSI 1m)">🎯 EXHAUSTION</span>` : '';

      return `
        <div class="position-card">
          <div class="pos-header">
            <div class="pos-symbol">
              ${pos.symbol}
              <span class="badge-side ${pos.side === 'LONG' ? 'long' : 'short'}">${pos.side || 'SHORT'} ${pos.leverage}x</span>
              ${exhaustBadge}
              ${pos.marketSnapshot?.vol24hUsdt ? `<span class="badge-vol24h" style="font-size: 10px;" title="Volume 24 Jam (Turnover USDT)">🌐 Vol 24h: <b>$${formatShortUsdt(pos.marketSnapshot.vol24hUsdt)}</b></span>` : ''}
              ${pos.marketSnapshot?.rsi1m !== undefined ? `<span class="badge-rsi ${pos.marketSnapshot.rsi1m >= 80 ? 'rsi-hot' : pos.marketSnapshot.rsi1m >= 70 ? 'rsi-warm' : ''}" style="font-size: 10px;" title="${isExhaustion ? 'RSI 1m saat Entry (Diabaikan oleh Exhaustion Sniper)' : 'RSI 1m saat Entry'}">📊 RSI ${Number(pos.marketSnapshot.rsi1m).toFixed(1)}${isExhaustion ? ' (Bypassed)' : ''}</span>` : ''}
              ${tpStatusBadge}
              ${isAntiMartingale && pos.paramsSnapshot?.spikeMinPercent ? `<span class="badge-tag" style="background: rgba(46, 213, 115, 0.12); border: 1px solid rgba(46, 213, 115, 0.35); color: #2ed573; font-size: 10px; font-weight: 600;" title="Threshold Spike saat Entry: ${pos.paramsSnapshot.spikeMinPercent}% (${pos.paramsSnapshot.dynamicSpikePeriod || 'WIB'})">⚡ Spike: ≥+${pos.paramsSnapshot.spikeMinPercent}%${pos.paramsSnapshot.dynamicSpikePeriod ? ` (${pos.paramsSnapshot.dynamicSpikePeriod})` : ''}</span>` : ''}
              ${isSmartTraderDriven ? smartTraderTag + smFlowBadgeHtml + modalPausTag + whaleHealthTag : smFlowBadgeHtml + modalPausTag + whaleHealthTag + smartTraderTag}
              ${chg24hTag}
              ${btcTag}
              ${fundingTag}
              <span class="badge-margin-tag">💰 Margin: ${isSm ? `$${(pos.totalMarginUsed || 0).toFixed(2)} USDT • Vol: $${((pos.totalQty || 0) * (pos.avgEntryPrice || pos.currentPrice || 0)).toFixed(1)} USDT` : `$${(pos.totalMarginUsed || 0).toFixed(2)} / $${currentConfig?.grid?.maxTotalMarginPerCoin || 35} USDT`}</span>
            </div>
            <div class="pos-head-pnl-actions">
              <div class="pos-pnl">
                <div class="pos-pnl-val ${pnlColor}">${pnlSign}$${(pos.unrealizedPnl || 0).toFixed(2)}</div>
                <div class="pos-pnl-pct ${pnlColor}">${pnlSign}${(pos.pnlPct || 0).toFixed(1)}%</div>
                ${pos.partialTpDone && (pos.partialRealizedPnl || 0) > 0 ? `<div style="font-size: 10px; color: #30d158; text-align: right; font-weight: 600;">+ Cuan TP1: +$${(pos.partialRealizedPnl || 0).toFixed(2)}</div>` : ''}
              </div>
              <button class="btn btn-sm btn-danger" onclick="manualClosePosition('${pos.symbol}')" title="Tutup posisi ini seketika di harga pasar">
                ⚡ Tutup
              </button>
            </div>
          </div>

          ${tpBannerHtml}
          ${smReversalBannerHtml}
          ${smEntryReasonBannerHtml}

          <div class="pos-metrics">
            <div class="pos-metric-item">
              <small>Entry Rata-rata</small>
              <span>$${formatCryptoPrice(pos.avgEntryPrice)}</span>
            </div>
            <div class="pos-metric-item">
              <small>Harga Saat Ini</small>
              <span>$${formatCryptoPrice(pos.currentPrice)}</span>
            </div>
            <div class="pos-metric-item">
              <small>Tertinggi Dilalui (ATH)</small>
              <span style="color: ${isLong ? '#30d158' : '#ff453a'}; font-weight: 700;">
                $${formatCryptoPrice(pos.highestPrice || pos.avgEntryPrice)}
                <small style="font-size: 10px; font-weight: 600; opacity: 0.9;">(${isLong ? '+' : '-'}${Math.abs(((pos.highestPrice || pos.avgEntryPrice) - pos.avgEntryPrice) / pos.avgEntryPrice * 100).toFixed(2)}%)</small>
              </span>
            </div>
            <div class="pos-metric-item">
              <small>Terendah Dilalui (ATL)</small>
              <span style="color: ${isLong ? '#ff453a' : '#30d158'}; font-weight: 700;">
                $${formatCryptoPrice(pos.lowestPrice || pos.avgEntryPrice)}
                <small style="font-size: 10px; font-weight: 600; opacity: 0.9;">(${isLong ? '-' : '+'}${Math.abs((pos.avgEntryPrice - (pos.lowestPrice || pos.avgEntryPrice)) / pos.avgEntryPrice * 100).toFixed(2)}%)</small>
              </span>
            </div>
            <div class="pos-metric-item">
              <small>Margin Terpakai</small>
              <span class="text-cyan"><b>$${(pos.totalMarginUsed || 0).toFixed(2)} USDT</b> <small class="text-muted">(${pos.totalQty} koin)</small></span>
            </div>
            <div class="pos-metric-item">
              <small>${tpMetricLabel}</small>
              ${tpMetricHtml}
            </div>
            <div class="pos-metric-item">
              <small>${slMetricLabel}</small>
              ${slMetricHtml}
            </div>
            <div class="pos-metric-item">
              <small>${isSmartTraderDriven ? 'Aliran Smart Trader (Analisa)' : isDualDriven ? 'Aliran Confluence (Analisa)' : 'Aliran Paus (Analisa)'}</small>
              ${smFlow ? `
                <span style="${smFlow.reversalDetected ? 'color: #ff453a; font-weight: 600;' : smFlow.aligned ? 'color: #30d158; font-weight: 600;' : 'color: #8e8e93; font-weight: 500;'}">
                  ${smFlow.label}
                </span>
                ${smFlow.detail ? `<small class="text-muted" style="font-size: 10px;" title="${smFlow.detail}">${smFlow.detail}</small>` : ''}
              ` : `
                <span class="text-muted">${isSmartTraderDriven ? 'Memuat data Smart Trader...' : 'Memuat data Paus...'}</span>
              `}
            </div>
            ${isSm ? `
            <div class="pos-metric-item">
              <small>Strategi</small>
              <span class="text-cyan"><b>${isSmartTraderDriven ? '🧠 Smart Trader Flow' : isDualDriven ? '🎯 Dual Confluence' : '🐋 Whale Flow'}</b> <small>${pos.trailingTpActive ? '🚀 Trailing TP Aktif' : '🎯 Sniper TP'}</small></span>
            </div>
            ` : ''}
            <div class="pos-metric-item">
              <small>Sisa Waktu Hold</small>
              <span class="${holdClass}"><b>${holdCountdown}</b> <small>${holdAction}</small></span>
            </div>
          </div>

          <div class="grid-layers-bar">
            ${layersHtml}
          </div>
        </div>
      `;
      } catch (err) {
        console.error('[RENDER POS ERROR]', pos?.symbol, err);
        return '';
      }
    })
    .join('');
}

// --- PAGINATION & FILTER STATE FOR RADAR & TRADES ---
let tradesState = {
  page: 1,
  limit: 20,
  totalPages: 1,
  total: 0,
  symbol: '',
  outcome: 'ALL',
  mode: 'ALL',
  strategy: 'ALL',
};

let radarState = {
  page: 1,
  limit: 15,
  totalPages: 1,
  total: 0,
  symbol: '',
  status: 'ALL',
};

let recentClosedTrades = [];
let selectedTradeForDetail = null;

async function fetchPaginatedTrades(page = 1) {
  tradesState.page = page;
  const symbol = (document.getElementById('trades-filter-symbol')?.value || '').trim();
  const outcome = document.getElementById('trades-filter-outcome')?.value || 'ALL';
  const mode = document.getElementById('trades-filter-mode')?.value || 'ALL';
  const strategy = document.getElementById('trades-filter-strategy')?.value || 'ALL';
  tradesState.symbol = symbol;
  tradesState.outcome = outcome;
  tradesState.mode = mode;
  tradesState.strategy = strategy;

  try {
    const params = new URLSearchParams({
      page: String(tradesState.page),
      limit: String(tradesState.limit),
    });
    if (symbol) params.append('symbol', symbol);
    if (outcome !== 'ALL') params.append('outcome', outcome);
    if (mode !== 'ALL') params.append('mode', mode);
    if (strategy !== 'ALL') params.append('strategy', strategy);

    const res = await authFetch(`/api/trades?${params.toString()}`);
    const data = await res.json();
    if (data.success) {
      tradesState.totalPages = data.totalPages || 1;
      tradesState.total = data.total || 0;
      renderClosedTradesTable(data.trades);
      updateTradesPaginationUI();
    }
  } catch (e) {
    console.warn('Gagal memuat riwayat trade:', e);
  }
}

function updateTradesPaginationUI() {
  const infoEl = document.getElementById('trades-pagination-info');
  const prevBtn = document.getElementById('trades-prev-btn');
  const nextBtn = document.getElementById('trades-next-btn');
  const countTag = document.getElementById('closed-count-tag');

  if (infoEl) infoEl.innerText = `Halaman ${tradesState.page} dari ${tradesState.totalPages} (Total: ${tradesState.total} Trade)`;
  if (countTag) countTag.innerText = `${tradesState.total} Trade`;
  if (prevBtn) prevBtn.disabled = tradesState.page <= 1;
  if (nextBtn) nextBtn.disabled = tradesState.page >= tradesState.totalPages;
}

function changeTradesPage(delta) {
  const target = tradesState.page + delta;
  const maxPage = Math.max(1, tradesState.totalPages || 1);
  const newPage = delta < 0 ? Math.max(1, target) : Math.min(maxPage, target);
  if (newPage !== tradesState.page && newPage >= 1) {
    fetchPaginatedTrades(newPage);
  }
}

let tradesFilterTimer = null;
function handleTradesFilterChange() {
  clearTimeout(tradesFilterTimer);
  tradesFilterTimer = setTimeout(() => {
    fetchPaginatedTrades(1);
  }, 250);
}

function resetTradesFilter() {
  const symEl = document.getElementById('trades-filter-symbol');
  const outEl = document.getElementById('trades-filter-outcome');
  const modEl = document.getElementById('trades-filter-mode');
  const stratEl = document.getElementById('trades-filter-strategy');
  if (symEl) symEl.value = '';
  if (outEl) outEl.value = 'ALL';
  if (modEl) modEl.value = 'ALL';
  if (stratEl) stratEl.value = 'ALL';
  fetchPaginatedTrades(1);
}

async function fetchPaginatedSpikes(page = 1) {
  const targetPage = Math.max(1, parseInt(page, 10) || 1);
  const symbol = (document.getElementById('radar-filter-symbol')?.value || '').trim();
  const status = document.getElementById('radar-filter-status')?.value || 'ALL';
  radarState.symbol = symbol;
  radarState.status = status;

  try {
    const params = new URLSearchParams({
      page: String(targetPage),
      limit: String(radarState.limit),
    });
    if (symbol) params.append('symbol', symbol);
    if (status !== 'ALL') params.append('status', status);

    const res = await authFetch(`/api/spikes?${params.toString()}`);
    const data = await res.json();
    if (data.success) {
      radarState.page = Number(data.page) || targetPage;
      radarState.totalPages = Math.max(1, Number(data.totalPages) || 1);
      radarState.total = Number(data.total) || 0;
      renderSpikesTable(data.spikes);
      if (data.simStats) {
        try {
          updateRadarSimSummaryUI(data.simStats);
        } catch (simErr) {
          console.warn('Gagal update sim summary UI:', simErr);
        }
      }
      updateRadarPaginationUI();
    }
  } catch (e) {
    console.warn('Gagal memuat radar spikes:', e);
    updateRadarPaginationUI();
  }
}

function updateRadarSimSummaryUI(stats) {
  const savedEl = document.getElementById('sim-saved-sl');
  const missedEl = document.getElementById('sim-missed-tp');
  const rateEl = document.getElementById('sim-defense-rate');
  const activeEl = document.getElementById('sim-active-count');

  const saved = Number(stats?.savedSlCount || 0);
  const missed = Number(stats?.missedTpCount || 0);
  const active = Number(stats?.trackingCount || 0);
  const totalEvaluated = saved + missed;
  const rate = totalEvaluated > 0 ? ((saved / totalEvaluated) * 100).toFixed(1) : '0';

  if (savedEl) savedEl.innerText = `${saved} Koin`;
  if (missedEl) missedEl.innerText = `${missed} Koin`;
  if (rateEl) rateEl.innerText = `${rate}%`;
  if (activeEl) activeEl.innerText = `${active} Koin`;
  const subEl = document.getElementById('sim-active-sub');
  if (subEl) {
    const maxHold = currentConfig?.exit?.maxHoldMinutes || 45;
    subEl.innerText = `Pemantauan Maks ${maxHold} Menit`;
  }
}

function updateRadarPaginationUI() {
  const infoEl = document.getElementById('radar-pagination-info');
  const prevBtn = document.getElementById('radar-prev-btn');
  const nextBtn = document.getElementById('radar-next-btn');

  if (infoEl) infoEl.innerText = `Halaman ${radarState.page} dari ${radarState.totalPages} (Total: ${radarState.total} Spike)`;
  if (prevBtn) prevBtn.disabled = radarState.page <= 1;
  if (nextBtn) nextBtn.disabled = radarState.page >= radarState.totalPages;
}

function changeRadarPage(delta) {
  const target = radarState.page + delta;
  const maxPage = Math.max(1, radarState.totalPages || 1);
  const newPage = delta < 0 ? Math.max(1, target) : Math.min(maxPage, target);
  if (newPage !== radarState.page && newPage >= 1) {
    fetchPaginatedSpikes(newPage);
  }
}

let radarFilterTimer = null;
function handleRadarFilterChange() {
  clearTimeout(radarFilterTimer);
  radarFilterTimer = setTimeout(() => {
    fetchPaginatedSpikes(1);
  }, 250);
}

function resetRadarFilter() {
  const symEl = document.getElementById('radar-filter-symbol');
  const statEl = document.getElementById('radar-filter-status');
  if (symEl) symEl.value = '';
  if (statEl) statEl.value = 'ALL';
  fetchPaginatedSpikes(1);
}

let currentLoadedSpikes = [];

function resolveSpikeFilterChecks(spike) {
  const params = spike?.paramsSnapshot || {};
  if (Array.isArray(params.filterChecks) && params.filterChecks.length > 0) {
    return params.filterChecks;
  }
  const market = params.marketSnapshot || {};
  const checks = [];
  const p24 = spike?.priceChange24hPct ?? params.priceChange24hPct ?? market.priceChange24hPct;
  if (p24 !== undefined && p24 !== null && !Number.isNaN(Number(p24))) {
    const val = Number(p24);
    const max24 = Number(params.max24hChangePct || 0);
    const rawMin24 = Number(params.min24hChangePct || 0);
    const min24 = rawMin24 > 0 ? -rawMin24 : rawMin24;
    const en = max24 > 0 || min24 < 0;
    const pass = !(max24 > 0 && val > max24) && !(min24 < 0 && val < min24);
    const th = max24 > 0 && min24 < 0 ? `${min24}%..+${max24}%` : min24 < 0 ? `≥ ${min24}%` : max24 > 0 ? `≤ +${max24}%` : 'Nonaktif';
    checks.push({ key: 'change24h', label: '24h Change', enabled: en, passed: pass, actual: `${val >= 0 ? '+' : ''}${val.toFixed(1)}%`, threshold: th });
  }
  if (market.fundingRatePct !== undefined && market.fundingRatePct !== null) {
    const fr = Number(market.fundingRatePct);
    const enFr = params.fundingRateFilterEnabled !== false;
    const rawMinFr = Number(params.minFundingRatePct ?? -0.10);
    const minFr = rawMinFr > 0 ? -rawMinFr : rawMinFr;
    const maxFr = Number(params.maxFundingRatePct || 0);
    const hasFr = enFr && (minFr < 0 || maxFr > 0);
    const pass = !hasFr || (!(minFr < 0 && fr < minFr) && !(maxFr > 0 && fr > maxFr));
    const th = !hasFr ? 'Nonaktif' : (minFr < 0 && maxFr > 0 ? `${minFr.toFixed(2)}%..+${maxFr.toFixed(2)}%` : minFr < 0 ? `≥ ${minFr.toFixed(2)}%` : `≤ +${maxFr.toFixed(2)}%`);
    checks.push({ key: 'fundingRate', label: 'Funding Rate', enabled: hasFr, passed: pass, actual: `${fr >= 0 ? '+' : ''}${fr.toFixed(3)}%`, threshold: th });
  }
  if (market.volRatio !== undefined && market.volRatio !== null) {
    const vr = Number(market.volRatio);
    const minV = Number(params.minVolRatio || 0);
    const maxV = Number(params.maxVolRatio || 0);
    const en = !params.isExhaustion && (minV > 0 || maxV > 0);
    const pass = !en || (!(minV > 0 && vr < minV) && !(maxV > 0 && vr > maxV));
    const th = !en ? 'Nonaktif' : (minV > 0 && maxV > 0 ? `${minV}x–${maxV}x` : minV > 0 ? `≥ ${minV}x` : `≤ ${maxV}x`);
    checks.push({ key: 'volRatio', label: 'Vol Ratio 1m', enabled: en, passed: pass, actual: `${vr.toFixed(1)}x`, threshold: th });
  }
  if (market.rsi1m !== undefined && market.rsi1m !== null) {
    const rsi = Number(market.rsi1m);
    const minR = Number(params.minRsi1m || 0);
    const maxR = Number(params.maxRsi1m || 0);
    const en = !params.isExhaustion && (minR > 0 || maxR > 0);
    const pass = !en || (!(minR > 0 && rsi < minR) && !(maxR > 0 && rsi > maxR));
    const th = !en ? 'Nonaktif' : (minR > 0 && maxR > 0 ? `${minR}–${maxR}` : minR > 0 ? `≥ ${minR}` : `≤ ${maxR}`);
    checks.push({ key: 'rsi1m', label: 'RSI 1m', enabled: en, passed: pass, actual: rsi.toFixed(1), threshold: th });
  }
  return checks;
}

function renderSpikeFilterAuditHtml(spike) {
  const auditChecks = resolveSpikeFilterChecks(spike);
  if (auditChecks.length === 0) return '';
  const failCount = auditChecks.filter((c) => !c.passed).length;
  const passCount = auditChecks.filter((c) => c.passed && c.enabled && !c.skippedCheck).length;
  return `
    <div class="td-section-title">🛡️ Audit Kelulusan Semua Filter (${failCount} Gagal · ${passCount} Lolos Aktif)</div>
    <div class="radar-audit-grid">
      ${auditChecks.map((c) => {
        const stateClass = !c.passed ? 'fail' : (c.enabled && !c.skippedCheck ? 'pass' : '');
        const stateLabel = !c.passed
          ? '<span style="color:#ff6b6b;">❌ GAGAL</span>'
          : c.skippedCheck
            ? '<span style="color:#fbbf24;">⏭️ TIDAK DIUJI</span>'
            : c.enabled
              ? '<span style="color:#30d158;">✅ LOLOS</span>'
              : '<span style="color:#94a3b8;">⚪ NONAKTIF</span>';
        return `
          <div class="radar-audit-card ${stateClass}">
            <div class="radar-audit-head">
              <span>${escapeHtml(c.label)}</span>
              ${stateLabel}
            </div>
            <div class="radar-audit-meta">Aktual: <b>${escapeHtml(c.actual || '-')}</b> · Syarat: <b>${escapeHtml(c.threshold || '-')}</b></div>
            ${c.reason ? `<div style="font-size:10.5px; color:#ffb84d;">${escapeHtml(c.reason)}</div>` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderSpikesTable(spikes) {
  currentLoadedSpikes = spikes || [];
  const latestDetailButton = document.getElementById('radar-latest-detail-btn');
  if (latestDetailButton) latestDetailButton.disabled = currentLoadedSpikes.length === 0;
  const tbody = document.getElementById('spike-table-body');
  if (!spikes || spikes.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">Belum ada lonjakan harga yang melewati ambang batas.</td></tr>`;
    return;
  }

  const keyMetricKeys = new Set(['change24h', 'fundingRate', 'volRatio', 'rsi1m']);

  tbody.innerHTML = spikes
    .slice(0, radarState.limit)
    .map((s) => {
      const timeStr = formatDateTime(s.timestamp, true);
      const checks = resolveSpikeFilterChecks(s);
      const failedChecks = checks.filter((c) => !c.passed);
      const visiblePassChecks = checks.filter(
        (c) => c.passed && !c.skippedCheck && (c.enabled || (keyMetricKeys.has(c.key) && c.actual && c.actual !== '-' && c.actual !== 'N/A'))
      );

      let statusBadge = '';
      if (s.status === 'EXECUTING') {
        const passChips = visiblePassChecks
          .map((c) => `<span class="radar-check-chip ${c.enabled ? 'pass' : 'off'}" title="${escapeHtml(`${c.label}: ${c.actual} (${c.threshold})`)}">✅ ${escapeHtml(c.label)}: ${escapeHtml(c.actual)}</span>`)
          .join('');
        statusBadge = `
          <div class="radar-status-cell">
            <span class="badge-radar-status sniped">SNIPED 🎯</span>
            ${passChips ? `<div class="radar-check-list">${passChips}</div>` : ''}
          </div>
        `;
      } else if (s.status === 'SKIPPED') {
        const reason = s.skipReason || 'Dilewati filter proteksi';
        if (failedChecks.length > 0) {
          const failChips = failedChecks
            .map((c) => `<span class="radar-check-chip fail" title="${escapeHtml(`${c.label}: ${c.actual} (syarat ${c.threshold}) ${c.reason || ''}`)}">❌ ${escapeHtml(c.label)}: ${escapeHtml(c.actual)} (${escapeHtml(c.threshold)})</span>`)
            .join('');
          const passChips = visiblePassChecks
            .map((c) => `<span class="radar-check-chip ${c.enabled ? 'pass' : 'off'}" title="${escapeHtml(`${c.label}: ${c.actual} (${c.threshold})`)}">${c.enabled ? '✅' : '⚪'} ${escapeHtml(c.label)}: ${escapeHtml(c.actual)}</span>`)
            .join('');
          statusBadge = `
            <div class="radar-status-cell">
              <span class="badge-radar-status skipped" title="${escapeHtml(reason)}">DILEWATI 🛡️ (${failedChecks.length} Gagal / ${visiblePassChecks.length} Lolos)</span>
              <div class="radar-check-list">${failChips}${passChips}</div>
            </div>
          `;
        } else {
          const extraChips = visiblePassChecks
            .map((c) => `<span class="radar-check-chip ${c.enabled ? 'pass' : 'off'}">${c.enabled ? '✅' : '⚪'} ${escapeHtml(c.label)}: ${escapeHtml(c.actual)}</span>`)
            .join('');
          statusBadge = `
            <div class="radar-status-cell">
              <span class="badge-radar-status skipped" title="${escapeHtml(reason)}">DILEWATI 🛡️</span>
              <span class="radar-skip-reason" title="${escapeHtml(reason)}">${escapeHtml(reason)}</span>
              ${extraChips ? `<div class="radar-check-list">${extraChips}</div>` : ''}
            </div>
          `;
        }
      } else {
        statusBadge = `<span class="badge-radar-status pending">TERDETEKSI ⏳</span>`;
      }

      let simBadge = '<span class="text-muted" style="font-size: 11px;">-</span>';
      if (s.status === 'EXECUTING') {
        simBadge = '<span class="text-muted" style="font-size: 11px;">(Dieksekusi)</span>';
      } else if (s.status === 'SKIPPED' && s.simResult) {
        const sim = s.simResult;
        const pnl = Number(sim.simulatedPnlPct || 0);
        const pnlSign = pnl >= 0 ? '+' : '';
        const pnlStr = `${pnlSign}${pnl.toFixed(2)}%`;
        const layersInfo = sim.totalLayers && sim.totalLayers > 1 ? ` (${sim.layersFilled || 1}/${sim.totalLayers}L)` : '';
        const simMargin = Number(sim.simulatedMarginUsed || 5);
        const simRealPnl = Number(sim.simulatedRealizedPnl !== undefined ? sim.simulatedRealizedPnl : (simMargin * (pnl / 100)));

        if (sim.outcome === 'SAVED_SL') {
          const savedUsdt = Math.abs(simRealPnl);
          simBadge = `
            <button type="button" class="badge-sim-outcome saved" onclick="openSpikeSimModal('${escapeHtml(s.id)}')" title="Klik untuk rincian: Filter berhasil menyelamatkan modal dari Stop Loss setelah jaring terisi! (Potensi Rugi yang Dihindari: -$${savedUsdt.toFixed(2)} | ${pnlStr} ROE)">
              🛡️ Selamat SL${layersInfo} (Cegah Rugi -$${savedUsdt.toFixed(2)})
            </button>
          `;
        } else if (sim.outcome === 'MISSED_TP') {
          const missedUsdt = Math.abs(simRealPnl);
          simBadge = `
            <button type="button" class="badge-sim-outcome missed" onclick="openSpikeSimModal('${escapeHtml(s.id)}')" title="Klik untuk rincian: Koin berbalik arah dan menyentuh Target TP (Estimasi Profit: +$${missedUsdt.toFixed(2)} USDT | ${pnlStr} ROE).">
              💸 Terlewat TP${layersInfo} (+${missedUsdt.toFixed(2)} USDT)
            </button>
          `;
        } else if (sim.outcome === 'TIMEOUT') {
          const timeoutPnlStr = `${simRealPnl >= 0 ? '+' : '-'}$${Math.abs(simRealPnl).toFixed(2)}`;
          simBadge = `
            <button type="button" class="badge-sim-outcome timeout" onclick="openSpikeSimModal('${escapeHtml(s.id)}')" title="Klik untuk rincian: Pemantauan selesai tanpa kena TP/SL (PnL: ${timeoutPnlStr} USDT | ${pnlStr} ROE).">
              ⏱️ Timeout${layersInfo} (${timeoutPnlStr})
            </button>
          `;
        } else {
          simBadge = `
            <button type="button" class="badge-sim-outcome tracking" onclick="openSpikeSimModal('${escapeHtml(s.id)}')" title="Klik untuk rincian: Pemantauan real-time sedang berjalan.">
              ⏳ Pantau${layersInfo} (${sim.durationMinutes || 0}m | ${pnlStr})
            </button>
          `;
        }
      }

      const startPrice = Number(s.startPrice || 0);
      const currPrice = Number(s.currentPrice || 0);
      const surgePct = Number(s.surgePct || 0);

      return `
        <tr>
          <td>${timeStr}</td>
          <td>
            <b>${escapeHtml(s.symbol)}</b>
            <button type="button" class="btn-radar-detail" onclick="openRadarSpikeDetail('${escapeHtml(s.id)}')" aria-label="Detail spike ${escapeHtml(s.symbol)}">Detail</button>
            <span class="mobile-spike-sub">$${formatCryptoPrice(startPrice)} ➜ $${formatCryptoPrice(currPrice)}</span>
          </td>
          <td>$${formatCryptoPrice(startPrice)}</td>
          <td>$${formatCryptoPrice(currPrice)}</td>
          <td class="text-green"><b>+${surgePct.toFixed(2)}%</b></td>
          <td>${statusBadge}</td>
          <td>${simBadge}</td>
        </tr>
      `;
    })
    .join('');
}

function openRadarSpikeDetail(spikeId) {
  const spike = currentLoadedSpikes.find((item) => String(item.id) === String(spikeId));
  const modal = document.getElementById('radar-spike-detail-modal');
  const body = document.getElementById('radar-spike-detail-body');
  if (!spike || !modal || !body) return;

  const params = spike.paramsSnapshot || {};
  const market = params.marketSnapshot || {};
  const sim = spike.simResult;
  const isLong = sim?.side === 'LONG' || params.strategy === 'MOMENTUM_LONG' || params.strategy === 'WICK_SNIPER_ANTI_MARTINGALE';
  const isAntiMartingale = params.strategy === 'WICK_SNIPER_ANTI_MARTINGALE' || (isLong && Array.isArray(sim?.plannedLayers) && sim.plannedLayers.length > 0);
  const sideLabel = isLong ? 'LONG' : 'SHORT';
  const statusLabels = {
    EXECUTING: 'Dieksekusi',
    SKIPPED: 'Dilewati filter',
    PENDING: 'Terdeteksi',
    COOLING_DOWN: 'Cooldown',
  };
  const outcomeLabels = {
    SAVED_SL: 'Selamat dari stop loss',
    MISSED_TP: 'Target take profit tersentuh',
    TIMEOUT: 'Selesai tanpa TP/SL',
    TRACKING: 'Pemantauan berlangsung',
  };
  const tpPct = (isLong && !isAntiMartingale)
    ? params.momentumLongTakeProfitPct ?? params.takeProfitPct
    : params.takeProfitPct;
  const slPct = (isLong && !isAntiMartingale)
    ? params.momentumLongStopLossPct ?? params.hardStopLossPct
    : params.hardStopLossPct;
  const configuredLayers = Number(params.totalLayers || 0);
  const hasConfiguredLayers = Number.isFinite(configuredLayers) && configuredLayers > 0;
  const minLayersForHardSl = Number(params.atrMinLayersToProtect || 0);
  const layerProtectionSummary = isAntiMartingale
    ? `Anti-Martingale LONG jaring naik ke atas (${hasConfiguredLayers ? configuredLayers : '-'} layer)`
    : isLong
    ? 'Momentum Long memakai 1 entry, tanpa grid'
    : !hasConfiguredLayers
      ? 'Tidak tercatat di snapshot'
      : params.atrDynamicSlTpEnabled && params.atrDeferHardStopBeforeLastLayer !== false
        ? `${minLayersForHardSl > 0 ? Math.min(minLayersForHardSl, configuredLayers) : configuredLayers} dari ${configuredLayers} layer harus terisi sebelum hard SL ATR aktif`
        : 'Tidak ada penundaan hard SL berdasarkan layer';
  const layerSimulationSummary = isAntiMartingale
    ? 'Pyramiding LONG jaring naik ke atas disimulasikan sesuai config grid'
    : isLong
    ? '1 entry hipotetis; tidak ada averaging grid'
    : '1 entry hipotetis; pengisian layer grid tidak disimulasikan';
  const hardSlMovementSummary = isAntiMartingale
    ? 'SL (-%) dan TP (+%) dihitung ulang dari average entry tiap layer atas terbeli'
    : isLong
    ? 'SL memakai entry tunggal Momentum Long'
    : params.hardStopLossPct !== undefined
      ? `Basis SL ${params.atrDynamicSlTpEnabled ? 'ATR/dinamis' : 'persentase tetap'} dihitung ulang dari average entry setiap layer terisi; level dapat melebar saat average entry naik`
      : 'Aturan pergerakan SL tidak tercatat di snapshot';
  const trailingSlTiers = Array.isArray(params.trailingSlTiers) ? params.trailingSlTiers : [];
  const trailingSlSummary = params.trailingSlEnabled === true
    ? `${trailingSlTiers.map((tier) => `${Number(tier.filledLayerMin || 0)}+ fill: ${(Number(tier.percentOfBase || 0) * 100).toFixed(0)}% basis`).join(' · ') || 'Tier tidak tercatat'}; trailing hanya mengetatkan SL`
    : params.trailingSlEnabled === false
      ? 'Nonaktif'
      : 'Tidak tercatat di snapshot';
  const parameterLabels = {
    strategy: 'Strategi',
    marginPerLayerUsdt: 'Margin per layer (USDT)',
    totalLayers: 'Total layer',
    layerSpacingPct: 'Jarak layer (%)',
    takeProfitPct: 'Take profit jaring SHORT (%)',
    hardStopLossPct: 'Hard SL jaring SHORT (%)',
    momentumLongTakeProfitPct: 'TP Momentum Long (%)',
    momentumLongStopLossPct: 'SL Momentum Long (%)',
    momentumLongMarginUsdt: 'Margin Momentum Long (USDT)',
    momentumLongLeverage: 'Leverage Momentum Long',
    momentumLongMaxRsiFilterEnabled: 'Filter RSI maksimum LONG',
    momentumLongMaxRsi1m: 'Batas RSI maksimum LONG',
    tradingMode: 'Mode trading',
    leverage: 'Leverage',
    maxSpreadPct: 'Spread maksimum (%)',
    minRsi1m: 'RSI minimum 1m',
    maxRsi1m: 'RSI maksimum 1m',
    smartTraderFilterEnabled: 'Hard Filter Smart Trader Flow',
    smartTraderMinLongPct: 'Min Smart Trader Long (%)',
    smartTraderBlockIfUnavailable: 'Blokir jika Smart Trader N/A',
    smartTraderCooldownMinutes: 'Cooldown Smart Trader (Menit)',
    maxVolRatio: 'Rasio volume maksimum',
    emaTrendFilterEnabled: 'Filter tren EMA',
    tradeQualityScoringEnabled: 'Skor kualitas trade',
  };
  const formatParamLabel = (key) => parameterLabels[key]
    || key.replace(/([A-Z])/g, ' $1').replace(/^./, (char) => char.toUpperCase())
      .replace(/\bUsdt\b/g, 'USDT')
      .replace(/\bRsi\b/g, 'RSI')
      .replace(/\bEma\b/g, 'EMA')
      .replace(/\bAtr\b/g, 'ATR')
      .replace(/\bSl\b/g, 'SL')
      .replace(/\bTp\b/g, 'TP')
      .replace(/\bBep\b/g, 'BEP')
      .replace(/\bPct\b/g, '%');
  const formatParamValue = (value) => {
    if (typeof value === 'boolean') return value ? 'Aktif' : 'Nonaktif';
    if (Array.isArray(value)) return value.length ? value.join(', ') : '-';
    if (value && typeof value === 'object') return JSON.stringify(value);
    return String(value);
  };
  const renderStat = (label, value) => `
    <div class="td-pe-stat">
      <div class="pe-label">${escapeHtml(label)}</div>
      <div class="pe-val radar-wrap">${escapeHtml(value === undefined || value === null || value === '' ? '-' : value)}</div>
    </div>`;

  const paramRows = Object.entries(params)
    .filter(([key, value]) => key !== 'marketSnapshot' && key !== 'filterChecks' && value !== undefined && value !== null)
    .map(([key, value]) => `
      <div class="radar-snapshot-item">
        <span>${escapeHtml(formatParamLabel(key))}</span>
        <b>${escapeHtml(formatParamValue(value))}</b>
      </div>`)
    .join('');
  let simDetails = '<div class="td-section-title">Belum ada hasil simulasi pasca-filter.</div>';
  if (sim) {
    const simLev = Number(sim.leverage || params.leverage || currentConfig?.leverage || 5);
    const pnlVal = Number(sim.simulatedPnlPct || 0);
    const rawMove = sim.priceMovePct !== undefined
      ? Number(sim.priceMovePct)
      : (simLev > 0 ? (pnlVal / simLev) : pnlVal);
    const moveStr = `${rawMove >= 0 ? '+' : ''}${rawMove.toFixed(2)}%`;
    const roeStr = `${pnlVal >= 0 ? '+' : ''}${pnlVal.toFixed(2)}% ROE`;
    const marginUsdt = Number(sim.simulatedMarginUsed || 5);
    const pnlUsdt = Number(sim.simulatedRealizedPnl !== undefined ? sim.simulatedRealizedPnl : (marginUsdt * (pnlVal / 100)));
    const savedUsdt = Math.abs(pnlUsdt).toFixed(2);
    const pnlUsdtStr = sim.outcome === 'SAVED_SL'
      ? `+$${savedUsdt} USDT (Cegah Rugi)`
      : `${pnlUsdt >= 0 ? '+' : '-'}$${Math.abs(pnlUsdt).toFixed(2)} USDT`;

    simDetails = `
      <div class="td-section-title">Simulasi Pasca-Filter (Shadow Trading)</div>
      <div class="td-post-exit-grid">
        ${renderStat('Arah simulasi', sim.side || sideLabel)}
        ${renderStat('Harga rata-rata hipotetis', `$${formatCryptoPrice(Number(sim.avgEntryPrice || sim.hypotheticalEntryPrice || 0))}`)}
        ${renderStat(`Target TP (${sim.isBepTriggered ? 'BEP +0.2%' : `${tpPct ?? '-'}%`})`, `$${formatCryptoPrice(Number(sim.targetTpPrice || 0))}`)}
        ${renderStat(`Hard SL (${slPct ?? '-'}%)`, `$${formatCryptoPrice(Number(sim.hardSlPrice || 0))}`)}
        ${renderStat('Hasil evaluasi', outcomeLabels[sim.outcome] || sim.outcome || '-')}
        ${renderStat('Pergerakan harga riil', moveStr)}
        ${renderStat(`Hasil ROE (${simLev}x)`, roeStr)}
        ${renderStat('Estimasi nominal USDT', pnlUsdtStr)}
        ${renderStat('Durasi simulasi', `${Number(sim.durationMinutes || 0)} menit`)}
      </div>`;
  }

  const title = document.getElementById('radar-spike-detail-title');
  const badge = document.getElementById('radar-spike-detail-badge');
  if (title) title.innerText = `Detail Radar Spike: ${spike.symbol}`;
  if (badge) badge.innerText = `${sideLabel} · ${statusLabels[spike.status] || spike.status}`;

  const auditSectionHtml = renderSpikeFilterAuditHtml(spike);
  const spike24hVal = spike.priceChange24hPct ?? params.priceChange24hPct ?? market.priceChange24hPct;

  body.innerHTML = `
    <div class="td-section-title">Peristiwa Spike</div>
    <div class="td-post-exit-grid">
      ${renderStat('Waktu terdeteksi', formatDateTime(spike.timestamp))}
      ${renderStat('Arah strategi', sideLabel)}
      ${renderStat('Harga awal', `$${formatCryptoPrice(Number(spike.startPrice || 0))}`)}
      ${renderStat('Harga saat terdeteksi', `$${formatCryptoPrice(Number(spike.currentPrice || 0))}`)}
      ${renderStat('Lonjakan', `+${Number(spike.surgePct || 0).toFixed(2)}%`)}
      ${renderStat('Lookback', `${Number(spike.lookbackSeconds || 0)} detik`)}
    </div>
    ${spike.skipReason ? `<div class="radar-detail-reason"><b>Ringkasan Keputusan Filter</b><span>${escapeHtml(spike.skipReason)}</span></div>` : ''}
    ${auditSectionHtml}
    <div class="td-section-title">Indikator Saat Kejadian</div>
    <div class="td-post-exit-grid">
      ${renderStat('Perubahan 24 jam', spike24hVal === undefined || spike24hVal === null ? '-' : `${Number(spike24hVal) >= 0 ? '+' : ''}${Number(spike24hVal).toFixed(2)}%`)}
      ${renderStat('Funding rate', market.fundingRatePct === undefined ? '-' : `${Number(market.fundingRatePct) >= 0 ? '+' : ''}${Number(market.fundingRatePct).toFixed(4)}%`)}
      ${renderStat('RSI 1m', market.rsi1m === undefined ? '-' : Number(market.rsi1m).toFixed(1))}
      ${renderStat('Rasio volume 1m', market.volRatio === undefined ? '-' : `${Number(market.volRatio).toFixed(1)}x`)}
      ${renderStat('Volume 1m (USDT)', market.vol1mUsdt === undefined ? '-' : Number(market.vol1mUsdt).toLocaleString('en-US'))}
      ${renderStat('Jeda transaksi tape', market.tradeGapSec === undefined ? '-' : `${Number(market.tradeGapSec).toFixed(1)} detik`)}
      ${renderStat('Open interest (USDT)', market.openInterestUsdt === undefined ? '-' : Number(market.openInterestUsdt).toLocaleString('en-US'))}
    </div>
    <div class="td-section-title">Konfigurasi Layer & Cakupan Simulasi</div>
    <div class="td-post-exit-grid">
      ${renderStat('Rencana layer strategi', isAntiMartingale ? `${configuredLayers || '-'} layer pyramiding LONG` : isLong ? '1 layer Momentum Long' : hasConfiguredLayers ? `${configuredLayers} layer grid` : '-')}
      ${renderStat('Syarat layer sebelum hard SL', layerProtectionSummary)}
      ${renderStat('Pergerakan hard SL', hardSlMovementSummary)}
      ${renderStat('Trailing SL per layer', trailingSlSummary)}
      ${renderStat('Layer yang diuji simulasi', layerSimulationSummary)}
    </div>
    ${simDetails}
    <div class="td-section-title">Snapshot Parameter Aktif Saat Kejadian</div>
    <div class="radar-snapshot-grid">${paramRows || '<div class="text-muted">Snapshot parameter tidak tersedia.</div>'}</div>
  `;

  modal.classList.add('open');
}

async function openLatestRadarSpikeDetail() {
  await fetchPaginatedSpikes(1);
  const latestSpike = currentLoadedSpikes[0];
  if (latestSpike) openRadarSpikeDetail(latestSpike.id);
}

function closeRadarSpikeDetailModal() {
  document.getElementById('radar-spike-detail-modal')?.classList.remove('open');
}

function openSpikeSimModal(spikeId) {
  const s = currentLoadedSpikes.find((x) => String(x.id) === String(spikeId));
  if (!s || !s.simResult) return;

  const sim = s.simResult;
  const params = s.paramsSnapshot || {};
  const isLong = sim.side === 'LONG' || params.strategy === 'MOMENTUM_LONG' || params.strategy === 'WICK_SNIPER_ANTI_MARTINGALE';
  const sideLabel = isLong ? 'LONG' : 'SHORT';
  const modal = document.getElementById('spike-sim-modal');
  const titleEl = document.getElementById('spike-sim-title');
  const badgeEl = document.getElementById('spike-sim-badge');
  const bodyEl = document.getElementById('spike-sim-body');
  if (!modal || !bodyEl) return;

  const lev = Number(sim.leverage || params.leverage || currentConfig?.leverage || 5);
  const pnl = Number(sim.simulatedPnlPct || 0);
  const pnlSign = pnl >= 0 ? '+' : '';
  const pnlStr = `${pnlSign}${pnl.toFixed(2)}% ROE`;
  const rawPriceMove = sim.priceMovePct !== undefined
    ? Number(sim.priceMovePct)
    : (lev > 0 ? (pnl / lev) : pnl);
  const priceMoveSign = rawPriceMove >= 0 ? '+' : '';
  const priceMoveStr = `${priceMoveSign}${rawPriceMove.toFixed(2)}%`;

  const layersFilled = sim.layersFilled || 1;
  const totalLayers = sim.totalLayers || 1;
  const avgPrice = Number(sim.avgEntryPrice || sim.hypotheticalEntryPrice || 0);
  const simMargin = Number(sim.simulatedMarginUsed || 5).toFixed(2);
  const realPnlVal = Number(sim.simulatedRealizedPnl !== undefined ? sim.simulatedRealizedPnl : (Number(simMargin) * (pnl / 100)));
  const savedUsdt = Math.abs(realPnlVal).toFixed(2);
  const missedUsdt = Math.abs(realPnlVal).toFixed(2);
  const realPnlStr = `${realPnlVal >= 0 ? '+' : '-'}$${Math.abs(realPnlVal).toFixed(2)} USDT`;

  const maxHoldMins = sim.maxHoldMinutes || params.maxHoldMinutes || currentConfig?.exit?.maxHoldMinutes || 45;
  let outcomeClass = 'tracking';
  let outcomeTitle = '⏳ Simulasi Pemantauan Sedang Berjalan';
  let bannerClass = 'tracking';
  let bannerText = '';

  if (sim.outcome === 'SAVED_SL') {
    outcomeClass = 'saved';
    outcomeTitle = `🛡️ Penyelamatan Modal Sukses (${layersFilled}/${totalLayers} Layer)`;
    bannerClass = 'saved';
    bannerText = `<b>🛡️ Filter Berhasil Melindungi Modal! (Tembus SL di Menit ke-${sim.durationMinutes || 1})</b><br>
    Setelah lonjakan ditolak, harga melonjak dan mengisi <b>${layersFilled}/${totalLayers} layer jaring</b> hingga menembus batas <b>Hard Stop Loss</b> ($${formatCryptoPrice(sim.hardSlPrice)}) dalam <b>${sim.durationMinutes || 1} menit</b>.<br>
    Keputusan filter membatalkan trade terbukti tepat dan menyelamatkan modal sebesar <b>+$${savedUsdt} USDT</b> dari potensi kerugian riil <b>-${savedUsdt} USDT (${pnl.toFixed(2)}% ROE)</b>.<br>
    <small style="color: var(--text-muted); font-size: 11px;">ℹ️ Batas toleransi hold trading riil adalah <b>${maxHoldMins} menit</b>.</small>`;
  } else if (sim.outcome === 'MISSED_TP') {
    outcomeClass = 'missed';
    outcomeTitle = `💸 Peluang Profit Terlewat (${layersFilled}/${totalLayers} Layer)`;
    bannerClass = 'missed';
    bannerText = `<b>💸 Peluang Profit Terlewat! (Kena TP Cepat di Menit ke-${sim.durationMinutes || 1})</b><br>
    Posisi hipotetis menyerap <b>${layersFilled}/${totalLayers} layer jaring</b> dan langsung berbalik arah menyentuh <b>Target Take Profit</b> ($${formatCryptoPrice(sim.targetTpPrice)}) dalam waktu <b>${sim.durationMinutes || 1} menit</b>.<br>
    Jika dieksekusi, trade ini akan menghasilkan profit <b>+$${missedUsdt} USDT (+${Math.abs(pnl).toFixed(2)}% ROE)</b> dari pergerakan harga <b>${priceMoveStr}</b> dengan leverage <b>${lev}x</b>.<br>
    ${sim.isBepTriggered ? '<div style="color: #64d2ff; font-size: 11px; margin-top: 4px;">🛡️ BEP Defense aktif pada layer ini (target disesuaikan ke +0.20% buffer).</div>' : ''}
    <small style="color: var(--text-muted); font-size: 11px;">ℹ️ Sama seperti trading riil, saat target TP tercapai, posisi otomatis ditutup sukses seketika (tidak perlu ditahan hingga batas maksimal <b>${maxHoldMins} menit</b>).</small>`;
  } else if (sim.outcome === 'TIMEOUT') {
    outcomeClass = 'timeout';
    outcomeTitle = `⏱️ Batas Waktu Tercapai (${layersFilled}/${totalLayers} Layer)`;
    bannerClass = 'timeout';
    bannerText = `<b>⏱️ Pemantauan Selesai (${maxHoldMins} Menit Penuh) Tanpa Kena TP/SL</b><br>
    Selama durasi pengamatan maksimal (<b>${maxHoldMins} menit</b>), harga bergerak konsolidasi setelah mengisi <b>${layersFilled}/${totalLayers} layer jaring</b> tanpa menyentuh TP maupun SL. Estimasi PnL mengambang di akhir pengamatan adalah <b>${realPnlStr} (${pnlStr})</b> dari pergerakan harga <b>${priceMoveStr}</b>.`;
  } else {
    bannerText = `<b>⏳ Simulasi Jaring Real-Time Sedang Berlangsung</b><br>
    Sedang memantau pergerakan harga live Binance secara real-time (Berjalan: <b>${sim.durationMinutes || 0} / ${maxHoldMins} menit</b> | <b>${layersFilled}/${totalLayers} layer terisi</b>). PnL mengambang saat ini: <b>${realPnlStr} (${pnlStr})</b>.`;
  }

  if (titleEl) titleEl.innerText = `🔬 Simulasi Koin Ditolak: ${s.symbol}`;
  if (badgeEl) {
    badgeEl.className = `badge-sim-outcome ${outcomeClass}`;
    badgeEl.innerText = `${outcomeTitle} (${pnlStr})`;
  }

  const entry = Number(sim.hypotheticalEntryPrice || 0);
  const tp = Number(sim.targetTpPrice || 0);
  const sl = Number(sim.hardSlPrice || 0);
  const high = Number(sim.highestPrice || 0);
  const low = Number(sim.lowestPrice || 0);
  const highDiff = Number(sim.highestDiffPct || 0);
  const lowDiff = Number(sim.lowestDiffPct || 0);
  const highSign = highDiff >= 0 ? '+' : '';
  const lowSign = lowDiff >= 0 ? '+' : '';

  const isAntiMartingaleSim = params.strategy === 'WICK_SNIPER_ANTI_MARTINGALE' || (isLong && Array.isArray(sim?.plannedLayers) && sim.plannedLayers.length > 0);
  const tpParam = (isLong && !isAntiMartingaleSim)
    ? params.momentumLongTakeProfitPct ?? params.takeProfitPct ?? '-'
    : params.takeProfitPct ?? '-';
  const slParam = (isLong && !isAntiMartingaleSim)
    ? params.momentumLongStopLossPct ?? params.hardStopLossPct ?? '-'
    : params.hardStopLossPct ?? '-';

  bodyEl.innerHTML = `
    <div class="sim-insight-banner ${bannerClass}">
      <div>${bannerText}</div>
    </div>

    <div style="background: rgba(0,0,0,0.25); border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 12px; margin-bottom: 16px;">
      <div style="font-size: 11px; color: var(--text-muted); font-weight: 700; text-transform: uppercase; margin-bottom: 4px;">Alasan Koin Ditolak / Dilewati:</div>
      <div style="font-size: 12.5px; color: #ffb84d; font-weight: 600; line-height: 1.45;">${escapeHtml(s.skipReason || 'Filter Proteksi')}</div>
      <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">Lonjakan terdeteksi: <b>+${Number(s.surgePct || 0).toFixed(2)}%</b> dalam ${s.lookbackSeconds || 5}s pada ${formatDateTime(s.timestamp, true)}</div>
    </div>

    ${renderSpikeFilterAuditHtml(s)}

    <div class="td-section-title">📊 Parameter & Model Jaring Simulasi</div>
    <div class="td-post-exit-grid" style="margin-bottom: 16px;">
      <div class="td-pe-stat">
        <div class="pe-label">Jaring Grid Terisi</div>
        <div class="pe-val" style="color: var(--color-cyan); font-weight: 700;">${layersFilled} / ${totalLayers} Layer</div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Harga Rata-Rata Entry</div>
        <div class="pe-val" style="color: var(--color-cyan);">$${formatCryptoPrice(avgPrice)}</div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Modal Margin Terpakai</div>
        <div class="pe-val" style="color: var(--text-main); font-weight: 600;">$${simMargin} USDT</div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Target Take Profit</div>
        <div class="pe-val" style="color: var(--color-green);">
          $${formatCryptoPrice(tp)}
          <small class="pe-diff" style="color: var(--color-green);">(${sim.isBepTriggered ? 'BEP +0.2%' : `${tpParam}%`})</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Batas Hard Stop Loss</div>
        <div class="pe-val" style="color: var(--color-red);">
          $${formatCryptoPrice(sl)}
          <small class="pe-diff" style="color: var(--color-red);">(${slParam}%)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Pergerakan Harga Hipotetis</div>
        <div class="pe-val" style="color: ${rawPriceMove >= 0 ? (isLong ? 'var(--color-green)' : 'var(--color-red)') : (isLong ? 'var(--color-red)' : 'var(--color-green)')}; font-weight: 700;">
          ${priceMoveStr} <small style="font-size: 11px; color: var(--text-muted);">(Tanpa Lev)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Hasil Simulasi ROE (${lev}x)</div>
        <div class="pe-val" style="color: ${pnl >= 0 ? 'var(--color-green)' : 'var(--color-red)'}; font-weight: 700;">
          ${pnlStr}
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">${sim.outcome === 'SAVED_SL' ? 'Modal Terselamatkan' : (sim.outcome === 'MISSED_TP' ? 'Profit Terlewat' : 'Estimasi PnL Nominal')}</div>
        <div class="pe-val" style="color: ${sim.outcome === 'SAVED_SL' || realPnlVal >= 0 ? 'var(--color-green)' : 'var(--color-red)'}; font-weight: 700;">
          ${sim.outcome === 'SAVED_SL' ? `+$${savedUsdt} USDT` : (realPnlVal >= 0 ? `+$${missedUsdt} USDT` : `-$${Math.abs(realPnlVal).toFixed(2)} USDT`)}
          <small style="font-size: 10px; display: block; color: var(--text-muted); font-weight: normal;">
            ${sim.outcome === 'SAVED_SL' ? `(Cegah rugi -$${savedUsdt})` : `(${lev}x margin $${simMargin})`}
          </small>
        </div>
      </div>
    </div>

    <div class="td-section-title">⏱️ Ekstrem Pergerakan Harga Pasca-Penolakan</div>
    <div class="td-post-exit-grid">
      <div class="td-pe-stat">
        <div class="pe-label">${isLong ? 'Puncak Tertinggi (MFE / Kenaikan)' : 'Puncak Tertinggi (MAE / Pompa)'}</div>
        <div class="pe-val" style="color: ${isLong ? (highDiff > 0 ? 'var(--color-green)' : 'var(--text-main)') : (highDiff > 0 ? 'var(--color-gold)' : 'var(--text-main)')};">
          $${formatCryptoPrice(high)}
          <small class="pe-diff" style="color: ${isLong ? (highDiff > 0 ? 'var(--color-green)' : 'var(--text-muted)') : (highDiff > 0 ? 'var(--color-red)' : 'var(--text-muted)')};">(${highSign}${highDiff.toFixed(2)}%)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">${isLong ? 'Penurunan Terdalam (MAE / Koreksi)' : 'Penurunan Terdalam (MFE / Reversal)'}</div>
        <div class="pe-val" style="color: ${isLong ? (lowDiff < 0 ? 'var(--color-red)' : 'var(--text-main)') : (lowDiff < 0 ? 'var(--color-green)' : 'var(--text-main)')};">
          $${formatCryptoPrice(low)}
          <small class="pe-diff" style="color: ${isLong ? (lowDiff < 0 ? 'var(--color-red)' : 'var(--text-muted)') : (lowDiff < 0 ? 'var(--color-green)' : 'var(--text-muted)')};">(${lowSign}${lowDiff.toFixed(2)}%)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Waktu Selesai (Ke Target)</div>
        <div class="pe-val" style="font-size: 13px; color: var(--color-cyan);">
          ${sim.durationMinutes || 0} Menit
          <small class="pe-diff" style="color: var(--text-muted);">(Maks ${maxHoldMins}m)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Batas Waktu Pengamatan</div>
        <div class="pe-val" style="font-size: 13px; color: var(--text-main);">
          ${maxHoldMins} Menit <small style="font-size: 10px; color: var(--text-muted);">(Max Hold)</small>
        </div>
      </div>
      <div class="td-pe-stat">
        <div class="pe-label">Status Evaluasi</div>
        <div class="pe-val" style="font-size: 12px; color: ${sim.isComplete ? 'var(--color-green)' : 'var(--color-gold)'};">
          ${sim.isComplete ? '✅ Selesai' : '⏳ Berjalan'}
        </div>
      </div>
    </div>
  `;

  modal.classList.add('open');
}

function closeSpikeSimModal() {
  const modal = document.getElementById('spike-sim-modal');
  if (modal) modal.classList.remove('open');
}

function renderClosedTradesTable(trades) {
  recentClosedTrades = trades || [];
  const tbody = document.getElementById('closed-trades-body');
  if (!trades || trades.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">Belum ada trade yang ditutup.</td></tr>`;
    return;
  }

  tbody.innerHTML = trades
    .slice(0, 25)
    .map((t, idx) => {
      const realizedPnl = Number(t.realizedPnl || 0);
      const pnlPct = Number(t.pnlPct || 0);
      const isWin = realizedPnl >= 0;
      const pnlColor = isWin ? 'text-green' : 'text-red';
      const sign = isWin ? '+' : '';
      const explicitTradeStrat = t.strategyType || t.paramsSnapshot?.strategy;
      const isSmTrade = explicitTradeStrat === 'SMART_MONEY' || (!explicitTradeStrat && (!!t.smartMoneyFlowStatus || !!t.paramsSnapshot?.whaleAvgEntry || !!t.paramsSnapshot?.whaleShortRatio || !!t.paramsSnapshot?.whaleLongRatio));
      const tradeDriver = t.paramsSnapshot?.signalDriver || 'SMART_TRADER';
      const isExhaustionTrade = t.strategyType === 'EXHAUSTION_SNIPER' || t.paramsSnapshot?.strategy === 'EXHAUSTION_SNIPER' || t.paramsSnapshot?.isExhaustion || t.isExhaustion || (t.entryReason && t.entryReason.includes('Exhaustion'));
      const isAntiMartingaleTrade = t.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' || t.paramsSnapshot?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE';
      const stratBadge = isSmTrade
        ? (tradeDriver === 'SMART_TRADER'
            ? `<span class="badge-tag" style="background: rgba(192, 132, 252, 0.15); border: 1px solid rgba(192, 132, 252, 0.4); color: #c084fc; font-size: 9.5px; padding: 1px 5px; margin-left: 4px; font-weight: 600;" title="Strategi Smart Trader Flow">🧠 ST</span>`
            : tradeDriver === 'DUAL_CONFLUENCE'
            ? `<span class="badge-tag" style="background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; font-size: 9.5px; padding: 1px 5px; margin-left: 4px; font-weight: 600;" title="Strategi Dual Confluence">🎯 DC</span>`
            : `<span class="badge-tag" style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.4); color: #c084fc; font-size: 9.5px; padding: 1px 5px; margin-left: 4px; font-weight: 600;" title="Strategi Whale Flow">🐋 SM</span>`)
        : isExhaustionTrade
        ? `<span class="badge-tag" style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.4); color: #f59e0b; font-size: 9.5px; padding: 1px 5px; margin-left: 4px; font-weight: 600;" title="Top Gainer Exhaustion Reversal (Bypass RSI)">🎯 EXHAUST</span>`
        : isAntiMartingaleTrade
        ? `<span class="badge-tag" style="background: rgba(46, 213, 115, 0.15); border: 1px solid rgba(46, 213, 115, 0.45); color: #2ed573; font-size: 9.5px; padding: 1px 5px; margin-left: 4px; font-weight: 600;" title="Wick Sniper Anti-Martingale (Pyramiding LONG)">🚀 ANTI-M</span>`
        : '';
      const layerBadge = t.layersFilled
        ? `<span class="tag-counter" style="font-size: 9.5px; padding: 1px 5px; margin-left: 4px;" title="Layer yang terserap">L#${t.layersFilled}</span>`
        : '';

      const feeNum = t.fee !== undefined && t.fee !== null ? Number(t.fee) : null;
      const grossPnlNum = t.grossPnl !== undefined && t.grossPnl !== null ? Number(t.grossPnl) : null;

      const feeIndicator = (feeNum && feeNum > 0)
        ? `<br><span style="font-size: 10px; color: var(--color-text-muted);" title="Gross PnL: ${grossPnlNum !== null ? (grossPnlNum >= 0 ? '+' : '') + '$' + grossPnlNum.toFixed(2) : '-'} | Fee: -$${feeNum.toFixed(3)}">Fee: -$${feeNum.toFixed(3)}</span>`
        : '';

      const safeTradeId = t.id ? String(t.id).replace(/'/g, "\\'") : '';

      const rowSide = (t.side || t.paramsSnapshot?.side || 'SHORT').toUpperCase();
      const chg24Val = t.priceChange24hPct ?? t.marketSnapshot?.priceChange24hPct ?? t.paramsSnapshot?.priceChange24hPct;
      let chg24hBadge = '';
      if (chg24Val !== undefined && chg24Val !== null) {
        const isUp = Number(chg24Val) >= 0;
        const chgColor = isUp ? '#30d158' : '#ff453a';
        const chgBg = isUp ? 'rgba(48, 209, 88, 0.15)' : 'rgba(255, 69, 58, 0.15)';
        const chgBorder = isUp ? 'rgba(48, 209, 88, 0.35)' : 'rgba(255, 69, 58, 0.35)';
        const chgSign = isUp ? '+' : '';
        chg24hBadge = `<span class="badge-tag" style="font-size: 9.5px; padding: 1px 6px; margin-left: 3px; font-weight: 600; background: ${chgBg}; color: ${chgColor}; border: 1px solid ${chgBorder}; border-radius: 4px;" title="Perubahan Harga 24 Jam saat Entry: ${chgSign}${Number(chg24Val).toFixed(2)}%">24h ${chgSign}${Number(chg24Val).toFixed(1)}%</span>`;
      }

      const rowBtc = t.btcTrendStatus || t.paramsSnapshot?.btcTrendStatus;
      let btcBadge = '';
      if (rowBtc && rowBtc.trend) {
        const isBtcBull = rowBtc.trend === 'BULLISH';
        const isBtcBear = rowBtc.trend === 'BEARISH';
        const btcColor = isBtcBull ? '#30d158' : isBtcBear ? '#ff453a' : '#ffd60a';
        const btcBg = isBtcBull ? 'rgba(48, 209, 88, 0.15)' : isBtcBear ? 'rgba(255, 69, 58, 0.15)' : 'rgba(255, 214, 10, 0.15)';
        const btcBorder = isBtcBull ? 'rgba(48, 209, 88, 0.35)' : isBtcBear ? 'rgba(255, 69, 58, 0.35)' : 'rgba(255, 214, 10, 0.35)';
        const btcArrow = isBtcBull ? '▲' : isBtcBear ? '▼' : '◆';
        const btcLabel = isBtcBull ? 'Bullish' : isBtcBear ? 'Bearish' : 'Sideways';
        const btcPrice = Number(rowBtc.btcPrice || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
        const btcEma = Number(rowBtc.ema || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
        const btcTf = rowBtc.timeframe || '1h';
        const btcPeriod = rowBtc.period || 50;
        const btcDiff = rowBtc.diffPct !== undefined ? ` (${rowBtc.diffPct >= 0 ? '+' : ''}${Number(rowBtc.diffPct).toFixed(2)}%)` : '';
        const candleDeltaShort = formatBtcCandleDelta(rowBtc, false);
        const candleDeltaFull = formatBtcCandleDelta(rowBtc, true);
        const candleBadgeText = candleDeltaShort ? ` · 1c ${candleDeltaShort}` : '';
        const tooltip = `Kondisi Macro BTC saat Entry: ${btcLabel} (${btcArrow}) | Harga: $${btcPrice} vs EMA${btcPeriod}: $${btcEma} (TF ${btcTf})${btcDiff}${candleDeltaFull ? ` | ${candleDeltaFull}` : ''}`;
        btcBadge = `<span class="badge-tag" style="font-size: 9.5px; padding: 1px 6px; margin-left: 3px; font-weight: 600; background: ${btcBg}; color: ${btcColor}; border: 1px solid ${btcBorder}; border-radius: 4px;" title="${escapeHtml(tooltip)}">BTC ${btcArrow} ${btcLabel} (${btcTf})${candleBadgeText}</span>`;
      } else if (t.paramsSnapshot?.btcCondition) {
        const cond = t.paramsSnapshot.btcCondition;
        const isBtcBull = cond.includes('BULLISH');
        const isBtcBear = cond.includes('BEARISH');
        const btcColor = isBtcBull ? '#30d158' : isBtcBear ? '#ff453a' : '#ffd60a';
        const btcBg = isBtcBull ? 'rgba(48, 209, 88, 0.15)' : isBtcBear ? 'rgba(255, 69, 58, 0.15)' : 'rgba(255, 214, 10, 0.15)';
        const btcBorder = isBtcBull ? 'rgba(48, 209, 88, 0.35)' : isBtcBear ? 'rgba(255, 69, 58, 0.35)' : 'rgba(255, 214, 10, 0.35)';
        const btcLabel = isBtcBull ? 'Bullish' : isBtcBear ? 'Bearish' : 'Sideways';
        const btcArrow = isBtcBull ? '▲' : isBtcBear ? '▼' : '◆';
        btcBadge = `<span class="badge-tag" style="font-size: 9.5px; padding: 1px 6px; margin-left: 3px; font-weight: 600; background: ${btcBg}; color: ${btcColor}; border: 1px solid ${btcBorder}; border-radius: 4px;" title="${escapeHtml(cond)}">BTC ${btcArrow} ${btcLabel} (1h)</span>`;
      }

      return `
        <tr class="clickable-trade-row" onclick="openTradeDetailModal('${safeTradeId}', ${idx})" title="Klik untuk melihat rincian trade & perbandingan parameter" style="cursor: pointer;">
          <td>${formatDateTime(t.timestamp || t.closedAt, true)}</td>
          <td><b>${t.symbol}</b> <span class="badge-side ${rowSide === 'LONG' ? 'long' : 'short'}">${rowSide}</span> ${stratBadge} ${chg24hBadge} ${btcBadge} ${layerBadge}</td>
          <td><span class="text-cyan font-mono"><b>$${Number(t.marginUsed || 0).toFixed(2)}</b></span></td>
          <td>
            <div>$${formatCryptoPrice(t.entryPrice)} ➜ $${formatCryptoPrice(t.exitPrice)}</div>
            ${(t.highestPrice || t.lowestPrice || t.paramsSnapshot?.highestPrice || t.paramsSnapshot?.lowestPrice) ? `
              <div style="font-size: 10px; color: #94a3b8; margin-top: 2px;" title="Rentang harga selama trade (ATH / ATL)">
                ▲ <span style="color: ${rowSide === 'LONG' ? '#30d158' : '#ff453a'}; font-weight: 600;">$${formatCryptoPrice(t.highestPrice || t.paramsSnapshot?.highestPrice || t.entryPrice)}</span>
                • ▼ <span style="color: ${rowSide === 'LONG' ? '#ff453a' : '#30d158'}; font-weight: 600;">$${formatCryptoPrice(t.lowestPrice || t.paramsSnapshot?.lowestPrice || t.entryPrice)}</span>
              </div>
            ` : ''}
          </td>
          <td><b>${formatDurationHms(t.durationSeconds)}</b></td>
          <td class="${pnlColor}"><b>${sign}$${realizedPnl.toFixed(2)} (${sign}${pnlPct.toFixed(1)}%)</b>${feeIndicator}</td>
          <td>
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
              <small class="${t.exitReason === 'HARD_STOP_LOSS' || (t.exitReason === 'TREND_SHIFT_EXIT' && Number(t.realizedPnl || 0) < 0) ? 'text-red' : t.exitReason === 'FEE_LOSS_EXIT' ? 'text-gold' : 'text-green'}"><b>${
                t.exitReason === 'TAKE_PROFIT' ? '🎯 TP' :
                t.exitReason === 'TRAILING_TP' ? '📈 Trailing TP' :
                t.exitReason === 'LADDER_TP' ? '🪜 Ladder TP' : t.exitReason === 'LADDER_BEP' ? '🪜 Ladder BEP' : t.exitReason === 'BEP_DEFENSE' ? '🛡️ BEP Defense' :
                t.exitReason === 'TOTAL_PROFIT_TARGET' ? '🎯 Portfolio TP' :
                t.exitReason === 'TREND_SHIFT_EXIT' ? (Number(t.realizedPnl || 0) >= 0 ? '🔄 Trend Shift TP' : '🚨 Macro Cut-Loss') :
                t.exitReason === 'HARD_STOP_LOSS' ? '🛑 Hard SL' :
                t.exitReason === 'FEE_LOSS_EXIT' ? '💸 TP Minus Fee' :
                t.exitReason === 'TIME_LIMIT_EXIT' ? '⏰ Batas Waktu' :
                t.exitReason === 'EARLY_MOMENTUM_EXIT' ? '⚠️ Early Momentum' :
                t.exitReason === 'MANUAL_CLOSE' ? '⚡ Manual' :
                (t.exitReason || '-')
              }</b></small>
              <button type="button" class="btn btn-xs" onclick="event.stopPropagation(); openTradeDetailModal('${safeTradeId}', ${idx})" style="font-size: 10px; padding: 2px 7px; cursor: pointer; touch-action: manipulation;">🔍 Detail</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderPostExitSnapshotHtml(t) {
  const snap = t.postExit30m;
  const tradeSide = (t.side || t.paramsSnapshot?.side || 'SHORT').toUpperCase();
  const isLong = tradeSide === 'LONG';

  if (!snap) {
    return `
      <div class="td-post-exit-box">
        <div class="td-post-exit-header">
          <div class="td-post-exit-title">
            ⏱️ Snapshot Harga Pasca-Exit (Jendela 30 Menit)
            <span class="badge-side ${isLong ? 'long' : 'short'}" style="font-size: 10px; margin-left: 6px;">${tradeSide}</span>
          </div>
          <span class="badge-post-status tracking">⏳ Mengambil Data Binance...</span>
        </div>
        <div style="font-size: 11px; color: var(--text-muted); font-style: italic;">
          Sedang mengambil data pergerakan 30 candle 1-menit dari Binance Futures...
        </div>
      </div>
    `;
  }

  const isComplete = !!snap.isComplete;
  const minutes = snap.minutesTracked || 0;
  const high = Number(snap.highestPrice || 0);
  const low = Number(snap.lowestPrice || 0);
  const highDiff = Number(snap.highestDiffPct || 0);
  const lowDiff = Number(snap.lowestDiffPct || 0);

  const highSign = highDiff >= 0 ? '+' : '';
  const lowSign = lowDiff >= 0 ? '+' : '';

  let insightText = '';
  if (isLong) {
    if (highDiff >= 1.0 && lowDiff <= -1.5) {
      insightText = `⚡ <b>Volatilitas Dua Arah</b>: Pasca-exit, harga sempat melambung <b>${highSign}${highDiff.toFixed(2)}%</b> ($${formatCryptoPrice(high)}) lalu anjlok hingga <b>${lowSign}${lowDiff.toFixed(2)}%</b> ($${formatCryptoPrice(low)}). Keputusan exit berhasil mengamankan profit sebelum dump!`;
    } else if (highDiff >= 1.0) {
      insightText = `📈 <b>MFE (Favorable)</b>: Pasca-exit, harga sempat melonjak hingga <b>${highSign}${highDiff.toFixed(2)}%</b> ($${formatCryptoPrice(high)}). Terdapat peluang profit lebih jika TP diperlebar.`;
    } else if (lowDiff <= -1.5) {
      insightText = `🛡️ <b>MAE (Adverse)</b>: Pasca-exit, harga sempat anjlok hingga <b>${lowSign}${lowDiff.toFixed(2)}%</b> ($${formatCryptoPrice(low)}). Keputusan exit berhasil menyelamatkan modal dari floating loss lebih dalam!`;
    } else {
      insightText = `⚖️ Pasca-exit, harga bergerak dalam rentang wajar (High: ${highSign}${highDiff.toFixed(2)}%, Low: ${lowSign}${lowDiff.toFixed(2)}%) di sekitar harga exit.`;
    }
  } else {
    if (lowDiff <= -1.0 && highDiff >= 1.5) {
      insightText = `⚡ <b>Volatilitas Dua Arah</b>: Pasca-exit, harga sempat turun <b>${lowSign}${lowDiff.toFixed(2)}%</b> ($${formatCryptoPrice(low)}) lalu melonjak hingga <b>${highSign}${highDiff.toFixed(2)}%</b> ($${formatCryptoPrice(high)}). Keputusan exit berhasil mengamankan modal sebelum pompa berikutnya!`;
    } else if (lowDiff <= -1.0) {
      insightText = `📉 <b>MFE (Favorable)</b>: Pasca-exit, harga sempat turun hingga <b>${lowSign}${lowDiff.toFixed(2)}%</b> ($${formatCryptoPrice(low)}). Terdapat peluang profit lebih jika TP diperlebar.`;
    } else if (highDiff >= 1.5) {
      insightText = `🛡️ <b>MAE (Adverse)</b>: Pasca-exit, harga sempat melonjak <b>${highSign}${highDiff.toFixed(2)}%</b> ($${formatCryptoPrice(high)}). Keputusan exit berhasil menyelamatkan modal dari floating loss lebih dalam!`;
    } else {
      insightText = `⚖️ Pasca-exit, harga bergerak dalam rentang wajar (High: ${highSign}${highDiff.toFixed(2)}%, Low: ${lowSign}${lowDiff.toFixed(2)}%) di sekitar harga exit.`;
    }
  }

  const highStatLabel = isLong ? 'Harga Tertinggi (Peak High • Favorable MFE)' : 'Harga Tertinggi (Peak High • Adverse MAE)';
  const highStatValColor = isLong
    ? (highDiff > 0 ? 'var(--color-green)' : 'var(--text-main)')
    : (highDiff > 0 ? 'var(--color-gold)' : 'var(--text-main)');
  const highStatDiffColor = isLong
    ? (highDiff > 0 ? 'var(--color-green)' : 'var(--text-muted)')
    : (highDiff > 0 ? 'var(--color-red)' : 'var(--text-muted)');

  const lowStatLabel = isLong ? 'Harga Terendah (Deep Low • Adverse MAE)' : 'Harga Terendah (Deep Low • Favorable MFE)';
  const lowStatValColor = isLong
    ? (lowDiff < 0 ? 'var(--color-red)' : 'var(--text-main)')
    : (lowDiff < 0 ? 'var(--color-green)' : 'var(--text-main)');
  const lowStatDiffColor = isLong
    ? (lowDiff < 0 ? 'var(--color-red)' : 'var(--text-muted)')
    : (lowDiff < 0 ? 'var(--color-green)' : 'var(--text-muted)');

  return `
    <div class="td-post-exit-box">
      <div class="td-post-exit-header">
        <div class="td-post-exit-title">
          ⏱️ Snapshot Harga Pasca-Exit (Jendela 30 Menit)
          <span class="badge-side ${isLong ? 'long' : 'short'}" style="font-size: 10px; margin-left: 6px;">${tradeSide}</span>
        </div>
        <span class="badge-post-status ${isComplete ? 'complete' : 'tracking'}">
          ${isComplete ? '✅ Pemantauan 30m Selesai' : `⏳ Sedang Berjalan (${minutes} / 30 Menit)`}
        </span>
      </div>
      <div class="td-post-exit-grid">
        <div class="td-pe-stat">
          <div class="pe-label">${highStatLabel}</div>
          <div class="pe-val" style="color: ${highStatValColor};">
            $${formatCryptoPrice(high)}
            <small class="pe-diff" style="color: ${highStatDiffColor};">(${highSign}${highDiff.toFixed(2)}%)</small>
          </div>
        </div>
        <div class="td-pe-stat">
          <div class="pe-label">${lowStatLabel}</div>
          <div class="pe-val" style="color: ${lowStatValColor};">
            $${formatCryptoPrice(low)}
            <small class="pe-diff" style="color: ${lowStatDiffColor};">(${lowSign}${lowDiff.toFixed(2)}%)</small>
          </div>
        </div>
        <div class="td-pe-stat">
          <div class="pe-label">Jendela Pengamatan</div>
          <div class="pe-val" style="font-size: 12px; color: var(--color-cyan);">
            ${minutes} Menit Candle 1m
          </div>
        </div>
        <div class="td-pe-insight">
          ${insightText}
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// DAILY PERFORMANCE SNAPSHOTS (00:00 WIB RECAP)
// ============================================================================
let currentDailySnapshots = [];

async function fetchDailySnapshots() {
  try {
    const res = await authFetch('/api/daily-snapshots?limit=30&_t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.success && Array.isArray(data.snapshots)) {
      currentDailySnapshots = data.snapshots;
      renderDailySnapshotsTable(currentDailySnapshots);
    }
  } catch (err) {
    console.warn('[Snapshot] Gagal fetch snapshot harian:', err);
  }
}

function renderDailySnapshotsTable(snapshots) {
  currentDailySnapshots = snapshots || [];
  renderEquityCurveAndCalendar(currentDailySnapshots);
  const tbody = document.getElementById('daily-snapshots-body');
  const tag = document.getElementById('snapshot-count-tag');
  if (tag) {
    tag.textContent = `${currentDailySnapshots.length} Hari`;
  }
  if (!tbody) return;

  if (!snapshots || snapshots.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center text-muted">Belum ada snapshot kinerja harian. Snapshot dicatat otomatis tiap 00:00 WIB atau klik "⚡ Ambil Snapshot".</td></tr>`;
    return;
  }

  tbody.innerHTML = snapshots
    .map((s) => {
      const pnl = Number(s.dailyPnl || 0);
      const isWin = pnl >= 0;
      const pnlColor = isWin ? 'text-green' : 'text-red';
      const sign = isWin ? '+' : '';
      const pnlPct = Number(s.dailyPnlPct || 0);
      const pctSign = pnlPct >= 0 ? '+' : '';

      const modeBadge = s.tradingMode === 'LIVE'
        ? `<span class="badge-tag" style="background: rgba(48, 209, 88, 0.15); border: 1px solid rgba(48, 209, 88, 0.4); color: #30d158; font-size: 9.5px; padding: 2px 6px; font-weight: 700; border-radius: 4px;">🟢 LIVE</span>`
        : `<span class="badge-tag" style="background: rgba(100, 210, 255, 0.15); border: 1px solid rgba(100, 210, 255, 0.4); color: #64d2ff; font-size: 9.5px; padding: 2px 6px; font-weight: 700; border-radius: 4px;">🧪 PAPER</span>`;

      const cumPnl = Number(s.cumulativePnl || 0);
      const isCumWin = cumPnl >= 0;
      const cumColor = isCumWin ? 'text-green' : 'text-red';
      const cumSign = isCumWin ? '+' : '';

      let bestWorstHtml = '-';
      if (s.bestTradeSymbol || s.worstTradeSymbol) {
        const bestText = s.bestTradeSymbol
          ? `<span class="text-green" style="font-size: 11px; font-weight: 600;">🌟 ${s.bestTradeSymbol} (+$${Number(s.bestTradePnl || 0).toFixed(2)})</span>`
          : '';
        const worstText = s.worstTradeSymbol
          ? `<span class="text-red" style="font-size: 11px; font-weight: 600;">🥀 ${s.worstTradeSymbol} ($${Number(s.worstTradePnl || 0).toFixed(2)})</span>`
          : '';
        bestWorstHtml = [bestText, worstText].filter(Boolean).join('<br>');
      }

      // Tooltip breakdown strategi
      let stratBreakdown = '';
      if (s.strategyBreakdown) {
        const sb = s.strategyBreakdown;
        stratBreakdown = `title="Wick Sniper: ${sb.wickSniperTrades || 0} trade ($${(sb.wickSniperPnl || 0).toFixed(2)}) | Smart Money: ${sb.smartMoneyTrades || 0} trade ($${(sb.smartMoneyPnl || 0).toFixed(2)}) | Momentum Long: ${sb.momentumLongTrades || 0} trade ($${(sb.momentumLongPnl || 0).toFixed(2)})"`;
      }

      const totalFee = Number(s.totalFee || 0);
      const grossPnl = Number(s.grossPnl || 0);

      return `
        <tr>
          <td>
            <div style="font-weight: 600; color: var(--color-text-main); font-family: monospace; font-size: 12.5px;">
              📅 ${s.date}
            </div>
            <span style="font-size: 10px; color: var(--color-text-muted);">WIB (00:00 Rollover)</span>
          </td>
          <td>${modeBadge}</td>
          <td>
            <div style="font-weight: 700; color: var(--color-text-main); font-family: monospace;">
              $${Number(s.endingBalance || 0).toFixed(2)}
            </div>
            ${s.startBalance ? `<span style="font-size: 10px; color: var(--color-text-muted);">Awal: $${Number(s.startBalance).toFixed(2)}</span>` : ''}
          </td>
          <td>
            <div class="${pnlColor}" style="font-weight: 700; font-size: 13px; font-family: monospace;">
              ${sign}$${pnl.toFixed(2)}
            </div>
            <span class="${pnlColor}" style="font-size: 10.5px; font-weight: 600;">(${pctSign}${pnlPct.toFixed(2)}%)</span>
          </td>
          <td>
            <div style="font-weight: 700; font-size: 12.5px; color: ${s.winRate >= 70 ? '#30d158' : s.winRate >= 50 ? '#ffd60a' : '#ff453a'};">
              ${Number(s.winRate || 0).toFixed(1)}%
            </div>
            <span style="font-size: 10px; color: var(--color-text-muted);">${s.winCount || 0}W / ${s.lossCount || 0}L</span>
          </td>
          <td>
            <span class="tag-counter" style="font-size: 11px; padding: 2px 7px; cursor: help;" ${stratBreakdown}>
              ${s.totalTrades || 0} Trade
            </span>
          </td>
          <td>
            <div style="font-size: 11.5px; color: var(--color-text-muted); font-family: monospace;" title="Gross PnL: ${grossPnl >= 0 ? '+' : ''}$${grossPnl.toFixed(2)}">
              $${totalFee.toFixed(3)}
            </div>
          </td>
          <td>${bestWorstHtml}</td>
          <td>
            <div class="${cumColor}" style="font-weight: 700; font-family: monospace; font-size: 12.5px;">
              ${cumSign}$${cumPnl.toFixed(2)}
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

async function triggerManualDailySnapshot() {
  const btn = document.getElementById('btn-trigger-snapshot');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ Merekam...';
  }
  try {
    const res = await authFetch('/api/daily-snapshots/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (data && data.success) {
      if (typeof showToast === 'function') {
        showToast('Snapshot harian berhasil diperbarui!', 'success');
      } else {
        alert(data.message || 'Snapshot harian berhasil diperbarui!');
      }
      await fetchDailySnapshots();
    } else {
      alert('Gagal mengambil snapshot: ' + (data?.message || 'Unknown error'));
    }
  } catch (err) {
    alert('Error trigger snapshot: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '⚡ Ambil Snapshot';
    }
  }
}

// ============================================================================
// EQUITY CURVE & PNL CALENDAR (FEATURE 1)
// ============================================================================
function renderEquityCurveAndCalendar(snapshots) {
  const currentBalEl = document.getElementById('equity-current-val');
  const growthTag = document.getElementById('equity-total-growth');
  const svgWrap = document.getElementById('equity-svg-wrapper');
  const calGrid = document.getElementById('pnl-calendar-grid');

  if (!snapshots || snapshots.length === 0) {
    const bal = currentStatus
      ? (currentStatus.tradingMode === 'LIVE' ? (currentStatus.realBalance || currentStatus.liveAvailableBalance) : currentStatus.virtualBalance) || 0
      : 0;
    if (currentBalEl) {
      currentBalEl.textContent = `$${bal.toFixed(2)} USDT`;
      currentBalEl.style.color = '#30d158';
    }
    if (growthTag) {
      growthTag.textContent = '+0.00%';
      growthTag.style.color = 'var(--color-text-muted, #8e8e93)';
    }
    if (svgWrap) {
      svgWrap.innerHTML = `
        <div style="height: 140px; display: flex; align-items: center; justify-content: center; color: var(--color-text-muted); font-size: 12px;">
          📊 Belum cukup data snapshot harian untuk membuat grafik kurva modal.
        </div>`;
    }
    if (calGrid) {
      calGrid.innerHTML = `<div class="text-muted" style="font-size: 12px;">Belum ada rekap harian.</div>`;
    }
    return;
  }

  // Sort kronologis (paling lampau ke paling baru)
  const chronSnapshots = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));

  const latest = chronSnapshots[chronSnapshots.length - 1];
  const earliest = chronSnapshots[0];
  const initialBase = earliest.startBalance || earliest.endingBalance || 500;
  const currentBal = latest.endingBalance || initialBase;
  const growthUsdt = currentBal - initialBase;
  const growthPct = initialBase > 0 ? (growthUsdt / initialBase) * 100 : 0;

  if (currentBalEl) {
    currentBalEl.textContent = `$${currentBal.toFixed(2)} USDT`;
    currentBalEl.style.color = '#30d158';
  }
  if (growthTag) {
    const sign = growthUsdt >= 0 ? '+' : '';
    growthTag.textContent = `${sign}$${growthUsdt.toFixed(2)} (${sign}${growthPct.toFixed(2)}%)`;
    growthTag.style.color = growthUsdt >= 0 ? '#30d158' : '#ff453a';
  }

  // 1. RENDER PURE SVG EQUITY CURVE
  if (svgWrap) {
    const width = 800;
    const height = 160;
    const padding = { top: 20, right: 35, bottom: 30, left: 55 };

    const points = chronSnapshots.length === 1 && earliest.startBalance
      ? [
          { date: 'Awal', balance: earliest.startBalance, pnl: 0 },
          { date: earliest.date, balance: earliest.endingBalance, pnl: earliest.dailyPnl },
        ]
      : chronSnapshots.map((s) => ({ date: s.date, balance: s.endingBalance, pnl: s.dailyPnl }));

    const minBal = Math.min(...points.map((p) => p.balance));
    const maxBal = Math.max(...points.map((p) => p.balance));
    const balDiff = maxBal - minBal;
    const range = balDiff > 0 ? balDiff : (maxBal * 0.1 || 10);
    const yMin = Math.floor(minBal - range * 0.1);
    const yMax = Math.ceil(maxBal + range * 0.1);

    const getX = (idx) => padding.left + (idx / Math.max(1, points.length - 1)) * (width - padding.left - padding.right);
    const getY = (val) => height - padding.bottom - ((val - yMin) / Math.max(1, yMax - yMin)) * (height - padding.top - padding.bottom);

    let pathD = '';
    let areaD = '';
    points.forEach((pt, i) => {
      const x = getX(i);
      const y = getY(pt.balance);
      if (i === 0) {
        pathD += `M ${x} ${y}`;
        areaD += `M ${x} ${height - padding.bottom} L ${x} ${y}`;
      } else {
        pathD += ` L ${x} ${y}`;
        areaD += ` L ${x} ${y}`;
      }
    });
    const lastX = getX(points.length - 1);
    areaD += ` L ${lastX} ${height - padding.bottom} Z`;

    const gridCount = 3;
    let gridLinesSvg = '';
    for (let g = 0; g <= gridCount; g++) {
      const val = yMin + (g / gridCount) * (yMax - yMin);
      const y = getY(val);
      gridLinesSvg += `
        <line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" stroke="rgba(255, 255, 255, 0.08)" stroke-dasharray="3 3" />
        <text x="${padding.left - 8}" y="${y + 4}" fill="#8e8e93" font-size="10" font-family="monospace" text-anchor="end">$${val.toFixed(0)}</text>
      `;
    }

    let dotsSvg = '';
    points.forEach((pt, i) => {
      const x = getX(i);
      const y = getY(pt.balance);
      const isUp = pt.pnl >= 0;
      const dotColor = isUp ? '#30d158' : '#ff453a';
      dotsSvg += `
        <circle cx="${x}" cy="${y}" r="4" fill="${dotColor}" stroke="#1c1c1e" stroke-width="2">
          <title>${pt.date}: $${pt.balance.toFixed(2)} (${isUp ? '+' : ''}$${pt.pnl.toFixed(2)})</title>
        </circle>
        <text x="${x}" y="${height - 10}" fill="#8e8e93" font-size="10" text-anchor="middle" font-family="monospace">${pt.date.length > 5 ? pt.date.slice(5) : pt.date}</text>
      `;
    });

    svgWrap.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" style="width: 100%; height: 160px; display: block; overflow: visible;">
        <defs>
          <linearGradient id="equityGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#30d158" stop-opacity="0.30" />
            <stop offset="100%" stop-color="#30d158" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        ${gridLinesSvg}
        <path d="${areaD}" fill="url(#equityGrad)" />
        <path d="${pathD}" fill="none" stroke="#30d158" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        ${dotsSvg}
      </svg>
    `;
  }

  // 2. RENDER MINI PNL CALENDAR
  if (calGrid) {
    const recent = [...snapshots].slice(0, 14);
    calGrid.innerHTML = recent
      .map((s) => {
        const pnl = Number(s.dailyPnl || 0);
        const isWin = pnl >= 0;
        const cardClass = isWin ? 'win' : 'loss';
        const pnlColor = isWin ? 'text-green' : 'text-red';
        const sign = isWin ? '+' : '';
        const winRate = Number(s.winRate || 0).toFixed(0);

        const dObj = new Date(`${s.date}T12:00:00+07:00`);
        const dayName = dObj.toLocaleDateString('id-ID', { weekday: 'short', timeZone: 'Asia/Jakarta' });

        return `
          <div class="pnl-cal-card ${cardClass}" title="${s.date} (${s.tradingMode}) | ${s.totalTrades} trade | WR ${winRate}%">
            <div class="pnl-cal-date">${dayName}, ${s.date.slice(5)}</div>
            <div class="pnl-cal-pnl ${pnlColor}">${sign}$${pnl.toFixed(2)}</div>
            <div class="pnl-cal-sub">${s.winCount}W / ${s.lossCount}L (${winRate}%)</div>
          </div>
        `;
      })
      .join('');
  }
}

// ============================================================================
// COIN PERFORMANCE MATRIX (FEATURE 2)
// ============================================================================
let currentCoinPerformance = [];

async function fetchCoinPerformance() {
  const tbody = document.getElementById('coin-performance-body');
  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center text-muted">Memuat data matriks performa koin...</td></tr>`;
  }
  try {
    const res = await authFetch('/api/coin-performance?_t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.success && Array.isArray(data.records)) {
      currentCoinPerformance = data.records;
      renderCoinPerformanceTable(currentCoinPerformance);
    }
  } catch (err) {
    console.warn('[CoinPerformance] Gagal fetch matriks koin:', err);
  }
}

function renderCoinPerformanceTable(records) {
  currentCoinPerformance = records || [];
  const countTag = document.getElementById('coin-matrix-count');
  if (countTag) {
    countTag.textContent = `${currentCoinPerformance.length} Koin`;
  }
  const tbody = document.getElementById('coin-performance-body');
  if (!tbody) return;

  if (!records || records.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center text-muted">Belum ada riwayat koin selesai ditutup. Matriks akan otomatis terisi saat koin di-TP/SL.</td></tr>`;
    return;
  }

  tbody.innerHTML = records
    .map((r) => {
      const pnl = Number(r.totalPnl || 0);
      const isWin = pnl >= 0;
      const pnlColor = isWin ? 'text-green' : 'text-red';
      const sign = isWin ? '+' : '';

      const winRate = Number(r.winRate || 0);
      const wrColor = winRate >= 70 ? '#30d158' : winRate >= 50 ? '#ffd60a' : '#ff453a';

      let recoBadge = `<span class="badge-tag" style="background: rgba(142, 142, 147, 0.15); border: 1px solid rgba(142, 142, 147, 0.3); color: #8e8e93; font-size: 10px; padding: 2px 6px; font-weight: 600; border-radius: 4px;">⚖️ Netral</span>`;
      if (r.recommendation === 'WHITELIST_CANDIDATE') {
        recoBadge = `<span class="badge-tag" style="background: rgba(48, 209, 88, 0.15); border: 1px solid rgba(48, 209, 88, 0.4); color: #30d158; font-size: 10px; padding: 2px 6px; font-weight: 700; border-radius: 4px;" title="Konsisten Profit &amp; Win Rate Tinggi">⭐ Rekomendasi Whitelist</span>`;
      } else if (r.recommendation === 'BLACKLIST_CANDIDATE') {
        recoBadge = `<span class="badge-tag" style="background: rgba(255, 69, 58, 0.15); border: 1px solid rgba(255, 69, 58, 0.4); color: #ff453a; font-size: 10px; padding: 2px 6px; font-weight: 700; border-radius: 4px;" title="Sering Memicu Kerugian / SL">⛔ Evaluasi Blacklist</span>`;
      }

      const avgMins = Math.round((r.avgDurationSeconds || 0) / 60);
      const durText = avgMins < 60 ? `${avgMins} mnt` : `${(avgMins / 60).toFixed(1)} jam`;

      const bestPnl = Number(r.bestTrade || 0);
      const worstPnl = Number(r.worstTrade || 0);

      const safeSym = escapeHtml(r.symbol);

      return `
        <tr>
          <td>
            <div style="font-weight: 700; font-family: monospace; font-size: 13px; color: var(--color-text-main);">
              ${safeSym}
            </div>
            <span style="font-size: 10px; color: var(--color-text-muted);">${r.totalTrades} Trade</span>
          </td>
          <td>${recoBadge}</td>
          <td>
            <div style="font-weight: 700; font-size: 12.5px; color: ${wrColor};">
              ${winRate.toFixed(1)}%
            </div>
            <div style="width: 70px; height: 4px; background: rgba(255, 255, 255, 0.1); border-radius: 2px; overflow: hidden; margin-top: 3px;">
              <div style="width: ${winRate}%; height: 100%; background: ${wrColor};"></div>
            </div>
            <span style="font-size: 9.5px; color: var(--color-text-muted);">${r.winTrades}W / ${r.lossTrades}L</span>
          </td>
          <td>
            <div class="${pnlColor}" style="font-weight: 700; font-family: monospace; font-size: 13px;">
              ${sign}$${pnl.toFixed(2)}
            </div>
          </td>
          <td>
            <div style="font-size: 11px; color: var(--color-text-muted); font-family: monospace;">
              $${Number(r.totalFee || 0).toFixed(3)}
            </div>
          </td>
          <td>
            <span class="text-green" style="font-size: 11px; font-weight: 600;">+$${bestPnl.toFixed(2)}</span>
            <span style="color: var(--color-text-muted); font-size: 10px;"> / </span>
            <span class="text-red" style="font-size: 11px; font-weight: 600;">$${worstPnl.toFixed(2)}</span>
          </td>
          <td>
            <span style="font-size: 11.5px; color: var(--color-cyan); font-weight: 500;">
              ${durText}
            </span>
          </td>
          <td>
            <div style="display: flex; gap: 4px;">
              <button type="button" class="btn btn-xs" style="padding: 2px 6px; font-size: 10px;" onclick="addSymbolToWhitelist('${safeSym}')" title="Tambahkan ${safeSym} ke Whitelist">
                + Whitelist
              </button>
              <button type="button" class="btn btn-xs btn-outline" style="padding: 2px 6px; font-size: 10px; border-color: rgba(255, 69, 58, 0.4); color: #ff453a;" onclick="addSymbolToBlacklist('${safeSym}')" title="Tambahkan ${safeSym} ke Blacklist">
                + Blacklist
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

async function addSymbolToWhitelist(symbol) {
  if (!confirm(`Tambahkan koin ${symbol} ke Whitelist bot?`)) return;
  try {
    const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    if (!fresh || !fresh.scanner) return;
    const wl = fresh.scanner.whitelistSymbols || [];
    if (!wl.includes(symbol)) {
      wl.push(symbol);
    }
    fresh.scanner.whitelistSymbols = wl;
    const res = await authFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fresh),
    }).then((r) => r.json());
    if (res && res.success) {
      currentConfig = res.config;
      populateSettingsForm(res.config);
      alert(`✅ Koin ${symbol} berhasil ditambahkan ke Whitelist!`);
    }
  } catch (err) {
    alert('Gagal update whitelist: ' + err.message);
  }
}

async function addSymbolToBlacklist(symbol) {
  if (!confirm(`Tambahkan koin ${symbol} ke Blacklist (Koin Dikecualikan)?`)) return;
  try {
    const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    if (!fresh || !fresh.scanner) return;
    const bl = fresh.scanner.excludeSymbols || [];
    if (!bl.includes(symbol)) {
      bl.push(symbol);
    }
    fresh.scanner.excludeSymbols = bl;
    const res = await authFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fresh),
    }).then((r) => r.json());
    if (res && res.success) {
      currentConfig = res.config;
      populateSettingsForm(res.config);
      alert(`✅ Koin ${symbol} berhasil ditambahkan ke Blacklist!`);
    }
  } catch (err) {
    alert('Gagal update blacklist: ' + err.message);
  }
}

// ============================================================================
// PING LATENCY MONITOR (FEATURE 5)
// ============================================================================
function updatePingUI(pingMs) {
  const valEl = document.getElementById('ping-val');
  const dotEl = document.getElementById('ping-dot');
  if (!valEl || !dotEl) return;

  const ms = Math.round(Number(pingMs) || 0);
  valEl.textContent = `${ms} ms`;

  dotEl.classList.remove('ping-good', 'ping-med', 'ping-slow');
  if (ms <= 120) {
    dotEl.classList.add('ping-good');
  } else if (ms <= 350) {
    dotEl.classList.add('ping-med');
  } else {
    dotEl.classList.add('ping-slow');
  }
}

async function measurePingNow() {
  const valEl = document.getElementById('ping-val');
  if (valEl) valEl.textContent = '...';
  try {
    const res = await authFetch('/api/ping?_t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.success && data.pingMs !== undefined) {
      updatePingUI(data.pingMs);
    }
  } catch (err) {
    console.warn('[Ping] Gagal ukur ping:', err);
  }
}

function openTradeDetailModal(tradeId, tradeIndex) {
  try {
    let t = null;
    if (tradeId && tradeId !== 'undefined' && tradeId !== 'null') {
      t = recentClosedTrades.find((x) => String(x.id) === String(tradeId));
    }
    if (!t && tradeIndex !== undefined && recentClosedTrades[tradeIndex]) {
      t = recentClosedTrades[tradeIndex];
    }
    if (!t && tradeId) {
      t = recentClosedTrades.find((x) => String(x.symbol).toUpperCase() === String(tradeId).toUpperCase());
    }
    if (!t) {
      console.warn('[Modal] Trade tidak ditemukan:', { tradeId, tradeIndex, count: recentClosedTrades.length });
      return;
    }
    selectedTradeForDetail = t;

    const realizedPnl = Number(t.realizedPnl || 0);
    const pnlPct = Number(t.pnlPct || 0);
    const isWin = realizedPnl >= 0;
    const pnlColor = isWin ? 'text-green' : 'text-red';
    const sign = isWin ? '+' : '';

    // Fallback snapshot jika trade lama belum memiliki snapshot
    let snap = t.paramsSnapshot;
    if (typeof snap === 'string') {
      try { snap = JSON.parse(snap); } catch (_) { snap = null; }
    }

    const explicitStrat = t.strategyType || snap?.strategy;
    const isSm = explicitStrat === 'SMART_MONEY' || (!explicitStrat && (!!t.smartMoneyFlowStatus || !!snap?.smartMoneyFlowStatus || !!snap?.whaleShortRatio || !!snap?.whaleLongRatio || !!snap?.whaleAvgEntry));
    const isExhaustion = t.strategyType === 'EXHAUSTION_SNIPER' || snap?.strategy === 'EXHAUSTION_SNIPER' || snap?.isExhaustion || t.isExhaustion || (t.entryReason && t.entryReason.includes('Exhaustion'));
    const isAntiMartingale = t.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' || snap?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    const tradeDriver = snap?.signalDriver || 'SMART_TRADER';
    const stratName = isSm
      ? (tradeDriver === 'SMART_TRADER' ? '🧠 Smart Trader' : tradeDriver === 'DUAL_CONFLUENCE' ? '🎯 Dual Confluence' : '🐋 Whale Flow')
      : isExhaustion ? '🎯 Exhaustion Sniper (Bypass RSI)'
      : isAntiMartingale ? '🚀 Wick Sniper Anti-Martingale'
      : t.strategyType === 'MOMENTUM_LONG' ? '🚀 Momentum Long' : '⚡ Wick Sniper';

    // Header Title & Badge
    const detailSide = (t.side || snap?.side || 'SHORT').toUpperCase();
    const lowVolTag = snap?.isLowVolumeAdjusted ? ' • 🛡️ Low-Vol' : '';
    const sessionTag = snap?.sessionAtEntry ? ` • ⏰ ${snap.sessionAtEntry}` : '';
    const titleEl = document.getElementById('td-title');
    if (titleEl) titleEl.innerText = `🔍 Detail Trade: ${t.symbol} ${detailSide} [${stratName}${lowVolTag}${sessionTag}] (${t.isPaper ? 'Paper' : 'Live'})`;
    const badge = document.getElementById('td-pnl-badge');
    if (badge) {
      badge.className = `badge-mode ${isWin ? 'live' : 'paper'}`;
      badge.innerText = `${sign}$${realizedPnl.toFixed(2)} (${sign}${pnlPct.toFixed(1)}%)`;
    }

    snap = snap || {
      marginPerLayerUsdt: 3,
      totalLayers: 6,
      layerSpacingPct: 1.0,
      martingaleMultiplier: 1.15,
      maxTotalMarginPerCoin: 80,
      takeProfitPct: 1.2,
      hardStopLossPct: 4.5,
      maxHoldMinutes: 10,
      spikeMinPercent: 3.2,
      leverage: 5,
      marginType: 'CROSSED',
    };

    const curr = currentConfig || {};
    const currGrid = curr.grid || {};
    const currExit = curr.exit || {};
    const currScanner = curr.scanner || {};
    const currRisk = curr.risk || {};

    console.log('[TradeDetail] currentConfig:', currentConfig ? 'LOADED' : 'NULL/UNDEFINED');
    console.log('[TradeDetail] snap:', snap);
    console.log('[TradeDetail] currGrid:', currGrid);
    console.log('[TradeDetail] currExit:', currExit);

    let diffCount = 0;
    let totalParamCount = 0;

    // Helper formatters
    const formatRatioPct = (v) => {
      if (v === undefined || v === null) return '-';
      const num = Number(v);
      return (num <= 1 ? Math.round(num * 100) : Math.round(num)) + '%';
    };
    const formatVolumeUsdt = (v) => {
      if (v === undefined || v === null) return '-';
      const num = Number(v);
      return num > 0 ? num.toLocaleString('en-US') + ' USDT' : '0 (Nonaktif)';
    };
    const formatZeroDisabled = (unit) => (v) => {
      if (v === undefined || v === null) return '-';
      return Number(v) === 0 ? '0 (Nonaktif)' : `${v}${unit}`;
    };

    // Helper render baris perbandingan
    const renderCompareRow = (name, valSnap, valCurr, unit = '', formatFn = null) => {
      totalParamCount++;
      const hasSnap = valSnap !== undefined && valSnap !== null;
      const hasCurr = valCurr !== undefined && valCurr !== null;

      let displaySnap = '-';
      let displayCurr = '-';

      if (typeof formatFn === 'function') {
        displaySnap = hasSnap ? formatFn(valSnap) : '-';
        displayCurr = hasCurr ? formatFn(valCurr) : '-';
      } else if (typeof valSnap === 'boolean' || typeof valCurr === 'boolean') {
        const formatBool = (v) => (v === true ? 'Aktif (ON)' : v === false ? 'Nonaktif (OFF)' : '-');
        displaySnap = hasSnap ? formatBool(valSnap) : '-';
        displayCurr = hasCurr ? formatBool(valCurr) : '-';
      } else {
        displaySnap = hasSnap ? `${valSnap}${unit}` : '-';
        displayCurr = hasCurr ? `${valCurr}${unit}` : '-';
      }

      let isSame = false;
      if (!hasSnap && !hasCurr) {
        isSame = true;
      } else if (!hasSnap || !hasCurr) {
        isSame = false;
      } else if (typeof valSnap === 'number' && typeof valCurr === 'number') {
        isSame = Math.abs(valSnap - valCurr) < 0.0001;
      } else if (typeof valSnap === 'boolean' || typeof valCurr === 'boolean') {
        isSame = Boolean(valSnap) === Boolean(valCurr);
      } else {
        isSame = String(valSnap).trim().toLowerCase() === String(valCurr).trim().toLowerCase();
      }

      let statusBadge = '';
      if (!hasSnap) {
        statusBadge = `<span class="badge-same" style="opacity: 0.65;" title="Parameter ini belum tersimpan pada log trade lama">N/A</span>`;
      } else if (isSame) {
        statusBadge = `<span class="badge-same">Sama</span>`;
      } else {
        diffCount++;
        statusBadge = `<span class="badge-diff">Berbeda</span>`;
      }

      const valCurrStyle = (!isSame && hasSnap) ? 'color: var(--color-cyan); font-weight: 700;' : '';

      return `
        <tr class="${!isSame && hasSnap ? 'row-diff' : 'row-same'}">
          <td class="param-name">${name}</td>
          <td><b>${displaySnap}</b></td>
          <td style="${valCurrStyle}">${displayCurr}</td>
          <td>${statusBadge}</td>
        </tr>
      `;
    };

    const renderGroupHeader = (title) => `
      <tr class="param-group-header">
        <td colspan="4">${title}</td>
      </tr>
    `;

    // Layers breakdown
    let layers = t.layersDetail;
    if (typeof layers === 'string') {
      try { layers = JSON.parse(layers); } catch (_) { layers = []; }
    }

    let layersHtml = '';
    if (Array.isArray(layers) && layers.length > 0) {
      let prevFilledTime = null;
      layersHtml = `
        <div class="td-section-title">🧱 Rincian Layer Jaring Terisi (${t.layersFilled || 'Grid'})</div>
        <div class="td-layers-wrap">
          ${layers
            .map((l, idx) => {
              const priceNum = Number(l.price || 0);
              const marginNum = Number(l.marginUsdt || 0);
              const layerIdx = l.layerIndex !== undefined ? l.layerIndex : idx;
              const statusStr = l.status || 'PENDING';

              // Hitung waktu terisi & jeda waktu antar layer
              let timeHtml = '';
              if (l.filledAt) {
                const filledDate = new Date(l.filledAt);
                const timeStr = filledDate.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
                let diffStr = '';
                if (prevFilledTime && l.filledAt >= prevFilledTime) {
                  const diffSec = Math.round((l.filledAt - prevFilledTime) / 1000);
                  if (diffSec < 60) {
                    diffStr = `(+${diffSec}s)`;
                  } else {
                    const m = Math.floor(diffSec / 60);
                    const s = diffSec % 60;
                    diffStr = `(+${m}m ${s}s)`;
                  }
                } else if (layerIdx === 0 || idx === 0) {
                  diffStr = '(Entry)';
                }
                timeHtml = `<span class="td-layer-time">⏱️ ${timeStr} <small style="opacity: 0.85;">${diffStr}</small></span>`;
                prevFilledTime = l.filledAt;
              } else if (statusStr === 'FILLED') {
                timeHtml = `<span style="font-size: 10.5px; color: var(--text-muted);">⏱️ Terisi</span>`;
              }

              const volUsdt = l.volumeUsdt !== undefined && l.volumeUsdt !== null
                ? Number(l.volumeUsdt)
                : ((priceNum * Number(l.qty || 0)) || (marginNum * Number(snap.leverage || 5)));

              const layerVol24h = l.vol24hUsdt || (t.marketSnapshot && t.marketSnapshot.vol24hUsdt) || (snap.marketSnapshot && snap.marketSnapshot.vol24hUsdt);
              let vol24hHtml = '';
              if (layerVol24h) {
                const fullVol24Str = Number(layerVol24h).toLocaleString('en-US');
                vol24hHtml = `<span class="badge-vol24h" title="Vol. 24 Jam(USDT): $${fullVol24Str} USDT saat layer terisi">🌐 Vol 24h: <b>$${formatShortUsdt(layerVol24h)} USDT</b></span>`;
              }

              let rsiHtml = '';
              if (l.rsi !== undefined && l.rsi !== null) {
                const rVal = Number(l.rsi);
                const rClass = rVal >= 80 ? 'rsi-hot' : rVal >= 70 ? 'rsi-warm' : '';
                rsiHtml = `<span class="badge-rsi ${rClass}" title="RSI 14 (1m) saat layer terisi">📊 RSI: <b>${rVal.toFixed(1)}</b></span>`;
              }

              let vol1mHtml = '';
              if (l.marketVolume1mUsdt) {
                vol1mHtml = `<span class="badge-vol1m" title="Volume pasar koin 1m saat layer terisi">🌊 Vol 1m: <b>$${formatShortUsdt(l.marketVolume1mUsdt)}</b></span>`;
              }

              let emaHtml = '';
              if (l.emaDesc) {
                emaHtml = `<span class="badge-ema" title="Posisi harga terhadap EMA saat layer terisi">📉 ${l.emaDesc}</span>`;
              } else if (l.ema) {
                const rel = l.emaRelation || (priceNum >= l.ema ? 'Diatas' : 'Dibawah');
                emaHtml = `<span class="badge-ema" title="EMA koin saat layer terisi">📉 ${rel} EMA ($${formatCryptoPrice(l.ema)})</span>`;
              }

              return `
                <div class="td-layer-row ${statusStr === 'FILLED' ? 'filled' : ''}">
                  <span><b>Layer #${layerIdx}</b>: $${formatCryptoPrice(priceNum)}</span>
                  <span>Margin: $${marginNum.toFixed(2)} USDT</span>
                  <span>Vol Order: <b class="text-cyan">$${volUsdt.toFixed(2)}</b> USDT</span>
                  ${vol24hHtml}
                  ${rsiHtml}
                  ${emaHtml}
                  ${vol1mHtml}
                  ${timeHtml}
                  <span class="${statusStr === 'FILLED' ? 'text-green' : 'text-muted'}"><b>[${statusStr}]</b></span>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    const feeNum = t.fee !== undefined && t.fee !== null ? Number(t.fee) : null;
    const grossPnlNum = t.grossPnl !== undefined && t.grossPnl !== null ? Number(t.grossPnl) : null;
    const marginUsedNum = Number(t.marginUsed || 0);

    // Siapkan baris perbandingan parameter terlebih dahulu untuk menghitung diffCount
    const compareRowsHtml = `
      ${renderGroupHeader('🧱 Grid & Martingale')}
      ${renderCompareRow(
        isSm ? 'Modal Awal (Margin USDT)' : 'Modal Per Layer (L0)',
        isSm ? (snap.marginUsdt ?? snap.marginPerLayerUsdt) : snap.marginPerLayerUsdt,
        isSm ? (curr.smartMoney?.marginUsdt ?? currGrid.marginPerLayerUsdt) : currGrid.marginPerLayerUsdt,
        ' USDT'
      )}
      ${renderCompareRow(
        isSm ? 'Jumlah Layer (Smart Entry)' : 'Jumlah Layer Jaring',
        isSm ? (snap.entryLayers ?? snap.totalLayers) : snap.totalLayers,
        isSm ? (curr.smartMoney?.entryLayers || 1) : currGrid.totalLayers,
        isSm ? 'x Entry' : ' Lapis'
      )}
      ${renderCompareRow(
        'Jarak Antar Jaring (Spacing)',
        snap.layerSpacingPct,
        isSm ? (curr.smartMoney?.layerSpacingPct ?? 0.8) : currGrid.layerSpacingPct,
        '%'
      )}
      ${renderCompareRow('Pengali Martingale', snap.martingaleMultiplier, currGrid.martingaleMultiplier, 'x')}
      ${renderCompareRow('Maks Margin Per Koin', snap.maxTotalMarginPerCoin, currGrid.maxTotalMarginPerCoin, ' USDT')}
      ${renderCompareRow('Maks Koin Bersamaan', snap.maxConcurrentCoins, isSm ? (curr.smartMoney?.maxConcurrentPositions || currGrid.maxConcurrentCoins) : currGrid.maxConcurrentCoins, ' Koin')}

      ${renderGroupHeader('🎯 Exit & Take Profit / Stop Loss')}
      ${renderCompareRow(
        'Target Take Profit',
        snap.takeProfitPct,
        isSm ? (curr.smartMoney?.takeProfitPct || 1.5) : currExit.takeProfitPct,
        '%'
      )}
      ${renderCompareRow(
        'Hard Stop Loss',
        snap.hardStopLossPct ?? snap.stopLossPct,
        isSm ? (curr.smartMoney?.stopLossPct || 3.0) : currExit.hardStopLossPct,
        '%'
      )}
      ${renderCompareRow(
        'Adaptasi Vol Rendah (< 20M)',
        snap.isLowVolumeAdjusted ? `Aktif (÷${snap.lowVolumeMarginDivisor || 2} Mgn, SL ${snap.lowVolumeSlMultiplier || snap.lowVolumeSlTpMultiplier || 2}x, TP ${snap.lowVolumeTpMultiplier || 1}x)` : (snap.lowVolumeAdaptiveEnabled !== undefined ? (snap.lowVolumeAdaptiveEnabled ? 'Aktif' : 'Nonaktif') : undefined),
        (curr.smartMoney?.lowVolumeAdaptiveEnabled ?? currExit.lowVolumeAdaptiveEnabled ?? true) ? `Aktif (÷${curr.smartMoney?.lowVolumeMarginDivisor ?? currExit.lowVolumeMarginDivisor ?? 2} Mgn, SL ${curr.smartMoney?.lowVolumeSlMultiplier ?? currExit.lowVolumeSlMultiplier ?? 2}x, TP ${curr.smartMoney?.lowVolumeTpMultiplier ?? currExit.lowVolumeTpMultiplier ?? 1}x)` : 'Nonaktif'
      )}
      ${renderCompareRow('Maks Hold Time', snap.maxHoldMinutes, currExit.maxHoldMinutes, ' Menit')}
      ${renderCompareRow(
        'Trailing TP (Callback)',
        snap.trailingTpEnabled,
        isSm ? (curr.smartMoney?.trailingTpEnabled !== false) : currExit.trailingTpEnabled
      )}
      ${renderCompareRow(
        'Jarak Callback Trailing TP',
        snap.trailingCallbackPct,
        isSm ? (curr.smartMoney?.trailingCallbackPct ?? 0.3) : currExit.trailingCallbackPct,
        '%'
      )}
      ${renderCompareRow('Stage 1 Partial TP', snap.partialTpEnabled, currExit.partialTpEnabled)}
      ${renderCompareRow('Porsi Pencairan TP 1', snap.partialTpRatio, currExit.partialTpRatio, '', formatRatioPct)}
      ${renderCompareRow('Target TP Tahap 2', snap.takeProfit2Pct, currExit.takeProfit2Pct, '%')}
      ${renderCompareRow('Trailing Stop Loss', snap.trailingSlEnabled, currExit.trailingSlEnabled)}
      ${renderCompareRow('Perpanjang Hold Saat Candle Merah', snap.extendHoldOnRedCandleEnabled, currExit.extendHoldOnRedCandleEnabled)}
      ${renderCompareRow('Durasi Ekstensi Candle Merah', snap.extendHoldSeconds, currExit.extendHoldSeconds, ' Detik')}
      ${renderCompareRow('Maks Ekstensi Candle Merah', snap.maxHoldExtensions, currExit.maxHoldExtensions, 'x')}
      ${renderCompareRow('Early Exit Momentum', snap.earlyExitMomentumEnabled, currExit.earlyExitMomentumEnabled)}
      ${renderCompareRow('Early Exit Min Layer Terisi', snap.earlyExitMinLayersPct, currExit.earlyExitMinLayersPct, '%')}
      ${renderCompareRow('Early Exit Ambang Rugi dari SL', snap.earlyExitMinLossSlPct, currExit.earlyExitMinLossSlPct, '%')}
      ${renderCompareRow('Early Exit Min Candle Bullish', snap.earlyExitMinBullishCandles, currExit.earlyExitMinBullishCandles, ' Candle')}
      ${renderCompareRow('Early Exit Kenaikan Min', snap.earlyExitMinRisePct, currExit.earlyExitMinRisePct, '%')}
      ${renderCompareRow('Cooldown Early Exit', snap.earlyExitCooldownMinutes, currExit.earlyExitCooldownMinutes, ' Menit')}
      ${renderCompareRow('Cooldown Hard SL', snap.hardStopCooldownMinutes, currExit.hardStopCooldownMinutes, ' Menit')}

      ${renderGroupHeader('🛡️ Emergency BEP Defense (Penyelamat Modal)')}
      ${renderCompareRow('Status BEP Defense', snap.bepDefenseEnabled, currExit.bepDefenseEnabled)}
      ${renderCompareRow('Proteksi BEP Layer Akhir', snap.bepFinalLayerEnabled, currExit.bepFinalLayerEnabled)}
      ${renderCompareRow('Paksa BEP di Layer', snap.bepMaxLayersTrigger, currExit.bepMaxLayersTrigger, '', (v) => Number(v) === 0 ? '0 (Hanya Layer Akhir / Velocity)' : `${v} Layer`)}
      ${renderCompareRow('BEP Fast Fill / Velocity', snap.bepFastFillEnabled, currExit.bepFastFillEnabled)}
      ${renderCompareRow('Batas Waktu Cepat (Velocity)', snap.bepFastFillSeconds, currExit.bepFastFillSeconds, ' Detik')}
      ${renderCompareRow('Min Layer Tertelan Kilat', snap.bepFastFillMinLayers, currExit.bepFastFillMinLayers, '', (v) => Number(v) === 0 ? '0 (Otomatis 65%)' : `${v} Layer`)}
      ${renderCompareRow('Buffer Profit BEP (Cover Fee)', snap.bepBufferPct, currExit.bepBufferPct, '%')}
      ${renderCompareRow('Cooldown Pasca BEP', snap.bepCooldownMinutes, currExit.bepCooldownMinutes, ' Menit')}

      ${renderGroupHeader('🔍 Scanner & Filter Spike')}
      ${renderCompareRow('Minimal Spike Lonjakan', snap.spikeMinPercent, currScanner.spikeMinPercent, '%')}
      ${renderCompareRow('Spike Lookback', snap.spikeLookbackSeconds, currScanner.spikeLookbackSeconds, ' Detik')}
      ${renderCompareRow('Volume Spike Multiplier', snap.volumeSpikeMultiplier, currScanner.volumeSpikeMultiplier, 'x')}
      ${renderCompareRow('Min Volume 24 Jam', snap.min24hVolumeUsdt, currScanner.min24hVolumeUsdt, '', formatVolumeUsdt)}
      ${renderCompareRow('Max Volume 24 Jam', snap.max24hVolumeUsdt, currScanner.max24hVolumeUsdt, '', formatVolumeUsdt)}
      ${renderCompareRow('Maksimal Spread Bid-Ask', snap.maxSpreadPct, currScanner.maxSpreadPct, '%')}
      ${renderCompareRow('Cooldown Antar Koin', snap.cooldownMinutes, currScanner.cooldownMinutes, ' Menit')}
      ${renderCompareRow('Filter Bottom Rejection (Sweep)', snap.skipBottomRejectionEnabled, currScanner.skipBottomRejectionEnabled)}
      ${renderCompareRow('Min Rentang Bottom Rejection', snap.bottomRejectionMinRangePct, currScanner.bottomRejectionMinRangePct, '%')}
      ${renderCompareRow('Rasio Ekor Bottom Rejection', snap.bottomRejectionWickRatio, currScanner.bottomRejectionWickRatio, 'x')}
      ${renderCompareRow('Filter Upper Wick Pullback', snap.upperWickPullbackEnabled, currScanner.upperWickPullbackEnabled)}
      ${renderCompareRow('Min Pullback dari Puncak', snap.upperWickPullbackMinPct, currScanner.upperWickPullbackMinPct, '%')}
      ${renderCompareRow('Batas Tunggu Pullback', snap.upperWickPullbackMaxWaitSeconds, currScanner.upperWickPullbackMaxWaitSeconds, ' Detik')}
      ${renderCompareRow('Cooldown Monster Pump', snap.upperWickCooldownMinutes, currScanner.upperWickCooldownMinutes, ' Menit')}
      ${renderCompareRow('Filter Jeda Tape / Trade Gap', snap.tradeGapFilterEnabled, currScanner.tradeGapFilterEnabled)}
      ${renderCompareRow('Maksimal Jeda Trade (Gap)', snap.maxTradeGapSeconds, currScanner.maxTradeGapSeconds, ' Detik')}
      ${renderCompareRow('Cooldown Koin Sepi (Gap)', snap.tradeGapCooldownMinutes, currScanner.tradeGapCooldownMinutes, ' Menit')}
      ${renderCompareRow('Batas Min RSI 1m (Anti-Oversold)', snap.minRsi1m, currScanner.minRsi1m, '', (v) => v ? `≥ ${v}` : 'Nonaktif')}
      ${renderCompareRow('Cooldown RSI Rendah', snap.minRsiCooldownMinutes, currScanner.minRsiCooldownMinutes, ' Menit')}
      ${renderCompareRow('Batas Max RSI 1m (Anti-Pucuk)', snap.maxRsi1m, currScanner.maxRsi1m, '', (v) => v ? `≤ ${v}` : 'Nonaktif')}
      ${renderCompareRow('Cooldown RSI Tinggi', snap.maxRsiCooldownMinutes, currScanner.maxRsiCooldownMinutes, ' Menit')}
      ${renderCompareRow('Hard Filter Smart Trader (AM LONG)', snap.smartTraderFilterEnabled, currScanner.smartTraderFilterEnabled !== false)}
      ${renderCompareRow('Min Smart Trader Long', snap.smartTraderMinLongPct, currScanner.smartTraderMinLongPct ?? 55, '%')}
      ${renderCompareRow('Blokir jika Smart Trader N/A', snap.smartTraderBlockIfUnavailable, currScanner.smartTraderBlockIfUnavailable !== false)}
      ${renderCompareRow('Cooldown Smart Trader', snap.smartTraderCooldownMinutes, currScanner.smartTraderCooldownMinutes ?? 5, ' Menit')}
      ${renderCompareRow('Minimal Rasio Volume 1m', snap.minVolRatio, currScanner.minVolRatio, 'x', (v) => v ? `≥ ${v}x` : 'Nonaktif')}
      ${renderCompareRow('Cooldown Volume Tipis', snap.minVolRatioCooldownMinutes, currScanner.minVolRatioCooldownMinutes, ' Menit')}
      ${renderCompareRow('Maksimal Rasio Volume Breakout', snap.maxVolRatio, currScanner.maxVolRatio, 'x', (v) => v ? `≤ ${v}x` : 'Nonaktif')}
      ${renderCompareRow('Cooldown Breakout Whale', snap.maxVolRatioCooldownMinutes, currScanner.maxVolRatioCooldownMinutes, ' Menit')}
      ${renderCompareRow('Whitelist Koin', snap.whitelistEnabled, currScanner.whitelistEnabled)}

      ${renderGroupHeader('⚙️ Mode Akun & Manajemen Risiko')}
      ${renderCompareRow('Mode Trading', snap.tradingMode, curr.tradingMode, '', (v) => v === 'LIVE' ? '🟢 LIVE' : '🧪 PAPER')}
      ${renderCompareRow('Leverage', snap.leverage, curr.leverage, 'x')}
      ${renderCompareRow('Tipe Margin', snap.marginType, curr.marginType)}
      ${renderCompareRow('Sumber Data Market', snap.dataSource, currScanner.dataSource)}
      ${(() => {
        const btcSnap = t.btcTrendStatus || snap.btcTrendStatus;
        const candleFull = formatBtcCandleDelta(btcSnap, true);
        let btcCondVal = snap.btcCondition;
        if (!btcCondVal && btcSnap) {
          btcCondVal = `${btcSnap.trend} ($${Math.round(btcSnap.btcPrice || 0)} vs EMA${btcSnap.period || 50} $${Math.round(btcSnap.ema || 0)} | TF ${btcSnap.timeframe || '1h'})`;
        }
        if (btcCondVal && candleFull && !btcCondVal.includes('1-Candle')) {
          btcCondVal += ` | ${candleFull}`;
        }
        const candleShort = formatBtcCandleDelta(btcSnap, false);
        return renderCompareRow('Kondisi Tren BTC (1h / EMA50)', btcCondVal, undefined, '')
          + renderCompareRow('BTC 1-Candle Δ saat Entry', candleShort || undefined, undefined, '');
      })()}
      ${renderCompareRow('Perubahan Harga 24 Jam saat Entry', (t.priceChange24hPct ?? snap.priceChange24hPct ?? t.marketSnapshot?.priceChange24hPct ?? snap.marketSnapshot?.priceChange24hPct) !== undefined ? `${Number(t.priceChange24hPct ?? snap.priceChange24hPct ?? t.marketSnapshot?.priceChange24hPct ?? snap.marketSnapshot?.priceChange24hPct) >= 0 ? '+' : ''}${Number(t.priceChange24hPct ?? snap.priceChange24hPct ?? t.marketSnapshot?.priceChange24hPct ?? snap.marketSnapshot?.priceChange24hPct).toFixed(2)}%` : undefined, undefined, '')}
      ${renderCompareRow('Rem Rugi Harian (Circuit Breaker)', snap.maxDailyLossUsdt, currRisk.maxDailyLossUsdt, ' USDT', formatZeroDisabled(' USDT'))}
      ${renderCompareRow('Batas Saldo Pengaman (Floor)', snap.minSafetyBalanceUsdt, currRisk.minSafetyBalanceUsdt, ' USDT', formatZeroDisabled(' USDT'))}

      ${isSm ? `
      ${renderGroupHeader('🐋 Smart Money Flow Parameters')}
      ${renderCompareRow('Target Rasio Paus Short', snap.thresholdShortRatio, curr.smartMoney?.thresholdShortRatio, '', formatRatioPct)}
      ${renderCompareRow('Target Rasio Paus Long', snap.thresholdLongRatio, curr.smartMoney?.thresholdLongRatio, '', formatRatioPct)}
      ${renderCompareRow('Filter Jebakan Ritel', snap.retailTrapFilter, curr.smartMoney?.retailTrapFilter)}
      ${renderCompareRow('Filter Kesehatan Paus (Anti-Nyangkut)', snap.whaleHealthFilterEnabled, curr.smartMoney?.whaleHealthFilterEnabled)}
      ${renderCompareRow('Min. % Paus Meraih Laba', snap.minWhaleWinratePct, curr.smartMoney?.minWhaleWinratePct, '%')}
      ${renderCompareRow('Maks. Toleransi Rugi Modal Paus', snap.maxWhaleAdverseLossPct, curr.smartMoney?.maxWhaleAdverseLossPct, '%')}
      ${renderCompareRow('Filter Jarak Modal Paus (Anti-FOMO)', snap.whaleDistanceFilterEnabled, curr.smartMoney?.whaleDistanceFilterEnabled)}
      ${renderCompareRow('Maksimal Jarak Modal Paus', snap.maxWhaleDistancePct, curr.smartMoney?.maxWhaleDistancePct, '%')}
      ${renderCompareRow('Dynamic Structural SL', snap.structuralSlEnabled, curr.smartMoney?.structuralSlEnabled)}
      ${renderCompareRow('Buffer Structural SL', snap.structuralSlBufferPct, curr.smartMoney?.structuralSlBufferPct, '%')}
      ` : ''}
    `;

    console.log('[TradeDetail] diffCount:', diffCount, 'totalParams:', totalParamCount);
    console.log('[TradeDetail] compareRowsHtml preview:', compareRowsHtml.substring(0, 500));

    const body = document.getElementById('td-body');
    if (body) {
      body.innerHTML = `
        <!-- KPI SUMMARY -->
        <div class="td-kpi-grid">
          <div class="td-kpi-card">
            <div class="td-kpi-label">Net Realized PnL</div>
            <div class="td-kpi-val ${pnlColor}">${sign}$${realizedPnl.toFixed(2)} (${sign}${pnlPct.toFixed(1)}%)</div>
          </div>
          ${(feeNum && feeNum > 0) ? `
          <div class="td-kpi-card">
            <div class="td-kpi-label">Fee Binance (Riil)</div>
            <div class="td-kpi-val text-red">-$${feeNum.toFixed(4)} USDT</div>
          </div>
          <div class="td-kpi-card">
            <div class="td-kpi-label">Gross PnL (Sebelum Fee)</div>
            <div class="td-kpi-val ${grossPnlNum !== null && grossPnlNum >= 0 ? 'text-green' : 'text-red'}">
              ${grossPnlNum !== null ? (grossPnlNum >= 0 ? '+' : '') + '$' + grossPnlNum.toFixed(2) : '-'} USDT
            </div>
          </div>
          ` : ''}
          <div class="td-kpi-card">
            <div class="td-kpi-label">Entry ➜ Exit</div>
            <div class="td-kpi-val" style="font-size: 12.5px;">$${formatCryptoPrice(t.entryPrice)} ➜ $${formatCryptoPrice(t.exitPrice)}</div>
          </div>
          <div class="td-kpi-card">
            <div class="td-kpi-label">Total Margin Terpakai</div>
            <div class="td-kpi-val text-cyan">$${marginUsedNum.toFixed(2)} USDT</div>
          </div>
          <div class="td-kpi-card">
            <div class="td-kpi-label">Durasi & Waktu</div>
            <div class="td-kpi-val">${formatDurationHms(t.durationSeconds)} <small style="font-size: 10px; color: var(--text-muted); font-weight: normal;">(${formatDateTime(t.timestamp || t.closedAt)})</small></div>
          </div>
          <div class="td-kpi-card">
            <div class="td-kpi-label">Alasan Selesai</div>
            <div class="td-kpi-val" style="font-size: 12px; color: ${
              t.exitReason === 'TAKE_PROFIT' || t.exitReason === 'TRAILING_TP' || t.exitReason === 'BEP_DEFENSE' || t.exitReason === 'LADDER_BEP' || t.exitReason === 'LADDER_TP' || t.exitReason === 'TOTAL_PROFIT_TARGET' || (t.exitReason === 'TREND_SHIFT_EXIT' && Number(t.realizedPnl || 0) >= 0) ? 'var(--green)' :
              t.exitReason === 'HARD_STOP_LOSS' || (t.exitReason === 'TREND_SHIFT_EXIT' && Number(t.realizedPnl || 0) < 0) ? 'var(--red, #ff4d4d)' :
              t.exitReason === 'FEE_LOSS_EXIT' ? 'var(--gold, #f0b90b)' :
              'var(--text-muted)'
            }">${
              t.exitReason === 'TAKE_PROFIT' ? '🎯 Take Profit' :
              t.exitReason === 'TRAILING_TP' ? '📈 Trailing TP' :
              t.exitReason === 'LADDER_TP' ? '🪜 Ladder Take Profit (Tangga Selesai)' : t.exitReason === 'LADDER_BEP' ? '🪜 Ladder BEP (Impas Pasca-Ladder TP1)' : t.exitReason === 'BEP_DEFENSE' ? '🛡️ BEP Defense (Penyelamatan Modal)' :
              t.exitReason === 'TOTAL_PROFIT_TARGET' ? '🎯 Total Floating Profit Target' :
              t.exitReason === 'TREND_SHIFT_EXIT' ? (Number(t.realizedPnl || 0) >= 0 ? '🔄 Exit Pergeseran Trend (Amankan Profit)' : '🚨 Cut-Loss Pergeseran Trend (Macro Regime Shift)') :
              t.exitReason === 'HARD_STOP_LOSS' ? '🛑 Hard Stop Loss' :
              t.exitReason === 'FEE_LOSS_EXIT' ? '💸 TP Minus Fee' :
              t.exitReason === 'TIME_LIMIT_EXIT' ? '⏰ Batas Waktu' :
              t.exitReason === 'EARLY_MOMENTUM_EXIT' ? '⚠️ Early Momentum' :
              t.exitReason === 'MANUAL_CLOSE' ? '⚡ Tutup Manual' :
              (t.exitReason || '-')
            }</div>
          </div>
          <div class="td-kpi-card">
            <div class="td-kpi-label">Layer Terisi</div>
            <div class="td-kpi-val text-purple">${t.layersFilled || '-'}</div>
          </div>
          ${(() => {
            const athVal = t.highestPrice || snap?.highestPrice;
            if (!athVal) return '';
            const diffPct = t.entryPrice ? (((athVal - t.entryPrice) / t.entryPrice) * 100) : 0;
            const diffSign = detailSide === 'LONG' ? '+' : '-';
            const colorClass = detailSide === 'LONG' ? 'text-green' : 'text-red';
            return `
            <div class="td-kpi-card">
              <div class="td-kpi-label">🔺 Tertinggi Dilalui (ATH)</div>
              <div class="td-kpi-val ${colorClass}">
                ${formatCryptoPrice(athVal)}
                <small style="font-size: 10px; font-weight: 600; opacity: 0.9;">(${diffSign}${Math.abs(diffPct).toFixed(2)}%)</small>
              </div>
            </div>`;
          })()}
          ${(() => {
            const atlVal = t.lowestPrice || snap?.lowestPrice;
            if (!atlVal) return '';
            const diffPct = t.entryPrice ? (((t.entryPrice - atlVal) / t.entryPrice) * 100) : 0;
            const diffSign = detailSide === 'LONG' ? '-' : '+';
            const colorClass = detailSide === 'LONG' ? 'text-red' : 'text-green';
            return `
            <div class="td-kpi-card">
              <div class="td-kpi-label">🔻 Terendah Dilalui (ATL)</div>
              <div class="td-kpi-val ${colorClass}">
                ${formatCryptoPrice(atlVal)}
                <small style="font-size: 10px; font-weight: 600; opacity: 0.9;">(${diffSign}${Math.abs(diffPct).toFixed(2)}%)</small>
              </div>
            </div>`;
          })()}
          ${t.maePct !== undefined && t.maePct !== null ? `
          <div class="td-kpi-card">
            <div class="td-kpi-label">Drawdown Terdalam (MAE)</div>
            <div class="td-kpi-val text-red">${Number(t.maePct) > 0 ? '-' : ''}${Math.abs(Number(t.maePct)).toFixed(1)}%</div>
          </div>` : ''}
          ${t.peakPnlPct !== undefined && Number(t.peakPnlPct) > 0 ? `
          <div class="td-kpi-card">
            <div class="td-kpi-label">Puncak Cuan (MFE)</div>
            <div class="td-kpi-val text-green">+${Number(t.peakPnlPct).toFixed(1)}%</div>
          </div>` : ''}
          ${(() => {
            const btc = t.btcTrendStatus || snap?.btcTrendStatus;
            if (!btc && !snap?.btcCondition) return '';
            const trend = btc?.trend || (snap?.btcCondition?.includes('BULLISH') ? 'BULLISH' : snap?.btcCondition?.includes('BEARISH') ? 'BEARISH' : 'SIDEWAYS');
            const isBtcBull = trend === 'BULLISH';
            const isBtcBear = trend === 'BEARISH';
            const btcColor = isBtcBull ? 'var(--color-green, #30d158)' : isBtcBear ? 'var(--color-red, #ff453a)' : 'var(--color-gold, #ffd60a)';
            const btcPrice = btc?.btcPrice ? `$${Math.round(btc.btcPrice).toLocaleString('en-US')}` : '';
            const btcEma = btc?.ema ? `$${Math.round(btc.ema).toLocaleString('en-US')}` : '';
            const btcTf = btc?.timeframe || '1h';
            const btcPeriod = btc?.period || 50;
            const diffPct = btc?.diffPct !== undefined ? ` (${btc.diffPct >= 0 ? '+' : ''}${Number(btc.diffPct).toFixed(2)}%)` : '';
            const candleDeltaShort = formatBtcCandleDelta(btc, false);
            const candleDeltaHtml = candleDeltaShort
              ? ` <span style="color: ${Number(btc.changePct) >= 0 ? '#30d158' : '#ff453a'}; font-weight: 700;">· 1-Candle Δ: ${escapeHtml(candleDeltaShort)}</span>`
              : '';
            const isAligned = (detailSide === 'SHORT' && isBtcBear) || (detailSide === 'LONG' && isBtcBull);
            const alignBadge = isAligned ? '✅ Selaras Macro' : (trend === 'SIDEWAYS' ? '⚖️ Sideways' : '⚠️ Counter-Macro');

            return `
            <div class="td-kpi-card" style="border: 1px solid ${btcColor}40; background: ${btcColor}0d;">
              <div class="td-kpi-label">🪙 Tren BTC Macro (${btcTf} | EMA${btcPeriod})</div>
              <div class="td-kpi-val" style="color: ${btcColor}; font-size: 13px; font-weight: 700;">
                ${trend} ${isBtcBull ? '▲' : isBtcBear ? '▼' : '◆'} <small style="font-size: 10px; font-weight: 600; opacity: 0.9;">${alignBadge}</small>
              </div>
              <div style="font-size: 10px; color: var(--text-muted); margin-top: 2px;">
                ${btcPrice && btcEma ? `BTC <b>${btcPrice}</b> vs EMA${btcPeriod} <b>${btcEma}</b>${diffPct}${candleDeltaHtml}` : `${escapeHtml(snap?.btcCondition || '-')}${candleDeltaHtml}`}
              </div>
            </div>`;
          })()}
          ${(() => {
            const chg24 = t.priceChange24hPct ?? snap?.priceChange24hPct ?? t.marketSnapshot?.priceChange24hPct ?? snap?.marketSnapshot?.priceChange24hPct;
            if (chg24 === undefined || chg24 === null) return '';
            const isUp = Number(chg24) >= 0;
            const chgColor = isUp ? 'var(--color-green, #30d158)' : 'var(--color-red, #ff453a)';
            const chgSign = isUp ? '+' : '';
            return `
            <div class="td-kpi-card" style="border: 1px solid ${chgColor}40; background: ${chgColor}0d;">
              <div class="td-kpi-label">📈 Perubahan Harga 24 Jam (Entry)</div>
              <div class="td-kpi-val" style="color: ${chgColor}; font-size: 13px; font-weight: 700;">
                ${chgSign}${Number(chg24).toFixed(2)}%
              </div>
              <div style="font-size: 10px; color: var(--text-muted); margin-top: 2px;">
                Tercatat saat posisi dibuka (24h Price Change)
              </div>
            </div>`;
          })()}
        </div>

        <!-- MARKET SNAPSHOT SAAT ENTRY -->
        ${(() => {
          const mSnap = t.marketSnapshot || snap.marketSnapshot || (t.paramsSnapshot && t.paramsSnapshot.marketSnapshot) || null;
          if (!mSnap || (mSnap.rsi1m === undefined && !mSnap.vol1mUsdt && !mSnap.vol24hUsdt && !mSnap.surgePct)) {
            return '';
          }
          const rsiVal = mSnap.rsi1m !== undefined ? Number(mSnap.rsi1m) : null;
          const rsiClass = rsiVal !== null ? (rsiVal >= 80 ? 'text-red' : rsiVal >= 70 ? 'text-yellow' : 'text-cyan') : '';
          const rsiTag = rsiVal !== null ? (rsiVal >= 80 ? '<small style="font-size:10px; color:#ff4d4d; font-weight:600;"> (Extreme Overbought 🔥)</small>' : rsiVal >= 70 ? '<small style="font-size:10px; color:#f0b90b;"> (Overbought)</small>' : '') : '';

          const highStr = mSnap.high24h ? `$${formatCryptoPrice(mSnap.high24h)}` : '';
          const lowStr = mSnap.low24h ? `$${formatCryptoPrice(mSnap.low24h)}` : '';
          const rangeInfo = highStr && lowStr ? `<small style="font-size:10px; color:var(--text-muted); display:block;">H: ${highStr} | L: ${lowStr}</small>` : '';

          return `
            <div class="td-section-title" style="margin-top: 14px;">📊 Snapshot Pasar Saat Entry (Layer #0)</div>
            <div class="td-kpi-grid">
              ${mSnap.vol24hUsdt ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🌐 Vol. 24 Jam (USDT)</div>
                <div class="td-kpi-val text-cyan" title="$${Number(mSnap.vol24hUsdt).toLocaleString('en-US')} USDT">
                  <b>$${formatShortUsdt(mSnap.vol24hUsdt)} USDT</b>
                </div>
              </div>` : ''}
              ${rsiVal !== null ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">📊 RSI (14) 1m Saat Entry</div>
                <div class="td-kpi-val ${rsiClass}"><b>${rsiVal.toFixed(1)}</b>${rsiTag} ${isExhaustion ? '<small style="font-size:10px; color:#f59e0b; font-weight:600;">(Diabaikan - Top Gainer)</small>' : ''}</div>
              </div>` : ''}
              ${mSnap.fundingRatePct !== undefined && mSnap.fundingRatePct !== null ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🪙 Pendanaan (Funding Rate)</div>
                <div class="td-kpi-val ${Number(mSnap.fundingRatePct) < 0 ? 'text-red' : 'text-green'}">
                  <b>${Number(mSnap.fundingRatePct) >= 0 ? '+' : ''}${Number(mSnap.fundingRatePct).toFixed(4)}%</b>
                  ${Number(mSnap.fundingRatePct) <= -0.5 ? '<small style="font-size:10px; color:#ff4d4d; font-weight:600;"> (High Squeeze ⚠️)</small>' : ''}
                </div>
              </div>` : ''}
              ${mSnap.openInterestUsdt ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🔓 Minat Terbuka (OI USDT)</div>
                <div class="td-kpi-val" style="color: #38bdf8;" title="$${Number(mSnap.openInterestUsdt).toLocaleString('en-US')} USDT">
                  <b>$${formatShortUsdt(mSnap.openInterestUsdt)} USDT</b>
                </div>
              </div>` : ''}
              ${mSnap.priceChange24hPct !== undefined && mSnap.priceChange24hPct !== null ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">📈 Perubahan 24 Jam</div>
                <div class="td-kpi-val ${Number(mSnap.priceChange24hPct) >= 0 ? 'text-green' : 'text-red'}">
                  <b>${Number(mSnap.priceChange24hPct) >= 0 ? '+' : ''}${Number(mSnap.priceChange24hPct).toFixed(1)}%</b>
                  ${rangeInfo}
                </div>
              </div>` : ''}
              ${mSnap.surgePct ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">⚡ Lonjakan Spike</div>
                <div class="td-kpi-val text-green">+${Number(mSnap.surgePct).toFixed(2)}% <small style="font-size:10px; color:var(--text-muted); font-weight:normal;">(${mSnap.lookbackSeconds || snap.spikeLookbackSeconds || 20}s)</small></div>
              </div>` : ''}
              ${mSnap.vol1mUsdt ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🌊 Volume Candle 1m</div>
                <div class="td-kpi-val text-cyan">
                  $${formatShortUsdt(mSnap.vol1mUsdt)} USDT
                  ${mSnap.volRatio ? `<small style="font-size:10px; color:var(--text-muted); font-weight:normal;"> (${mSnap.volRatio}x Normal)</small>` : ''}
                </div>
              </div>` : ''}
            </div>
          `;
        })()}

        <!-- SMART MONEY & WHALE FLOW SAAT ENTRY -->
        ${(() => {
          const sm = t.smartMoneyFlowStatus || snap?.smartMoneyFlowStatus || null;
          const tradeSide = (t.side || snap?.side || 'SHORT').toUpperCase();
          const isTradeLong = tradeSide === 'LONG';
          const isSmTrade = t.strategyType === 'SMART_MONEY' || snap?.strategy === 'SMART_MONEY' || !!sm || snap?.whaleAvgEntry !== undefined || snap?.whaleShortRatio !== undefined || snap?.whaleLongRatio !== undefined;
          if (!isSmTrade) return '';

          const whaleShortRatio = snap?.whaleShortRatio ?? sm?.whaleShortRatio;
          const whaleLongRatio = snap?.whaleLongRatio ?? sm?.whaleLongRatio;
          const whaleAvg = snap?.whaleAvgEntry ?? sm?.whaleAvgEntry;
          const whaleDist = snap?.whaleDistancePct ?? sm?.whaleDistancePct;
          const whaleWin = snap?.whaleWinratePct ?? sm?.whaleWinratePct;
          const whaleProfit = snap?.whaleProfitWhales ?? sm?.whaleProfitWhales;
          const whaleTotal = snap?.whaleTotalWhales ?? sm?.whaleTotalWhales;
          const whalePositions = snap?.whalePositionsUsdt ?? sm?.whalePositionsUsdt ?? (isTradeLong ? sm?.longWhalePositionsUsdt : sm?.shortWhalePositionsUsdt);
          const retailLong = snap?.retailLongRatio ?? sm?.retailLongRatio;
          const retailShort = snap?.retailShortRatio ?? sm?.retailShortRatio;
          const slDesc = snap?.slDescription || t.slDescription;
          const signalReason = snap?.signalReason || snap?.entryReason || t.entryReason || getPosEntryReason(t);

          const sameSideRatio = isTradeLong ? whaleLongRatio : whaleShortRatio;
          const oppSideRatio = isTradeLong ? whaleShortRatio : whaleLongRatio;

          const distColor = whaleDist !== undefined ? (Math.abs(whaleDist) <= 0.8 ? 'text-green' : Math.abs(whaleDist) <= 1.5 ? 'text-yellow' : 'text-red') : '';
          const distSign = (whaleDist || 0) > 0 ? '+' : '';
          const winColor = (whaleWin || 0) >= 50 ? 'text-green' : 'text-red';

          const tradeDriver = snap?.signalDriver || 'SMART_TRADER';
          const isSt = tradeDriver === 'SMART_TRADER';
          const isDc = tradeDriver === 'DUAL_CONFLUENCE';
          const sectionTitle = isSt
            ? '🧠 Snapshot Aliran Smart Trader Saat Entry'
            : isDc
            ? '🎯 Snapshot Aliran Dual Confluence Saat Entry'
            : '🐋 Snapshot Aliran Paus Saat Entry';

          const stShortRatio = snap?.smartTraderShortRatio ?? sm?.smartTraderShortRatio;
          const stLongRatio = snap?.smartTraderLongRatio ?? sm?.smartTraderLongRatio;
          const sameSideStRatio = isTradeLong ? stLongRatio : stShortRatio;
          const oppSideStRatio = isTradeLong ? stShortRatio : stLongRatio;

          const stCardHtml = sameSideStRatio !== undefined ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🧠 Dominasi Smart Trader ${tradeSide}</div>
                <div class="td-kpi-val" style="color: #c084fc;"><b>${(Number(sameSideStRatio) * 100).toFixed(1)}%</b> <small style="font-size:10px; color:var(--text-muted); font-weight:normal;">(Lawan: ${(Number(oppSideStRatio || 0) * 100).toFixed(1)}%)</small></div>
              </div>` : '';

          const whaleCardHtml = sameSideRatio !== undefined ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🐋 Dominasi Paus ${tradeSide} ${isSt ? '(Guard)' : ''}</div>
                <div class="td-kpi-val text-cyan"><b>${(Number(sameSideRatio) * 100).toFixed(1)}%</b> <small style="font-size:10px; color:var(--text-muted); font-weight:normal;">(Lawan: ${(Number(oppSideRatio || 0) * 100).toFixed(1)}%)</small></div>
              </div>` : '';

          return `
            <div class="td-section-title" style="margin-top: 14px;">${sectionTitle}</div>
            <div class="td-kpi-grid">
              ${isSt ? stCardHtml + whaleCardHtml : whaleCardHtml + stCardHtml}

              ${whaleAvg ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">⚓ Modal Masuk Rata-rata Paus</div>
                <div class="td-kpi-val" style="color: #ff9f0a;"><b>$${formatCryptoPrice(whaleAvg)}</b></div>
              </div>` : ''}

              ${whaleDist !== undefined ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">📏 Jarak Entry vs Modal Paus</div>
                <div class="td-kpi-val ${distColor}"><b>${distSign}${Number(whaleDist).toFixed(2)}%</b> <small style="font-size:10px; color:var(--text-muted); font-weight:normal;">(${Math.abs(whaleDist) <= 0.8 ? 'Sweet Spot 🎯' : Math.abs(whaleDist) <= 1.5 ? 'Wajar' : 'Jauh ⚠️'})</small></div>
              </div>` : ''}

              ${whaleWin !== undefined ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">🩺 Kesehatan Paus (% Laba)</div>
                <div class="td-kpi-val ${winColor}"><b>${Number(whaleWin).toFixed(1)}% Laba</b> ${whaleTotal ? `<small style="font-size:10px; color:var(--text-muted); font-weight:normal;">(${whaleProfit || 0}/${whaleTotal} Paus)</small>` : ''}</div>
              </div>` : ''}

              ${whalePositions ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">💰 Total Posisi Whale (USDT)</div>
                <div class="td-kpi-val text-purple"><b>$${formatShortUsdt(whalePositions)} USDT</b></div>
              </div>` : ''}

              ${retailLong !== undefined && retailShort !== undefined ? `
              <div class="td-kpi-card">
                <div class="td-kpi-label">👥 Rasio Trader Ritel</div>
                <div class="td-kpi-val" style="font-size: 11.5px;">${(Number(retailLong) * 100).toFixed(0)}% Long / ${(Number(retailShort) * 100).toFixed(0)}% Short</div>
              </div>` : ''}

              ${(() => {
                const btc = snap?.btcTrendStatus || t.btcTrendStatus;
                if (!btc) return '';
                const btcColor = btc.trend === 'BULLISH' ? 'text-green' : btc.trend === 'BEARISH' ? 'text-red' : 'text-yellow';
                const candleDeltaFull = formatBtcCandleDelta(btc, true);
                return `
                <div class="td-kpi-card">
                  <div class="td-kpi-label">🛡️ Tren Macro BTC Saat Entry</div>
                  <div class="td-kpi-val ${btcColor}"><b>${btc.trend}</b> <small style="font-size:10.5px; color:var(--text-muted); font-weight:normal;">($${Number(btc.btcPrice || 0).toFixed(0)} / EMA $${Number(btc.ema || 0).toFixed(0)}${candleDeltaFull ? ` | ${escapeHtml(candleDeltaFull)}` : ''})</small></div>
                </div>`;
              })()}

              ${(() => {
                const fr = snap?.fundingRatePct ?? t.fundingRatePct;
                if (fr === undefined || fr === null) return '';
                const frColor = fr < -0.02 ? 'text-red' : fr > 0.05 ? 'text-yellow' : 'text-cyan';
                return `
                <div class="td-kpi-card">
                  <div class="td-kpi-label">⚡ Funding Rate Saat Entry</div>
                  <div class="td-kpi-val ${frColor}"><b>${fr >= 0 ? '+' : ''}${Number(fr).toFixed(4)}%</b> <small style="font-size:10.5px; color:var(--text-muted); font-weight:normal;">(${fr < 0 ? 'Crowded Short' : 'Crowded Long'})</small></div>
                </div>`;
              })()}

              ${(() => {
                const rsiVal = snap?.rsi15m ?? t.rsi15m;
                if (rsiVal === undefined || rsiVal === null) return '';
                const rsiColor = rsiVal > 65 ? 'text-red' : rsiVal < 45 ? 'text-cyan' : 'text-green';
                return `
                <div class="td-kpi-card">
                  <div class="td-kpi-label">📊 RSI 15m Saat Entry</div>
                  <div class="td-kpi-val ${rsiColor}"><b>${Number(rsiVal).toFixed(1)}</b> <small style="font-size:10.5px; color:var(--text-muted); font-weight:normal;">(Batas Short: ${snap?.maxRsiShort ?? 65})</small></div>
                </div>`;
              })()}

              ${slDesc ? `
              <div class="td-kpi-card" style="grid-column: span 2;">
                <div class="td-kpi-label">🛡️ Aturan Stop Loss Smart Money</div>
                <div class="td-kpi-val" style="font-size: 12px; color: #34c759;">${escapeHtml(slDesc)}</div>
              </div>` : ''}

              ${signalReason ? `
              <div class="td-kpi-card" style="grid-column: span 2;">
                <div class="td-kpi-label">🎯 Log Pemicu Entry</div>
                <div class="td-kpi-val" style="font-size: 11.5px; margin-top: 4px;">
                  <div class="sm-reason-chips-wrap">${formatSmartMoneyReasonChips(signalReason)}</div>
                </div>
              </div>` : ''}
            </div>
          `;
        })()}

        <!-- EXHAUSTION TOP GAINER ENTRY -->
        ${(() => {
          if (!isExhaustion) return '';
          const exhDetail = snap?.exhaustionDetail || t.entryReason || snap?.entryReason || 'Deviasi Pucuk MA(7) Top Gainer';
          return `
            <div class="td-section-title" style="margin-top: 14px; color: #f59e0b;">🎯 Exhaustion Sniper (Top Gainer Reversal - Bypass RSI)</div>
            <div class="td-kpi-grid">
              <div class="td-kpi-card" style="grid-column: span 2; border: 1px solid rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.08);">
                <div class="td-kpi-label" style="color: #f59e0b;">🎯 Pemicu Pembalikan Pucuk</div>
                <div class="td-kpi-val" style="font-size: 12px; color: #f3f4f6; margin-top: 4px;">
                  ${escapeHtml(exhDetail)}
                </div>
                <div style="font-size: 10.5px; color: #fbbf24; margin-top: 6px;">
                  ℹ️ <b>Keterangan:</b> Strategi Exhaustion Sniper secara sengaja mengabaikan batas minimum RSI 1m & rasio volume normal untuk mengeksekusi SHORT seketika saat terjadi lonjakan parabolic ekstrem / deviasi jauh dari moving average.
                </div>
              </div>
            </div>
          `;
        })()}

        <!-- TP / SL INFO -->
        ${(() => {
          const snapData = snap || {};
          const tradeSide = (t.side || snapData.side || 'SHORT').toUpperCase();
          const isTradeLong = tradeSide === 'LONG';
          const entryP = Number(t.entryPrice || 0);

          const snapTpPct = snapData.takeProfitPct;
          const snapSlPct = snapData.hardStopLossPct ?? snapData.stopLossPct;

          // Use stored prices, or compute from entry + snapshot %
          const tpPrice = t.targetTpPrice || (entryP && snapTpPct ? (isTradeLong ? entryP * (1 + snapTpPct / 100) : entryP * (1 - snapTpPct / 100)) : 0);
          const tp2Pct = snapData.takeProfit2Pct || (snapTpPct ? snapTpPct * 2 : 0);
          const tp2Price = t.targetTp2Price || (entryP && tp2Pct ? (isTradeLong ? entryP * (1 + tp2Pct / 100) : entryP * (1 - tp2Pct / 100)) : 0);
          const slPrice = t.hardSlPrice || (entryP && snapSlPct ? (isTradeLong ? entryP * (1 - snapSlPct / 100) : entryP * (1 + snapSlPct / 100)) : 0);
          const hasTpSl = tpPrice || slPrice;
          const isPartialTpOn = snapData.partialTpEnabled || t.partialTpDone;
          const tpRatio = snapData.partialTpRatio || 0.7;

          if (!hasTpSl) return '';

          const tpSign = isTradeLong ? '+' : '−';
          const slSign = isTradeLong ? '−' : '+';

          let tpHtml = '';
          if (tpPrice) {
            if (isPartialTpOn && tp2Price) {
              const tp1Pct = Math.round(tpRatio * 100);
              const tp2Pct = 100 - tp1Pct;
              tpHtml = `
                <div class="td-kpi-card" style="flex: 1;">
                  <div class="td-kpi-label">🎯 TP 1 (Stage 1 — ${tp1Pct}% Posisi)</div>
                  <div class="td-kpi-val text-green">$${formatCryptoPrice(tpPrice)} <small style="opacity:0.7; font-weight:400;">(${tpSign}${snapTpPct || '?'}%)</small></div>
                </div>
                <div class="td-kpi-card" style="flex: 1;">
                  <div class="td-kpi-label">🎯 TP 2 (Stage 2 — ${tp2Pct}% Sisa)</div>
                  <div class="td-kpi-val text-green">$${formatCryptoPrice(tp2Price)} <small style="opacity:0.7; font-weight:400;">(${tpSign}${snapData.takeProfit2Pct || (snapTpPct ? snapTpPct * 2 : '?')}%)</small></div>
                </div>`;
            } else {
              tpHtml = `
                <div class="td-kpi-card" style="flex: 1;">
                  <div class="td-kpi-label">🎯 Target Take Profit</div>
                  <div class="td-kpi-val text-green">$${formatCryptoPrice(tpPrice)} <small style="opacity:0.7; font-weight:400;">(${tpSign}${snapTpPct || '?'}%)</small></div>
                </div>`;
            }
          }

          let slHtml = '';
          if (slPrice) {
            slHtml = `
              <div class="td-kpi-card" style="flex: 1;">
                <div class="td-kpi-label">🛑 Hard Stop Loss</div>
                <div class="td-kpi-val text-red">$${formatCryptoPrice(slPrice)} <small style="opacity:0.7; font-weight:400;">(${slSign}${snapSlPct || '?'}%)</small></div>
              </div>`;
          }

          const partialBadge = isPartialTpOn
            ? `<span class="badge-mode live" style="font-size: 10px; margin-left: 6px;">Dual TP Aktif</span>`
            : '';
          const partialDoneHtml = t.partialTpDone
            ? `<div class="td-kpi-card" style="flex: 1;">
                 <div class="td-kpi-label">✅ Stage 1 (Partial TP)</div>
                 <div class="td-kpi-val text-green">Sudah Tercairkan</div>
               </div>`
            : '';

          return `
            <div class="td-section-title" style="margin-top: 12px;">🎯 Target TP & SL Saat Trade${partialBadge}</div>
            <div class="td-kpi-grid" style="margin-bottom: 8px;">
              ${tpHtml}
              ${slHtml}
              ${partialDoneHtml}
            </div>`;
        })()}

        <!-- SNAPSHOT 30 MENIT PASCA-EXIT -->
        <div id="td-post-exit-container">
          ${renderPostExitSnapshotHtml(t)}
        </div>

        <!-- PARAMETER COMPARISON TABLE -->
        <div class="param-comparison-section">
          <div class="param-filter-bar">
            <div class="td-section-title" style="margin: 0;">
              ⚖️ Perbandingan Parameter (Trade Ini vs Aktif Sekarang)
              ${diffCount > 0 
                ? `<span class="badge-diff" style="margin-left: 8px;">${diffCount} Parameter Berbeda</span>` 
                : `<span class="badge-same" style="margin-left: 8px;">Semua Identik</span>`}
            </div>
            <label style="font-size: 11px; color: var(--text-muted); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; user-select: none;">
              <input type="checkbox" id="td-diff-only-checkbox" onchange="toggleDiffOnlyParams(this.checked)" style="accent-color: var(--color-cyan);">
              Hanya tampilkan yang berbeda
            </label>
          </div>

          <div style="overflow-x: auto;">
            <table class="param-compare-table">
              <thead>
                <tr>
                  <th>Parameter Bot</th>
                  <th>Saat Trade Ini Berjalan</th>
                  <th>Konfigurasi Aktif Sekarang</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${compareRowsHtml}
              </tbody>
            </table>
          </div>
        </div>

        ${layersHtml}
      `;
    }

    const modalEl = document.getElementById('trade-detail-modal');
    if (modalEl) modalEl.classList.add('open');

    // Fetch snapshot 30 menit pasca-exit secara dinamis dari server jika belum lengkap
    if (!t.postExit30m || !t.postExit30m.isComplete) {
      authFetch(`/api/trades/${encodeURIComponent(t.id)}/post-exit-30m`)
        .then((res) => res.json())
        .then((data) => {
          if (data && data.success && data.snapshot) {
            t.postExit30m = data.snapshot;
            const container = document.getElementById('td-post-exit-container');
            if (container && selectedTradeForDetail && String(selectedTradeForDetail.id) === String(t.id)) {
              container.innerHTML = renderPostExitSnapshotHtml(t);
            }
          }
        })
        .catch(() => {});
    }
    
    // Auto-scroll ke parameter comparison table
    setTimeout(() => {
      const paramSection = document.querySelector('.param-comparison-section');
      if (paramSection) {
        paramSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        console.log('[TradeDetail] Auto-scrolled to parameter comparison table');
      }
    }, 150);
  } catch (err) {
    console.error('[TradeDetailModal] Error rendering trade detail modal:', err);
    const modalEl = document.getElementById('trade-detail-modal');
    if (modalEl) modalEl.classList.add('open');
  }
}

function toggleDiffOnlyParams(diffOnly) {
  const rows = document.querySelectorAll('.param-compare-table tbody tr');
  rows.forEach((tr) => {
    if (tr.classList.contains('param-group-header')) return;
    const isDiff = tr.classList.contains('row-diff');
    tr.style.display = (diffOnly && !isDiff) ? 'none' : '';
  });

  document.querySelectorAll('.param-group-header').forEach((header) => {
    if (!diffOnly) {
      header.style.display = '';
      return;
    }
    let next = header.nextElementSibling;
    let hasVisibleChild = false;
    while (next && !next.classList.contains('param-group-header')) {
      if (next.style.display !== 'none') {
        hasVisibleChild = true;
        break;
      }
      next = next.nextElementSibling;
    }
    header.style.display = hasVisibleChild ? '' : 'none';
  });
}

function closeTradeDetailModal() {
  document.getElementById('trade-detail-modal')?.classList.remove('open');
}

window.openTradeDetailModal = openTradeDetailModal;
window.closeTradeDetailModal = closeTradeDetailModal;
window.toggleDiffOnlyParams = toggleDiffOnlyParams;
window.applySnapshotParamsToConfig = applySnapshotParamsToConfig;

function applySnapshotParamsToConfig() {
  if (!selectedTradeForDetail) return;
  const snap = selectedTradeForDetail.paramsSnapshot || {};

  // Helper set form values
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (!el || val === undefined || val === null) return;
    if (el.tagName === 'SELECT' && !isNaN(Number(val))) {
      const numVal = Number(val);
      let matched = false;
      for (const opt of el.options) {
        if (!isNaN(Number(opt.value)) && Math.abs(Number(opt.value) - numVal) < 0.001) {
          el.value = opt.value;
          matched = true;
          break;
        }
      }
      if (!matched) el.value = String(val);
    } else {
      el.value = val;
    }
  };
  const setChecked = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) el.checked = !!val;
  };

  // 1. Grid & Martingale
  setVal('cfg-margin-layer', snap.marginPerLayerUsdt);
  setVal('cfg-total-layers', snap.totalLayers);
  setVal('cfg-layer-spacing', snap.layerSpacingPct);
  setVal('cfg-martingale', snap.martingaleMultiplier);
  setVal('cfg-max-margin', snap.maxTotalMarginPerCoin);
  setVal('cfg-max-coins', snap.maxConcurrentCoins);

  // 2. Exit, TP & SL
  setVal('cfg-tp-pct', snap.takeProfitPct);
  setVal('cfg-sl-pct', snap.hardStopLossPct);
  setVal('cfg-max-hold', snap.maxHoldMinutes);

  if (snap.trailingTpEnabled !== undefined) {
    setChecked('cfg-trailing-tp-enabled', snap.trailingTpEnabled);
    if (typeof toggleTrailingTpInput === 'function') toggleTrailingTpInput();
  }
  setVal('cfg-trailing-tp-callback', snap.trailingCallbackPct);

  if (snap.partialTpEnabled !== undefined) {
    setChecked('cfg-partial-tp-enabled', snap.partialTpEnabled);
    if (typeof togglePartialTpInput === 'function') togglePartialTpInput();
  }
  if (snap.partialTpRatio !== undefined) {
    const r = snap.partialTpRatio;
    setVal('cfg-partial-tp-ratio', r <= 1 ? Math.round(r * 100) : r);
    if (typeof updateTpPortionHint === 'function') updateTpPortionHint();
  }
  if (snap.takeProfit2Pct !== undefined) {
    setVal('cfg-tp2-pct', snap.takeProfit2Pct);
  }

  if (snap.extendHoldOnRedCandleEnabled !== undefined) {
    setChecked('cfg-extend-hold-red-enabled', snap.extendHoldOnRedCandleEnabled);
    if (typeof toggleExtendHoldRedInput === 'function') toggleExtendHoldRedInput();
  }
  setVal('cfg-extend-hold-seconds', snap.extendHoldSeconds);
  setVal('cfg-extend-hold-max-extensions', snap.maxHoldExtensions);

  if (snap.bepDefenseEnabled !== undefined) {
    setChecked('cfg-bep-defense-enabled', snap.bepDefenseEnabled);
    if (typeof toggleBepDefenseInput === 'function') toggleBepDefenseInput();
  }
  if (snap.bepFinalLayerEnabled !== undefined) {
    setChecked('cfg-bep-final-layer-enabled', snap.bepFinalLayerEnabled);
  }
  setVal('cfg-bep-max-layers-trigger', snap.bepMaxLayersTrigger);
  setVal('cfg-bep-fast-fill-seconds', snap.bepFastFillSeconds);
  setVal('cfg-bep-fast-fill-layers', snap.bepFastFillMinLayers);
  setVal('cfg-bep-buffer-pct', snap.bepBufferPct);
  setVal('cfg-bep-cooldown', snap.bepCooldownMinutes);

  if (snap.trailingSlEnabled !== undefined) {
    setChecked('cfg-trailing-sl-enabled', snap.trailingSlEnabled);
    if (typeof toggleTrailingSL === 'function') toggleTrailingSL();
  }

  if (snap.earlyExitMomentumEnabled !== undefined) {
    setChecked('cfg-early-exit-momentum-enabled', snap.earlyExitMomentumEnabled);
  }
  setVal('cfg-early-exit-min-layers-pct', snap.earlyExitMinLayersPct ?? 40);
  setVal('cfg-early-exit-min-loss-sl-pct', snap.earlyExitMinLossSlPct ?? 50);
  setVal('cfg-early-exit-candles', snap.earlyExitMinBullishCandles ?? 5);
  setVal('cfg-early-exit-rise', snap.earlyExitMinRisePct ?? 1.5);
  setVal('cfg-early-exit-cooldown', snap.earlyExitCooldownMinutes);
  setVal('cfg-hard-sl-cooldown', snap.hardStopCooldownMinutes);

  // 3. Scanner & Filters
  setVal('cfg-spike-pct', snap.spikeMinPercent);
  setVal('cfg-cooldown', snap.cooldownMinutes);
  setVal('cfg-min-24h-vol', snap.min24hVolumeUsdt);
  setVal('cfg-max-24h-vol', snap.max24hVolumeUsdt ?? 300000000);
  setVal('cfg-max-spread', snap.maxSpreadPct);

  if (snap.emaTrendFilterEnabled !== undefined) {
    setChecked('cfg-ema-trend-enabled', snap.emaTrendFilterEnabled);
  }
  setVal('cfg-ema-fast-period', snap.emaTrendFastPeriod ?? 9);
  setVal('cfg-ema-slow-period', snap.emaTrendSlowPeriod ?? 21);

  if (snap.tradeQualityScoringEnabled !== undefined) {
    setChecked('cfg-quality-score-enabled', snap.tradeQualityScoringEnabled);
  }
  setVal('cfg-quality-threshold', snap.tradeQualityThreshold ?? 60);

  if (snap.atrDynamicSlTpEnabled !== undefined) {
    setChecked('cfg-atr-dynamic-enabled', snap.atrDynamicSlTpEnabled);
  }
  setVal('cfg-atr-period', snap.atrPeriod ?? 14);
  setVal('cfg-atr-sl-multiplier', snap.atrSlMultiplier ?? 1.5);
  setVal('cfg-atr-tp-multiplier', snap.atrTpMultiplier ?? 2.5);
  if (snap.atrDeferHardStopBeforeLastLayer !== undefined) {
    setChecked('cfg-atr-defer-hard-stop', snap.atrDeferHardStopBeforeLastLayer !== false);
  }
  setVal('cfg-atr-min-layers', snap.atrMinLayersToProtect ?? 0);
  setVal('cfg-grid-emergency-sl-buffer', snap.gridEmergencySlBufferPct ?? 2.5);

  if (snap.skipBottomRejectionEnabled !== undefined) {
    setChecked('cfg-bottom-rejection-enabled', snap.skipBottomRejectionEnabled);
    if (typeof toggleBottomRejectionInput === 'function') toggleBottomRejectionInput();
  }
  setVal('cfg-bottom-rejection-range', snap.bottomRejectionMinRangePct);
  setVal('cfg-bottom-rejection-ratio', snap.bottomRejectionWickRatio);

  if (snap.upperWickPullbackEnabled !== undefined) {
    setChecked('cfg-upper-wick-pullback-enabled', snap.upperWickPullbackEnabled);
    if (typeof toggleUpperWickInput === 'function') toggleUpperWickInput();
  }
  setVal('cfg-upper-wick-pullback-min', snap.upperWickPullbackMinPct);
  setVal('cfg-upper-wick-pullback-wait', snap.upperWickPullbackMaxWaitSeconds);
  setVal('cfg-upper-wick-pullback-cooldown', snap.upperWickCooldownMinutes);

  if (snap.tradeGapFilterEnabled !== undefined) {
    setChecked('cfg-trade-gap-enabled', snap.tradeGapFilterEnabled);
    if (typeof toggleTradeGapInput === 'function') toggleTradeGapInput();
  }
  setVal('cfg-max-trade-gap-seconds', snap.maxTradeGapSeconds);
  setVal('cfg-trade-gap-cooldown', snap.tradeGapCooldownMinutes);
  setVal('cfg-min-rsi', snap.minRsi1m ?? '');
  setVal('cfg-min-rsi-cooldown', snap.minRsiCooldownMinutes ?? '');
  setVal('cfg-max-rsi', snap.maxRsi1m > 0 ? snap.maxRsi1m : '');
  setVal('cfg-max-rsi-cooldown', snap.maxRsiCooldownMinutes ?? '');
  if (snap.smartTraderFilterEnabled !== undefined) {
    setChecked('cfg-am-smart-trader-filter-enabled', snap.smartTraderFilterEnabled);
    if (typeof toggleAmSmartTraderFilter === 'function') toggleAmSmartTraderFilter();
  }
  if (snap.smartTraderMinLongPct !== undefined) setVal('cfg-am-smart-trader-min-long-pct', snap.smartTraderMinLongPct);
  if (snap.smartTraderBlockIfUnavailable !== undefined) setChecked('cfg-am-smart-trader-block-unavailable', snap.smartTraderBlockIfUnavailable);
  if (snap.smartTraderCooldownMinutes !== undefined) setVal('cfg-am-smart-trader-cooldown', snap.smartTraderCooldownMinutes);
  setVal('cfg-min-vol-ratio', snap.minVolRatio ?? '');
  setVal('cfg-min-vol-ratio-cooldown', snap.minVolRatioCooldownMinutes ?? '');
  setVal('cfg-max-vol-ratio', snap.maxVolRatio ?? '');
  setVal('cfg-max-vol-ratio-cooldown', snap.maxVolRatioCooldownMinutes ?? '');

  if (snap.whitelistEnabled !== undefined) {
    setChecked('cfg-whitelist-enabled', snap.whitelistEnabled);
    if (typeof toggleWhitelistInput === 'function') toggleWhitelistInput();
  }
  if (Array.isArray(snap.whitelistSymbols)) {
    setVal('cfg-whitelist-symbols', snap.whitelistSymbols.join(', '));
    const wlInst = coinSelectorInstances['cfg-whitelist'];
    if (wlInst) {
      wlInst.selected.clear();
      snap.whitelistSymbols.forEach((s) => wlInst.selected.add(s.toUpperCase()));
      renderCoinSelector('cfg-whitelist');
    }
  }

  // 4. Mode Akun & Manajemen Risiko
  setVal('cfg-mode', snap.tradingMode);
  setVal('cfg-leverage', snap.leverage);
  setVal('cfg-margin-type', snap.marginType);
  setVal('cfg-data-source', snap.dataSource);
  if (typeof toggleDataSourceGroup === 'function') toggleDataSourceGroup();
  setVal('cfg-risk-max-daily-loss', snap.maxDailyLossUsdt);
  setVal('cfg-risk-min-balance', snap.minSafetyBalanceUsdt);

  isFormModifiedByUser = true;

  closeTradeDetailModal();
  openSettingsModal(true); // skip reload agar snapshot yang baru diterapkan tidak tertimpa
  alert('✅ Seluruh parameter dari trade ini berhasil dimuat ke formulir pengaturan! Silakan periksa lalu klik "Simpan Perubahan" jika ingin menggunakannya.');
}

let terminalAutoScroll = true;

function normalizeLogTime(raw) {
  if (!raw) return '--:--:--';
  const str = String(raw).trim();
  // Format HH.mm.ss dari locale id-ID dinormalisasi ke HH:mm:ss
  if (/^\d{1,2}\.\d{2}\.\d{2}$/.test(str)) {
    return str.replace(/\./g, ':');
  }
  // Tangani ISO string
  if (str.includes('T')) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, '0');
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }
  }
  return str;
}

function updateTerminalCount() {
  const tag = document.getElementById('terminal-count-tag');
  const terminal = document.getElementById('terminal-logs');
  if (tag && terminal) {
    const rows = terminal.querySelectorAll('.log-row');
    tag.textContent = `${rows.length} Log`;
  }
}

function setupTerminalScrollListener() {
  const terminal = document.getElementById('terminal-logs');
  if (!terminal || terminal.dataset.scrollListenerAttached) return;
  terminal.dataset.scrollListenerAttached = 'true';

  terminal.addEventListener('scroll', () => {
    // Toleransi 35px dari bawah
    const isNearBottom = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight <= 35;
    terminalAutoScroll = isNearBottom;

    const scrollBtn = document.getElementById('btn-scroll-bottom');
    if (scrollBtn) {
      scrollBtn.style.display = isNearBottom ? 'none' : 'inline-flex';
    }
  });
}

function scrollTerminalToBottom() {
  const terminal = document.getElementById('terminal-logs');
  if (!terminal) return;
  terminalAutoScroll = true;
  terminal.scrollTop = terminal.scrollHeight;
  const scrollBtn = document.getElementById('btn-scroll-bottom');
  if (scrollBtn) {
    scrollBtn.style.display = 'none';
  }
}

function renderLogs(logs) {
  const terminal = document.getElementById('terminal-logs');
  if (!terminal) return;
  setupTerminalScrollListener();
  terminal.innerHTML = '';

  if (!Array.isArray(logs) || logs.length === 0) {
    terminal.innerHTML = '<div class="terminal-empty">Menunggu aktivitas engine &amp; order stream...</div>';
    updateTerminalCount();
    return;
  }

  // Pastikan log selalu urut secara kronologis (paling lama di atas, paling baru di bawah)
  const sorted = [...logs];
  if (sorted.length > 1) {
    if (sorted[0].time && sorted[sorted.length - 1].time) {
      sorted.sort((a, b) => (a.time || 0) - (b.time || 0));
    } else {
      // Deteksi jika log terbalik dari memory backend versi lama (index 0 lebih baru dari index terakhir)
      const t0 = String(sorted[0].timestamp || '').replace(/\./g, ':');
      const tEnd = String(sorted[sorted.length - 1].timestamp || '').replace(/\./g, ':');
      if (t0 > tEnd) {
        sorted.reverse();
      }
    }
  }

  // Render log terurut
  sorted.forEach((l) => appendLog(l, true));

  // Langsung bawa scroll ke posisi log paling baru di bawah
  terminal.scrollTop = terminal.scrollHeight;
  terminalAutoScroll = true;

  const scrollBtn = document.getElementById('btn-scroll-bottom');
  if (scrollBtn) scrollBtn.style.display = 'none';

  updateTerminalCount();
}

function formatLogMessage(message) {
  if (!message) return '';

  const labelMap = {
    OPEN_SHORT_REQUESTED: 'OPEN SHORT',
    OPEN_SHORT_CONFIRMED: 'OPEN SHORT CONFIRMED',
    GRID_LAYER_PLACED: 'GRID LAYER',
    TP_LIMIT_PLACED: 'TP LIMIT',
    PARTIAL_CLOSE_REQUESTED: 'PARTIAL CLOSE',
    PARTIAL_CLOSE_CONFIRMED: 'PARTIAL CLOSE CONFIRMED',
    FULL_CLOSE_REQUESTED: 'FULL CLOSE',
    FULL_CLOSE_CONFIRMED: 'FULL CLOSE CONFIRMED',
    DB_TRADE_FINALIZED: 'DB FINALIZED',
    CLOSE_SHORT_REQUESTED: 'CLOSE SHORT',
    CLOSE_SHORT_CONFIRMED: 'CLOSE SHORT CONFIRMED',
    CLOSE_SHORT_NOT_CONFIRMED: 'CLOSE SHORT PENDING',
  };

  const normalized = String(message).replace(/\[ORDER AUDIT\] ([^|]+) \| ([A-Z_]+) \| (.*)/, (_, symbol, event, rest) => {
    const label = labelMap[event] || event.replace(/_/g, ' ');
    return `[AUDIT] ${symbol} • ${label}${rest ? ` • ${rest.replace(/\s*\|\s*/g, ' • ')}` : ''}`;
  });

  return normalized;
}

function appendLog(log, skipScroll = false) {
  if (!log) return;
  const terminal = document.getElementById('terminal-logs');
  if (!terminal) return;
  setupTerminalScrollListener();

  // Hapus placeholder jika ada
  const emptyHint = terminal.querySelector('.terminal-empty');
  if (emptyHint) {
    terminal.removeChild(emptyHint);
  }

  // Cegah duplikasi entri log yang sama di DOM UI
  if (log.id && document.getElementById(`log-${log.id}`)) {
    return;
  }

  const div = document.createElement('div');
  if (log.id) {
    div.id = `log-${log.id}`;
  }
  const lvl = String(log.level || 'INFO').toUpperCase();
  div.className = `log-row log-row-${lvl.toLowerCase()}`;

  const timeSpan = document.createElement('span');
  timeSpan.className = 'log-time';
  timeSpan.textContent = normalizeLogTime(log.timestamp);
  if (log.timestamp) {
    timeSpan.title = log.timestamp;
  }

  const badgeSpan = document.createElement('span');
  badgeSpan.className = `log-badge log-badge-${lvl.toLowerCase()}`;
  badgeSpan.textContent = lvl;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'log-msg';
  msgSpan.textContent = formatLogMessage(log.message);

  div.appendChild(timeSpan);
  div.appendChild(badgeSpan);
  div.appendChild(msgSpan);

  // Log baru selalu ditambahkan di paling bawah (kronologis ke bawah)
  terminal.appendChild(div);

  // Batasi 200 baris DOM (hapus yang paling atas/lama jika penuh)
  if (terminal.children.length > 200) {
    terminal.removeChild(terminal.firstElementChild);
  }

  updateTerminalCount();

  // Auto-scroll ke bawah jika pengguna sedang berada di dasar
  if (!skipScroll && terminalAutoScroll) {
    terminal.scrollTop = terminal.scrollHeight;
  }
}

function clearLocalLogs() {
  const terminal = document.getElementById('terminal-logs');
  if (terminal) {
    terminal.innerHTML = '<div class="terminal-empty">Terminal log dibersihkan. Menunggu event baru...</div>';
  }
  const scrollBtn = document.getElementById('btn-scroll-bottom');
  if (scrollBtn) scrollBtn.style.display = 'none';
  terminalAutoScroll = true;
  updateTerminalCount();
}

window.scrollTerminalToBottom = scrollTerminalToBottom;
window.clearLocalLogs = clearLocalLogs;

async function toggleEngine() {
  if (!currentStatus) return;
  const endpoint = currentStatus.isRunning ? '/api/stop' : '/api/start';
  try {
    const res = await authFetch(endpoint, { method: 'POST' }).then((r) => r.json());
    if (res.status) {
      renderStatus(res.status);
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

async function resetDemo() {
  if (!confirm('Yakin ingin mereset saldo demo dan riwayat trade?')) return;
  try {
    const res = await authFetch('/api/reset-demo', { method: 'POST' }).then((r) => r.json());
    if (res.status) {
      renderStatus(res.status);
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

async function manualClosePosition(symbol) {
  if (!confirm(`Yakin ingin menutup posisi SHORT ${symbol} sekarang di harga pasar?`)) return;
  try {
    const res = await authFetch('/api/close-position', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol }),
    }).then((r) => r.json());

    if (res.success) {
      if (res.status) renderStatus(res.status);
    } else {
      alert(`Gagal menutup posisi: ${res.message || 'Unknown error'}`);
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}
window.manualClosePosition = manualClosePosition;

async function cancelPendingSignal(symbol) {
  if (!confirm(`Batalkan sinyal pending untuk ${symbol}?`)) return;
  try {
    const res = await authFetch(`/api/pending-signals/${encodeURIComponent(symbol)}/cancel`, {
      method: 'POST',
    }).then(r => r.json());
    if (res.success && res.status) {
      renderStatus(res.status);
    } else {
      alert(`Gagal membatalkan: ${res.message || 'Sinyal tidak ditemukan'}`);
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}
window.cancelPendingSignal = cancelPendingSignal;

async function triggerPendingSignalNow(symbol) {
  if (!confirm(`Paksa eksekusi posisi ${symbol} SEKARANG di harga pasar tanpa menunggu rebound?`)) return;
  try {
    const res = await authFetch(`/api/pending-signals/${encodeURIComponent(symbol)}/trigger`, {
      method: 'POST',
    }).then(r => r.json());
    if (res.success && res.status) {
      renderStatus(res.status);
    } else {
      alert(`Gagal trigger: ${res.message || 'Error saat eksekusi'}`);
    }
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}
window.triggerPendingSignalNow = triggerPendingSignalNow;

// ==========================================
// MODAL SETTINGS (PERSISTENT & FLOATING FOOTER)
// ==========================================
let settingsFormInitialized = false;
let isFormModifiedByUser = false;

function populateSettingsForm(cfg) {
  if (!cfg) return;
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (!el || val === undefined || val === null) return;
    if (el.tagName === 'SELECT' && !isNaN(Number(val))) {
      const numVal = Number(val);
      let matched = false;
      for (const opt of el.options) {
        if (!isNaN(Number(opt.value)) && Math.abs(Number(opt.value) - numVal) < 0.001) {
          el.value = opt.value;
          matched = true;
          break;
        }
      }
      if (!matched) el.value = String(val);
    } else {
      el.value = val;
    }
  };

  setVal('cfg-trigger-strategy', cfg.triggerStrategy || 'SMART_MONEY');
  const smCfg = cfg.smartMoney || {};
  const smCheckbox = document.getElementById('cfg-sm-enabled');
  if (smCheckbox) smCheckbox.checked = smCfg.enabled !== false;
  setVal('cfg-sm-direction', smCfg.direction || 'BOTH');
  setVal('cfg-sm-signal-driver', smCfg.signalDriver || 'SMART_TRADER');
  setVal('cfg-sm-period', smCfg.period || '5m');
  setVal('cfg-sm-thresh-short', Math.round((smCfg.thresholdShortRatio || 0.60) * 100));
  setVal('cfg-sm-thresh-long', Math.round((smCfg.thresholdLongRatio || 0.60) * 100));
  const smRetailShortCheckbox = document.getElementById('cfg-sm-retail-trap-short');
  if (smRetailShortCheckbox) smRetailShortCheckbox.checked = !!smCfg.retailTrapFilterShort;
  const smRetailCheckbox = document.getElementById('cfg-sm-retail-trap');
  if (smRetailCheckbox) smRetailCheckbox.checked = smCfg.retailTrapFilterLong !== undefined ? !!smCfg.retailTrapFilterLong : (smCfg.retailTrapFilter !== false);
  setVal('cfg-sm-retail-trap-thresh-short', smCfg.retailTrapThresholdShort ?? 50);
  setVal('cfg-sm-retail-trap-thresh-long', smCfg.retailTrapThresholdLong ?? 50);
  setVal('cfg-sm-tp-pct', smCfg.takeProfitPct ?? 1.5);
  setVal('cfg-sm-sl-pct', smCfg.stopLossPct ?? 1.2);
  setVal('cfg-sm-margin', smCfg.marginUsdt ?? 5);
  setVal('cfg-sm-leverage', smCfg.leverage ?? cfg.leverage ?? 5);
  const unifiedMaxOnLoad = Math.max(smCfg.maxConcurrentPositions || 0, cfg.grid?.maxConcurrentCoins || 0) || 3;
  setVal('cfg-sm-max-positions', unifiedMaxOnLoad);
  setVal('cfg-sm-cooldown', smCfg.cooldownMinutes ?? 30);
  setVal('cfg-sm-max-hold-hours', smCfg.maxHoldHours ?? 8);
  setVal('cfg-sm-entry-order-type', smCfg.entryOrderType || 'LIMIT');
  setVal('cfg-sm-limit-wait-sec', smCfg.limitWaitSeconds ?? 15);
  setVal('cfg-sm-layers', smCfg.entryLayers ?? 1);
  setVal('cfg-sm-layer-spacing', smCfg.layerSpacingPct ?? 0.8);
  const smProgSpaceCb = document.getElementById('cfg-sm-progressive-spacing');
  if (smProgSpaceCb) smProgSpaceCb.checked = smCfg.progressiveSpacingEnabled !== false;
  setVal('cfg-sm-max-coin-margin', smCfg.maxTotalMarginPerCoin ?? 50);
  setVal('cfg-sm-grid-emergency-sl', smCfg.gridEmergencySlBufferPct ?? 3.0);
  const smLadderCb = document.getElementById('cfg-sm-ladder-exit');
  if (smLadderCb) smLadderCb.checked = smCfg.ladderExitEnabled !== false;
  setVal('cfg-sm-ladder-steps', smCfg.ladderSteps ?? 4);
  setVal('cfg-sm-martingale-mult', smCfg.martingaleMultiplier ?? 1.10);
  if (typeof toggleSmLayerSpacing === 'function') toggleSmLayerSpacing();
  const smTrailingCb = document.getElementById('cfg-sm-trailing-tp');
  if (smTrailingCb) smTrailingCb.checked = smCfg.trailingTpEnabled !== false;
  setVal('cfg-sm-trailing-callback', smCfg.trailingCallbackPct ?? 0.3);
  const smRsiCb = document.getElementById('cfg-sm-rsi-filter');
  if (smRsiCb) smRsiCb.checked = smCfg.rsiFilterEnabled !== false;
  setVal('cfg-sm-min-rsi-short', smCfg.minRsiShort ?? 48);
  setVal('cfg-sm-max-rsi-short', smCfg.maxRsiShort ?? 65);
  setVal('cfg-sm-max-rsi-long', smCfg.maxRsiLong ?? 62);
  const smFundingCb = document.getElementById('cfg-sm-funding-filter-enabled');
  if (smFundingCb) smFundingCb.checked = smCfg.fundingRateFilterEnabled !== false;
  setVal('cfg-sm-min-funding-short', smCfg.minFundingRatePct ?? -0.02);
  setVal('cfg-sm-max-funding-long', smCfg.maxFundingRatePct ?? 0.10);
  const smRangeCb = document.getElementById('cfg-sm-range-filter-enabled');
  if (smRangeCb) smRangeCb.checked = !!smCfg.min24hRangeFilterEnabled;
  setVal('cfg-sm-min-range-pct', smCfg.min24hRangePct ?? 12);

  const smChangeCb = document.getElementById('cfg-sm-change-filter-enabled');
  if (smChangeCb) smChangeCb.checked = !!smCfg.min24hChangeFilterEnabled;
  setVal('cfg-sm-min-change-pct', smCfg.min24hChangePct ?? 7);

  const smRvolCb = document.getElementById('cfg-sm-rvol-filter-enabled');
  if (smRvolCb) smRvolCb.checked = !!smCfg.rvolFilterEnabled;
  setVal('cfg-sm-min-rvol-mult', smCfg.minRvolMultiplier ?? 1.5);
  const smPullbackCb = document.getElementById('cfg-sm-pullback-enabled');
  if (smPullbackCb) smPullbackCb.checked = smCfg.pullbackConfirmationEnabled !== false && smCfg.executionMode !== 'DIRECT_MARKET';
  setVal('cfg-sm-execution-mode', smCfg.executionMode || 'TWO_STAGE_PULLBACK');
  setVal('cfg-sm-target-anchor', smCfg.pullbackTargetAnchor || 'WHALE_VWAP_OR_ATR');
  setVal('cfg-sm-whale-premium', smCfg.whaleMaxPremiumPct ?? 0.15);
  setVal('cfg-sm-atr-pullback-mult', smCfg.atrPullbackMultiplier ?? 0.4);
  setVal('cfg-sm-rebound-pct', smCfg.reboundThresholdPct ?? 0.15);
  setVal('cfg-sm-rebound-short-pct', smCfg.reboundThresholdShortPct ?? 0.25);
  setVal('cfg-sm-signal-ttl', smCfg.signalTtlMinutes ?? 30);
  setVal('cfg-sm-invalidation-pct', smCfg.invalidationThresholdPct ?? 1.2);
  setVal('cfg-sm-pullback-min', smCfg.pullbackMinPct ?? 0.3);
  setVal('cfg-sm-pullback-wait', smCfg.pullbackMaxWaitSeconds ?? 12);
  const smDistCb = document.getElementById('cfg-sm-whale-dist-enabled');
  if (smDistCb) smDistCb.checked = smCfg.whaleDistanceFilterEnabled !== false;
  setVal('cfg-sm-whale-max-dist', smCfg.maxWhaleDistancePct ?? 1.5);
  const smWhaleHealthCb = document.getElementById('cfg-sm-whale-health-enabled');
  if (smWhaleHealthCb) smWhaleHealthCb.checked = smCfg.whaleHealthFilterEnabled !== false;
  setVal('cfg-sm-min-whale-winrate', smCfg.minWhaleWinratePct ?? 50);
  setVal('cfg-sm-max-whale-adverse', smCfg.maxWhaleAdverseLossPct ?? 0.8);
  const smStructSlCb = document.getElementById('cfg-sm-structural-sl-enabled');
  if (smStructSlCb) smStructSlCb.checked = smCfg.structuralSlEnabled !== false;
  setVal('cfg-sm-structural-sl-buffer', smCfg.structuralSlBufferPct ?? 0.3);

  const smAtrCb = document.getElementById('cfg-sm-atr-filter-enabled');
  if (smAtrCb) smAtrCb.checked = smCfg.atrFilterEnabled !== false;
  setVal('cfg-sm-atr-timeframe', smCfg.atrTimeframe || '15m');
  setVal('cfg-sm-atr-period', smCfg.atrPeriod ?? 14);
  setVal('cfg-sm-min-atr-pct', smCfg.minAtrPct ?? 0.8);
  setVal('cfg-sm-max-atr-pct', smCfg.maxAtrPct ?? 3.0);
  const smAtrDynCb = document.getElementById('cfg-sm-atr-dynamic-sltp');
  if (smAtrDynCb) smAtrDynCb.checked = smCfg.atrDynamicSlTpEnabled !== false;
  setVal('cfg-sm-atr-sl-mult', smCfg.atrSlMultiplier ?? 2.0);
  setVal('cfg-sm-max-sl-pct', smCfg.maxStopLossPct ?? 2.5);
  setVal('cfg-sm-atr-tp-mult', smCfg.atrTpMultiplier ?? 1.0);
  const smAutoBepCb = document.getElementById('cfg-sm-auto-bep');
  if (smAutoBepCb) smAutoBepCb.checked = smCfg.autoBepEnabled !== false;
  setVal('cfg-sm-atr-bep-mult', smCfg.atrBepTriggerMultiplier ?? 0.6);
  setVal('cfg-sm-auto-bep-buffer-pct', smCfg.autoBepBufferPct ?? 0.3);
  const smSmartTraderCb = document.getElementById('cfg-sm-smart-trader-filter');
  if (smSmartTraderCb) smSmartTraderCb.checked = smCfg.smartTraderFilterEnabled !== false;
  setVal('cfg-sm-smart-trader-min-ratio', smCfg.smartTraderMinRatio ?? 30);
  const fallbackWhale = smCfg.minWhaleRatio ?? 30;
  setVal('cfg-sm-min-whale-ratio-long', smCfg.minWhaleRatioLong ?? fallbackWhale);
  setVal('cfg-sm-min-whale-ratio-short', smCfg.minWhaleRatioShort ?? fallbackWhale);
  setVal('cfg-sm-min-whale-ratio', fallbackWhale);
  const smEmaCb = document.getElementById('cfg-sm-ema-filter-enabled');
  if (smEmaCb) smEmaCb.checked = !!smCfg.emaFilterEnabled;
  setVal('cfg-sm-ema-timeframe', smCfg.emaTimeframe || '15m');
  setVal('cfg-sm-ema-period', smCfg.emaPeriod ?? 50);
  setVal('cfg-sm-min-ema-distance', smCfg.minEmaDistancePct ?? 1.0);
  setVal('cfg-sm-max-ema-distance', smCfg.maxEmaDistancePct ?? 5.0);
  const smBtcTrendCb = document.getElementById('cfg-sm-btc-trend-enabled');
  if (smBtcTrendCb) smBtcTrendCb.checked = smCfg.btcTrendFilterEnabled !== false;
  setVal('cfg-sm-btc-trend-tf', smCfg.btcTrendTimeframe || '1h');
  setVal('cfg-sm-btc-trend-ema', smCfg.btcTrendEmaPeriod ?? 50);
  setVal('cfg-sm-btc-trend-deadband', smCfg.btcTrendDeadbandPct ?? 0.25);
  setVal('cfg-sm-btc-drop-threshold', smCfg.btcDropThresholdPct ?? 1.0);
  const smBtcInheritCb = document.getElementById('cfg-sm-btc-trend-inherit');
  if (smBtcInheritCb) smBtcInheritCb.checked = smCfg.btcTrendInheritSideways !== false;
  const smLowVolCb = document.getElementById('cfg-sm-low-vol-enabled');
  if (smLowVolCb) smLowVolCb.checked = smCfg.lowVolumeAdaptiveEnabled !== false;
  setVal('cfg-sm-low-vol-thresh', smCfg.lowVolumeThresholdUsdt ?? 20000000);
  setVal('cfg-sm-low-vol-margin-divisor', smCfg.lowVolumeMarginDivisor ?? 2);
  setVal('cfg-sm-low-vol-sl-mult', smCfg.lowVolumeSlMultiplier ?? smCfg.lowVolumeSlTpMultiplier ?? 2.0);
  setVal('cfg-sm-low-vol-tp-mult', smCfg.lowVolumeTpMultiplier ?? 1.0);

  if (typeof toggleSmLayerSpacing === 'function') toggleSmLayerSpacing();
  if (typeof toggleSmTrailingInput === 'function') toggleSmTrailingInput();
  if (typeof toggleSmRsiInput === 'function') toggleSmRsiInput();
  if (typeof toggleSmPullbackInput === 'function') toggleSmPullbackInput();
  if (typeof toggleSmWhaleDistInput === 'function') toggleSmWhaleDistInput();
  if (typeof toggleSmWhaleHealthInput === 'function') toggleSmWhaleHealthInput();
  if (typeof toggleSmSmartTraderInput === 'function') toggleSmSmartTraderInput();
  if (typeof updateSmDriverLabels === 'function') updateSmDriverLabels();
  if (typeof toggleSmStructuralSlInput === 'function') toggleSmStructuralSlInput();
  if (typeof toggleSmAtrInput === 'function') toggleSmAtrInput();
  if (typeof toggleSmAtrDynamicInputs === 'function') toggleSmAtrDynamicInputs();
  if (typeof toggleSmAutoBepInput === 'function') toggleSmAutoBepInput();
  if (typeof toggleSmEmaInput === 'function') toggleSmEmaInput();
  if (typeof toggleSmBtcTrendInput === 'function') toggleSmBtcTrendInput();
  if (typeof toggleSmLowVolInput === 'function') toggleSmLowVolInput();
  if (typeof toggleSmFundingInput === 'function') toggleSmFundingInput();
  if (typeof toggleStrategySettingsView === 'function') toggleStrategySettingsView();

  setVal('cfg-mode', cfg.tradingMode || 'PAPER');
  setVal('cfg-virtual-balance', cfg.paperTrading?.initialVirtualBalance ?? currentStatus?.virtualBalance ?? 245);
  setVal('cfg-leverage', cfg.leverage || 5);
  setVal('cfg-margin-type', cfg.marginType || 'CROSSED');
  setVal('cfg-spike-pct', cfg.scanner?.spikeMinPercent || 2.0);
  setVal('cfg-min-24h-vol', cfg.scanner?.min24hVolumeUsdt ?? 1500000);
  setVal('cfg-max-24h-vol', cfg.scanner?.max24hVolumeUsdt ?? 300000000);
  setVal('cfg-max-spread', cfg.scanner?.maxSpreadPct ?? 0.25);
  const abCheckbox = document.getElementById('cfg-auto-blacklist');
  if (abCheckbox) abCheckbox.checked = !!cfg.scanner?.autoBlacklist;
  setVal('cfg-max-24h-change', cfg.scanner?.max24hChangePct ?? 0);
  setVal('cfg-min-24h-change', cfg.scanner?.min24hChangePct ?? -20);
  const wickFundingCb = document.getElementById('cfg-wick-funding-enabled');
  if (wickFundingCb) wickFundingCb.checked = cfg.scanner?.fundingRateFilterEnabled !== false;
  setVal('cfg-wick-min-funding', cfg.scanner?.minFundingRatePct ?? -0.10);
  setVal('cfg-wick-max-funding', cfg.scanner?.maxFundingRatePct ?? 0);

  const emaTrendCheckbox = document.getElementById('cfg-ema-trend-enabled');
  if (emaTrendCheckbox) {
    emaTrendCheckbox.checked = !!cfg.scanner?.emaTrendFilterEnabled;
  }
  setVal('cfg-ema-fast-period', cfg.scanner?.emaTrendFastPeriod ?? 9);
  setVal('cfg-ema-slow-period', cfg.scanner?.emaTrendSlowPeriod ?? 21);

  const qualityCheckbox = document.getElementById('cfg-quality-score-enabled');
  if (qualityCheckbox) {
    qualityCheckbox.checked = !!cfg.scanner?.tradeQualityScoringEnabled;
  }
  setVal('cfg-quality-threshold', cfg.scanner?.tradeQualityThreshold ?? 60);

  setVal('cfg-tp-pct', cfg.exit?.takeProfitPct || 1.0);
  setVal('cfg-sl-pct', cfg.exit?.hardStopLossPct || 4.5);
  setVal('cfg-max-hold', cfg.exit?.maxHoldMinutes || 60);

  const atrCheckbox = document.getElementById('cfg-atr-dynamic-enabled');
  if (atrCheckbox) {
    atrCheckbox.checked = !!cfg.exit?.atrDynamicSlTpEnabled;
  }
  setVal('cfg-atr-period', cfg.exit?.atrPeriod ?? 14);
  setVal('cfg-atr-sl-multiplier', cfg.exit?.atrSlMultiplier ?? 2.0);
  setVal('cfg-atr-tp-multiplier', cfg.exit?.atrTpMultiplier ?? 1.0);
  const atrDeferCheckbox = document.getElementById('cfg-atr-defer-hard-stop');
  if (atrDeferCheckbox) {
    atrDeferCheckbox.checked = cfg.exit?.atrDeferHardStopBeforeLastLayer !== false;
  }
  setVal('cfg-atr-min-layers', cfg.exit?.atrMinLayersToProtect ?? 0);
  setVal('cfg-grid-emergency-sl-buffer', cfg.exit?.gridEmergencySlBufferPct ?? 2.5);

  // Perpanjangan Waktu Hold saat Candle 1m Merah
  const erhCheckbox = document.getElementById('cfg-extend-hold-red-enabled');
  if (erhCheckbox) {
    erhCheckbox.checked = cfg.exit?.extendHoldOnRedCandleEnabled !== false;
    toggleExtendHoldRedInput();
  }
  setVal('cfg-extend-hold-seconds', cfg.exit?.extendHoldSeconds || 30);
  setVal('cfg-extend-hold-max-extensions', cfg.exit?.maxHoldExtensions || 6);
  const brCheckbox = document.getElementById('cfg-bottom-rejection-enabled');
  if (brCheckbox) {
    brCheckbox.checked = !!cfg.scanner?.skipBottomRejectionEnabled;
    toggleBottomRejectionInput();
  }
  setVal('cfg-bottom-rejection-range', cfg.scanner?.bottomRejectionMinRangePct || 1.5);
  setVal('cfg-bottom-rejection-ratio', cfg.scanner?.bottomRejectionWickRatio || 2.0);
  const uwpCheckbox = document.getElementById('cfg-upper-wick-pullback-enabled');
  if (uwpCheckbox) {
    uwpCheckbox.checked = !!cfg.scanner?.upperWickPullbackEnabled;
    toggleUpperWickInput();
  }
  setVal('cfg-upper-wick-pullback-min', cfg.scanner?.upperWickPullbackMinPct ?? 0.3);
  setVal('cfg-upper-wick-pullback-wait', cfg.scanner?.upperWickPullbackMaxWaitSeconds ?? 5);
  setVal('cfg-upper-wick-pullback-cooldown', cfg.scanner?.upperWickCooldownMinutes ?? cfg.scanner?.cooldownMinutes ?? 10);
  const tradeGapCheckbox = document.getElementById('cfg-trade-gap-enabled');
  if (tradeGapCheckbox) {
    tradeGapCheckbox.checked = cfg.scanner?.tradeGapFilterEnabled !== false;
    toggleTradeGapInput();
  }
  setVal('cfg-max-trade-gap-seconds', cfg.scanner?.maxTradeGapSeconds ?? 10);
  setVal('cfg-trade-gap-cooldown', cfg.scanner?.tradeGapCooldownMinutes ?? 5);
  setVal('cfg-min-rsi', cfg.scanner?.minRsi1m ?? 50);
  setVal('cfg-min-rsi-cooldown', cfg.scanner?.minRsiCooldownMinutes ?? 10);
  setVal('cfg-max-rsi', cfg.scanner?.maxRsi1m > 0 ? cfg.scanner.maxRsi1m : '');
  setVal('cfg-max-rsi-cooldown', cfg.scanner?.maxRsiCooldownMinutes ?? 10);
  const amStFilterCb = document.getElementById('cfg-am-smart-trader-filter-enabled');
  if (amStFilterCb) {
    amStFilterCb.checked = cfg.scanner?.smartTraderFilterEnabled !== false;
    if (typeof toggleAmSmartTraderFilter === 'function') toggleAmSmartTraderFilter();
  }
  setVal('cfg-am-smart-trader-min-long-pct', cfg.scanner?.smartTraderMinLongPct ?? 55);
  const amStBlockCb = document.getElementById('cfg-am-smart-trader-block-unavailable');
  if (amStBlockCb) amStBlockCb.checked = cfg.scanner?.smartTraderBlockIfUnavailable !== false;
  setVal('cfg-am-smart-trader-cooldown', cfg.scanner?.smartTraderCooldownMinutes ?? 5);
  setVal('cfg-min-vol-ratio', cfg.scanner?.minVolRatio ?? 1.0);
  setVal('cfg-min-vol-ratio-cooldown', cfg.scanner?.minVolRatioCooldownMinutes ?? 5);
  setVal('cfg-max-vol-ratio', cfg.scanner?.maxVolRatio ?? 20.0);
  setVal('cfg-max-vol-ratio-cooldown', cfg.scanner?.maxVolRatioCooldownMinutes ?? 10);
  const eemCheckbox = document.getElementById('cfg-early-exit-momentum-enabled');
  if (eemCheckbox) eemCheckbox.checked = !!cfg.exit?.earlyExitMomentumEnabled;
  setVal('cfg-early-exit-min-layers-pct', cfg.exit?.earlyExitMinLayersPct ?? 60);
  setVal('cfg-early-exit-min-loss-sl-pct', cfg.exit?.earlyExitMinLossSlPct ?? 60);
  setVal('cfg-early-exit-candles', cfg.exit?.earlyExitMinBullishCandles || 5);
  setVal('cfg-early-exit-rise', cfg.exit?.earlyExitMinRisePct || 1.5);
  setVal('cfg-early-exit-cooldown', cfg.exit?.earlyExitCooldownMinutes || 60);
  setVal('cfg-hard-sl-cooldown', cfg.exit?.hardStopCooldownMinutes || 180);

  // Partial Take Profit
  const ptCheckbox = document.getElementById('cfg-partial-tp-enabled');
  if (ptCheckbox) {
    ptCheckbox.checked = !!cfg.exit?.partialTpEnabled;
    togglePartialTpInput();
  }
  setVal('cfg-tp2-pct', cfg.exit?.takeProfit2Pct ?? (cfg.exit?.takeProfitPct ? Math.round(cfg.exit.takeProfitPct * 2.2 * 10) / 10 : 2.2));
  setVal('cfg-partial-tp-ratio', cfg.exit?.partialTpRatio ? Math.round(cfg.exit.partialTpRatio * 100) : 65);
  if (typeof updateTpPortionHint === 'function') updateTpPortionHint();

  // Exit Ladder (Cicil Keluar Bertahap) Wick Sniper
  const ladderCb = document.getElementById('cfg-ladder-exit-enabled');
  if (ladderCb) {
    ladderCb.checked = !!cfg.exit?.ladderExitEnabled;
    if (typeof toggleLadderExitInput === 'function') toggleLadderExitInput();
  }
  setVal('cfg-ladder-steps', cfg.exit?.ladderSteps ?? 3);
  setVal('cfg-tp3-pct', cfg.exit?.takeProfit3Pct ?? 4.5);
  if (typeof updateLadderStepsDescription === 'function') updateLadderStepsDescription();

  // Dynamic Spike Threshold Anti-Martingale (WIB / UTC+7)
  const amDynSpikeCb = document.getElementById('cfg-am-dynamic-spike-enabled');
  if (amDynSpikeCb) {
    amDynSpikeCb.checked = cfg.scanner?.dynamicWeekendSpikeEnabled !== false;
    if (typeof toggleAmDynamicSpikeInput === 'function') toggleAmDynamicSpikeInput();
  }
  setVal('cfg-am-spike-weekend', cfg.scanner?.weekendSpikeMinPercent ?? 2.5);
  setVal('cfg-am-spike-weekday', cfg.scanner?.weekdaySpikeMinPercent ?? 2.3);

  // Auto-Ladder Anti-Martingale (Regime Switching WR 20 Trade)
  const amAutoLadderCb = document.getElementById('cfg-am-auto-ladder-enabled');
  if (amAutoLadderCb) {
    amAutoLadderCb.checked = !!cfg.exit?.antiMartingaleAutoLadderEnabled;
    if (typeof toggleAmAutoLadderInput === 'function') toggleAmAutoLadderInput();
  }
  setVal('cfg-am-ladder-wr-low', cfg.exit?.antiMartingaleLadderWrLow ?? 52);
  setVal('cfg-am-ladder-wr-high', cfg.exit?.antiMartingaleLadderWrHigh ?? 60);
  setVal('cfg-am-ladder-steps', cfg.exit?.antiMartingaleLadderSteps ?? 2);
  setVal('cfg-am-ladder-tp1-pct', cfg.exit?.antiMartingaleLadderTp1Pct > 0 ? cfg.exit.antiMartingaleLadderTp1Pct : '');

  // Total Floating Profit Target (Portfolio TP)
  const portTpCheckbox = document.getElementById('cfg-portfolio-tp-enabled');
  if (portTpCheckbox) {
    portTpCheckbox.checked = cfg.exit?.portfolioTpEnabled !== false;
  }
  setVal('cfg-portfolio-tp-target', cfg.exit?.portfolioTpTargetPct ?? 10.0);
  setVal('cfg-portfolio-tp-min-profit', cfg.exit?.portfolioTpMinProfitPct ?? 0.5);

  // Regime Shift / Trend Shift Exit
  const trendShiftCheckbox = document.getElementById('cfg-trend-shift-exit-enabled');
  if (trendShiftCheckbox) {
    trendShiftCheckbox.checked = cfg.exit?.trendShiftExitEnabled !== false;
  }
  setVal('cfg-trend-shift-min-profit', cfg.exit?.trendShiftMinProfitPct ?? 0.5);
  const trendShiftLossCheckbox = document.getElementById('cfg-trend-shift-close-on-loss');
  if (trendShiftLossCheckbox) {
    trendShiftLossCheckbox.checked = cfg.exit?.trendShiftCloseOnLoss !== false;
  }
  setVal('cfg-trend-shift-btc-delta', cfg.exit?.trendShiftBtcDeltaPct ?? 0.5);
  setVal('cfg-trend-shift-cooldown-mins', cfg.exit?.trendShiftCooldownMinutes ?? 45);

  // Emergency BEP Defense
  const bepDefCheckbox = document.getElementById('cfg-bep-defense-enabled');
  if (bepDefCheckbox) {
    bepDefCheckbox.checked = cfg.exit?.bepDefenseEnabled !== false;
    toggleBepDefenseInput();
  }
  const bepFinalCheckbox = document.getElementById('cfg-bep-final-layer-enabled');
  if (bepFinalCheckbox) {
    bepFinalCheckbox.checked = cfg.exit?.bepFinalLayerEnabled !== false;
  }
  setVal('cfg-bep-max-layers-trigger', cfg.exit?.bepMaxLayersTrigger ?? 0);
  setVal('cfg-bep-fast-fill-seconds', cfg.exit?.bepFastFillSeconds ?? 120);
  setVal('cfg-bep-fast-fill-layers', cfg.exit?.bepFastFillMinLayers ?? 0);
  setVal('cfg-bep-buffer-pct', cfg.exit?.bepBufferPct ?? 0.08);
  setVal('cfg-bep-cooldown', cfg.exit?.bepCooldownMinutes ?? 15);

  // Trailing Stop Loss
  const tsCheckbox = document.getElementById('cfg-trailing-sl-enabled');
  if (tsCheckbox) {
    tsCheckbox.checked = !!cfg.exit?.trailingSlEnabled;
    toggleTrailingSL();
  }

  // Trailing Take Profit (Trailing Callback)
  const ttpCheckbox = document.getElementById('cfg-trailing-tp-enabled');
  if (ttpCheckbox) {
    ttpCheckbox.checked = !!cfg.exit?.trailingTpEnabled;
    toggleTrailingTpInput();
  }
  setVal('cfg-trailing-tp-callback', cfg.exit?.trailingCallbackPct || 0.4);

  setVal('cfg-margin-layer', cfg.grid?.marginPerLayerUsdt || 3);
  setVal('cfg-max-margin', cfg.grid?.maxTotalMarginPerCoin || 50);
  setVal('cfg-total-layers', cfg.grid?.totalLayers || 25);
  setVal('cfg-layer-spacing', cfg.grid?.layerSpacingPct || 1.2);
  setVal('cfg-max-coins', typeof unifiedMaxOnLoad !== 'undefined' ? unifiedMaxOnLoad : (cfg.grid?.maxConcurrentCoins || 2));
  setVal('cfg-martingale', cfg.grid?.martingaleMultiplier || 1.1);
  setVal('cfg-grid-sizing-type', cfg.grid?.sizingType || 'GEOMETRIC');
  setVal('cfg-grid-arithmetic-step', cfg.grid?.arithmeticStepPct ?? 25);
  setVal('cfg-grid-max-margin-cap', cfg.grid?.maxMarginPerLayerCap ?? 55);
  setVal('cfg-grid-layer-delay-sec', cfg.grid?.minLayerFillDelaySeconds ?? 10);
  const deployAllCheckbox = document.getElementById('cfg-grid-deploy-all-layers');
  if (deployAllCheckbox) {
    deployAllCheckbox.checked = !!cfg.grid?.deployAllLayersAtOnce;
  }
  if (window.toggleGridSizingInputs) window.toggleGridSizingInputs();

  const exhCheckbox = document.getElementById('cfg-exhaustion-enabled');
  if (exhCheckbox) {
    exhCheckbox.checked = !!cfg.scanner?.exhaustionModeEnabled;
    if (window.toggleExhaustionSettings) window.toggleExhaustionSettings();
  }
  setVal('cfg-exhaustion-min-change', cfg.scanner?.exhaustionMin24hChangePct ?? 30);
  setVal('cfg-exhaustion-min-vol', cfg.scanner?.exhaustionMin24hVolumeUsdt ?? 30000000);
  setVal('cfg-exhaustion-timeframe', cfg.scanner?.exhaustionTimeframe || '2m');
  setVal('cfg-exhaustion-ma-period', cfg.scanner?.exhaustionMaPeriod ?? 7);
  setVal('cfg-exhaustion-min-dev', cfg.scanner?.exhaustionMinDeviationPct ?? 6.0);
  setVal('cfg-exhaustion-min-range', cfg.scanner?.exhaustionMinCandleRangePct ?? 5.0);
  setVal('cfg-exhaustion-vol-mult', cfg.scanner?.exhaustionMinVolMultiplier ?? 2.0);
  setVal('cfg-cooldown', cfg.scanner?.cooldownMinutes || 20);
  setVal('cfg-data-source', cfg.scanner?.dataSource || 'WEBSOCKET');
  setVal('cfg-polling-interval', String(cfg.scanner?.pollingIntervalMs || 1000));
  toggleDataSourceGroup();
  setVal('cfg-api-key', cfg.apiKey || '');
  setVal('cfg-api-secret', cfg.apiSecret || '');

  // Telegram Notifications
  const tg = cfg.telegram || {};
  const tgCheckbox = document.getElementById('cfg-tg-enabled');
  if (tgCheckbox) {
    tgCheckbox.checked = !!tg.enabled;
    toggleTelegramInputs();
  }
  setVal('cfg-tg-token', tg.botToken || '');
  setVal('cfg-tg-chatid', tg.chatId || '');
  const setChecked = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.checked = val !== undefined ? !!val : true;
  };
  setChecked('cfg-tg-on-new', tg.notifyOnNewOrder);
  setChecked('cfg-tg-on-layer', tg.notifyOnLayerFill);
  setChecked('cfg-tg-on-close', tg.notifyOnClose);
  setChecked('cfg-tg-on-emergency', tg.notifyOnEmergency !== false);
  setChecked('cfg-tg-on-autobl', tg.notifyOnAutoBlacklist !== false);
  setChecked('cfg-tg-on-reversal', tg.notifyOnReversal !== false);
  setVal('cfg-tg-heartbeat-hours', tg.heartbeatIntervalHours ?? 6);

  // Risk Management
  setVal('cfg-risk-max-daily-loss', cfg.risk?.maxDailyLossUsdt ?? 30);
  setVal('cfg-risk-min-balance', cfg.risk?.minSafetyBalanceUsdt ?? 15);

  // Trading Schedule (Prime Time & Weekend Guard)
  const schedCfg = cfg.schedule || {};
  const schedEnabledCb = document.getElementById('cfg-schedule-enabled');
  if (schedEnabledCb) schedEnabledCb.checked = schedCfg.enabled !== false;
  const schedWeekendCb = document.getElementById('cfg-schedule-block-weekends');
  if (schedWeekendCb) schedWeekendCb.checked = schedCfg.blockWeekends !== false;
  setVal('cfg-schedule-friday-cutoff', schedCfg.fridayCutoffTime || '23:00');
  const schedSunCb = document.getElementById('cfg-schedule-sunday-open');
  if (schedSunCb) schedSunCb.checked = !!schedCfg.sundayNightOpen;
  setVal('cfg-schedule-sunday-time', schedCfg.sundayNightStartTime || '22:00');

  const p1Cb = document.getElementById('cfg-schedule-p1-enabled');
  if (p1Cb) p1Cb.checked = schedCfg.primeTime1Enabled !== false;
  setVal('cfg-schedule-p1-start', schedCfg.primeTime1Start || '14:30');
  setVal('cfg-schedule-p1-end', schedCfg.primeTime1End || '17:00');

  const p2Cb = document.getElementById('cfg-schedule-p2-enabled');
  if (p2Cb) p2Cb.checked = schedCfg.primeTime2Enabled !== false;
  setVal('cfg-schedule-p2-start', schedCfg.primeTime2Start || '19:30');
  setVal('cfg-schedule-p2-end', schedCfg.primeTime2End || '23:30');

  const p3Cb = document.getElementById('cfg-schedule-p3-enabled');
  if (p3Cb) p3Cb.checked = schedCfg.primeTime3Enabled !== false;
  setVal('cfg-schedule-p3-start', schedCfg.primeTime3Start || '07:00');
  setVal('cfg-schedule-p3-end', schedCfg.primeTime3End || '09:30');

  // Whitelist
  const wlCheckbox = document.getElementById('cfg-whitelist-enabled');
  if (wlCheckbox) {
    wlCheckbox.checked = !!cfg.scanner?.whitelistEnabled;
    toggleWhitelistInput();
  }
  const wlSymbols = (cfg.scanner?.whitelistSymbols || []).filter(Boolean);
  setVal('cfg-whitelist-symbols', wlSymbols.join(', '));
  const wlInst = coinSelectorInstances['cfg-whitelist'];
  if (wlInst) {
    wlInst.selected.clear();
    wlSymbols.forEach((s) => wlInst.selected.add(s.toUpperCase()));
    renderCoinSelector('cfg-whitelist');
  }
  setVal('cfg-exclude-symbols', (cfg.scanner?.excludeSymbols ?? ['USDCUSDT', 'FDUSDUSDT', 'BTCUSDT', 'ETHUSDT']).join(', '));

  // Momentum Long
  const longEnabledCheckbox = document.getElementById('cfg-long-enabled');
  if (longEnabledCheckbox) {
    longEnabledCheckbox.checked = cfg.momentumLong?.enabled !== false;
    if (typeof window.toggleLongSettingsGroup === 'function') window.toggleLongSettingsGroup();
  }
  setVal('cfg-long-min-surge', cfg.momentumLong?.minSurgePct ?? 3.0);
  setVal('cfg-long-min-vol-ratio', cfg.momentumLong?.minVolRatio ?? 4.0);
  const longMaxRsiEnabled = document.getElementById('cfg-long-max-rsi-enabled');
  if (longMaxRsiEnabled) longMaxRsiEnabled.checked = cfg.momentumLong?.maxRsiFilterEnabled === true;
  setVal('cfg-long-max-rsi', cfg.momentumLong?.maxRsi1m ?? 80);
  setVal('cfg-long-max-funding', cfg.momentumLong?.maxFundingRatePct ?? 0.05);
  setVal('cfg-long-margin', cfg.momentumLong?.marginUsdt ?? 3);
  setVal('cfg-long-leverage', cfg.momentumLong?.leverage ?? 5);
  setVal('cfg-long-tp', cfg.momentumLong?.takeProfitPct ?? 6.0);
  const longTrailingCheckbox = document.getElementById('cfg-long-trailing-enabled');
  if (longTrailingCheckbox) {
    longTrailingCheckbox.checked = cfg.momentumLong?.trailingTpEnabled !== false;
  }
  setVal('cfg-long-trailing-activation', cfg.momentumLong?.trailingActivationPct ?? 1.5);
  setVal('cfg-long-trailing-callback', cfg.momentumLong?.trailingCallbackPct ?? 0.8);
  setVal('cfg-long-sl', cfg.momentumLong?.stopLossPct ?? 2.5);
  setVal('cfg-long-max-hold', cfg.momentumLong?.maxHoldMinutes ?? 60);
  setVal('cfg-long-cooldown', cfg.momentumLong?.cooldownMinutes ?? 15);
}

window.toggleLongSettingsGroup = function() {
  const isEnabled = document.getElementById('cfg-long-enabled')?.checked;
  const group = document.getElementById('cfg-long-params-group');
  if (group) group.style.display = isEnabled ? 'flex' : 'none';
};

window.toggleExhaustionSettings = function() {
  const isEnabled = document.getElementById('cfg-exhaustion-enabled')?.checked;
  const group = document.getElementById('cfg-exhaustion-params-group');
  if (group) {
    group.style.opacity = isEnabled ? '1' : '0.45';
    group.style.pointerEvents = isEnabled ? 'auto' : 'none';
  }
};

window.toggleGridSizingInputs = function() {
  const type = document.getElementById('cfg-grid-sizing-type')?.value || 'GEOMETRIC';
  const arithBox = document.getElementById('cfg-arithmetic-step-box');
  const capBox = document.getElementById('cfg-max-margin-cap-box');
  const martGroup = document.getElementById('cfg-martingale-group');
  if (type === 'ARITHMETIC') {
    if (arithBox) arithBox.style.display = 'block';
    if (capBox) capBox.style.display = 'block';
    if (martGroup) martGroup.style.opacity = '0.5';
  } else {
    if (arithBox) arithBox.style.display = 'none';
    if (capBox) capBox.style.display = 'none';
    if (martGroup) martGroup.style.opacity = '1';
  }
};

// Preset Early Exit Momentum
window.applyEarlyExitPreset = function(preset) {
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) {
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  const eemCheckbox = document.getElementById('cfg-early-exit-momentum-enabled');
  if (eemCheckbox) {
    eemCheckbox.checked = true;
    eemCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
  }

  isFormModifiedByUser = true;

  if (preset === 'A') {
    setVal('cfg-early-exit-min-layers-pct', 60);
    setVal('cfg-early-exit-min-loss-sl-pct', 60);
    setVal('cfg-early-exit-candles', 5);
    setVal('cfg-early-exit-rise', 1.5);
    setVal('cfg-early-exit-cooldown', 60);
    alert('🎯 Preset Opsi A (Anti-Keluar Dini / Longgar) berhasil dipasang!\n• Min Layer Terisi: 60% (butuh min 4 dari 6 layer)\n• Ambang Rugi: 60% dari Hard SL\n• Candle Momentum: 5 (75s candle hijau nonstop)\n• Kenaikan Min: 1.5%\n• Cooldown: 60 Menit\n\nKlik "Simpan Pengaturan" untuk menyimpan ke server.');
  } else if (preset === 'B') {
    setVal('cfg-early-exit-min-layers-pct', 50);
    setVal('cfg-early-exit-min-loss-sl-pct', 50);
    setVal('cfg-early-exit-candles', 4);
    setVal('cfg-early-exit-rise', 1.2);
    setVal('cfg-early-exit-cooldown', 60);
    alert('🛡️ Preset Opsi B (Moderat) berhasil dipasang!\n• Min Layer Terisi: 50% (butuh min 3 dari 6 layer)\n• Ambang Rugi: 50% dari Hard SL\n• Candle Momentum: 4 (60s candle hijau)\n• Kenaikan Min: 1.2%\n• Cooldown: 60 Menit\n\nKlik "Simpan Pengaturan" untuk menyimpan ke server.');
  }
};

function getSettingsFormData() {
  const getVal = (id, def) => {
    const el = document.getElementById(id);
    return el ? el.value : def;
  };
  const numOr = (id, def) => {
    const raw = getVal(id, '');
    if (raw === '' || raw === null || raw === undefined) return def;
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : def;
  };
  const intOr = (id, def) => {
    const raw = getVal(id, '');
    if (raw === '' || raw === null || raw === undefined) return def;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : def;
  };

  const maxCoinsGlobal = Math.max(1, intOr('cfg-max-coins', 2));
  const rawSmMax = Math.max(1, intOr('cfg-sm-max-positions', maxCoinsGlobal));
  const unifiedMaxCoins = Math.max(maxCoinsGlobal, rawSmMax);

  return {
    triggerStrategy: getVal('cfg-trigger-strategy', 'SMART_MONEY'),
    smartMoney: {
      ...(currentConfig?.smartMoney || {}),
      enabled: !!document.getElementById('cfg-sm-enabled')?.checked,
      direction: getVal('cfg-sm-direction', 'BOTH'),
      signalDriver: getVal('cfg-sm-signal-driver', 'SMART_TRADER'),
      period: getVal('cfg-sm-period', '5m'),
      thresholdShortRatio: numOr('cfg-sm-thresh-short', 60) / 100,
      thresholdLongRatio: numOr('cfg-sm-thresh-long', 60) / 100,
      retailTrapFilter: !!document.getElementById('cfg-sm-retail-trap')?.checked,
      retailTrapFilterShort: !!document.getElementById('cfg-sm-retail-trap-short')?.checked,
      retailTrapFilterLong: document.getElementById('cfg-sm-retail-trap-long') ? !!document.getElementById('cfg-sm-retail-trap-long').checked : !!document.getElementById('cfg-sm-retail-trap')?.checked,
      retailTrapThresholdShort: numOr('cfg-sm-retail-trap-thresh-short', 50),
      retailTrapThresholdLong: numOr('cfg-sm-retail-trap-thresh-long', 50),
      takeProfitPct: numOr('cfg-sm-tp-pct', 1.5),
      stopLossPct: numOr('cfg-sm-sl-pct', 1.2),
      structuralSlEnabled: !!document.getElementById('cfg-sm-structural-sl-enabled')?.checked,
      structuralSlBufferPct: numOr('cfg-sm-structural-sl-buffer', 0.3),
      marginUsdt: numOr('cfg-sm-margin', 5),
      leverage: Math.max(1, intOr('cfg-sm-leverage', 5)),
      maxConcurrentPositions: unifiedMaxCoins,
      cooldownMinutes: intOr('cfg-sm-cooldown', 30),
      maxHoldHours: intOr('cfg-sm-max-hold-hours', 8),
      entryOrderType: getVal('cfg-sm-entry-order-type', 'LIMIT'),
      limitWaitSeconds: intOr('cfg-sm-limit-wait-sec', 15),
      entryLayers: Math.max(1, intOr('cfg-sm-layers', 1)),
      layerSpacingPct: numOr('cfg-sm-layer-spacing', 0.8),
      progressiveSpacingEnabled: !!document.getElementById('cfg-sm-progressive-spacing')?.checked,
      maxTotalMarginPerCoin: numOr('cfg-sm-max-coin-margin', 50),
      gridEmergencySlBufferPct: numOr('cfg-sm-grid-emergency-sl', 3.0),
      ladderExitEnabled: !!document.getElementById('cfg-sm-ladder-exit')?.checked,
      ladderSteps: Math.max(1, intOr('cfg-sm-ladder-steps', 4)),
      martingaleMultiplier: (numOr('cfg-sm-martingale-mult', 1.10) >= 1.0) ? numOr('cfg-sm-martingale-mult', 1.10) : 1.10,
      martingaleMaxCap: currentConfig?.smartMoney?.martingaleMaxCap ?? 1.5,
      trailingTpEnabled: !!document.getElementById('cfg-sm-trailing-tp')?.checked,
      trailingCallbackPct: numOr('cfg-sm-trailing-callback', 0.3),
      rsiFilterEnabled: !!document.getElementById('cfg-sm-rsi-filter')?.checked,
      minRsiShort: numOr('cfg-sm-min-rsi-short', 48),
      maxRsiShort: numOr('cfg-sm-max-rsi-short', 65),
      maxRsiLong: numOr('cfg-sm-max-rsi-long', 62),
      fundingRateFilterEnabled: !!document.getElementById('cfg-sm-funding-filter-enabled')?.checked,
      minFundingRatePct: numOr('cfg-sm-min-funding-short', -0.02),
      maxFundingRatePct: numOr('cfg-sm-max-funding-long', 0.10),
      min24hRangeFilterEnabled: !!document.getElementById('cfg-sm-range-filter-enabled')?.checked,
      min24hRangePct: numOr('cfg-sm-min-range-pct', 12),
      min24hChangeFilterEnabled: !!document.getElementById('cfg-sm-change-filter-enabled')?.checked,
      min24hChangePct: numOr('cfg-sm-min-change-pct', 7),
      rvolFilterEnabled: !!document.getElementById('cfg-sm-rvol-filter-enabled')?.checked,
      minRvolMultiplier: numOr('cfg-sm-min-rvol-mult', 1.5),
      pullbackConfirmationEnabled: !!document.getElementById('cfg-sm-pullback-enabled')?.checked,
      executionMode: document.getElementById('cfg-sm-pullback-enabled')?.checked ? getVal('cfg-sm-execution-mode', 'TWO_STAGE_PULLBACK') : 'DIRECT_MARKET',
      pullbackTargetAnchor: getVal('cfg-sm-target-anchor', 'WHALE_VWAP_OR_ATR'),
      whaleMaxPremiumPct: numOr('cfg-sm-whale-premium', 0.15),
      atrPullbackMultiplier: numOr('cfg-sm-atr-pullback-mult', 0.4),
      reboundThresholdPct: numOr('cfg-sm-rebound-pct', 0.15),
      reboundThresholdShortPct: numOr('cfg-sm-rebound-short-pct', 0.25),
      signalTtlMinutes: intOr('cfg-sm-signal-ttl', 30),
      invalidationThresholdPct: numOr('cfg-sm-invalidation-pct', 1.2),
      pullbackMinPct: numOr('cfg-sm-pullback-min', 0.3),
      pullbackMaxWaitSeconds: intOr('cfg-sm-pullback-wait', 12),
      whaleDistanceFilterEnabled: !!document.getElementById('cfg-sm-whale-dist-enabled')?.checked,
      maxWhaleDistancePct: numOr('cfg-sm-whale-max-dist', 1.5),
      whaleHealthFilterEnabled: !!document.getElementById('cfg-sm-whale-health-enabled')?.checked,
      minWhaleWinratePct: numOr('cfg-sm-min-whale-winrate', 50),
      maxWhaleAdverseLossPct: numOr('cfg-sm-max-whale-adverse', 0.8),
      atrFilterEnabled: !!document.getElementById('cfg-sm-atr-filter-enabled')?.checked,
      atrTimeframe: getVal('cfg-sm-atr-timeframe', '15m'),
      atrPeriod: Math.max(1, intOr('cfg-sm-atr-period', 14)),
      minAtrPct: numOr('cfg-sm-min-atr-pct', 0.8),
      maxAtrPct: numOr('cfg-sm-max-atr-pct', 3.0),
      atrDynamicSlTpEnabled: !!document.getElementById('cfg-sm-atr-dynamic-sltp')?.checked,
      atrSlMultiplier: numOr('cfg-sm-atr-sl-mult', 1.2),
      maxStopLossPct: numOr('cfg-sm-max-sl-pct', 2.5),
      atrTpMultiplier: numOr('cfg-sm-atr-tp-mult', 1.8),
      autoBepEnabled: !!document.getElementById('cfg-sm-auto-bep')?.checked,
      atrBepTriggerMultiplier: numOr('cfg-sm-atr-bep-mult', 0.6),
      autoBepBufferPct: numOr('cfg-sm-auto-bep-buffer-pct', 0.3),
      smartTraderFilterEnabled: !!document.getElementById('cfg-sm-smart-trader-filter')?.checked,
      smartTraderMinRatio: numOr('cfg-sm-smart-trader-min-ratio', 30),
      minWhaleRatioLong: numOr('cfg-sm-min-whale-ratio-long', 10),
      minWhaleRatioShort: numOr('cfg-sm-min-whale-ratio-short', 70),
      minWhaleRatio: numOr('cfg-sm-min-whale-ratio', 30),
      emaFilterEnabled: !!document.getElementById('cfg-sm-ema-filter-enabled')?.checked,
      emaTimeframe: getVal('cfg-sm-ema-timeframe', '15m'),
      emaPeriod: Math.max(1, intOr('cfg-sm-ema-period', 50)),
      minEmaDistancePct: Math.max(0, numOr('cfg-sm-min-ema-distance', 1.0)),
      maxEmaDistancePct: Math.max(0, numOr('cfg-sm-max-ema-distance', 5.0)),
      btcTrendFilterEnabled: !!document.getElementById('cfg-sm-btc-trend-enabled')?.checked,
      btcTrendTimeframe: getVal('cfg-sm-btc-trend-tf', '1h'),
      btcTrendEmaPeriod: Math.max(1, intOr('cfg-sm-btc-trend-ema', 50)),
      btcTrendDeadbandPct: numOr('cfg-sm-btc-trend-deadband', 0.25),
      btcDropThresholdPct: numOr('cfg-sm-btc-drop-threshold', 1.0),
      btcTrendInheritSideways: !!document.getElementById('cfg-sm-btc-trend-inherit')?.checked,
      lowVolumeAdaptiveEnabled: !!document.getElementById('cfg-sm-low-vol-enabled')?.checked,
      lowVolumeThresholdUsdt: numOr('cfg-sm-low-vol-thresh', 20000000),
      lowVolumeMarginDivisor: numOr('cfg-sm-low-vol-margin-divisor', 2),
      lowVolumeSlMultiplier: numOr('cfg-sm-low-vol-sl-mult', 2.0),
      lowVolumeTpMultiplier: numOr('cfg-sm-low-vol-tp-mult', 1.0),
      lowVolumeSlTpMultiplier: numOr('cfg-sm-low-vol-sl-mult', 2.0),
    },
    tradingMode: getVal('cfg-mode', 'PAPER'),
    leverage: Math.max(1, intOr('cfg-leverage', 5)),
    marginType: getVal('cfg-margin-type', 'CROSSED'),
    paperTrading: {
      initialVirtualBalance: numOr('cfg-virtual-balance', 245),
    },
    scanner: {
      ...(currentConfig?.scanner || {}),
      spikeMinPercent: numOr('cfg-spike-pct', 2.0),
      dynamicWeekendSpikeEnabled: !!document.getElementById('cfg-am-dynamic-spike-enabled')?.checked,
      weekendSpikeMinPercent: numOr('cfg-am-spike-weekend', 2.5),
      weekdaySpikeMinPercent: numOr('cfg-am-spike-weekday', 2.3),
      min24hVolumeUsdt: numOr('cfg-min-24h-vol', 0),
      max24hVolumeUsdt: numOr('cfg-max-24h-vol', 0),
      maxSpreadPct: numOr('cfg-max-spread', 0),
      autoBlacklist: !!document.getElementById('cfg-auto-blacklist')?.checked,
      max24hChangePct: numOr('cfg-max-24h-change', 0),
      min24hChangePct: numOr('cfg-min-24h-change', -20),
      fundingRateFilterEnabled: !!document.getElementById('cfg-wick-funding-enabled')?.checked,
      minFundingRatePct: numOr('cfg-wick-min-funding', -0.10),
      maxFundingRatePct: numOr('cfg-wick-max-funding', 0),
      emaTrendFilterEnabled: !!document.getElementById('cfg-ema-trend-enabled')?.checked,
      emaTrendFastPeriod: Math.max(1, intOr('cfg-ema-fast-period', 9)),
      emaTrendSlowPeriod: Math.max(1, intOr('cfg-ema-slow-period', 21)),
      tradeQualityScoringEnabled: !!document.getElementById('cfg-quality-score-enabled')?.checked,
      tradeQualityThreshold: numOr('cfg-quality-threshold', 60),
      skipBottomRejectionEnabled: !!document.getElementById('cfg-bottom-rejection-enabled')?.checked,
      bottomRejectionMinRangePct: numOr('cfg-bottom-rejection-range', 1.5),
      bottomRejectionWickRatio: numOr('cfg-bottom-rejection-ratio', 2.0),
      upperWickPullbackEnabled: !!document.getElementById('cfg-upper-wick-pullback-enabled')?.checked,
      upperWickPullbackMinPct: numOr('cfg-upper-wick-pullback-min', 0.3),
      upperWickPullbackMaxWaitSeconds: intOr('cfg-upper-wick-pullback-wait', 5),
      upperWickCooldownMinutes: intOr('cfg-upper-wick-pullback-cooldown', 10),
      tradeGapFilterEnabled: !!document.getElementById('cfg-trade-gap-enabled')?.checked,
      maxTradeGapSeconds: numOr('cfg-max-trade-gap-seconds', 10),
      tradeGapCooldownMinutes: intOr('cfg-trade-gap-cooldown', 5),
      minRsi1m: numOr('cfg-min-rsi', 0),
      minRsiCooldownMinutes: intOr('cfg-min-rsi-cooldown', 10),
      maxRsi1m: numOr('cfg-max-rsi', 0),
      maxRsiCooldownMinutes: intOr('cfg-max-rsi-cooldown', 10),
      smartTraderFilterEnabled: document.getElementById('cfg-am-smart-trader-filter-enabled') ? !!document.getElementById('cfg-am-smart-trader-filter-enabled').checked : true,
      smartTraderMinLongPct: numOr('cfg-am-smart-trader-min-long-pct', 55),
      smartTraderBlockIfUnavailable: document.getElementById('cfg-am-smart-trader-block-unavailable') ? !!document.getElementById('cfg-am-smart-trader-block-unavailable').checked : true,
      smartTraderCooldownMinutes: intOr('cfg-am-smart-trader-cooldown', 5),
      minVolRatio: numOr('cfg-min-vol-ratio', 0),
      minVolRatioCooldownMinutes: intOr('cfg-min-vol-ratio-cooldown', 5),
      maxVolRatio: numOr('cfg-max-vol-ratio', 0),
      maxVolRatioCooldownMinutes: intOr('cfg-max-vol-ratio-cooldown', 10),
      exhaustionModeEnabled: !!document.getElementById('cfg-exhaustion-enabled')?.checked,
      exhaustionMin24hChangePct: numOr('cfg-exhaustion-min-change', 30),
      exhaustionMin24hVolumeUsdt: numOr('cfg-exhaustion-min-vol', 30000000),
      exhaustionTimeframe: getVal('cfg-exhaustion-timeframe', '2m'),
      exhaustionMaPeriod: Math.max(1, intOr('cfg-exhaustion-ma-period', 7)),
      exhaustionMinDeviationPct: numOr('cfg-exhaustion-min-dev', 6.0),
      exhaustionMinCandleRangePct: numOr('cfg-exhaustion-min-range', 5.0),
      exhaustionMinVolMultiplier: numOr('cfg-exhaustion-vol-mult', 2.0),
      cooldownMinutes: intOr('cfg-cooldown', 20),
      whitelistEnabled: !!document.getElementById('cfg-whitelist-enabled')?.checked,
      whitelistSymbols: (getVal('cfg-whitelist-symbols', '') || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
      excludeSymbols: (getVal('cfg-exclude-symbols', '') || '')
        .split(',')
        .map(s => s.trim().toUpperCase())
        .filter(Boolean),
      dataSource: getVal('cfg-data-source', 'WEBSOCKET'),
      pollingIntervalMs: Math.max(100, intOr('cfg-polling-interval', 1000)),
    },
    exit: {
      ...(currentConfig?.exit || {}),
      takeProfitPct: numOr('cfg-tp-pct', 1.2),
      hardStopLossPct: numOr('cfg-sl-pct', 4.5),
      maxHoldMinutes: intOr('cfg-max-hold', 60),
      atrDynamicSlTpEnabled: !!document.getElementById('cfg-atr-dynamic-enabled')?.checked,
      atrPeriod: Math.max(1, intOr('cfg-atr-period', 14)),
      atrSlMultiplier: numOr('cfg-atr-sl-multiplier', 1.5),
      atrTpMultiplier: numOr('cfg-atr-tp-multiplier', 2.5),
      atrDeferHardStopBeforeLastLayer: !!document.getElementById('cfg-atr-defer-hard-stop')?.checked,
      atrMinLayersToProtect: intOr('cfg-atr-min-layers', 0),
      gridEmergencySlBufferPct: numOr('cfg-grid-emergency-sl-buffer', 2.5),
      earlyExitMomentumEnabled: !!document.getElementById('cfg-early-exit-momentum-enabled')?.checked,
      earlyExitMinLayersPct: numOr('cfg-early-exit-min-layers-pct', 60),
      earlyExitMinLossSlPct: numOr('cfg-early-exit-min-loss-sl-pct', 60),
      earlyExitMinBullishCandles: intOr('cfg-early-exit-candles', 5),
      earlyExitMinRisePct: numOr('cfg-early-exit-rise', 1.5),
      earlyExitCooldownMinutes: intOr('cfg-early-exit-cooldown', 60),
      hardStopCooldownMinutes: intOr('cfg-hard-sl-cooldown', 180),
      bepDefenseEnabled: !!document.getElementById('cfg-bep-defense-enabled')?.checked,
      bepFinalLayerEnabled: document.getElementById('cfg-bep-final-layer-enabled') ? !!document.getElementById('cfg-bep-final-layer-enabled').checked : true,
      bepMaxLayersTrigger: intOr('cfg-bep-max-layers-trigger', 0),
      bepFastFillEnabled: document.getElementById('cfg-bep-fast-fill-enabled') ? !!document.getElementById('cfg-bep-fast-fill-enabled').checked : (currentConfig?.exit?.bepFastFillEnabled ?? true),
      bepFastFillSeconds: intOr('cfg-bep-fast-fill-seconds', 120),
      bepFastFillMinLayers: intOr('cfg-bep-fast-fill-layers', 0),
      bepBufferPct: numOr('cfg-bep-buffer-pct', 0.08),
      bepCooldownMinutes: intOr('cfg-bep-cooldown', 15),
      takeProfit2Pct: numOr('cfg-tp2-pct', 2.4),
      takeProfit3Pct: numOr('cfg-tp3-pct', 4.5),
      partialTpEnabled: !!document.getElementById('cfg-partial-tp-enabled')?.checked,
      partialTpRatio: numOr('cfg-partial-tp-ratio', 70) / 100,
      ladderExitEnabled: !!document.getElementById('cfg-ladder-exit-enabled')?.checked,
      ladderSteps: Math.max(1, intOr('cfg-ladder-steps', 3)),
      antiMartingaleAutoLadderEnabled: !!document.getElementById('cfg-am-auto-ladder-enabled')?.checked,
      antiMartingaleLadderWrLow: numOr('cfg-am-ladder-wr-low', 52),
      antiMartingaleLadderWrHigh: numOr('cfg-am-ladder-wr-high', 60),
      antiMartingaleLadderSteps: Math.max(2, intOr('cfg-am-ladder-steps', 2)),
      antiMartingaleLadderTp1Pct: numOr('cfg-am-ladder-tp1-pct', 0),
      portfolioTpEnabled: document.getElementById('cfg-portfolio-tp-enabled') ? !!document.getElementById('cfg-portfolio-tp-enabled').checked : true,
      portfolioTpTargetPct: numOr('cfg-portfolio-tp-target', 10.0),
      portfolioTpMinProfitPct: numOr('cfg-portfolio-tp-min-profit', 0.5),
      trendShiftExitEnabled: document.getElementById('cfg-trend-shift-exit-enabled') ? !!document.getElementById('cfg-trend-shift-exit-enabled').checked : true,
      trendShiftMinProfitPct: numOr('cfg-trend-shift-min-profit', 0.5),
      trendShiftCloseOnLoss: document.getElementById('cfg-trend-shift-close-on-loss') ? !!document.getElementById('cfg-trend-shift-close-on-loss').checked : true,
      trendShiftBtcDeltaPct: numOr('cfg-trend-shift-btc-delta', 0.5),
      trendShiftCooldownMinutes: intOr('cfg-trend-shift-cooldown-mins', 45),
      trailingSlEnabled: !!document.getElementById('cfg-trailing-sl-enabled')?.checked,
      trailingTpEnabled: !!document.getElementById('cfg-trailing-tp-enabled')?.checked,
      trailingCallbackPct: numOr('cfg-trailing-tp-callback', 0.4),
      extendHoldOnRedCandleEnabled: !!document.getElementById('cfg-extend-hold-red-enabled')?.checked,
      extendHoldSeconds: intOr('cfg-extend-hold-seconds', 30),
      maxHoldExtensions: intOr('cfg-extend-hold-max-extensions', 6),
    },
    grid: {
      ...(currentConfig?.grid || {}),
      marginPerLayerUsdt: numOr('cfg-margin-layer', 3),
      maxTotalMarginPerCoin: numOr('cfg-max-margin', 50),
      totalLayers: Math.max(1, intOr('cfg-total-layers', 25)),
      layerSpacingPct: numOr('cfg-layer-spacing', 1.2),
      maxConcurrentCoins: unifiedMaxCoins,
      martingaleMultiplier: numOr('cfg-martingale', 1.1),
      sizingType: getVal('cfg-grid-sizing-type', 'GEOMETRIC'),
      arithmeticStepPct: numOr('cfg-grid-arithmetic-step', 25),
      maxMarginPerLayerCap: numOr('cfg-grid-max-margin-cap', 55),
      minLayerFillDelaySeconds: Math.max(0, intOr('cfg-grid-layer-delay-sec', 10)),
      deployAllLayersAtOnce: !!document.getElementById('cfg-grid-deploy-all-layers')?.checked,
    },
    apiKey: (getVal('cfg-api-key', '') || '').trim(),
    apiSecret: (getVal('cfg-api-secret', '') || '').trim(),
    risk: {
      maxDailyLossUsdt: numOr('cfg-risk-max-daily-loss', 30),
      minSafetyBalanceUsdt: numOr('cfg-risk-min-balance', 15),
    },
    schedule: {
      ...(currentConfig?.schedule || {}),
      enabled: !!document.getElementById('cfg-schedule-enabled')?.checked,
      blockWeekends: !!document.getElementById('cfg-schedule-block-weekends')?.checked,
      fridayCutoffTime: (getVal('cfg-schedule-friday-cutoff', '23:00') || '23:00').trim(),
      sundayNightOpen: !!document.getElementById('cfg-schedule-sunday-open')?.checked,
      sundayNightStartTime: (getVal('cfg-schedule-sunday-time', '22:00') || '22:00').trim(),
      primeTime1Enabled: !!document.getElementById('cfg-schedule-p1-enabled')?.checked,
      primeTime1Start: (getVal('cfg-schedule-p1-start', '14:30') || '14:30').trim(),
      primeTime1End: (getVal('cfg-schedule-p1-end', '17:00') || '17:00').trim(),
      primeTime1Name: 'Prime Time 1 (Sore - Sesi London)',
      primeTime2Enabled: !!document.getElementById('cfg-schedule-p2-enabled')?.checked,
      primeTime2Start: (getVal('cfg-schedule-p2-start', '19:30') || '19:30').trim(),
      primeTime2End: (getVal('cfg-schedule-p2-end', '23:30') || '23:30').trim(),
      primeTime2Name: 'Prime Time 2 (Malam - Utama NY Open)',
      primeTime3Enabled: !!document.getElementById('cfg-schedule-p3-enabled')?.checked,
      primeTime3Start: (getVal('cfg-schedule-p3-start', '07:00') || '07:00').trim(),
      primeTime3End: (getVal('cfg-schedule-p3-end', '09:30') || '09:30').trim(),
      primeTime3Name: 'Prime Time 3 (Pagi - Sesi Asia)',
    },
    telegram: {
      enabled: !!document.getElementById('cfg-tg-enabled')?.checked,
      botToken: (getVal('cfg-tg-token', '') || '').trim(),
      chatId: (getVal('cfg-tg-chatid', '') || '').trim(),
      notifyOnNewOrder: !!document.getElementById('cfg-tg-on-new')?.checked,
      notifyOnLayerFill: !!document.getElementById('cfg-tg-on-layer')?.checked,
      notifyOnClose: !!document.getElementById('cfg-tg-on-close')?.checked,
      notifyOnEmergency: !!document.getElementById('cfg-tg-on-emergency')?.checked,
      notifyOnAutoBlacklist: !!document.getElementById('cfg-tg-on-autobl')?.checked,
      notifyOnReversal: !!document.getElementById('cfg-tg-on-reversal')?.checked,
      heartbeatIntervalHours: intOr('cfg-tg-heartbeat-hours', 0),
    },
    momentumLong: {
      enabled: !!document.getElementById('cfg-long-enabled')?.checked,
      minSurgePct: numOr('cfg-long-min-surge', 3.0),
      minVolRatio: numOr('cfg-long-min-vol-ratio', 4.0),
      maxRsiFilterEnabled: !!document.getElementById('cfg-long-max-rsi-enabled')?.checked,
      maxRsi1m: numOr('cfg-long-max-rsi', 80),
      maxFundingRatePct: numOr('cfg-long-max-funding', 0.05),
      marginUsdt: numOr('cfg-long-margin', 3),
      leverage: Math.max(1, intOr('cfg-long-leverage', 5)),
      takeProfitPct: numOr('cfg-long-tp', 6.0),
      trailingTpEnabled: !!document.getElementById('cfg-long-trailing-enabled')?.checked,
      trailingActivationPct: numOr('cfg-long-trailing-activation', 1.5),
      trailingCallbackPct: numOr('cfg-long-trailing-callback', 0.8),
      stopLossPct: numOr('cfg-long-sl', 2.5),
      maxHoldMinutes: intOr('cfg-long-max-hold', 60),
      cooldownMinutes: intOr('cfg-long-cooldown', 15),
    },
  };
}

async function reloadConfigFromServer() {
  try {
    const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    if (fresh && fresh.exit) {
      currentConfig = fresh;
      try {
        localStorage.setItem('wicksniper_config_' + getActiveProfileId(), JSON.stringify(fresh));
        localStorage.removeItem('wicksniper_settings_draft');
      } catch (e) {}
      populateSettingsForm(fresh);
      isFormModifiedByUser = false;
      const btn = document.querySelector('.btn-refresh-cfg');
      if (btn) {
        const oldText = btn.innerText;
        btn.innerText = '✅ Tersinkron!';
        setTimeout(() => (btn.innerText = oldText), 1500);
      }
    }
  } catch (err) {
    alert(`Gagal mengambil konfigurasi dari server: ${err.message}`);
  }
}

async function openSettingsModal(skipReload = false) {
  const modal = document.getElementById('settings-modal');
  if (modal) modal.classList.add('open');
  if (typeof updateSettingsProfileBadge === 'function') {
    updateSettingsProfileBadge();
  }
  const activeStrat = currentConfig?.triggerStrategy || 'SMART_MONEY';
  if (typeof switchSettingsTab === 'function') {
    switchSettingsTab((activeStrat === 'WICK_SNIPER' || activeStrat === 'WICK_SNIPER_ANTI_MARTINGALE') ? 'wick-sniper' : 'smart-money');
  }

  if (skipReload) return;

  const activeUser = getActiveProfileId();
  // Selalu sinkronkan dengan database/server setiap kali modal pengaturan dibuka
  try {
    const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    if (fresh && fresh.exit) {
      currentConfig = fresh;
      try {
        localStorage.setItem('wicksniper_config_' + activeUser, JSON.stringify(fresh));
        localStorage.removeItem('wicksniper_settings_draft');
      } catch (e) {}
      populateSettingsForm(fresh);
      isFormModifiedByUser = false;
      settingsFormInitialized = true;
    }
  } catch (err) {
    console.warn('Gagal memuat config terbaru saat membuka pengaturan:', err);
    if (currentConfig) {
      populateSettingsForm(currentConfig);
    }
  }
}

function closeSettingsModal() {
  document.getElementById('settings-modal')?.classList.remove('open');
  isFormModifiedByUser = false;
}

async function saveSettings() {
  const updated = getSettingsFormData();
  const activeUser = getActiveProfileId();

  try {
    const res = await authFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    }).then((r) => r.json());

    if (res.success) {
      currentConfig = res.config;
      try {
        localStorage.setItem('wicksniper_config_' + activeUser, JSON.stringify(res.config));
        localStorage.removeItem('wicksniper_settings_draft');
      } catch (e) {}
      isFormModifiedByUser = false;
      populateSettingsForm(res.config);
      closeSettingsModal();
      alert(`✅ Pengaturan profil '${activeUser}' berhasil disimpan!`);
    } else {
      alert(`Gagal menyimpan: ${res.message || 'Unknown error'}`);
    }
  } catch (err) {
    alert(`Gagal menyimpan: ${err.message}`);
  }
}

async function testBinanceConnection() {
  const apiKey = (document.getElementById('cfg-api-key')?.value || '').trim();
  const apiSecret = (document.getElementById('cfg-api-secret')?.value || '').trim();
  const btn = document.getElementById('btn-test-binance');
  const resultBox = document.getElementById('binance-test-result');

  if (!apiKey || !apiSecret) {
    if (resultBox) {
      resultBox.style.display = 'block';
      resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
      resultBox.style.border = '1px solid rgba(255, 68, 68, 0.3)';
      resultBox.style.color = 'var(--color-red)';
      resultBox.innerHTML = '⚠️ Harap isi Binance API Key dan API Secret terlebih dahulu.';
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerText = '⏳ Menguji Koneksi...';
  }
  if (resultBox) {
    resultBox.style.display = 'block';
    resultBox.style.background = 'rgba(0, 240, 255, 0.08)';
    resultBox.style.border = '1px solid rgba(0, 240, 255, 0.3)';
    resultBox.style.color = 'var(--color-cyan)';
    resultBox.innerHTML = '🔄 Menghubungkan ke Binance Futures REST API & sinkronisasi waktu...';
  }

  try {
    const res = await authFetch('/api/check-binance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, apiSecret }),
    }).then((r) => r.json());

    if (resultBox) {
      if (res.success) {
        resultBox.style.background = 'rgba(0, 255, 136, 0.1)';
        resultBox.style.border = '1px solid rgba(0, 255, 136, 0.4)';
        resultBox.style.color = 'var(--color-green)';
        resultBox.innerHTML = `
          <div style="font-weight: 700; margin-bottom: 4px;">✅ TERHUBUNG KE BINANCE FUTURES!</div>
          <div>⚡ <b>Latensi:</b> ${res.latencyMs}ms</div>
          <div>💰 <b>Saldo Futures Tersedia:</b> $${res.availableUsdt.toFixed(2)} USDT</div>
          <div>🛡️ <b>Mode Posisi Akun:</b> ${res.dualSidePosition ? 'Hedge Mode (Dual Position)' : 'One-Way Mode (Normal)'}</div>
          <div style="font-size: 11px; margin-top: 6px; color: var(--text-muted);">
            ${res.availableUsdt < 20 ? '⚠️ Saldo USDT minim. Disarankan memiliki saldo minimal $50 - $245 USDT.' : '✅ Saldo siap untuk trading live.'}
          </div>
        `;
      } else {
        resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
        resultBox.style.border = '1px solid rgba(255, 68, 68, 0.4)';
        resultBox.style.color = 'var(--color-red)';
        resultBox.innerHTML = `
          <div style="font-weight: 700; margin-bottom: 4px;">❌ KONEKSI GAGAL</div>
          <div>${res.error || 'Periksa API Key, Secret, atau koneksi jaringan Anda.'}</div>
          <div style="font-size: 11px; margin-top: 4px; color: var(--text-muted);">
            Pastikan opsi <b>"Enable Reading"</b> dan <b>"Enable Futures"</b> telah dicentang di manajemen API Binance Anda.
          </div>
        `;
      }
    }
  } catch (err) {
    if (resultBox) {
      resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
      resultBox.style.border = '1px solid rgba(255, 68, 68, 0.4)';
      resultBox.style.color = 'var(--color-red)';
      resultBox.innerHTML = `❌ Error pengujian: ${err.message}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = '🔍 Uji Koneksi & Saldo Binance Futures';
    }
  }
}

// ==========================================
// ==========================================
// ACTIVE COIN LIST & CACHE (24 HOURS TTL)
// ==========================================
const SYMBOLS_CACHE_KEY = 'wicksniper_tradable_symbols';
const SYMBOLS_TIME_KEY = 'wicksniper_symbols_cached_at';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

let globalTradableSymbols = [];
const coinSelectorInstances = {
  'cfg-whitelist': { selected: new Set(), rawInputId: 'cfg-whitelist-symbols', searchId: 'cfg-whitelist-search', listId: 'cfg-whitelist-list', countId: 'cfg-whitelist-count' },
  'bt-symbols': { selected: new Set(), rawInputId: 'bt-symbols', searchId: 'bt-symbols-search', listId: 'bt-symbols-list', countId: 'bt-symbols-count' }
};

async function loadTradableSymbols(forceRefresh = false) {
  if (!forceRefresh) {
    try {
      const cached = localStorage.getItem(SYMBOLS_CACHE_KEY);
      const cachedTime = parseInt(localStorage.getItem(SYMBOLS_TIME_KEY) || '0', 10);
      if (cached && (Date.now() - cachedTime < ONE_DAY_MS)) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          globalTradableSymbols = parsed;
          renderAllCoinSelectors();
          return globalTradableSymbols;
        }
      }
    } catch (e) {
      console.warn('Gagal membaca cache koin:', e);
    }
  }

  try {
    const res = await fetch('/api/symbols' + (forceRefresh ? '?refresh=1' : '')).then((r) => r.json());
    if (res && res.success && Array.isArray(res.symbols) && res.symbols.length > 0) {
      globalTradableSymbols = res.symbols;
      localStorage.setItem(SYMBOLS_CACHE_KEY, JSON.stringify(globalTradableSymbols));
      localStorage.setItem(SYMBOLS_TIME_KEY, String(Date.now()));
      renderAllCoinSelectors();
      return globalTradableSymbols;
    }
  } catch (err) {
    console.error('Gagal memuat koin dari server:', err);
  }

  if (globalTradableSymbols.length === 0) {
    globalTradableSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'SUIUSDT', 'NEARUSDT'];
    renderAllCoinSelectors();
  }
  return globalTradableSymbols;
}

function renderCoinSelector(instanceKey) {
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;
  const listEl = document.getElementById(inst.listId);
  if (!listEl) return;

  const searchEl = document.getElementById(inst.searchId);
  const filterQuery = (searchEl ? searchEl.value.trim().toUpperCase() : '');

  const rawInput = document.getElementById(inst.rawInputId);
  if (rawInput && inst.selected.size === 0 && rawInput.value.trim()) {
    const symbols = rawInput.value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    symbols.forEach((s) => inst.selected.add(s));
  }

  if (globalTradableSymbols.length === 0) {
    listEl.innerHTML = `<div style="padding: 12px; color: var(--text-muted); font-size: 11px; grid-column: 1 / -1; text-align: center;">Memuat daftar koin Binance...</div>`;
    updateCoinSelectorBadge(instanceKey);
    return;
  }

  const filtered = filterQuery
    ? globalTradableSymbols.filter((s) => s.toUpperCase().includes(filterQuery))
    : globalTradableSymbols;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div style="padding: 12px; color: var(--text-muted); font-size: 11px; grid-column: 1 / -1; text-align: center;">Tidak ada koin yang cocok dengan "${filterQuery}"</div>`;
    updateCoinSelectorBadge(instanceKey);
    return;
  }

  listEl.innerHTML = filtered.map((sym) => {
    const isChecked = inst.selected.has(sym);
    return `
      <div class="coin-chip-item ${isChecked ? 'active' : ''}" onclick="toggleCoinChip(event, '${instanceKey}', '${sym}')" title="${sym}">
        <input type="checkbox" value="${sym}" ${isChecked ? 'checked' : ''} style="pointer-events: none;">
        <span>${sym}</span>
      </div>
    `;
  }).join('');

  updateCoinSelectorBadge(instanceKey);
}

function updateCoinSelectorBadge(instanceKey) {
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;
  const countEl = document.getElementById(inst.countId);
  if (countEl) {
    countEl.textContent = `${inst.selected.size} koin terpilih`;
  }
}

function toggleCoinChip(event, instanceKey, symbol) {
  if (event) {
    event.stopPropagation();
  }
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;

  if (inst.selected.has(symbol)) {
    inst.selected.delete(symbol);
  } else {
    inst.selected.add(symbol);
  }

  const rawInput = document.getElementById(inst.rawInputId);
  if (rawInput) {
    rawInput.value = Array.from(inst.selected).join(', ');
    rawInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  renderCoinSelector(instanceKey);
}

function syncCoinsFromInput(instanceKey) {
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;
  const rawInput = document.getElementById(inst.rawInputId);
  if (!rawInput) return;

  inst.selected.clear();
  const symbols = rawInput.value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  symbols.forEach((s) => inst.selected.add(s));

  renderCoinSelector(instanceKey);
}

function filterCoinList(instanceKey) {
  renderCoinSelector(instanceKey);
}

function selectAllFilteredCoins(instanceKey) {
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;
  const searchEl = document.getElementById(inst.searchId);
  const filterQuery = (searchEl ? searchEl.value.trim().toUpperCase() : '');

  const filtered = filterQuery
    ? globalTradableSymbols.filter((s) => s.toUpperCase().includes(filterQuery))
    : globalTradableSymbols;

  filtered.forEach((s) => inst.selected.add(s));

  const rawInput = document.getElementById(inst.rawInputId);
  if (rawInput) {
    rawInput.value = Array.from(inst.selected).join(', ');
    rawInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  renderCoinSelector(instanceKey);
}

function clearAllSelectedCoins(instanceKey) {
  const inst = coinSelectorInstances[instanceKey];
  if (!inst) return;
  inst.selected.clear();

  const rawInput = document.getElementById(inst.rawInputId);
  if (rawInput) {
    rawInput.value = '';
    rawInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  renderCoinSelector(instanceKey);
}

function copyWhitelistToBacktest() {
  const wlInst = coinSelectorInstances['cfg-whitelist'];
  const btInst = coinSelectorInstances['bt-symbols'];
  if (!wlInst || !btInst) return;

  const rawWl = document.getElementById('cfg-whitelist-symbols');
  const wlSymbols = rawWl && rawWl.value.trim()
    ? rawWl.value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
    : Array.from(wlInst.selected);

  btInst.selected.clear();
  wlSymbols.forEach((s) => btInst.selected.add(s));

  const btRaw = document.getElementById('bt-symbols');
  if (btRaw) {
    btRaw.value = wlSymbols.join(', ');
    btRaw.dispatchEvent(new Event('change', { bubbles: true }));
  }

  renderCoinSelector('bt-symbols');
}

function toggleRawInput(wrapId) {
  const el = document.getElementById(wrapId);
  if (el) {
    el.style.display = (el.style.display === 'none' || !el.style.display) ? 'block' : 'none';
  }
}

async function refreshCoinCache(btnEl, force = true) {
  if (typeof btnEl === 'boolean') {
    force = btnEl;
    btnEl = null;
  }
  const btn = btnEl || (typeof event !== 'undefined' && event?.currentTarget);
  if (btn && btn.textContent) btn.textContent = '⏳ Memuat...';
  try {
    await loadTradableSymbols(force);
    renderAllCoinSelectors();
  } finally {
    if (btn && btn.textContent) btn.textContent = '🔄 Refresh Binance';
  }
}

function renderAllCoinSelectors() {
  Object.keys(coinSelectorInstances).forEach((k) => renderCoinSelector(k));
}

window.filterCoinList = filterCoinList;
window.selectAllFilteredCoins = selectAllFilteredCoins;
window.clearAllSelectedCoins = clearAllSelectedCoins;
window.copyWhitelistToBacktest = copyWhitelistToBacktest;
window.toggleRawInput = toggleRawInput;
window.refreshCoinCache = refreshCoinCache;
window.syncCoinsFromInput = syncCoinsFromInput;
window.toggleCoinChip = toggleCoinChip;

// ==========================================
// WHITELIST TOGGLE
// ==========================================
function toggleWhitelistInput() {
  const checkbox = document.getElementById('cfg-whitelist-enabled');
  const inputGroup = document.getElementById('whitelist-input-group');
  if (inputGroup) {
    inputGroup.style.pointerEvents = 'auto';
    inputGroup.style.opacity = checkbox && checkbox.checked ? '1' : '0.8';
  }
}
window.toggleWhitelistInput = toggleWhitelistInput;

// ==========================================
// PARTIAL TAKE PROFIT TOGGLE
// ==========================================
function togglePartialTpInput() {
  const checkbox = document.getElementById('cfg-partial-tp-enabled');
  const group = document.getElementById('partial-tp-ratio-group');
  if (group) {
    group.style.pointerEvents = 'auto';
    group.style.opacity = checkbox && checkbox.checked ? '1' : '0.8';
  }
}
window.togglePartialTpInput = togglePartialTpInput;

function toggleLadderExitInput() {
  const checkbox = document.getElementById('cfg-ladder-exit-enabled');
  const group = document.getElementById('ladder-exit-params-group');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleLadderExitInput = toggleLadderExitInput;

function toggleAmDynamicSpikeInput() {
  const checkbox = document.getElementById('cfg-am-dynamic-spike-enabled');
  const group = document.getElementById('am-dynamic-spike-params-group');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleAmDynamicSpikeInput = toggleAmDynamicSpikeInput;

function toggleAmAutoLadderInput() {
  const checkbox = document.getElementById('cfg-am-auto-ladder-enabled');
  const group = document.getElementById('am-auto-ladder-params-group');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleAmAutoLadderInput = toggleAmAutoLadderInput;

function updateLadderStepsDescription() {
  const stepsVal = document.getElementById('cfg-ladder-steps')?.value;
  const hint = document.getElementById('ladder-steps-hint');
  if (!hint) return;
  if (stepsVal === '3') {
    hint.textContent = 'Rekomendasi Terbaik: 3 Tangga Emas (50% @ 1.3% kunci BEP, 30% @ 2.4% core scalp, 20% @ 4.5% buru dump besar).';
  } else if (stepsVal === '4') {
    hint.textContent = '4 Tangga Luas: 40% @ 1.2% kunci BEP, 25% @ 2.0%, 20% @ 3.1%, 15% @ 4.5% buru dump besar.';
  } else {
    hint.textContent = '2 Tangga Simpel: 50% @ 1.3% kunci BEP, 50% @ 2.4% target akhir.';
  }
}
window.updateLadderStepsDescription = updateLadderStepsDescription;

function updateTpPortionHint() {
  const ratioInput = document.getElementById('cfg-partial-tp-ratio');
  const hintEl = document.getElementById('tp-portion-hint');
  if (!hintEl) return;
  const tp1Val = Math.min(99, Math.max(1, parseInt(ratioInput?.value || '70', 10)));
  const tp2Val = 100 - tp1Val;
  hintEl.textContent = `Cairkan ${tp1Val}% di TP 1, sisa ${tp2Val}% memburu TP 2 dengan proteksi Auto BEP.`;
}
window.updateTpPortionHint = updateTpPortionHint;

// ==========================================
// TRAILING STOP LOSS TOGGLE
// ==========================================
function toggleTrailingSL() {
  const checkbox = document.getElementById('cfg-trailing-sl-enabled');
  const group = document.getElementById('trailing-sl-info-group');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'block' : 'none';
  }
}
window.toggleTrailingSL = toggleTrailingSL;

function toggleBottomRejectionInput() {
  const checkbox = document.getElementById('cfg-bottom-rejection-enabled');
  const group = document.getElementById('cfg-bottom-rejection-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleBottomRejectionInput = toggleBottomRejectionInput;

function toggleUpperWickInput() {
  const checkbox = document.getElementById('cfg-upper-wick-pullback-enabled');
  const group = document.getElementById('cfg-upper-wick-pullback-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleUpperWickInput = toggleUpperWickInput;

function toggleExtendHoldRedInput() {
  const checkbox = document.getElementById('cfg-extend-hold-red-enabled');
  const group = document.getElementById('cfg-extend-hold-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleExtendHoldRedInput = toggleExtendHoldRedInput;

function toggleTradeGapInput() {
  const checkbox = document.getElementById('cfg-trade-gap-enabled');
  const group = document.getElementById('cfg-trade-gap-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleTradeGapInput = toggleTradeGapInput;

function toggleAmSmartTraderFilter() {
  const checkbox = document.getElementById('cfg-am-smart-trader-filter-enabled');
  const group = document.getElementById('cfg-am-smart-trader-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleAmSmartTraderFilter = toggleAmSmartTraderFilter;

function toggleMaxVolRatioInput() {
  const checkbox = document.getElementById('cfg-max-vol-ratio-enabled');
  const group = document.getElementById('cfg-max-vol-ratio-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleMaxVolRatioInput = toggleMaxVolRatioInput;

function toggleBepDefenseInput() {
  const checkbox = document.getElementById('cfg-bep-defense-enabled');
  const group = document.getElementById('cfg-bep-defense-params');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'flex' : 'none';
  }
}
window.toggleBepDefenseInput = toggleBepDefenseInput;

function toggleTrailingTpInput() {
  const checkbox = document.getElementById('cfg-trailing-tp-enabled');
  const group = document.getElementById('trailing-tp-callback-group');
  if (group) {
    group.style.display = checkbox && checkbox.checked ? 'block' : 'none';
  }
}
window.toggleTrailingTpInput = toggleTrailingTpInput;

function toggleDataSourceGroup() {
  const select = document.getElementById('cfg-data-source');
  const group = document.getElementById('polling-interval-group');
  if (group) {
    group.style.display = select && select.value === 'POLLING' ? 'block' : 'none';
  }
}
window.toggleDataSourceGroup = toggleDataSourceGroup;

function switchSettingsTab(tabKey) {
  const tabs = document.querySelectorAll('.settings-tab-btn');
  tabs.forEach((tab) => {
    if (tab.getAttribute('data-tab') === tabKey) {
      tab.classList.add('active');
    } else {
      tab.classList.remove('active');
    }
  });

  const panes = document.querySelectorAll('.settings-tab-pane');
  panes.forEach((pane) => {
    if (pane.getAttribute('data-tab-pane') === tabKey) {
      pane.classList.add('active');
    } else {
      pane.classList.remove('active');
    }
  });

  try {
    localStorage.setItem('wicksniper_settings_tab', tabKey);
  } catch (e) {}
}
window.switchSettingsTab = switchSettingsTab;

function updateDashboardStrategyLayout() {
  const strategy = currentConfig?.triggerStrategy || 'SMART_MONEY';
  const radarPanel = document.getElementById('panel-radar');
  const radarTabBtn = document.querySelector('.seg-tab[data-tab="radar"]');
  const kpiLabelSpikes = document.getElementById('kpi-label-spikes');
  const kpiSubSpikes = document.getElementById('kpi-sub-spikes');

  if (strategy === 'SMART_MONEY') {
    document.body.classList.add('strategy-smart-money');
    if (radarPanel) {
      radarPanel.classList.add('radar-hidden');
    }
    if (radarTabBtn) {
      radarTabBtn.classList.add('radar-tab-hidden');
    }
    const container = document.getElementById('dashboard-columns');
    if (container && container.getAttribute('data-active-tab') === 'radar') {
      if (typeof switchMobileTab === 'function') switchMobileTab('pos');
    }
    if (kpiLabelSpikes) kpiLabelSpikes.innerText = 'Sinyal / Alert Hari Ini';
    if (kpiSubSpikes) kpiSubSpikes.innerText = 'Smart Money Hunter';
  } else {
    document.body.classList.remove('strategy-smart-money');
    if (radarPanel) {
      radarPanel.classList.remove('radar-hidden');
    }
    if (radarTabBtn) {
      radarTabBtn.classList.remove('radar-tab-hidden');
    }
    if (kpiLabelSpikes) kpiLabelSpikes.innerText = 'Spike Terdeteksi Hari Ini';
    if (kpiSubSpikes) kpiSubSpikes.innerText = 'Sensor WebSocket Live';
  }
}
window.updateDashboardStrategyLayout = updateDashboardStrategyLayout;

function toggleStrategySettingsView() {
  const select = document.getElementById('cfg-trigger-strategy');
  const panel = document.getElementById('smart-money-panel');
  const antiMartingaleBanner = document.getElementById('anti-martingale-mode-banner');
  const val = select ? select.value : 'SMART_MONEY';
  if (panel) {
    panel.style.display = (val === 'SMART_MONEY' || val === 'HYBRID') ? 'grid' : 'none';
  }
  if (antiMartingaleBanner) {
    antiMartingaleBanner.style.display = val === 'WICK_SNIPER_ANTI_MARTINGALE' ? 'block' : 'none';
  }
  if (typeof updateDashboardStrategyLayout === 'function') {
    updateDashboardStrategyLayout();
  }
}
window.toggleStrategySettingsView = toggleStrategySettingsView;

function toggleSmLayerSpacing() {
  const sel = document.getElementById('cfg-sm-layers');
  const grp = document.getElementById('cfg-sm-layer-spacing-group');
  const microPanel = document.getElementById('cfg-sm-microgrid-panel');
  const val = parseInt(sel?.value || '1', 10);
  if (grp) {
    grp.style.display = val > 1 ? 'block' : 'none';
  }
  if (microPanel) {
    microPanel.style.display = val > 1 ? 'flex' : 'none';
  }
}
window.toggleSmLayerSpacing = toggleSmLayerSpacing;

function toggleSmTrailingInput() {
  const cb = document.getElementById('cfg-sm-trailing-tp');
  const box = document.getElementById('cfg-sm-callback-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmTrailingInput = toggleSmTrailingInput;

function toggleSmRsiInput() {
  const cb = document.getElementById('cfg-sm-rsi-filter');
  const box = document.getElementById('cfg-sm-rsi-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmRsiInput = toggleSmRsiInput;

function toggleSmPullbackInput() {
  const cb = document.getElementById('cfg-sm-pullback-enabled');
  const box = document.getElementById('cfg-sm-pullback-box');
  const modeSel = document.getElementById('cfg-sm-execution-mode');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
  if (modeSel && cb) {
    modeSel.value = cb.checked ? 'TWO_STAGE_PULLBACK' : 'DIRECT_MARKET';
  }
}
window.toggleSmPullbackInput = toggleSmPullbackInput;

function toggleSmWhaleDistInput() {
  const cb = document.getElementById('cfg-sm-whale-dist-enabled');
  const box = document.getElementById('cfg-sm-whale-dist-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmWhaleDistInput = toggleSmWhaleDistInput;

function toggleSmWhaleHealthInput() {
  const cb = document.getElementById('cfg-sm-whale-health-enabled');
  const box = document.getElementById('cfg-sm-whale-health-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmWhaleHealthInput = toggleSmWhaleHealthInput;

function toggleSmStructuralSlInput() {
  const cb = document.getElementById('cfg-sm-structural-sl-enabled');
  const box = document.getElementById('cfg-sm-structural-sl-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmStructuralSlInput = toggleSmStructuralSlInput;

function toggleSmAtrInput() {
  const cb = document.getElementById('cfg-sm-atr-filter-enabled');
  const box = document.getElementById('cfg-sm-atr-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmAtrInput = toggleSmAtrInput;

function toggleSmEmaInput() {
  const cb = document.getElementById('cfg-sm-ema-filter-enabled');
  const box = document.getElementById('cfg-sm-ema-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmEmaInput = toggleSmEmaInput;

function toggleSmBtcTrendInput() {
  const cb = document.getElementById('cfg-sm-btc-trend-enabled');
  const box = document.getElementById('cfg-sm-btc-trend-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmBtcTrendInput = toggleSmBtcTrendInput;

function toggleSmLowVolInput() {
  const cb = document.getElementById('cfg-sm-low-vol-enabled');
  const box = document.getElementById('cfg-sm-low-vol-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmLowVolInput = toggleSmLowVolInput;

function toggleSmFundingInput() {
  const cb = document.getElementById('cfg-sm-funding-filter-enabled');
  const box = document.getElementById('cfg-sm-funding-box');
  if (box) {
    box.style.display = cb && cb.checked ? 'flex' : 'none';
  }
}
window.toggleSmFundingInput = toggleSmFundingInput;

function toggleSmAtrDynamicInputs() {
  const cb = document.getElementById('cfg-sm-atr-dynamic-sltp');
  const row = document.getElementById('cfg-sm-atr-mult-row');
  if (row) {
    row.style.opacity = cb && cb.checked ? '1' : '0.4';
    row.style.pointerEvents = cb && cb.checked ? 'auto' : 'none';
  }
}
window.toggleSmAtrDynamicInputs = toggleSmAtrDynamicInputs;

function toggleSmAutoBepInput() {
  const cb = document.getElementById('cfg-sm-auto-bep');
  const row = document.getElementById('cfg-sm-auto-bep-row');
  if (row) {
    row.style.opacity = cb && cb.checked ? '1' : '0.4';
    row.style.pointerEvents = cb && cb.checked ? 'auto' : 'none';
  }
}
window.toggleSmAutoBepInput = toggleSmAutoBepInput;

function toggleSmSmartTraderInput() {
  const cb = document.getElementById('cfg-sm-smart-trader-filter');
  const box = document.getElementById('cfg-sm-smart-trader-box');
  if (box) {
    box.style.opacity = cb && cb.checked ? '1' : '0.45';
  }
  updateSmDriverLabels();
}
window.toggleSmSmartTraderInput = toggleSmSmartTraderInput;

function updateSmDriverLabels() {
  const driverEl = document.getElementById('cfg-sm-signal-driver');
  const driver = driverEl ? driverEl.value : 'SMART_TRADER';

  const lblShort = document.getElementById('lbl-sm-thresh-short');
  const hintShort = document.getElementById('hint-sm-thresh-short');
  const lblLong = document.getElementById('lbl-sm-thresh-long');
  const hintLong = document.getElementById('hint-sm-thresh-long');
  const hintDriver = document.getElementById('hint-sm-signal-driver');
  const grpSmartTrader = document.getElementById('grp-sm-smart-trader-min');
  const grpWhale = document.getElementById('grp-sm-min-whale');
  const badgeDist = document.getElementById('badge-sm-whale-dist-status');
  const badgeHealth = document.getElementById('badge-sm-whale-health-status');
  const badgeStructSl = document.getElementById('badge-sm-structural-sl-status');
  const isFilterChecked = document.getElementById('cfg-sm-smart-trader-filter')?.checked !== false;

  if (driver === 'SMART_TRADER') {
    if (lblShort) lblShort.innerHTML = '🧠 Dominasi Smart Trader Short Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintShort) hintShort.innerText = 'Top 20% Akun Trader Profit harus pegang >= X% Short untuk memicu sinyal Short (Standar: 60%).';
    if (lblLong) lblLong.innerHTML = '🧠 Dominasi Smart Trader Long Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintLong) hintLong.innerText = 'Top 20% Akun Trader Profit harus pegang >= X% Long untuk memicu sinyal Long (Standar: 60%).';
    if (hintDriver) hintDriver.innerHTML = '<b>Smart Trader Driven:</b> Mengikuti arah akumulasi akun-akun top trader profit (bebas distorsi hedging paus). Dilengkapi guard anti-ekstrem paus (min 30%).';

    if (grpSmartTrader) {
      const lbl = grpSmartTrader.querySelector('label');
      const hint = grpSmartTrader.querySelector('.form-hint');
      if (lbl) lbl.innerHTML = 'Min. % Rasio Searah Smart Trader (%) <span class="badge-tag" style="background: rgba(255,255,255,0.08); color: #8e8e93; font-size: 10px;">⚪ Otomatis Bypassed</span>';
      if (hint) hint.innerText = 'Tidak dipakai: Dominasi Smart Trader sudah ditentukan oleh threshold utama (60%) di atas.';
      grpSmartTrader.style.opacity = '0.45';
      const input = grpSmartTrader.querySelector('input');
      if (input) input.style.pointerEvents = 'none';
    }
    if (grpWhale) {
      const inputs = grpWhale.querySelectorAll('input');
      const badgeWhale = document.getElementById('badge-sm-min-whale-status');
      if (isFilterChecked) {
        if (badgeWhale) badgeWhale.innerHTML = '<span class="badge-tag" style="background: rgba(46,213,115,0.15); border: 1px solid rgba(46,213,115,0.35); color: #2ed573; font-size: 10px;">🟢 Aktif: Guard</span>';
        grpWhale.style.opacity = '1';
        inputs.forEach(inp => inp.style.pointerEvents = 'auto');
      } else {
        if (badgeWhale) badgeWhale.innerHTML = '<span class="badge-tag" style="background: rgba(255,255,255,0.08); color: #8e8e93; font-size: 10px;">⚪ Nonaktif</span>';
        grpWhale.style.opacity = '0.45';
        inputs.forEach(inp => inp.style.pointerEvents = 'none');
      }
    }

    if (badgeDist) {
      badgeDist.style.display = 'inline-block';
      badgeDist.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeDist.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeDist.style.color = '#2ed573';
      badgeDist.innerText = '🟢 Aktif Penuh';
    }
    if (badgeHealth) {
      badgeHealth.style.display = 'inline-block';
      badgeHealth.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeHealth.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeHealth.style.color = '#2ed573';
      badgeHealth.innerText = '🟢 Aktif Penuh';
    }
    if (badgeStructSl) {
      badgeStructSl.style.display = 'inline-block';
      badgeStructSl.style.background = 'rgba(52, 199, 89, 0.15)';
      badgeStructSl.style.border = '1px solid rgba(52, 199, 89, 0.35)';
      badgeStructSl.style.color = '#34c759';
      badgeStructSl.innerText = '🟢 Aktif: Kunci di Balik Modal Paus';
    }
  } else if (driver === 'WHALE') {
    if (lblShort) lblShort.innerHTML = '🐋 Dominasi Paus Short Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintShort) hintShort.innerText = 'Akumulasi total volume Paus Binance harus pegang >= X% Short untuk memicu sinyal Short (Standar: 60%).';
    if (lblLong) lblLong.innerHTML = '🐋 Dominasi Paus Long Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintLong) hintLong.innerText = 'Akumulasi total volume Paus Binance harus pegang >= X% Long untuk memicu sinyal Long (Standar: 60%).';
    if (hintDriver) hintDriver.innerHTML = '<b>Whale Driven:</b> Mengikuti arah total volume posisi Paus Binance (Top Trader Position Ratio).';

    if (grpSmartTrader) {
      const lbl = grpSmartTrader.querySelector('label');
      const hint = grpSmartTrader.querySelector('.form-hint');
      const input = grpSmartTrader.querySelector('input');
      if (isFilterChecked) {
        if (lbl) lbl.innerHTML = '🧠 Min. % Rasio Searah Smart Trader / Guard (%) <span class="badge-tag" style="background: rgba(46,213,115,0.15); border: 1px solid rgba(46,213,115,0.35); color: #2ed573; font-size: 10px;">🟢 Aktif: Guard</span>';
        if (hint) hint.innerText = 'Aktif: Cegah entry jika Smart Trader melawan arah posisi Paus.';
        grpSmartTrader.style.opacity = '1';
        if (input) input.style.pointerEvents = 'auto';
      } else {
        if (lbl) lbl.innerHTML = '🧠 Min. % Rasio Searah Smart Trader / Guard (%) <span class="badge-tag" style="background: rgba(255,255,255,0.08); color: #8e8e93; font-size: 10px;">⚪ Nonaktif</span>';
        if (hint) hint.innerText = 'Nonaktif: Filter dimatikan.';
        grpSmartTrader.style.opacity = '0.45';
        if (input) input.style.pointerEvents = 'none';
      }
    }
    if (grpWhale) {
      const inputs = grpWhale.querySelectorAll('input');
      const badgeWhale = document.getElementById('badge-sm-min-whale-status');
      if (badgeWhale) badgeWhale.innerHTML = '<span class="badge-tag" style="background: rgba(255,255,255,0.08); color: #8e8e93; font-size: 10px;">⚪ Otomatis Bypassed</span>';
      grpWhale.style.opacity = '0.45';
      inputs.forEach(inp => inp.style.pointerEvents = 'none');
    }

    if (badgeDist) {
      badgeDist.style.display = 'inline-block';
      badgeDist.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeDist.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeDist.style.color = '#2ed573';
      badgeDist.innerText = '🟢 Aktif Penuh';
    }
    if (badgeHealth) {
      badgeHealth.style.display = 'inline-block';
      badgeHealth.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeHealth.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeHealth.style.color = '#2ed573';
      badgeHealth.innerText = '🟢 Aktif Penuh';
    }
    if (badgeStructSl) {
      badgeStructSl.style.display = 'inline-block';
      badgeStructSl.style.background = 'rgba(52, 199, 89, 0.15)';
      badgeStructSl.style.border = '1px solid rgba(52, 199, 89, 0.35)';
      badgeStructSl.style.color = '#34c759';
      badgeStructSl.innerText = '🟢 Aktif: Kunci di Balik Modal Paus';
    }
  } else if (driver === 'DUAL_CONFLUENCE') {
    if (lblShort) lblShort.innerHTML = '🎯 Dominasi Dual Confluence Short Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintShort) hintShort.innerText = 'Paus dan Smart Trader wajib sama-sama pegang >= X% Short (Standar: 60%).';
    if (lblLong) lblLong.innerHTML = '🎯 Dominasi Dual Confluence Long Min (%) <span class="badge-tag badge-smart-money">Smart Money</span>';
    if (hintLong) hintLong.innerText = 'Paus dan Smart Trader wajib sama-sama pegang >= X% Long (Standar: 60%).';
    if (hintDriver) hintDriver.innerHTML = '<b>Dual Confluence:</b> Wajib Paus DAN Smart Trader keduanya searah dan dominan.';

    if (grpSmartTrader) {
      const lbl = grpSmartTrader.querySelector('label');
      const hint = grpSmartTrader.querySelector('.form-hint');
      if (lbl) lbl.innerHTML = '🎯 Min. % Rasio Searah Smart Trader (%) <span class="badge-tag" style="background: rgba(56,189,248,0.15); border: 1px solid rgba(56,189,248,0.35); color: #38bdf8; font-size: 10px;">🟢 Aktif</span>';
      if (hint) hint.innerText = 'Minimal dominasi Smart Trader dalam konfluensi.';
      grpSmartTrader.style.opacity = '1';
      const input = grpSmartTrader.querySelector('input');
      if (input) input.style.pointerEvents = 'auto';
    }
    if (grpWhale) {
      const inputs = grpWhale.querySelectorAll('input');
      const badgeWhale = document.getElementById('badge-sm-min-whale-status');
      if (badgeWhale) badgeWhale.innerHTML = '<span class="badge-tag" style="background: rgba(56,189,248,0.15); border: 1px solid rgba(56,189,248,0.35); color: #38bdf8; font-size: 10px;">🟢 Aktif</span>';
      grpWhale.style.opacity = '1';
      inputs.forEach(inp => inp.style.pointerEvents = 'auto');
    }

    if (badgeDist) {
      badgeDist.style.display = 'inline-block';
      badgeDist.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeDist.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeDist.style.color = '#2ed573';
      badgeDist.innerText = '🟢 Aktif Penuh';
    }
    if (badgeHealth) {
      badgeHealth.style.display = 'inline-block';
      badgeHealth.style.background = 'rgba(46, 213, 115, 0.15)';
      badgeHealth.style.border = '1px solid rgba(46, 213, 115, 0.35)';
      badgeHealth.style.color = '#2ed573';
      badgeHealth.innerText = '🟢 Aktif Penuh';
    }
    if (badgeStructSl) {
      badgeStructSl.style.display = 'inline-block';
      badgeStructSl.style.background = 'rgba(52, 199, 89, 0.15)';
      badgeStructSl.style.border = '1px solid rgba(52, 199, 89, 0.35)';
      badgeStructSl.style.color = '#34c759';
      badgeStructSl.innerText = '🟢 Aktif: Kunci di Balik Modal Paus';
    }
  }
}
window.updateSmDriverLabels = updateSmDriverLabels;

// ==========================================
// TELEGRAM NOTIFICATIONS CONTROLLER
// ==========================================
function toggleTelegramInputs() {
  const checkbox = document.getElementById('cfg-tg-enabled');
  const group = document.getElementById('telegram-input-group');
  if (group) {
    group.style.pointerEvents = 'auto';
    group.style.opacity = checkbox && checkbox.checked ? '1' : '0.85';
  }
}
window.toggleTelegramInputs = toggleTelegramInputs;

async function testTelegramConnection() {
  const botToken = (document.getElementById('cfg-tg-token')?.value || '').trim();
  const chatId = (document.getElementById('cfg-tg-chatid')?.value || '').trim();
  const btn = document.getElementById('btn-test-telegram');
  const resultBox = document.getElementById('telegram-test-result');

  if (!botToken || !chatId) {
    if (resultBox) {
      resultBox.style.display = 'block';
      resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
      resultBox.style.border = '1px solid rgba(255, 68, 68, 0.3)';
      resultBox.style.color = 'var(--color-red)';
      resultBox.innerHTML = '⚠️ Harap isi Telegram Bot Token dan Chat ID terlebih dahulu.';
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerText = '⏳ Mengirim Pesan Tes...';
  }
  if (resultBox) {
    resultBox.style.display = 'block';
    resultBox.style.background = 'rgba(0, 240, 255, 0.08)';
    resultBox.style.border = '1px solid rgba(0, 240, 255, 0.3)';
    resultBox.style.color = 'var(--color-cyan)';
    resultBox.innerHTML = '🔄 Menghubungkan ke Telegram Bot API & mengirim pesan uji coba...';
  }

  try {
    const res = await authFetch('/api/check-telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botToken, chatId }),
    }).then((r) => r.json());

    if (resultBox) {
      if (res.success) {
        resultBox.style.background = 'rgba(0, 255, 136, 0.1)';
        resultBox.style.border = '1px solid rgba(0, 255, 136, 0.4)';
        resultBox.style.color = 'var(--color-green)';
        resultBox.innerHTML = `
          <div style="font-weight: 700; margin-bottom: 4px;">✅ PESAN TELEGRAM BERHASIL TERKIRIM!</div>
          <div>🤖 <b>Bot Terhubung:</b> @${res.botName}</div>
          <div style="font-size: 11px; margin-top: 4px; color: var(--text-muted);">
            Silakan periksa aplikasi Telegram Anda. Pesan uji coba telah masuk ke Chat ID yang Anda tuju!
          </div>
        `;
      } else {
        resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
        resultBox.style.border = '1px solid rgba(255, 68, 68, 0.4)';
        resultBox.style.color = 'var(--color-red)';
        resultBox.innerHTML = `
          <div style="font-weight: 700; margin-bottom: 4px;">❌ GAGAL MENGIRIM KE TELEGRAM</div>
          <div>${res.error || 'Token bot tidak valid atau Chat ID belum memulai percakapan (/start) dengan bot.'}</div>
          <div style="font-size: 11px; margin-top: 4px; color: var(--text-muted);">
            <b>Tips:</b> Pastikan Anda sudah membuka chat dengan bot Anda di Telegram dan menekan tombol <b>/start</b> terlebih dahulu.
          </div>
        `;
      }
    }
  } catch (err) {
    if (resultBox) {
      resultBox.style.background = 'rgba(255, 68, 68, 0.1)';
      resultBox.style.border = '1px solid rgba(255, 68, 68, 0.4)';
      resultBox.style.color = 'var(--color-red)';
      resultBox.innerHTML = `❌ Error pengujian: ${err.message}`;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = '📱 Kirim Pesan Uji Coba Telegram';
    }
  }
}

// ==========================================
// BACKTEST LAB CONTROLLER
// ==========================================
function formatDateTimeLocal(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `${y}-${m}-${d}T${h}:${min}`;
}

let _backtestModalInitialized = false;
let _backtestFormModifiedByUser = false;

function applyConfigToBacktestInputs(cfg) {
  if (!cfg) return;

  // Default target koin disamakan dengan isi yang ada di config koin whitelist
  const whitelist = (cfg.scanner?.whitelistSymbols || []).filter(Boolean);
  const symbolsInput = document.getElementById('bt-symbols');
  if (symbolsInput) {
    if (whitelist.length > 0) {
      symbolsInput.value = whitelist.join(', ');
    } else {
      symbolsInput.value = 'AKEUSDT, CROSSUSDT, BTWUSDT';
    }
    const btInst = coinSelectorInstances['bt-symbols'];
    if (btInst) {
      btInst.selected.clear();
      symbolsInput.value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).forEach((s) => btInst.selected.add(s));
      renderCoinSelector('bt-symbols');
    }
  }

  if (cfg.leverage !== undefined) document.getElementById('bt-leverage').value = cfg.leverage;
  if (cfg.scanner?.spikeMinPercent !== undefined) document.getElementById('bt-spike').value = cfg.scanner.spikeMinPercent;
  if (cfg.exit?.takeProfitPct !== undefined) document.getElementById('bt-tp').value = cfg.exit.takeProfitPct;
  if (cfg.exit?.hardStopLossPct !== undefined) document.getElementById('bt-sl').value = cfg.exit.hardStopLossPct;

  const bttsCheckbox = document.getElementById('bt-trailing-sl-enabled');
  if (bttsCheckbox) bttsCheckbox.checked = !!cfg.exit?.trailingSlEnabled;

  const bteemCheckbox = document.getElementById('bt-early-exit-momentum-enabled');
  if (bteemCheckbox) bteemCheckbox.checked = !!cfg.exit?.earlyExitMomentumEnabled;
  if (cfg.exit?.earlyExitMinLayersPct !== undefined && document.getElementById('bt-early-exit-min-layers-pct')) {
    document.getElementById('bt-early-exit-min-layers-pct').value = cfg.exit.earlyExitMinLayersPct;
  }
  if (cfg.exit?.earlyExitMinLossSlPct !== undefined && document.getElementById('bt-early-exit-min-loss-sl-pct')) {
    document.getElementById('bt-early-exit-min-loss-sl-pct').value = cfg.exit.earlyExitMinLossSlPct;
  }
  if (cfg.exit?.earlyExitMinBullishCandles !== undefined) document.getElementById('bt-early-exit-candles').value = cfg.exit.earlyExitMinBullishCandles;
  if (cfg.exit?.earlyExitMinRisePct !== undefined) document.getElementById('bt-early-exit-rise').value = cfg.exit.earlyExitMinRisePct;
  if (cfg.exit?.earlyExitCooldownMinutes !== undefined) document.getElementById('bt-early-exit-cooldown').value = cfg.exit.earlyExitCooldownMinutes;
  if (cfg.exit?.hardStopCooldownMinutes !== undefined) document.getElementById('bt-hard-sl-cooldown').value = cfg.exit.hardStopCooldownMinutes;

  const btptCheckbox = document.getElementById('bt-partial-tp-enabled');
  if (btptCheckbox) btptCheckbox.checked = !!cfg.exit?.partialTpEnabled;
  const btptRatio = document.getElementById('bt-partial-tp-ratio');
  if (btptRatio) {
    btptRatio.value = cfg.exit?.partialTpRatio !== undefined ? Math.round(cfg.exit.partialTpRatio * 100) : 70;
  }
  const btTp2 = document.getElementById('bt-tp2-pct');
  if (btTp2) {
    btTp2.value = cfg.exit?.takeProfit2Pct ?? (cfg.exit?.takeProfitPct ? Math.round(cfg.exit.takeProfitPct * 2 * 10) / 10 : 2.4);
  }
  toggleBtPartialTp();

  const btttpCheckbox = document.getElementById('bt-trailing-tp-enabled');
  if (btttpCheckbox) btttpCheckbox.checked = !!cfg.exit?.trailingTpEnabled;
  const btttpCallback = document.getElementById('bt-trailing-tp-callback');
  if (btttpCallback && cfg.exit?.trailingCallbackPct !== undefined) {
    btttpCallback.value = cfg.exit.trailingCallbackPct;
  }
  toggleBtTrailingTp();

  if (cfg.grid?.marginPerLayerUsdt !== undefined) document.getElementById('bt-margin').value = cfg.grid.marginPerLayerUsdt;
  if (cfg.grid?.layerSpacingPct !== undefined) document.getElementById('bt-spacing').value = cfg.grid.layerSpacingPct;
  if (cfg.grid?.totalLayers !== undefined) document.getElementById('bt-total-layers').value = cfg.grid.totalLayers;
  if (cfg.grid?.maxTotalMarginPerCoin !== undefined) document.getElementById('bt-max-margin').value = cfg.grid.maxTotalMarginPerCoin;
  if (cfg.grid?.martingaleMultiplier !== undefined) document.getElementById('bt-martingale').value = cfg.grid.martingaleMultiplier;
  if (cfg.exit?.maxHoldMinutes !== undefined) document.getElementById('bt-max-hold').value = cfg.exit.maxHoldMinutes;
  if (cfg.scanner?.cooldownMinutes !== undefined) document.getElementById('bt-cooldown').value = cfg.scanner.cooldownMinutes;

  const btbrCheckbox = document.getElementById('bt-bottom-rejection-enabled');
  if (btbrCheckbox) btbrCheckbox.checked = !!cfg.scanner?.skipBottomRejectionEnabled;
  const btbrRange = document.getElementById('bt-bottom-rejection-range');
  if (btbrRange && cfg.scanner?.bottomRejectionMinRangePct !== undefined) {
    btbrRange.value = cfg.scanner.bottomRejectionMinRangePct;
  }
  const btbrRatio = document.getElementById('bt-bottom-rejection-ratio');
  if (btbrRatio && cfg.scanner?.bottomRejectionWickRatio !== undefined) {
    btbrRatio.value = cfg.scanner.bottomRejectionWickRatio;
  }
  toggleBtBottomRejection();

  const btuwpCheckbox = document.getElementById('bt-upper-wick-pullback-enabled');
  if (btuwpCheckbox) btuwpCheckbox.checked = !!cfg.scanner?.upperWickPullbackEnabled;
  const btuwpMin = document.getElementById('bt-upper-wick-pullback-min');
  if (btuwpMin && cfg.scanner?.upperWickPullbackMinPct !== undefined) {
    btuwpMin.value = cfg.scanner.upperWickPullbackMinPct;
  }
  toggleBtUpperWick();
}

async function openBacktestModal() {
  // Set tanggal default jika belum terisi
  const startEl = document.getElementById('bt-start-date');
  const endEl = document.getElementById('bt-end-date');
  if (!startEl.value || !endEl.value) {
    const now = new Date();
    const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 3600 * 1000);
    startEl.value = formatDateTimeLocal(threeDaysAgo);
    endEl.value = formatDateTimeLocal(now);
  }

  // Muat config segar jika form belum pernah diedit manual atau belum diinisialisasi
  if (!_backtestModalInitialized || !_backtestFormModifiedByUser) {
    try {
      const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
      if (fresh && fresh.exit) {
        currentConfig = fresh;
        try {
          localStorage.setItem('wicksniper_config_' + getActiveProfileId(), JSON.stringify(fresh));
        } catch (e) {}
      }
    } catch (e) {}

    applyConfigToBacktestInputs(currentConfig);
    _backtestModalInitialized = true;
    _backtestFormModifiedByUser = false;
  }

  renderCoinSelector('bt-symbols');
  document.getElementById('backtest-modal').style.display = 'flex';
}

async function resetBacktestParams() {
  // Reset parameter backtest ke nilai config bot saat ini (selalu ambil data fresh)
  try {
    const fresh = await authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json());
    if (fresh && fresh.exit) {
      currentConfig = fresh;
      try {
        localStorage.setItem('wicksniper_config_' + getActiveProfileId(), JSON.stringify(fresh));
      } catch (e) {}
    }
  } catch (err) {
    console.warn('Gagal memuat config saat reset backtest:', err);
  }

  applyConfigToBacktestInputs(currentConfig);
  _backtestFormModifiedByUser = false;

  // Reset rentang waktu default ke 3 hari terakhir sampai sekarang
  const now = new Date();
  const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 3600 * 1000);
  document.getElementById('bt-start-date').value = formatDateTimeLocal(threeDaysAgo);
  document.getElementById('bt-end-date').value = formatDateTimeLocal(now);
  document.querySelectorAll('.btn-preset').forEach((b) => b.classList.remove('active'));
  const preset3d = document.querySelectorAll('.btn-preset')[1];
  if (preset3d) preset3d.classList.add('active');
}

function toggleBtBottomRejection() {
  const isChecked = document.getElementById('bt-bottom-rejection-enabled')?.checked;
  const container = document.getElementById('bt-bottom-rejection-container');
  if (container) {
    container.style.display = isChecked ? 'inline-flex' : 'none';
  }
}
window.toggleBtBottomRejection = toggleBtBottomRejection;

function toggleBtUpperWick() {
  const isChecked = document.getElementById('bt-upper-wick-pullback-enabled')?.checked;
  const container = document.getElementById('bt-upper-wick-container');
  if (container) {
    container.style.display = isChecked ? 'inline-flex' : 'none';
  }
}
window.toggleBtUpperWick = toggleBtUpperWick;

async function clearBacktestCache() {
  if (!confirm('Hapus semua file cache klines yang tersimpan di disk lokal?')) return;
  try {
    const res = await authFetch('/api/backtest/clear-cache', { method: 'POST' }).then((r) => r.json());
    if (res.success) {
      alert(`✅ Cache klines berhasil dibersihkan! (${res.deletedCount || 0} file dihapus)`);
    } else {
      alert(`⚠️ Gagal membersihkan cache: ${res.message}`);
    }
  } catch (err) {
    alert(`❌ Error membersihkan cache: ${err.message}`);
  }
}
window.clearBacktestCache = clearBacktestCache;

function toggleBtPartialTp() {
  const isChecked = document.getElementById('bt-partial-tp-enabled')?.checked;
  const container = document.getElementById('bt-partial-tp-ratio-container');
  if (container) {
    container.style.display = isChecked ? 'inline-flex' : 'none';
  }
}
window.toggleBtPartialTp = toggleBtPartialTp;

function toggleBtTrailingTp() {
  const isChecked = document.getElementById('bt-trailing-tp-enabled')?.checked;
  const container = document.getElementById('bt-trailing-tp-callback-container');
  if (container) {
    container.style.display = isChecked ? 'inline-flex' : 'none';
  }
}
window.toggleBtTrailingTp = toggleBtTrailingTp;

function closeBacktestModal() {
  document.getElementById('backtest-modal').style.display = 'none';
}

function setBtPreset(days) {
  document.querySelectorAll('.btn-preset').forEach((b) => b.classList.remove('active'));
  if (window.event && window.event.target) {
    window.event.target.classList.add('active');
  }
  const now = new Date();
  const past = new Date(now.getTime() - days * 24 * 3600 * 1000);
  document.getElementById('bt-start-date').value = formatDateTimeLocal(past);
  document.getElementById('bt-end-date').value = formatDateTimeLocal(now);
}

async function executeBacktest() {
  const symbolsInput = document.getElementById('bt-symbols').value;
  const symbols = symbolsInput.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const startDate = document.getElementById('bt-start-date').value;
  const endDate = document.getElementById('bt-end-date').value;

  if (symbols.length === 0) {
    alert('Masukkan minimal 1 simbol koin futures!');
    return;
  }
  if (!startDate || !endDate) {
    alert('Tentukan tanggal mulai dan tanggal selesai!');
    return;
  }

  const getNum = (id, fallback) => {
    const val = parseFloat(document.getElementById(id)?.value);
    return isNaN(val) ? fallback : val;
  };
  const getInt = (id, fallback) => {
    const val = parseInt(document.getElementById(id)?.value, 10);
    return isNaN(val) ? fallback : val;
  };

  const payload = {
    symbols,
    startTime: new Date(startDate).getTime(),
    endTime: new Date(endDate).getTime(),
    bypassCache: !!document.getElementById('bt-bypass-cache')?.checked,
    leverage: getNum('bt-leverage', 5),
    spikeMinPercent: getNum('bt-spike', 2.0),
    takeProfitPct: getNum('bt-tp', 1.2),
    hardStopLossPct: getNum('bt-sl', 4.5),
    trailingSlEnabled: !!document.getElementById('bt-trailing-sl-enabled')?.checked,
    earlyExitMomentumEnabled: !!document.getElementById('bt-early-exit-momentum-enabled')?.checked,
    earlyExitMinLayersPct: getNum('bt-early-exit-min-layers-pct', 40),
    earlyExitMinLossSlPct: getNum('bt-early-exit-min-loss-sl-pct', 50),
    earlyExitMinBullishCandles: getInt('bt-early-exit-candles', 5),
    earlyExitMinRisePct: getNum('bt-early-exit-rise', 1.5),
    earlyExitCooldownMinutes: getInt('bt-early-exit-cooldown', 60),
    hardStopCooldownMinutes: getInt('bt-hard-sl-cooldown', 180),
    partialTpEnabled: !!document.getElementById('bt-partial-tp-enabled')?.checked,
    partialTpRatio: getNum('bt-partial-tp-ratio', 70) / 100,
    takeProfit2Pct: getNum('bt-tp2-pct', 2.4),
    emaTrendFilterEnabled: !!currentConfig?.scanner?.emaTrendFilterEnabled,
    emaTrendFastPeriod: currentConfig?.scanner?.emaTrendFastPeriod ?? 9,
    emaTrendSlowPeriod: currentConfig?.scanner?.emaTrendSlowPeriod ?? 21,
    tradeQualityScoringEnabled: !!currentConfig?.scanner?.tradeQualityScoringEnabled,
    tradeQualityThreshold: currentConfig?.scanner?.tradeQualityThreshold ?? 60,
    atrDynamicSlTpEnabled: !!currentConfig?.exit?.atrDynamicSlTpEnabled,
    atrPeriod: currentConfig?.exit?.atrPeriod ?? 14,
    atrSlMultiplier: currentConfig?.exit?.atrSlMultiplier ?? 1.5,
    atrTpMultiplier: currentConfig?.exit?.atrTpMultiplier ?? 2.5,
    atrDeferHardStopBeforeLastLayer: currentConfig?.exit?.atrDeferHardStopBeforeLastLayer !== false,
    atrMinLayersToProtect: currentConfig?.exit?.atrMinLayersToProtect ?? 0,
    bepBufferPct: currentConfig?.exit?.bepBufferPct ?? 0.08,
    trailingTpEnabled: !!document.getElementById('bt-trailing-tp-enabled')?.checked,
    trailingCallbackPct: getNum('bt-trailing-tp-callback', 0.4),
    skipBottomRejectionEnabled: !!document.getElementById('bt-bottom-rejection-enabled')?.checked,
    bottomRejectionMinRangePct: getNum('bt-bottom-rejection-range', 1.5),
    bottomRejectionWickRatio: getNum('bt-bottom-rejection-ratio', 2.0),
    upperWickPullbackEnabled: !!document.getElementById('bt-upper-wick-pullback-enabled')?.checked,
    upperWickPullbackMinPct: getNum('bt-upper-wick-pullback-min', 0.3),
    marginPerLayerUsdt: getNum('bt-margin', 3),
    layerSpacingPct: getNum('bt-spacing', 1.2),
    totalLayers: getInt('bt-total-layers', 25),
    maxTotalMarginPerCoin: getNum('bt-max-margin', 50),
    martingaleMultiplier: getNum('bt-martingale', 1.1),
    maxHoldMinutes: getInt('bt-max-hold', 60),
    cooldownMinutes: getInt('bt-cooldown', 20),
    initialBalance: getNum('bt-init-balance', 245),
  };

  // Debug log untuk memastikan params terkirim dengan benar
  console.log('🧪 Backtest payload:', JSON.stringify(payload, null, 2));

  const btn = document.getElementById('btn-run-backtest');
  const btnIcon = document.getElementById('bt-btn-icon');
  const btnText = document.getElementById('bt-btn-text');
  const loading = document.getElementById('bt-loading');
  const resultsContainer = document.getElementById('bt-results-container');

  btn.disabled = true;
  btnIcon.innerText = '⏳';
  btnText.innerText = 'Menguji...';
  loading.style.display = 'block';
  resultsContainer.style.display = 'none';

  try {
    const res = await authFetch('/api/backtest?_t=' + Date.now(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
      },
      cache: 'no-store',
      body: JSON.stringify(payload),
    }).then((r) => r.json());

    if (!res.success) {
      throw new Error(res.message || 'Gagal menjalankan backtest.');
    }

    const r = res.result;
    document.getElementById('bt-res-winrate').innerText = `${r.winRate.toFixed(1)}%`;
    document.getElementById('bt-res-winrate-sub').innerText = `${r.winningTrades} Menang / ${r.losingTrades} Kalah`;

    const isPos = r.netProfitUsdt >= 0;
    const sign = isPos ? '+' : '';
    const pnlEl = document.getElementById('bt-res-pnl');
    pnlEl.innerText = `${sign}$${r.netProfitUsdt.toFixed(2)}`;
    pnlEl.className = `kpi-value ${isPos ? 'text-green' : 'text-red'}`;
    const feeSub = (r.totalFeesUsdt && r.totalFeesUsdt > 0) ? ` • 💸 Fee: -$${r.totalFeesUsdt.toFixed(2)} USDT` : '';
    document.getElementById('bt-res-pnl-sub').innerText = `${sign}${r.netProfitPct.toFixed(1)}% dari modal $${r.initialBalance}${feeSub}`;

    document.getElementById('bt-res-trades').innerText = r.totalTrades;
    let candleSub = `${r.totalCandlesAnalyzed.toLocaleString()} Lilin 1m`;
    if (r.partialTpTrades > 0) {
      candleSub += ` • 🎯 ${r.partialTpTrades} Partial TP`;
    }
    if (r.bottomRejectionSkips > 0) {
      candleSub += ` • 🛡️ ${r.bottomRejectionSkips} Sweep Ditolak`;
    }
    if (r.upperWickSkips > 0) {
      candleSub += ` • 🎯 ${r.upperWickSkips} Monster Pump Ditolak`;
    }
    document.getElementById('bt-res-candles').innerText = candleSub;

    document.getElementById('bt-res-pf').innerText = r.profitFactor;
    document.getElementById('bt-res-mdd').innerText = `Max Drawdown: -$${r.maxDrawdownUsdt.toFixed(2)} (-${r.maxDrawdownPct.toFixed(1)}%)`;
    document.getElementById('bt-trade-count-tag').innerText = `${r.totalTrades} Trade`;

    const tbody = document.getElementById('bt-trades-table-body');
    if (r.trades.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted" style="padding: 20px;">Tidak ada lonjakan yang memenuhi ambang pemicu spike pada periode ini.</td></tr>`;
    } else {
      tbody.innerHTML = r.trades
        .map((t) => {
          const isWin = t.realizedPnl >= 0;
          const tColor = isWin ? 'text-green' : 'text-red';
          const tSign = isWin ? '+' : '';
          const partialBadge = t.partialTpTaken
            ? `<span class="badge" style="background: rgba(0, 240, 255, 0.15); color: var(--color-cyan); font-size: 10px; padding: 1px 5px; border-radius: 3px; margin-left: 4px; border: 1px solid rgba(0, 240, 255, 0.3);" title="Stage 1 Partial TP terealisasi & SL dipindah ke BEP">🎯 Partial TP</span>`
            : '';
          let exitReasonLabel = t.exitReason;
          if (t.exitReason === 'TAKE_PROFIT') exitReasonLabel = '🎯 Take Profit';
          else if (t.exitReason === 'TRAILING_TP') exitReasonLabel = t.partialTpTaken ? '🎯 Stage 2 TP / BEP' : '📈 Trailing TP';
          else if (t.exitReason === 'LADDER_TP') exitReasonLabel = '🪜 Ladder TP';
          else if (t.exitReason === 'LADDER_BEP') exitReasonLabel = '🪜 Ladder BEP';
          else if (t.exitReason === 'BEP_DEFENSE') exitReasonLabel = '🛡️ BEP Defense';
          else if (t.exitReason === 'TOTAL_PROFIT_TARGET') exitReasonLabel = '🎯 Portfolio TP';
          else if (t.exitReason === 'TREND_SHIFT_EXIT') exitReasonLabel = Number(t.realizedPnl || 0) >= 0 ? '🔄 Trend Shift TP' : '🚨 Macro Cut-Loss';
          else if (t.exitReason === 'HARD_STOP_LOSS') exitReasonLabel = '🛑 Hard SL';
          else if (t.exitReason === 'TIME_LIMIT_EXIT') exitReasonLabel = '⏰ Batas Waktu';
          else if (t.exitReason === 'EARLY_MOMENTUM_EXIT') exitReasonLabel = '⚠️ Early Momentum';
          else if (t.exitReason === 'FEE_LOSS_EXIT') exitReasonLabel = '💸 TP Minus Fee';

          const btFeeTag = (t.fee && t.fee > 0)
            ? `<br><span style="font-size: 10px; color: var(--color-text-muted);" title="Gross PnL: ${t.grossPnl !== undefined ? (t.grossPnl >= 0 ? '+' : '') + '$' + t.grossPnl.toFixed(2) : '-'} | Fee: -$${t.fee.toFixed(3)}">Fee: -$${t.fee.toFixed(3)}</span>`
            : '';

          return `
            <tr>
              <td>${t.entryTime}</td>
              <td><b>${t.symbol}</b> <span class="badge-side short">SHORT</span>${partialBadge}</td>
              <td><span class="text-cyan font-mono"><b>$${t.marginUsed.toFixed(2)}</b></span></td>
              <td>$${formatCryptoPrice(t.entryPrice)} ➜ $${formatCryptoPrice(t.exitPrice)}</td>
              <td><b>${formatDurationHms((t.durationMinutes || 0) * 60)}</b></td>
              <td class="${tColor}"><b>${tSign}$${t.realizedPnl.toFixed(2)} (${tSign}${t.pnlPct.toFixed(1)}%)</b>${btFeeTag}</td>
              <td><small>${exitReasonLabel}</small></td>
            </tr>
          `;
        })
        .join('');
    }

    resultsContainer.style.display = 'block';
  } catch (err) {
    alert(`Error Backtest: ${err.message}`);
  } finally {
    btn.disabled = false;
    btnIcon.innerText = '🚀';
    btnText.innerText = 'Mulai Backtest Historis';
    loading.style.display = 'none';
  }
}

// ==========================================
// DRAFT AUTO-SAVE & PWA SERVICE WORKER
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  const modal = document.getElementById('settings-modal');
  if (modal) {
    modal.addEventListener('input', () => {
      isFormModifiedByUser = true;
    });
    modal.addEventListener('change', () => {
      isFormModifiedByUser = true;
    });
  }

  const btModal = document.getElementById('backtest-modal');
  if (btModal) {
    btModal.addEventListener('input', () => {
      _backtestFormModifiedByUser = true;
    });
    btModal.addEventListener('change', () => {
      _backtestFormModifiedByUser = true;
    });
  }

  document.getElementById('cfg-tg-enabled')?.addEventListener('change', toggleTelegramInputs);
  document.getElementById('cfg-partial-tp-enabled')?.addEventListener('change', togglePartialTpInput);
  document.getElementById('cfg-trailing-sl-enabled')?.addEventListener('change', toggleTrailingSL);
  document.getElementById('cfg-whitelist-enabled')?.addEventListener('change', toggleWhitelistInput);
  document.getElementById('cfg-data-source')?.addEventListener('change', toggleDataSourceGroup);

  const elMaxCoins = document.getElementById('cfg-max-coins');
  const elSmMax = document.getElementById('cfg-sm-max-positions');
  if (elMaxCoins && elSmMax) {
    elMaxCoins.addEventListener('input', () => {
      elSmMax.value = elMaxCoins.value;
    });
    elSmMax.addEventListener('input', () => {
      elMaxCoins.value = elSmMax.value;
    });
  }

  loadTradableSymbols();
});

// Deteksi saat tab aktif kembali (saat buka layar HP/iPad atau kembali dari tab lain)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      connectWebSocket();
    }
    authFetch('/api/config?_t=' + Date.now(), { cache: 'no-store' })
      .then((r) => r.json())
      .then((fresh) => {
        if (fresh && fresh.exit) {
          currentConfig = fresh;
          try {
            localStorage.setItem('wicksniper_config_' + getActiveProfileId(), JSON.stringify(fresh));
          } catch (e) {}
          const modal = document.getElementById('settings-modal');
          const isModalOpen = modal && modal.classList.contains('open');
          if (!isModalOpen || !isFormModifiedByUser) {
            populateSettingsForm(fresh);
            isFormModifiedByUser = false;
          }

          const btModal = document.getElementById('backtest-modal');
          const isBtModalOpen = btModal && btModal.style.display === 'flex';
          if (!isBtModalOpen || !_backtestFormModifiedByUser) {
            applyConfigToBacktestInputs(fresh);
            _backtestFormModifiedByUser = false;
          }
        }
      })
      .catch(() => {});
  }
});

// PWA Service Worker Registration & Cache Busting
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js?v=2.3.2')
      .then((reg) => {
        reg.update();
      })
      .catch((err) => {
        console.warn('⚠️ PWA Service Worker registration skipped:', err.message);
      });
  });
}

// ============================================================================
// MOBILE NAVIGATION & ACTION DRAWER (PWA READY)
// ============================================================================
function switchMobileTab(tabKey) {
  const container = document.getElementById('dashboard-columns');
  if (container) {
    container.setAttribute('data-active-tab', tabKey);
  }

  const tabs = document.querySelectorAll('.seg-tab');
  tabs.forEach((tab) => {
    if (tab.getAttribute('data-tab') === tabKey) {
      tab.classList.add('active');
    } else {
      tab.classList.remove('active');
    }
  });

  try {
    localStorage.setItem('wicksniper_mobile_tab', tabKey);
  } catch (e) {}
}

function toggleMobileDrawer() {
  const drawer = document.getElementById('mobile-drawer');
  if (drawer) {
    drawer.classList.toggle('open');
  }
}

function closeMobileDrawer() {
  const drawer = document.getElementById('mobile-drawer');
  if (drawer) {
    drawer.classList.remove('open');
  }
}

function handleDrawerOverlayClick(event) {
  if (event.target && event.target.id === 'mobile-drawer') {
    closeMobileDrawer();
  }
}

// Restore saved mobile tab on start
try {
  const savedTab = localStorage.getItem('wicksniper_mobile_tab');
  if (savedTab) {
    switchMobileTab(savedTab);
  }
} catch (e) {}

// ESC key closes drawer
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMobileDrawer();
  }
});

// ==========================================
// SYMBOL INSPECTOR CONTROLLER (SMART MONEY & WHALE)
// ==========================================
let currentInspectedSymbol = null;

function openSymbolInspectorModal(symbol) {
  const modal = document.getElementById('symbol-inspector-modal');
  if (modal) modal.classList.add('open');
  if (symbol && typeof symbol === 'string') {
    const input = document.getElementById('inspect-symbol-input');
    if (input) input.value = symbol.trim().toUpperCase();
    inspectSymbol(symbol);
  } else {
    setTimeout(() => {
      const input = document.getElementById('inspect-symbol-input');
      if (input) input.focus();
    }, 150);
  }
}

function closeSymbolInspectorModal() {
  const modal = document.getElementById('symbol-inspector-modal');
  if (modal) modal.classList.remove('open');
}

function quickInspectSymbol(sym) {
  const input = document.getElementById('inspect-symbol-input');
  if (input) input.value = sym;
  inspectSymbol(sym);
}

function handleSymbolInspectSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  const input = document.getElementById('inspect-symbol-input');
  const sym = input ? input.value.trim() : '';
  if (!sym) return;
  inspectSymbol(sym);
}

function refreshCurrentInspectSymbol() {
  if (currentInspectedSymbol) {
    inspectSymbol(currentInspectedSymbol);
  }
}

async function inspectSymbol(rawSymbol) {
  if (!rawSymbol || !rawSymbol.trim()) return;
  const sym = rawSymbol.trim().toUpperCase();
  currentInspectedSymbol = sym;

  const emptyState = document.getElementById('inspect-empty-state');
  const loadingState = document.getElementById('inspect-loading-state');
  const errorState = document.getElementById('inspect-error-state');
  const errorText = document.getElementById('inspect-error-text');
  const resultContainer = document.getElementById('inspect-result-container');
  const btnSubmit = document.getElementById('btn-inspect-submit');
  const btnIcon = document.getElementById('inspect-btn-icon');
  const btnText = document.getElementById('inspect-btn-text');

  // UI state: loading
  if (emptyState) emptyState.style.display = 'none';
  if (errorState) errorState.style.display = 'none';
  if (resultContainer) resultContainer.style.display = 'none';
  if (loadingState) loadingState.style.display = 'block';

  if (btnSubmit) btnSubmit.disabled = true;
  if (btnIcon) btnIcon.innerText = '⏳';
  if (btnText) btnText.innerText = 'Menganalisis...';

  try {
    const res = await authFetch(`/api/smart-money/analyze/${encodeURIComponent(sym)}?_t=${Date.now()}`, {
      cache: 'no-store',
    }).then((r) => r.json());

    if (!res || !res.success || !res.data) {
      throw new Error(res?.message || 'Gagal memproses data analisis simbol.');
    }

    const data = res.data;

    if (!data.found) {
      if (loadingState) loadingState.style.display = 'none';
      if (errorState) errorState.style.display = 'block';
      if (errorText) errorText.innerText = data.message || `Simbol "${sym}" tidak ditemukan di pasar Binance Futures!`;
      return;
    }

    // Populate Symbol & Header Information
    const elSymbol = document.getElementById('inspect-res-symbol');
    const elPrice = document.getElementById('inspect-res-price');
    const elChange = document.getElementById('inspect-res-24h-change');
    const elVol = document.getElementById('inspect-res-vol');
    const elFr = document.getElementById('inspect-res-fr');

    if (elSymbol) elSymbol.innerText = data.symbol;
    if (elPrice) {
      const p = Number(data.price || 0);
      elPrice.innerText = p >= 1 ? `$${p.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : `$${p.toFixed(6)}`;
    }
    if (elChange) {
      const chg = Number(data.priceChange24hPct ?? 0);
      elChange.innerText = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
      elChange.style.color = chg >= 0 ? '#30d158' : '#ff453a';
    }
    if (elVol) {
      const v = Number(data.vol24hUsdt ?? 0);
      elVol.innerText = v >= 1e9 ? `Vol: $${(v / 1e9).toFixed(2)}B` : `Vol: $${(v / 1e6).toFixed(2)}M`;
    }
    if (elFr) {
      if (data.fundingRatePct !== null && data.fundingRatePct !== undefined) {
        const frVal = Number(data.fundingRatePct);
        elFr.innerText = `${frVal >= 0 ? '+' : ''}${frVal.toFixed(4)}%`;
        elFr.style.color = frVal >= 0 ? '#30d158' : '#ff453a';
      } else {
        elFr.innerText = 'N/A';
        elFr.style.color = 'var(--text-muted)';
      }
    }

    // Populate Verdict Hero Banner
    const banner = document.getElementById('inspect-res-bias-banner');
    const badge = document.getElementById('inspect-res-bias-badge');
    const score = document.getElementById('inspect-res-bias-score');
    const desc = document.getElementById('inspect-res-bias-desc');
    const sideIcon = document.getElementById('inspect-res-bias-side-icon');

    if (badge) badge.innerText = data.bias?.label || 'ANALISIS NETRAL';
    if (score) {
      const sc = Number(data.bias?.overallScore ?? 0);
      score.innerText = `Skor Bias: ${sc >= 0 ? '+' : ''}${sc.toFixed(0)}%`;
    }
    if (desc) desc.innerText = data.bias?.description || '';

    if (banner && sideIcon) {
      const biasSide = String(data.bias?.side || 'NEUTRAL');
      if (biasSide.includes('LONG')) {
        banner.style.background = 'linear-gradient(135deg, rgba(48, 209, 88, 0.16), rgba(16, 185, 129, 0.08))';
        banner.style.borderColor = 'rgba(48, 209, 88, 0.4)';
        if (badge) {
          badge.style.background = '#30d158';
          badge.style.color = '#000000';
        }
        sideIcon.innerText = '🚀';
      } else if (biasSide.includes('SHORT')) {
        banner.style.background = 'linear-gradient(135deg, rgba(255, 69, 58, 0.16), rgba(239, 68, 68, 0.08))';
        banner.style.borderColor = 'rgba(255, 69, 58, 0.4)';
        if (badge) {
          badge.style.background = '#ff453a';
          badge.style.color = '#ffffff';
        }
        sideIcon.innerText = '🔻';
      } else if (biasSide === 'DIVERGENT') {
        banner.style.background = 'linear-gradient(135deg, rgba(234, 179, 8, 0.16), rgba(168, 85, 247, 0.12))';
        banner.style.borderColor = 'rgba(234, 179, 8, 0.4)';
        if (badge) {
          badge.style.background = '#eab308';
          badge.style.color = '#000000';
        }
        sideIcon.innerText = '⚠️';
      } else {
        banner.style.background = 'linear-gradient(135deg, rgba(148, 163, 184, 0.12), rgba(100, 116, 139, 0.08))';
        banner.style.borderColor = 'rgba(148, 163, 184, 0.3)';
        if (badge) {
          badge.style.background = '#94a3b8';
          badge.style.color = '#000000';
        }
        sideIcon.innerText = '⚖️';
      }
    }

    // Populate 3-Tier Meters
    if (data.metrics) {
      // 1. Smart Trader
      const rawStLong = Number(data.metrics.smartTraderLongRatio ?? 0.5);
      const stLong = rawStLong <= 1.0 ? rawStLong * 100 : rawStLong;
      const rawStShort = Number(data.metrics.smartTraderShortRatio ?? 0.5);
      const stShort = rawStShort <= 1.0 ? rawStShort * 100 : rawStShort;

      const stBar = document.getElementById('inspect-st-bar');
      const stLVal = document.getElementById('inspect-st-long-val');
      const stSVal = document.getElementById('inspect-st-short-val');
      const stEntryL = document.getElementById('inspect-st-entry-long');
      const stEntryS = document.getElementById('inspect-st-entry-short');

      if (stBar) stBar.style.width = `${Math.min(100, Math.max(0, stLong))}%`;
      if (stLVal) stLVal.innerText = `${stLong.toFixed(1)}% L`;
      if (stSVal) stSVal.innerText = `${stShort.toFixed(1)}% S`;
      if (stEntryL) {
        const avg = data.metrics.smartTraderLongAvgEntry;
        stEntryL.innerText = `Dominasi Modal Long: ${stLong.toFixed(1)}%${avg ? ` (Avg: $${avg.toFixed(4)})` : ''}`;
      }
      if (stEntryS) {
        const avg = data.metrics.smartTraderShortAvgEntry;
        stEntryS.innerText = `Dominasi Modal Short: ${stShort.toFixed(1)}%${avg ? ` (Avg: $${avg.toFixed(4)})` : ''}`;
      }

      // 2. Whale
      const rawWhaleLong = Number(data.metrics.whaleLongRatio ?? 0.5);
      const whaleLong = rawWhaleLong <= 1.0 ? rawWhaleLong * 100 : rawWhaleLong;
      const rawWhaleShort = Number(data.metrics.whaleShortRatio ?? 0.5);
      const whaleShort = rawWhaleShort <= 1.0 ? rawWhaleShort * 100 : rawWhaleShort;

      const whaleBar = document.getElementById('inspect-whale-bar');
      const whaleLVal = document.getElementById('inspect-whale-long-val');
      const whaleSVal = document.getElementById('inspect-whale-short-val');
      const whaleEntryL = document.getElementById('inspect-whale-entry-long');
      const whaleEntryS = document.getElementById('inspect-whale-entry-short');

      if (whaleBar) whaleBar.style.width = `${Math.min(100, Math.max(0, whaleLong))}%`;
      if (whaleLVal) whaleLVal.innerText = `${whaleLong.toFixed(1)}% L`;
      if (whaleSVal) whaleSVal.innerText = `${whaleShort.toFixed(1)}% S`;
      if (whaleEntryL) {
        const avg = data.metrics.whaleLongAvgEntry;
        whaleEntryL.innerText = `Modal Paus Long: ${whaleLong.toFixed(1)}%${avg ? ` (Avg: $${avg.toFixed(4)})` : ''}`;
      }
      if (whaleEntryS) {
        const avg = data.metrics.whaleShortAvgEntry;
        whaleEntryS.innerText = `Modal Paus Short: ${whaleShort.toFixed(1)}%${avg ? ` (Avg: $${avg.toFixed(4)})` : ''}`;
      }

      // 3. Retail
      const rawRetLong = Number(data.metrics.retailLongRatio ?? 0.5);
      const retLong = rawRetLong <= 1.0 ? rawRetLong * 100 : rawRetLong;
      const rawRetShort = Number(data.metrics.retailShortRatio ?? 0.5);
      const retShort = rawRetShort <= 1.0 ? rawRetShort * 100 : rawRetShort;

      const retBar = document.getElementById('inspect-retail-bar');
      const retLVal = document.getElementById('inspect-retail-long-val');
      const retSVal = document.getElementById('inspect-retail-short-val');
      const retStatusL = document.getElementById('inspect-retail-status-long');
      const retStatusS = document.getElementById('inspect-retail-status-short');

      if (retBar) retBar.style.width = `${Math.min(100, Math.max(0, retLong))}%`;
      if (retLVal) retLVal.innerText = `${retLong.toFixed(1)}% L`;
      if (retSVal) retSVal.innerText = `${retShort.toFixed(1)}% S`;
      if (retStatusL) retStatusL.innerText = `Ritel Long: ${retLong.toFixed(1)}% (Jebakan / Resistensi Bearish)`;
      if (retStatusS) retStatusS.innerText = `Ritel Short: ${retShort.toFixed(1)}% (Bahan Bakar Short Squeeze Bullish)`;
    }

    // Populate Bot Simulation Checklist
    const simBadge = document.getElementById('inspect-sim-badge');
    const simChecklist = document.getElementById('inspect-sim-checklist');
    const simSummary = document.getElementById('inspect-sim-summary');

    const botSim = data.botSimulation || {};
    const isEligible = botSim.eligible === true;
    const simSide = botSim.simulatedSide || 'NONE';

    if (simBadge) {
      if (isEligible && simSide === 'LONG') {
        simBadge.innerText = '✅ MEMENUHI SYARAT ENTRY LONG';
        simBadge.style.background = 'rgba(48, 209, 88, 0.2)';
        simBadge.style.color = '#30d158';
        simBadge.style.border = '1px solid rgba(48, 209, 88, 0.4)';
      } else if (isEligible && simSide === 'SHORT') {
        simBadge.innerText = '✅ MEMENUHI SYARAT ENTRY SHORT';
        simBadge.style.background = 'rgba(255, 69, 58, 0.2)';
        simBadge.style.color = '#ff453a';
        simBadge.style.border = '1px solid rgba(255, 69, 58, 0.4)';
      } else {
        simBadge.innerText = '⛔ DITAHAN OLEH FILTER BOT';
        simBadge.style.background = 'rgba(245, 158, 11, 0.2)';
        simBadge.style.color = '#f59e0b';
        simBadge.style.border = '1px solid rgba(245, 158, 11, 0.4)';
      }
    }

    if (simChecklist) {
      simChecklist.innerHTML = '';
      const checks = Array.isArray(botSim.checks) ? botSim.checks : [];
      checks.forEach((cp) => {
        const item = document.createElement('div');
        item.style.display = 'flex';
        item.style.justifyContent = 'space-between';
        item.style.alignItems = 'center';
        item.style.padding = '7px 10px';
        item.style.borderRadius = '4px';
        item.style.background = cp.passed ? 'rgba(48, 209, 88, 0.05)' : 'rgba(255, 69, 58, 0.05)';
        item.style.border = cp.passed ? '1px solid rgba(48, 209, 88, 0.15)' : '1px solid rgba(255, 69, 58, 0.15)';
        item.style.fontSize = '12px';

        const left = document.createElement('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '8px';
        left.innerHTML = `<span>${cp.passed ? '✅' : '❌'}</span><strong>${cp.name}</strong>`;

        const right = document.createElement('div');
        right.style.color = cp.passed ? '#30d158' : '#ff453a';
        right.style.fontWeight = '500';
        right.style.fontSize = '11.5px';
        right.innerText = cp.detail;

        item.appendChild(left);
        item.appendChild(right);
        simChecklist.appendChild(item);
      });
    }

    if (simSummary) {
      if (isEligible && simSide === 'LONG') {
        simSummary.style.background = 'rgba(48, 209, 88, 0.1)';
        simSummary.style.border = '1px solid rgba(48, 209, 88, 0.3)';
        simSummary.style.color = '#30d158';
        simSummary.innerHTML = `<strong>Status Eksekusi Bot:</strong> ${botSim.summary || 'Simbol ini saat ini lolos seluruh parameter filter bot untuk <strong>ENTRY LONG</strong>.'}`;
      } else if (isEligible && simSide === 'SHORT') {
        simSummary.style.background = 'rgba(255, 69, 58, 0.1)';
        simSummary.style.border = '1px solid rgba(255, 69, 58, 0.3)';
        simSummary.style.color = '#ff6b6b';
        simSummary.innerHTML = `<strong>Status Eksekusi Bot:</strong> ${botSim.summary || 'Simbol ini saat ini lolos seluruh parameter filter bot untuk <strong>ENTRY SHORT</strong>.'}`;
      } else {
        simSummary.style.background = 'rgba(245, 158, 11, 0.1)';
        simSummary.style.border = '1px solid rgba(245, 158, 11, 0.3)';
        simSummary.style.color = '#f59e0b';
        simSummary.innerHTML = `<strong>Status Eksekusi Bot:</strong> ${botSim.summary || 'Belum memenuhi syarat eksekusi orderflow bot.'}`;
      }
    }

    // Footer Timestamp
    const footerTime = document.getElementById('inspect-footer-time');
    if (footerTime) {
      const d = new Date(data.analyzedAt || Date.now());
      footerTime.innerText = `Diperbarui: ${d.toLocaleTimeString()}`;
    }

    // Switch to result container
    if (loadingState) loadingState.style.display = 'none';
    if (resultContainer) resultContainer.style.display = 'flex';
  } catch (err) {
    if (loadingState) loadingState.style.display = 'none';
    if (errorState) errorState.style.display = 'block';
    if (errorText) errorText.innerText = `Gagal menganalisa simbol: ${err.message || 'Koneksi error'}`;
  } finally {
    if (btnSubmit) btnSubmit.disabled = false;
    if (btnIcon) btnIcon.innerText = '🔍';
    if (btnText) btnText.innerText = 'Analisa Koin';
  }
}

window.openSymbolInspectorModal = openSymbolInspectorModal;
window.closeSymbolInspectorModal = closeSymbolInspectorModal;
window.quickInspectSymbol = quickInspectSymbol;
window.handleSymbolInspectSubmit = handleSymbolInspectSubmit;
window.refreshCurrentInspectSymbol = refreshCurrentInspectSymbol;
window.inspectSymbol = inspectSymbol;



