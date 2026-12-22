const CFG = window.ECABINET_CONFIG || {};
const APPS_SCRIPT_URL = CFG.APPS_SCRIPT_URL || '';
const POLL_INTERVAL_MS = CFG.POLL_INTERVAL_MS || 15000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15MB

const SESSION_STORAGE_KEY = 'ecabinet_session_user_v1';
const SELECTED_MEETING_KEY = 'ecabinet_selected_meeting_v1';

const ALLOWED_EXTENSIONS = [
  '.pdf',
  '.doc', '.docx',
  '.xls', '.xlsx',
  '.ppt', '.pptx',
  '.odt', '.ods', '.odp', '.rtf', '.txt', '.csv',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'
];

let currentUser = null;
let appData = { meetings: [], documents: [], opinions: [], polls: [], votes: [] };
let selectedMeetingId = null;
let pickedFilePayload = null;
let isSummaryDirty = false;
let lastLoadedMeetingSummary = '';

const STAFF_ROLES = ['ADMIN', 'CHU_TRI', 'THU_KY'];
const CHAIR_ROLES = ['ADMIN', 'CHU_TRI'];

window.addEventListener('DOMContentLoaded', () => {
  if (!APPS_SCRIPT_URL || APPS_SCRIPT_URL.includes('YOUR_DEPLOYMENT_ID')) {
    document.getElementById('apiWarning').classList.remove('d-none');
  }
  setupDragAndDrop();
  bindSummaryEditorEvents();

  try {
    const savedMeetingId = localStorage.getItem(SELECTED_MEETING_KEY);
    if (savedMeetingId) {
      selectedMeetingId = savedMeetingId;
    }
    const savedUserRaw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (savedUserRaw) {
      const parsedUser = JSON.parse(savedUserRaw);
      if (parsedUser && parsedUser.UserID) {
        currentUser = parsedUser;
        initApp();
      }
    }
  } catch (e) {
    // Bỏ qua lỗi đọc localStorage nếu trình duyệt chặn
  }
});

function bindSummaryEditorEvents() {
  const summaryEl = document.getElementById('txtSummary');
  if (!summaryEl) return;
  summaryEl.addEventListener('input', () => {
    isSummaryDirty = summaryEl.value !== lastLoadedMeetingSummary;
  });
}

function setupDragAndDrop() {
  const dropZone = document.getElementById('docDropZone');
  if (!dropZone) return;
  ['dragenter', 'dragover'].forEach(evt => {
    dropZone.addEventListener(evt, e => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    dropZone.addEventListener(evt, e => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    });
  });
  dropZone.addEventListener('drop', e => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      processSelectedFile(files[0]);
    }
  });
}

async function callApi(action, payload = {}) {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, payload })
  });
  return await res.json();
}

async function handleLogin() {
  const u = document.getElementById('username').value;
  const p = document.getElementById('password').value;
  const btn = document.getElementById('btnLogin');
  document.getElementById('loginError').innerText = '';
  btn.disabled = true;
  btn.innerText = 'Đang xác thực...';

  try {
    const res = await callApi('login', { username: u, password: p });
    if (!res.success) {
      document.getElementById('loginError').innerText = res.message;
      return;
    }
    currentUser = res.user;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(currentUser));
    } catch (e) {}
    initApp();
  } catch (err) {
    document.getElementById('loginError').innerText = 'Không kết nối được tới Apps Script: ' + err.message;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="bi bi-box-arrow-in-right"></i> Đăng nhập';
  }
}

function initApp() {
  document.getElementById('loginScreen').classList.add('d-none');
  document.getElementById('appScreen').classList.remove('d-none');
  document.getElementById('lblFullName').innerText = currentUser.FullName;
  document.getElementById('lblRole').innerText = currentUser.Role;

  if (currentUser.Role === 'ADMIN') {
    document.getElementById('btnManageUsers').classList.remove('d-none');
  }

  if (STAFF_ROLES.includes(currentUser.Role)) {
    document.getElementById('btnNewMeeting').classList.remove('d-none');
    document.getElementById('staffDocActions').classList.remove('d-none');
    document.getElementById('btnAddPoll').classList.remove('d-none');
    document.getElementById('btnCloseAllPolls').classList.remove('d-none');
    document.getElementById('adminSummaryControls').classList.remove('d-none');
    document.getElementById('exportControls').classList.remove('d-none');
    document.getElementById('pollExportControls').classList.remove('d-none');
    document.getElementById('opinionPrivacyBadge').innerText = 'Chế độ điều hành: Xem toàn bộ ý kiến';
  } else {
    const sumEl = document.getElementById('txtSummary');
    if (sumEl) {
      sumEl.readOnly = true;
      sumEl.classList.add('d-none');
    }
    document.getElementById('opinionPrivacyBadge').innerText = 'Chế độ đại biểu: Chỉ hiển thị ý kiến của bạn';
  }

  refreshData();
  if (!window.__ecabinetPollTimer) {
    window.__ecabinetPollTimer = setInterval(refreshData, POLL_INTERVAL_MS);
  }
}

function logout() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SELECTED_MEETING_KEY);
  } catch (e) {}
  currentUser = null;
  selectedMeetingId = null;
  isSummaryDirty = false;
  location.reload();
}

// ==========================================
// 1. QUẢN LÝ USER & PHÂN QUYỀN (ADMIN)
// ==========================================
async function openUserModal() {
  const modal = new bootstrap.Modal(document.getElementById('modalUsers'));
  modal.show();
  await loadUsersTable();
}

async function loadUsersTable() {
  const tbody = document.getElementById('userTableBody');
  tbody.innerHTML = '<tr><td colspan="6" class="text-center">Đang tải danh sách...</td></tr>';
  const res = await callApi('getUsers', { userRole: currentUser.Role });
  if (!res.success) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-danger">${res.message}</td></tr>`;
    return;
  }
  tbody.innerHTML = res.users.map(u => `
    <tr data-user-id="${u.UserID}">
      <td><strong>${u.Username}</strong></td>
      <td><input type="text" class="form-control form-control-sm u-edit-name" value="${escapeAttr(u.FullName || '')}"></td>
      <td><input type="text" class="form-control form-control-sm u-edit-dept" value="${escapeAttr(u.Department || '')}"></td>
      <td>
        <select class="form-select form-select-sm u-edit-role">
          <option value="DAI_BIEU" ${u.Role === 'DAI_BIEU' ? 'selected' : ''}>DAI_BIEU (Đại biểu)</option>
          <option value="CHU_TRI" ${u.Role === 'CHU_TRI' ? 'selected' : ''}>CHU_TRI (Chủ tọa)</option>
          <option value="THU_KY" ${u.Role === 'THU_KY' ? 'selected' : ''}>THU_KY (Thư ký)</option>
          <option value="ADMIN" ${u.Role === 'ADMIN' ? 'selected' : ''}>ADMIN (Quản trị)</option>
        </select>
      </td>
      <td>
        <select class="form-select form-select-sm u-edit-status ${u.Status === 'ACTIVE' ? 'text-success' : 'text-danger'}">
          <option value="ACTIVE" ${u.Status === 'ACTIVE' ? 'selected' : ''}>ACTIVE (Hoạt động)</option>
          <option value="LOCKED" ${u.Status === 'LOCKED' ? 'selected' : ''}>LOCKED (Khóa)</option>
        </select>
      </td>
      <td>
        <button type="button" class="btn btn-sm btn-primary" onclick="saveUserDetails('${u.UserID}', this)">Lưu</button>
      </td>
    </tr>
  `).join('');
}

async function saveUserDetails(targetUserId, btn) {
  const row = btn.closest('tr');
  if (!row) return;
  const payload = {
    targetUserId,
    fullName: row.querySelector('.u-edit-name').value.trim(),
    department: row.querySelector('.u-edit-dept').value.trim(),
    role: row.querySelector('.u-edit-role').value,
    status: row.querySelector('.u-edit-status').value,
    actorRole: currentUser.Role
  };
  btn.disabled = true;
  const res = await callApi('updateUserRoleStatus', payload);
  btn.disabled = false;
  if (!res.success) {
    alert(res.message || 'Cập nhật thất bại');
    return;
  }
  if (currentUser && String(currentUser.UserID) === String(targetUserId)) {
    currentUser.FullName = payload.fullName || currentUser.FullName;
    currentUser.Department = payload.department;
    currentUser.Role = payload.role;
    currentUser.Status = payload.status;
    document.getElementById('lblFullName').innerText = currentUser.FullName;
    document.getElementById('lblRole').innerText = currentUser.Role;
    try { localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(currentUser)); } catch (e) {}
  }
  btn.textContent = 'Đã lưu';
  setTimeout(() => { btn.textContent = 'Lưu'; }, 1200);
  await refreshData();
}

async function createNewUser() {
  const payload = {
    username: document.getElementById('uNewUsername').value,
    password: document.getElementById('uNewPassword').value,
    fullName: document.getElementById('uNewFullName').value,
    department: document.getElementById('uNewDept').value,
    role: document.getElementById('uNewRole').value,
    actorRole: currentUser.Role
  };
  const res = await callApi('createUser', payload);
  if (!res.success) return alert(res.message);
  document.getElementById('uNewUsername').value = '';
  document.getElementById('uNewPassword').value = '';
  document.getElementById('uNewFullName').value = '';
  document.getElementById('uNewDept').value = '';
  await loadUsersTable();
}

async function changeUserRoleStatus(targetUserId, role, status) {
  const res = await callApi('updateUserRoleStatus', {
    targetUserId,
    role,
    status,
    actorRole: currentUser.Role
  });
  if (!res.success) alert(res.message);
  await loadUsersTable();
}

// ==========================================
// 2. DASHBOARD & PHIÊN HỌP
// ==========================================
async function refreshData() {
  if (!currentUser) return;
  const data = await callApi('getDashboard', {
    userId: currentUser.UserID,
    username: currentUser.Username || '',
    userRole: currentUser.Role
  });
  if (!data.success) return;
  appData = data;
  renderMeetings();
  if (selectedMeetingId) {
    const exists = appData.meetings.some(m => String(m.MeetingID) === String(selectedMeetingId));
    if (exists) {
      selectMeeting(selectedMeetingId);
    } else {
      selectedMeetingId = null;
      document.getElementById('emptyState').classList.remove('d-none');
      document.getElementById('meetingDetail').classList.add('d-none');
    }
  }
}

function renderMeetings() {
  const container = document.getElementById('meetingList');
  container.innerHTML = appData.meetings.map(m => `
    <div class="card mb-2 meeting-card ${m.MeetingID === selectedMeetingId ? 'active' : ''}"
         onclick="selectMeeting('${m.MeetingID}')">
      <div class="card-body p-2">
        <div class="fw-bold small">${m.Title}</div>
        <div class="text-muted" style="font-size: 0.75rem;">
          <i class="bi bi-clock"></i> ${m.StartTime}
        </div>
      </div>
    </div>
  `).join('');
}

function selectMeeting(meetingId) {
  const isSwitchingMeeting = selectedMeetingId !== meetingId;
  selectedMeetingId = meetingId;
  try {
    localStorage.setItem(SELECTED_MEETING_KEY, String(meetingId || ''));
  } catch (e) {}

  renderMeetings();
  const mtg = appData.meetings.find(m => m.MeetingID === meetingId);
  if (!mtg) return;

  document.getElementById('emptyState').classList.add('d-none');
  document.getElementById('meetingDetail').classList.remove('d-none');
  document.getElementById('detTitle').innerText = mtg.Title;
  document.getElementById('detTime').innerText = mtg.StartTime;
  document.getElementById('detLocation').innerText = mtg.Location;
  const statusText = String(mtg.Status || 'ONGOING').toUpperCase();
  const isMeetingClosed = statusText === 'CLOSED';
  const statusEl = document.getElementById('detStatus');
  statusEl.innerText = isMeetingClosed ? 'Đã kết thúc' : 'Đang diễn ra';
  statusEl.className = `badge px-3 py-2 rounded-pill ${isMeetingClosed ? 'bg-secondary' : 'bg-success'}`;

  const btnToggleMtg = document.getElementById('btnToggleMeetingStatus');
  if (btnToggleMtg) {
    if (STAFF_ROLES.includes(currentUser.Role)) {
      btnToggleMtg.classList.remove('d-none');
      if (isMeetingClosed) {
        btnToggleMtg.className = 'btn btn-sm btn-outline-success';
        btnToggleMtg.innerHTML = '<i class="bi bi-door-open"></i> Mở lại cuộc họp';
      } else {
        btnToggleMtg.className = 'btn btn-sm btn-outline-danger';
        btnToggleMtg.innerHTML = '<i class="bi bi-door-closed"></i> Kết thúc cuộc họp';
      }
    } else {
      btnToggleMtg.classList.add('d-none');
    }
  }

  const summaryEl = document.getElementById('txtSummary');
  const serverSummary = dedupeSummaryText(mtg.Summary || '');

  if (isSwitchingMeeting) {
    isSummaryDirty = false;
    lastLoadedMeetingSummary = serverSummary;
    summaryEl.value = serverSummary;
  } else {
    if (!isSummaryDirty && document.activeElement.id !== 'txtSummary') {
      lastLoadedMeetingSummary = serverSummary;
      summaryEl.value = serverSummary;
    } else if (summaryEl.value === serverSummary) {
      isSummaryDirty = false;
      lastLoadedMeetingSummary = serverSummary;
    }
  }

  renderSummaryPreview();
  renderDocs(meetingId);
  renderOpinions(meetingId);
  renderPolls(meetingId);
}

// ==========================================
// 3. TÀI LIỆU ĐA ĐỊNH DẠNG (PDF, OFFICE, ẢNH, TÀI LIỆU) & LINK GOOGLE DRIVE
// ==========================================
function extractDriveFileId(url) {
  if (!url) return '';
  const s = String(url).trim();
  const m1 = s.match(/\/(?:file\/d|document\/d|spreadsheets\/d|presentation\/d|d)\/([a-zA-Z0-9_-]+)/);
  if (m1 && m1[1]) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2 && m2[1]) return m2[1];
  return '';
}

function detectFileCategory(doc) {
  const raw = [
    doc.OriginalFileName || '',
    doc.Title || '',
    doc.FileUrl || '',
    doc.DocType || '',
    doc.MimeType || ''
  ].join(' ').toLowerCase();

  if (raw.includes('image/') || /\.(jpg|jpeg|png|gif|webp|bmp)(\b|$|\?)/.test(raw)) return 'IMAGE';
  if (raw.includes('application/pdf') || /\.pdf(\b|$|\?)/.test(raw)) return 'PDF';
  if (raw.includes('wordprocessingml') || raw.includes('msword') || /\.(doc|docx|odt|rtf)(\b|$|\?)/.test(raw) || raw.includes('docs.google.com/document')) return 'WORD';
  if (raw.includes('spreadsheetml') || raw.includes('ms-excel') || /\.(xls|xlsx|ods|csv)(\b|$|\?)/.test(raw) || raw.includes('docs.google.com/spreadsheets')) return 'EXCEL';
  if (raw.includes('presentationml') || raw.includes('ms-powerpoint') || /\.(ppt|pptx|odp)(\b|$|\?)/.test(raw) || raw.includes('docs.google.com/presentation')) return 'PPT';
  if (raw.includes('drive.google.com/drive/folders/')) return 'FOLDER';
  if (raw.includes('drive.google.com') || raw.includes('docs.google.com')) return 'DRIVE';
  return 'OTHER';
}

function getFileIconHtml(category) {
  switch (category) {
    case 'PDF': return '<i class="bi bi-file-earmark-pdf-fill text-danger fs-5 me-2"></i>';
    case 'WORD': return '<i class="bi bi-file-earmark-word-fill text-primary fs-5 me-2"></i>';
    case 'EXCEL': return '<i class="bi bi-file-earmark-excel-fill text-success fs-5 me-2"></i>';
    case 'PPT': return '<i class="bi bi-file-earmark-ppt-fill text-warning fs-5 me-2"></i>';
    case 'IMAGE': return '<i class="bi bi-file-earmark-image-fill text-info fs-5 me-2"></i>';
    case 'FOLDER': return '<i class="bi bi-folder-fill text-warning fs-5 me-2"></i>';
    case 'DRIVE': return '<i class="bi bi-google text-primary fs-5 me-2"></i>';
    default: return '<i class="bi bi-file-earmark-text-fill text-secondary fs-5 me-2"></i>';
  }
}

function renderDocs(meetingId) {
  const docs = appData.documents.filter(d => d.MeetingID === meetingId).map(normalizeDocRecord);
  document.getElementById('cntDocs').innerText = docs.length;
  document.getElementById('docList').innerHTML = docs.length ? docs.map(d => {
    const cat = detectFileCategory(d);
    const iconHtml = getFileIconHtml(cat);
    const subName = d.OriginalFileName && d.OriginalFileName !== d.Title
      ? ` • Tệp gốc: <code>${d.OriginalFileName}</code>`
      : '';

    return `
      <div class="list-group-item d-flex justify-content-between align-items-center flex-wrap gap-2">
        <div>
          ${iconHtml}
          <strong>${d.Title}</strong>
          <span class="badge bg-secondary ms-2">${d.DocType || cat}</span>
          <div class="text-muted small ms-4">Cập nhật: ${d.UploadedAt || ''}${subName}</div>
        </div>
        <div class="d-flex gap-2">
          <button onclick="openDocumentViewer('${d.DocID}')" class="btn btn-sm btn-primary">
            <i class="bi bi-eye"></i> Xem nội dung
          </button>
          <a href="${d.FileUrl}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-secondary">
            <i class="bi bi-box-arrow-up-right"></i> Mở gốc / Tải về
          </a>
        </div>
      </div>
    `;
  }).join('') : '<p class="text-muted small">Chưa có tài liệu cho phiên họp này.</p>';
}

function openUploadDocModal() {
  pickedFilePayload = null;
  document.getElementById('docFileInput').value = '';
  document.getElementById('uDocTitle').value = '';
  document.getElementById('uDocType').value = 'Tài liệu họp';
  document.getElementById('uploadDocStatus').innerText = '';
  new bootstrap.Modal(document.getElementById('modalUploadDoc')).show();
}

function handleFilePicked(input) {
  const file = input.files && input.files[0];
  if (file) processSelectedFile(file);
}

function processSelectedFile(file) {
  pickedFilePayload = null;
  const statusEl = document.getElementById('uploadDocStatus');
  const lower = file.name.toLowerCase();
  const matchedExt = ALLOWED_EXTENSIONS.find(ext => lower.endsWith(ext));

  if (!matchedExt) {
    statusEl.className = 'small text-danger mt-2';
    statusEl.innerText = 'Định dạng không hỗ trợ! Chỉ nhận PDF, Word, Excel, PowerPoint, Ảnh, TXT, CSV, RTF.';
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    statusEl.className = 'small text-danger mt-2';
    statusEl.innerText = 'File vượt quá giới hạn 15MB!';
    return;
  }

  const titleInput = document.getElementById('uDocTitle');
  if (!titleInput.value.trim()) {
    titleInput.value = file.name.replace(/\.[^/.]+$/, '');
  }

  statusEl.className = 'small text-info mt-2';
  statusEl.innerText = 'Đang chuẩn bị dữ liệu file...';

  const reader = new FileReader();
  reader.onload = function () {
    const dataUrl = String(reader.result || '');
    const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
    pickedFilePayload = {
      fileName: file.name,
      mimeType: file.type || '',
      base64Data: base64
    };
    statusEl.className = 'small text-success mt-2';
    statusEl.innerText = `Đã sẵn sàng tải lên: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  };
  reader.readAsDataURL(file);
}

async function submitUploadedDocument() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp trước!');
  if (!pickedFilePayload || !pickedFilePayload.base64Data) {
    return alert('Vui lòng chọn hoặc kéo thả file cần tải lên!');
  }

  const btn = document.getElementById('btnUploadDoc');
  const statusEl = document.getElementById('uploadDocStatus');
  btn.disabled = true;
  statusEl.className = 'small text-primary mt-2';
  statusEl.innerText = 'Đang tải file lên Google Drive và lưu vào phòng họp...';

  try {
    const res = await callApi('uploadDocumentFile', {
      meetingId: selectedMeetingId,
      title: document.getElementById('uDocTitle').value.trim(),
      docType: document.getElementById('uDocType').value.trim(),
      fileName: pickedFilePayload.fileName,
      mimeType: pickedFilePayload.mimeType,
      base64Data: pickedFilePayload.base64Data,
      userRole: currentUser.Role
    });

    if (!res.success) {
      statusEl.className = 'small text-danger mt-2';
      statusEl.innerText = res.message || 'Tải file thất bại!';
      return;
    }

    bootstrap.Modal.getInstance(document.getElementById('modalUploadDoc')).hide();
    await refreshData();
  } catch (err) {
    statusEl.className = 'small text-danger mt-2';
    statusEl.innerText = 'Lỗi khi tải file: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

function openAddDriveLinkModal() {
  document.getElementById('dUrl').value = '';
  document.getElementById('dTitle').value = '';
  document.getElementById('dType').value = 'Google Drive';
  new bootstrap.Modal(document.getElementById('modalDoc')).show();
}

async function saveDoc() {
  const fileUrl = document.getElementById('dUrl').value.trim();
  const title = document.getElementById('dTitle').value.trim();
  if (!fileUrl || !title) {
    return alert('Vui lòng nhập đầy đủ Link Google Drive và Tên tài liệu!');
  }
  const res = await callApi('addDocument', {
    meetingId: selectedMeetingId,
    title: title,
    fileUrl: fileUrl,
    docType: document.getElementById('dType').value.trim() || 'Google Drive',
    userRole: currentUser.Role
  });
  if (!res.success) return alert(res.message);
  bootstrap.Modal.getInstance(document.getElementById('modalDoc')).hide();
  refreshData();
}

function isValidHttpUrl(u) {
  return /^https?:\/\//i.test(String(u || '').trim());
}

function normalizeDocRecord(doc) {
  const d = Object.assign({}, doc || {});
  const candidates = [d.FileUrl, d.PreviewUrl, d.DocType, d.OriginalFileName].map(v => String(v || '').trim());
  let fileUrl = candidates.find(v => isValidHttpUrl(v)) || '';

  // Trường hợp cột FileUrl bị lệch sang DocType hoặc ngược lại
  if (!fileUrl && d.DocType && isValidHttpUrl(d.DocType)) {
    fileUrl = String(d.DocType).trim();
    d.DocType = 'Google Drive';
  }

  let fileId = String(d.DriveFileId || '').trim() || extractDriveFileId(fileUrl) || extractDriveFileId(d.PreviewUrl);
  if (!fileUrl && fileId) {
    fileUrl = `https://drive.google.com/file/d/${fileId}/view?usp=drivesdk`;
  }

  const rawPreview = String(d.PreviewUrl || '').trim();
  let previewUrl = '';
  if (fileId) {
    previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;
  } else if (isValidHttpUrl(rawPreview) && !rawPreview.includes('github.io/')) {
    previewUrl = rawPreview;
  } else if (fileUrl && fileUrl.includes('drive.google.com')) {
    const idFromUrl = extractDriveFileId(fileUrl);
    if (idFromUrl) previewUrl = `https://drive.google.com/file/d/${idFromUrl}/preview`;
  }

  d.FileUrl = fileUrl;
  d.DriveFileId = fileId;
  d.PreviewUrl = previewUrl;
  return d;
}

function normalizeOpinionRecord(op) {
  const o = Object.assign({}, op || {});
  // Chuẩn hóa ánh xạ cột nếu API trả về tên khác hoặc lệch cột giữa ChairReply / RepliedAt
  let reply = String(o.ChairReply ?? o.chairReply ?? o.Reply ?? o.reply ?? '').trim();
  let repliedBy = String(o.RepliedBy ?? o.repliedBy ?? '').trim();
  let repliedAt = String(o.RepliedAt ?? o.repliedAt ?? '').trim();

  // Nếu ChairReply chỉ là chuỗi thời gian/số thuần (vd: 15:28:05 21/12/2026 hoặc 24234234) và RepliedAt rỗng
  const looksLikeTimestampOnly = /^(\d{1,2}:\d{2}(:\d{2})?(\s+\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})?|\d{6,})$/.test(reply);
  if (looksLikeTimestampOnly && !repliedAt) {
    repliedAt = reply;
    reply = '';
  }

  o.ChairReply = reply;
  o.RepliedBy = repliedBy;
  o.RepliedAt = repliedAt;
  return o;
}

function openDocumentViewer(docId) {
  const rawDoc = appData.documents.find(d => d.DocID === docId);
  if (!rawDoc) return;
  const doc = normalizeDocRecord(rawDoc);

  document.getElementById('viewDocTitle').innerText = doc.Title || 'Tài liệu họp';
  document.getElementById('viewDocMeta').innerText = `Loại: ${doc.DocType || ''} | Cập nhật: ${doc.UploadedAt || ''}`;
  document.getElementById('viewDocExternalLink').href = doc.FileUrl || '#';

  const bodyEl = document.getElementById('viewDocBody');
  const cat = detectFileCategory(doc);
  const fileId = doc.DriveFileId;
  const previewUrl = doc.PreviewUrl;

  new bootstrap.Modal(document.getElementById('modalViewDoc')).show();

  if (cat === 'IMAGE') {
    const imgSrc = fileId
      ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w2000`
      : (isValidHttpUrl(doc.FileUrl) ? doc.FileUrl : '');
    if (imgSrc) {
      bodyEl.innerHTML = `
        <div class="image-viewer-box">
          <img src="${imgSrc}" alt="${escapeAttr(doc.Title || 'Ảnh tài liệu')}"
               onerror="this.onerror=null; this.parentElement.innerHTML=${previewUrl ? `'<iframe src=\'${escapeAttr(previewUrl)}\' class=\'doc-viewer-frame\' allow=\'autoplay\'></iframe>'` : `'Không tải được ảnh xem trước.'`};">
        </div>
      `;
      return;
    }
  }

  if (previewUrl) {
    bodyEl.innerHTML = `<iframe src="${escapeAttr(previewUrl)}" class="doc-viewer-frame" allow="autoplay"></iframe>`;
    return;
  }

  if (isValidHttpUrl(doc.FileUrl)) {
    const gviewUrl = `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(doc.FileUrl)}`;
    bodyEl.innerHTML = `<iframe src="${gviewUrl}" class="doc-viewer-frame"></iframe>`;
    return;
  }

  bodyEl.innerHTML = `
    <div class="alert alert-info">
      Không thể nhúng trực tiếp liên kết này. Bấm <strong>Mở tab mới / Tải về</strong> ở góc trên để xem tài liệu.
    </div>
  `;
}

// ==========================================
// 4. Ý KIẾN (RIÊNG TƯ THEO USER), CHỦ TỌA PHẢN HỒI & THƯ KÝ TỔNG HỢP
// ==========================================
function renderOpinions(meetingId) {
  const list = appData.opinions
    .filter(o => o.MeetingID === meetingId && (STAFF_ROLES.includes(currentUser.Role) || String(o.UserID) === String(currentUser.UserID)))
    .map(normalizeOpinionRecord)
    .reverse();

  document.getElementById('cntOpinions').innerText = list.length;

  if (!list.length) {
    document.getElementById('opinionList').innerHTML = '<div class="text-muted small">Chưa có ý kiến nào được ghi nhận.</div>';
    return;
  }

  document.getElementById('opinionList').innerHTML = list.map(o => {
    const replyBlock = o.ChairReply ? `
      <div class="chair-reply-box">
        <div class="small fw-bold text-primary">
          <i class="bi bi-reply-fill"></i> Phản hồi của Chủ tọa (${o.RepliedBy || 'Chủ tọa'}):
        </div>
        <div class="small mt-1">${o.ChairReply}</div>
        <div class="text-muted text-end" style="font-size: 0.68rem;">${o.RepliedAt || ''}</div>
      </div>
    ` : '';

    const chairReplyForm = CHAIR_ROLES.includes(currentUser.Role) ? `
      <div class="mt-2 pt-2 border-top">
        <div class="input-group input-group-sm">
          <input type="text" id="replyInput_${o.OpinionID}" class="form-control"
                 placeholder="Nhập nội dung Chủ tọa phản hồi cho Đ/c ${o.FullName}..."
                 value="${o.ChairReply ? String(o.ChairReply).replace(/"/g, '&quot;') : ''}">
          <button onclick="sendChairReply('${o.OpinionID}')" class="btn btn-outline-primary">
            <i class="bi bi-chat-left-text"></i> Phản hồi
          </button>
        </div>
      </div>
    ` : '';

    return `
      <div class="opinion-item shadow-sm">
        <div class="d-flex justify-content-between align-items-center">
          <div>
            <strong class="text-primary small">${o.FullName}</strong>
            ${o.Department ? `<span class="text-muted small">(${o.Department})</span>` : ''}
          </div>
          <span class="badge ${o.Status === 'SYNTHESIZED' ? 'bg-success' : 'bg-secondary'}">
            ${o.Status === 'SYNTHESIZED' ? 'Đã tổng hợp' : 'Mới'}
          </span>
        </div>
        <div class="mt-1">${o.Content}</div>
        <div class="text-muted text-end" style="font-size: 0.7rem;">Gửi lúc: ${o.CreatedAt}</div>
        ${replyBlock}
        ${chairReplyForm}
      </div>
    `;
  }).join('');
}

async function sendOpinion() {
  const content = document.getElementById('txtOpinion').value.trim();
  if (!content) return alert('Vui lòng nhập nội dung ý kiến trước khi gửi!');
  const ok = confirm(`Xác nhận gửi ý kiến sau vào phiên họp?\n\n"${content}"`);
  if (!ok) return;

  await callApi('submitOpinion', {
    meetingId: selectedMeetingId,
    userId: currentUser.UserID,
    fullName: currentUser.FullName,
    department: currentUser.Department || '',
    content
  });
  document.getElementById('txtOpinion').value = '';
  refreshData();
}

async function toggleCurrentMeetingStatus() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  if (!STAFF_ROLES.includes(currentUser.Role)) {
    return alert('Chỉ Chủ tọa, Thư ký hoặc Quản trị mới có quyền kết thúc cuộc họp!');
  }
  const mtg = appData.meetings.find(m => m.MeetingID === selectedMeetingId);
  if (!mtg) return;
  const currentStatus = String(mtg.Status || 'ONGOING').toUpperCase();
  const nextStatus = currentStatus === 'CLOSED' ? 'ONGOING' : 'CLOSED';
  const msg = nextStatus === 'CLOSED'
    ? `Xác nhận KẾT THÚC cuộc họp "${mtg.Title}"?`
    : `Xác nhận MỞ LẠI cuộc họp "${mtg.Title}"?`;
  if (!confirm(msg)) return;

  const res = await callApi('updateMeetingStatus', {
    meetingId: selectedMeetingId,
    newStatus: nextStatus,
    userRole: currentUser.Role
  });
  if (res && res.success) {
    refreshData();
  } else {
    mtg.Status = nextStatus;
    selectMeeting(selectedMeetingId);
  }
}

async function sendChairReply(opinionId) {
  const input = document.getElementById('replyInput_' + opinionId);
  const replyText = input ? input.value.trim() : '';
  if (!replyText) return alert('Vui lòng nhập nội dung phản hồi!');
  const res = await callApi('replyOpinion', {
    opinionId,
    chairReply: replyText,
    repliedBy: currentUser.FullName,
    userRole: currentUser.Role
  });
  if (!res.success) return alert(res.message);
  refreshData();
}

function escapeHtmlSimple(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function dedupeSummaryText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';

  const blocks = text
    .split(/(?=TỔNG HỢP Ý KIẾN THẢO LUẬN(?:\s*\([^)]*\))?\s*:?)/gi)
    .map(s => s.trim())
    .filter(Boolean);

  const seenBlockKeys = new Set();
  const uniqueBlocks = [];
  for (const b of blocks) {
    const normKey = b
      .replace(/^TỔNG HỢP Ý KIẾN THẢO LUẬN(?:\s*\([^)]*\))?\s*:?/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (normKey && seenBlockKeys.has(normKey)) continue;
    if (normKey) seenBlockKeys.add(normKey);
    uniqueBlocks.push(b);
  }

  let cleaned = uniqueBlocks.join('\n\n');
  const seenLines = new Set();
  cleaned = cleaned
    .split('\n')
    .filter(line => {
      const key = line.trim();
      if (!key) return true;
      if (/^TỔNG HỢP Ý KIẾN THẢO LUẬN/i.test(key)) {
        const headerKey = key.replace(/\(\d+\s*ý kiến\)/i, '').toLowerCase();
        if (seenLines.has(headerKey)) return false;
        seenLines.add(headerKey);
        return true;
      }
      if (seenLines.has(key)) return false;
      seenLines.add(key);
      return true;
    })
    .join('\n');

  return cleaned;
}

function renderSummaryPreview() {
  const txt = dedupeSummaryText(document.getElementById('txtSummary')?.value || '');
  const preview = document.getElementById('summaryPreview');
  if (!preview) return;

  preview.classList.remove('d-none');
  if (!txt.trim()) {
    preview.innerHTML = '<span class="text-muted">Chưa có nội dung tổng hợp...</span>';
    return;
  }

  const htmlLines = txt.split('\n').map(line => {
    const safe = escapeHtmlSimple(line);
    // Tô đậm dòng dạng: 1. Đ/c Lê Chí Hải (CNTT): hoặc 1. Đ/c Lê Chí Hải:
    return safe.replace(
      /^(\s*\d+\.\s*Đ\/c\s+[^:]+:)/,
      '<strong class="summary-lead-bold">$1</strong>'
    );
  });
  preview.innerHTML = htmlLines.join('<br>');
}

function toggleExpandSummary() {
  const panel = document.getElementById('summaryPanel');
  const btn = document.getElementById('btnToggleExpandSummary');
  if (!panel || !btn) return;
  const expanded = panel.classList.toggle('is-expanded');
  btn.innerHTML = expanded
    ? '<i class="bi bi-fullscreen-exit"></i> Thu gọn'
    : '<i class="bi bi-arrows-fullscreen"></i> Mở rộng';
}

function formatOpinionLine(o, indexNumber) {
  let line = `${indexNumber}. Đ/c ${o.FullName}${o.Department ? ' (' + o.Department + ')' : ''}: ${o.Content}`;
  if (o.ChairReply) {
    line += `\n   -> Chủ tọa kết luận/phản hồi: ${o.ChairReply}`;
  }
  return line;
}

function autoDraftSummary(mode) {
  const meetingOpinions = appData.opinions.filter(o => o.MeetingID === selectedMeetingId);
  const box = document.getElementById('txtSummary');

  if (mode === 'ALL') {
    if (!meetingOpinions.length) {
      return alert('Chưa có ý kiến nào trong phiên họp!');
    }
    const draftAll = meetingOpinions.map((o, idx) => formatOpinionLine(o, idx + 1)).join('\n');
    box.value = `TỔNG HỢP Ý KIẾN THẢO LUẬN (${meetingOpinions.length} ý kiến):\n` + draftAll;
    isSummaryDirty = true;
    renderSummaryPreview();
    return;
  }

  const currentText = box.value || '';
  const newOpinions = meetingOpinions.filter(o => {
    const isNew = String(o.Status || '').toUpperCase() === 'NEW';
    const contentKey = `${o.FullName || ''}: ${o.Content || ''}`.trim();
    const alreadyInBox = (o.Content && currentText.includes(String(o.Content).trim())) ||
                         (contentKey && currentText.includes(contentKey));
    return isNew && !alreadyInBox;
  });

  if (!newOpinions.length) {
    return alert('Không có ý kiến mới nào cần gom thêm!');
  }

  const existingCount = (currentText.match(/^\d+\.\s/gm) || []).length;
  const draftNew = newOpinions.map((o, idx) => formatOpinionLine(o, existingCount + idx + 1)).join('\n');

  box.value = (currentText.trim() ? currentText.trimEnd() + '\n' : '') + draftNew;
  isSummaryDirty = true;
  renderSummaryPreview();
}

async function saveSummary() {
  const summaryVal = dedupeSummaryText(document.getElementById('txtSummary').value);
  document.getElementById('txtSummary').value = summaryVal;
  const res = await callApi('synthesizeOpinions', {
    meetingId: selectedMeetingId,
    summaryText: summaryVal,
    userRole: currentUser.Role
  });
  if (res.success) {
    isSummaryDirty = false;
    lastLoadedMeetingSummary = summaryVal;
    alert('Đã lưu và công bố tổng hợp ý kiến!');
    refreshData();
  }
}

// ==========================================
// 5. XUẤT CÁC MẪU TỔNG HỢP (WORD / EXCEL / IN PDF)
// ==========================================
function getCurrentMeetingContext() {
  const mtg = appData.meetings.find(m => m.MeetingID === selectedMeetingId) || {};
  const opinions = appData.opinions.filter(o => o.MeetingID === selectedMeetingId);
  const summary = document.getElementById('txtSummary').value || mtg.Summary || '';
  return { mtg, opinions, summary };
}

function exportSynthesisDoc() {
  const { mtg, opinions, summary } = getCurrentMeetingContext();
  const rowsHtml = opinions.map((o, i) => `
    <tr>
      <td style="text-align:center;">${i + 1}</td>
      <td><b>${o.FullName}</b><br/><small>${o.Department || ''}</small></td>
      <td>${o.Content}</td>
      <td>${o.ChairReply || '<i>Chưa phản hồi</i>'}</td>
    </tr>
  `).join('');

  const html = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head><meta charset='utf-8'><title>Báo cáo tổng hợp ý kiến</title>
    <style>
      body { font-family: "Times New Roman", serif; font-size: 13pt; line-height: 1.4; }
      table { width: 100%; border-collapse: collapse; margin-top: 10px; }
      th, td { border: 1px solid #000; padding: 6px; vertical-align: top; }
      th { background: #f2f2f2; }
    </style></head>
    <body>
      <h2 style="text-align:center; margin-bottom:4px;">BÁO CÁO TỔNG HỢP Ý KIẾN THẢO LUẬN</h2>
      <p style="text-align:center; margin-top:0;"><b>Phiên họp:</b> ${mtg.Title || ''}<br/>
      <b>Thời gian:</b> ${mtg.StartTime || ''} | <b>Địa điểm:</b> ${mtg.Location || ''}</p>
      <h4>I. CHI TIẾT Ý KIẾN ĐẠI BIỂU & PHẢN HỒI CỦA CHỦ TỌA</h4>
      <table>
        <thead>
          <tr>
            <th style="width:6%;">STT</th>
            <th style="width:22%;">Đại biểu / Đơn vị</th>
            <th style="width:36%;">Nội dung ý kiến</th>
            <th style="width:36%;">Ý kiến phản hồi của Chủ tọa</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="4">Không có ý kiến</td></tr>'}</tbody>
      </table>
      <h4>II. NỘI DUNG TỔNG HỢP & KẾT LUẬN CỦA THƯ KÝ / CHỦ TRÌ</h4>
      <div style="white-space: pre-line; border: 1px solid #ccc; padding: 10px;">${escapeHtmlSimple(summary).replace(/^(\s*\d+\.\s*Đ\/c\s+[^:]+:)/gm, '<strong>$1</strong>')}</div>
      <br/>
      <table style="border:none;">
        <tr style="border:none;">
          <td style="border:none; width:50%; text-align:center;"><b>THƯ KÝ PHIÊN HỌP</b><br/><i>(Ký, ghi rõ họ tên)</i></td>
          <td style="border:none; width:50%; text-align:center;"><b>CHỦ TỌA PHIÊN HỌP</b><br/><i>(Ký, ghi rõ họ tên)</i></td>
        </tr>
      </table>
    </body></html>
  `;

  const blob = new Blob(['\ufeff', html], { type: 'application/msword' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `TongHopYKien_${mtg.MeetingID || 'PhienHop'}.doc`;
  a.click();
  URL.revokeObjectURL(url);
}

function exportSynthesisExcel() {
  const { mtg, opinions, summary } = getCurrentMeetingContext();
  const rowsHtml = opinions.map((o, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${o.FullName}</td>
      <td>${o.Department || ''}</td>
      <td>${o.Content}</td>
      <td>${o.CreatedAt}</td>
      <td>${o.ChairReply || ''}</td>
      <td>${o.RepliedBy || ''}</td>
      <td>${o.Status}</td>
    </tr>
  `).join('');

  const tableHtml = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head><meta charset="utf-8"></head>
    <body>
      <h3>BẢNG TỔNG HỢP Ý KIẾN - ${mtg.Title || ''}</h3>
      <table border="1">
        <thead>
          <tr style="background:#d9edf7; font-weight:bold;">
            <th>STT</th><th>Họ tên đại biểu</th><th>Đơn vị</th><th>Nội dung ý kiến</th>
            <th>Thời gian gửi</th><th>Phản hồi của Chủ tọa</th><th>Người phản hồi</th><th>Trạng thái</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <br/>
      <table border="1">
        <tr><th>TỔNG HỢP CHUNG CỦA THƯ KÝ</th></tr>
        <tr><td style="white-space:pre-line;">${summary}</td></tr>
      </table>
    </body></html>
  `;

  const blob = new Blob(['\ufeff', tableHtml], { type: 'application/vnd.ms-excel' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `BangTongHopYKien_${mtg.MeetingID || 'PhienHop'}.xls`;
  a.click();
  URL.revokeObjectURL(url);
}

function printSynthesisReport() {
  const { mtg, opinions, summary } = getCurrentMeetingContext();
  const win = window.open('', '_blank');
  const rows = opinions.map((o, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><b>${o.FullName}</b><br/><small>${o.Department || ''}</small></td>
      <td>${o.Content}</td>
      <td>${o.ChairReply || ''}</td>
    </tr>
  `).join('');

  win.document.write(`
    <html><head><title>In báo cáo tổng hợp</title>
    <style>
      body { font-family: "Times New Roman", serif; padding: 24px; }
      table { width: 100%; border-collapse: collapse; margin-top: 12px; }
      th, td { border: 1px solid #333; padding: 8px; text-align: left; vertical-align: top; }
    </style></head><body>
      <h2 style="text-align:center;">PHIẾU TỔNG HỢP Ý KIẾN PHIÊN HỌP</h2>
      <p><b>Cuộc họp:</b> ${mtg.Title || ''} | <b>Thời gian:</b> ${mtg.StartTime || ''}</p>
      <table>
        <thead><tr><th>STT</th><th>Đại biểu</th><th>Ý kiến đóng góp</th><th>Phản hồi Chủ tọa</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <h4>Kết luận / Tổng hợp chung:</h4>
      <div style="white-space:pre-line; border:1px solid #999; padding:12px;">${escapeHtmlSimple(summary).replace(/^(\s*\d+\.\s*Đ\/c\s+[^:]+:)/gm, '<strong>$1</strong>')}</div>
      <script>window.onload = () => { window.print(); };<\/script>
    </body></html>
  `);
  win.document.close();
}

// ==========================================
// 5B. XUẤT MẪU BÁO CÁO KẾT QUẢ BIỂU QUYẾT (WORD / EXCEL / IN PDF)
// ==========================================
function buildPollResultRows() {
  const mtg = appData.meetings.find(m => m.MeetingID === selectedMeetingId) || {};
  const polls = appData.polls.filter(p => p.MeetingID === selectedMeetingId);

  const rows = polls.map((p, idx) => {
    const pollVotes = appData.votes.filter(v => v.PollID === p.PollID);
    const total = pollVotes.length;

    let agreeCount = 0;
    let disagreeCount = 0;
    let otherCount = 0;
    const otherNotes = [];

    pollVotes.forEach(v => {
      const parsed = parseStoredOption(v.SelectedOption);
      const norm = parsed.baseOpt.trim().toLowerCase();

      if (norm.includes('không tán thành') || norm.includes('không đồng ý')) {
        disagreeCount++;
      } else if (norm.includes('tán thành') || norm.includes('đồng ý')) {
        agreeCount++;
      } else if (isOtherOption(parsed.baseOpt)) {
        otherCount++;
        if (parsed.note) {
          otherNotes.push(`${v.UserID}: ${parsed.note}`);
        }
      } else {
        otherCount++;
        const label = parsed.note ? `${parsed.baseOpt} (${parsed.note})` : parsed.baseOpt;
        otherNotes.push(`${v.UserID}: ${label}`);
      }
    });

    const fmtPct = (cnt) => total > 0 ? `${Math.round((cnt / total) * 100)}%` : '0%';
    const noteText = otherNotes.length ? otherNotes.join('; ') : '';

    return {
      stt: idx + 1,
      question: p.Question || '',
      total,
      agreeCount,
      agreePct: fmtPct(agreeCount),
      disagreeCount,
      disagreePct: fmtPct(disagreeCount),
      otherCount,
      otherPct: fmtPct(otherCount),
      note: noteText
    };
  });

  return { mtg, rows };
}

function buildPollResultTableHtml(mtg, rows) {
  const bodyRowsHtml = rows.length ? rows.map(r => `
    <tr>
      <td style="text-align:center;">${r.stt}</td>
      <td style="text-align:left;">${escapeAttr(r.question)}</td>
      <td style="text-align:center;">${r.agreeCount}</td>
      <td style="text-align:center;">${r.agreePct}</td>
      <td style="text-align:center;">${r.disagreeCount}</td>
      <td style="text-align:center;">${r.disagreePct}</td>
      <td style="text-align:center;">${r.otherCount}</td>
      <td style="text-align:center;">${r.otherPct}</td>
      <td style="text-align:left;">${escapeAttr(r.note)}</td>
    </tr>
  `).join('') : `
    <tr>
      <td colspan="9" style="text-align:center; font-style:italic;">Chưa có nội dung biểu quyết nào trong phiên họp</td>
    </tr>
  `;

  return `
    <div style="text-align:center; font-weight:bold; font-size:14pt; line-height:1.35; margin-bottom:2px;">
      KẾT QUẢ<br/>
      BIỂU QUYẾT CÁC CHỈ TIÊU, NHIỆM VỤ
    </div>
    <div style="text-align:center; font-weight:bold; letter-spacing:2px; margin-bottom:8px;">-----</div>
    <p style="text-align:center; margin-top:0; margin-bottom:12px; font-size:11.5pt;">
      <b>Phiên họp:</b> ${escapeAttr(mtg.Title || '')} &nbsp;|&nbsp;
      <b>Thời gian:</b> ${escapeAttr(mtg.StartTime || '')} &nbsp;|&nbsp;
      <b>Địa điểm:</b> ${escapeAttr(mtg.Location || '')}
    </p>
    <table>
      <thead>
        <tr>
          <th rowspan="2" style="width:6%; text-align:center; vertical-align:middle;">TT</th>
          <th rowspan="2" style="width:28%; text-align:center; vertical-align:middle;">Tên Chỉ<br/>tiêu</th>
          <th colspan="2" style="width:16%; text-align:center; vertical-align:middle;">Đồng ý</th>
          <th colspan="2" style="width:16%; text-align:center; vertical-align:middle;">Không<br/>Đồng ý</th>
          <th colspan="2" style="width:16%; text-align:center; vertical-align:middle;">Ý kiến khác</th>
          <th rowspan="2" style="width:18%; text-align:center; vertical-align:middle;">Ghi chú</th>
        </tr>
        <tr>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Số phiếu</th>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Tỷ lệ</th>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Số phiếu</th>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Tỷ lệ</th>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Số phiếu</th>
          <th style="width:8%; text-align:center; font-weight:normal; font-style:italic;">Tỷ lệ</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
      </tbody>
    </table>
    <br/>
    <table style="border:none; width:100%; margin-top:16px;">
      <tr style="border:none;">
        <td style="border:none; width:50%; text-align:center; vertical-align:top;">
          <b>THƯ KÝ / BAN KIỂM PHIẾU</b><br/>
          <i>(Ký, ghi rõ họ tên)</i>
        </td>
        <td style="border:none; width:50%; text-align:center; vertical-align:top;">
          <b>CHỦ TỌA PHIÊN HỌP</b><br/>
          <i>(Ký, ghi rõ họ tên)</i>
        </td>
      </tr>
    </table>
  `;
}

function exportPollResultDoc() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  const { mtg, rows } = buildPollResultRows();
  const contentHtml = buildPollResultTableHtml(mtg, rows);

  const html = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head>
      <meta charset='utf-8'>
      <title>Kết quả biểu quyết các chỉ tiêu, nhiệm vụ</title>
      <style>
        @page { size: A4 landscape; margin: 1.5cm 1.5cm 1.5cm 1.5cm; }
        body { font-family: "Times New Roman", serif; font-size: 12.5pt; color: #000; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #000; padding: 6px 8px; vertical-align: middle; }
      </style>
    </head>
    <body>
      ${contentHtml}
    </body>
    </html>
  `;

  const blob = new Blob(['\ufeff', html], { type: 'application/msword' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `KetQuaBieuQuyet_${mtg.MeetingID || 'PhienHop'}.doc`;
  a.click();
  URL.revokeObjectURL(url);
}

function exportPollResultExcel() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  const { mtg, rows } = buildPollResultRows();
  const contentHtml = buildPollResultTableHtml(mtg, rows);

  const excelHtml = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: "Times New Roman", serif; font-size: 12pt; }
        table { border-collapse: collapse; width: 100%; }
        th, td { border: 1px solid #000; padding: 6px; vertical-align: middle; }
      </style>
    </head>
    <body>
      ${contentHtml}
    </body>
    </html>
  `;

  const blob = new Blob(['\ufeff', excelHtml], { type: 'application/vnd.ms-excel' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `KetQuaBieuQuyet_${mtg.MeetingID || 'PhienHop'}.xls`;
  a.click();
  URL.revokeObjectURL(url);
}

function printPollResultReport() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  const { mtg, rows } = buildPollResultRows();
  const contentHtml = buildPollResultTableHtml(mtg, rows);

  const win = window.open('', '_blank');
  win.document.write(`
    <html>
    <head>
      <meta charset="utf-8">
      <title>Kết quả biểu quyết các chỉ tiêu, nhiệm vụ</title>
      <style>
        @page { size: A4 landscape; margin: 15mm; }
        body { font-family: "Times New Roman", serif; font-size: 12.5pt; padding: 20px; color: #000; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #000; padding: 6px 8px; vertical-align: middle; }
      </style>
    </head>
    <body>
      ${contentHtml}
      <script>window.onload = () => { window.print(); };<\/script>
    </body>
    </html>
  `);
  win.document.close();
}

// ==========================================
// 6. BIỂU QUYẾT ĐIỆN TỬ (HỖ TRỢ CHỌN GỬI NHIỀU BIỂU QUYẾT)
// ==========================================
let draftPollSelections = {};

function normalizeVoteOptionLabel(opt) {
  const raw = String(opt || '').trim();
  const lower = raw.toLowerCase();
  if (lower === 'không tán thành' || lower === 'không đồng ý') return 'Không đồng ý';
  if (lower === 'tán thành' || lower === 'đồng ý') return 'Đồng ý';
  if (isOtherOption(raw)) return 'Ý kiến khác';
  return raw;
}

function updateSelectedVoteCounter() {
  const counterEl = document.getElementById('selectedVoteCount');
  if (!counterEl) return;
  const activePollIds = new Set(
    appData.polls
      .filter(p => p.MeetingID === selectedMeetingId && p.Status === 'OPEN')
      .filter(p => !appData.votes.some(v => String(v.PollID) === String(p.PollID) && String(v.UserID) === String(currentUser.UserID)))
      .map(p => String(p.PollID))
  );
  const count = Object.keys(draftPollSelections).filter(pid => activePollIds.has(String(pid)) && draftPollSelections[pid]).length;
  counterEl.innerText = count;
}

function selectDraftPollOption(pollId, option) {
  const normOpt = normalizeVoteOptionLabel(option);
  const key = String(pollId);
  if (draftPollSelections[key] === normOpt) {
    delete draftPollSelections[key];
  } else {
    draftPollSelections[key] = normOpt;
  }
  renderPolls(selectedMeetingId);
}

function toggleOtherDetailField() {
  const checked = document.getElementById('pAllowOtherDetail')?.checked;
  const wrap = document.getElementById('otherDetailWrap');
  if (wrap) {
    wrap.classList.toggle('d-none', !checked);
  }
}

function isOtherOption(optionText) {
  const normalized = String(optionText || '').trim().toLowerCase();
  return normalized.includes('ý kiến khác') || normalized === 'khác' || normalized === 'other';
}

function parseStoredOption(rawOption) {
  const str = String(rawOption || '').trim();
  const markerIndex = str.indexOf('||');
  if (markerIndex !== -1) {
    const baseOpt = str.slice(0, markerIndex).trim();
    const note = str.slice(markerIndex + 2).trim();
    return { baseOpt, note };
  }
  const colonIndex = str.indexOf(':');
  if (colonIndex !== -1 && isOtherOption(str.slice(0, colonIndex))) {
    return {
      baseOpt: str.slice(0, colonIndex).trim(),
      note: str.slice(colonIndex + 1).trim()
    };
  }
  return { baseOpt: str, note: '' };
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderPolls(meetingId) {
  const polls = appData.polls.filter(p => p.MeetingID === meetingId).reverse();
  const canViewResults = STAFF_ROLES.includes(currentUser.Role);
  document.getElementById('cntPolls').innerText = polls.length;

  document.getElementById('pollList').innerHTML = polls.map(p => {
    let options = [];
    try {
      options = JSON.parse(p.OptionsJSON || '[]');
    } catch (e) {
      options = [];
    }

    const pollVotes = appData.votes.filter(v => v.PollID === p.PollID);
    const totalVotes = pollVotes.length;
    const myVote = pollVotes.find(v => String(v.UserID) === String(currentUser.UserID));
    const myParsed = myVote ? parseStoredOption(myVote.SelectedOption) : null;

    const selectedDraftOpt = draftPollSelections[String(p.PollID)] || '';
    const optionsHtml = options.map((rawOpt, idx) => {
      const opt = normalizeVoteOptionLabel(rawOpt);
      const parsedVotes = pollVotes.map(v => Object.assign({}, v, { parsed: parseStoredOption(v.SelectedOption) }));
      const matchingVotes = parsedVotes.filter(v => normalizeVoteOptionLabel(v.parsed.baseOpt) === opt);
      const count = matchingVotes.length;
      const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
      const isMyChoice = myParsed && normalizeVoteOptionLabel(myParsed.baseOpt) === opt;
      const isDraftSelected = p.Status === 'OPEN' && !myVote && selectedDraftOpt === opt;
      const optIsOther = isOtherOption(opt);
      const otherInputId = `otherNote_${p.PollID}_${idx}`;

      const actionButtonHtml = p.Status === 'OPEN' && !myVote
        ? `<button type="button" onclick="selectDraftPollOption('${p.PollID}', '${escapeAttr(opt)}')" class="btn btn-sm ${isDraftSelected ? 'btn-primary' : (optIsOther ? 'btn-warning text-dark' : 'btn-outline-primary')} fw-semibold me-2">
             <i class="bi ${isDraftSelected ? 'bi-check-square-fill' : 'bi-square'}"></i> ${isDraftSelected ? 'Đã chọn' : 'Chọn'}
           </button>`
        : '';

      const otherInputHtml = (p.Status === 'OPEN' && !myVote && optIsOther) ? `
        <div class="mt-2">
          <input type="text" id="${otherInputId}" class="form-control form-control-sm"
                 placeholder="Nhập nội dung chi tiết cho phương án ${escapeAttr(opt)}...">
        </div>
      ` : '';

      const myOtherNoteHtml = (isMyChoice && myParsed && myParsed.note) ? `
        <div class="small text-success mt-1">
          <i class="bi bi-chat-quote"></i> Nội dung bạn đã nhập: <strong>${escapeAttr(myParsed.note)}</strong>
        </div>
      ` : '';

      const staffOtherNotesHtml = (canViewResults && optIsOther)
        ? matchingVotes
            .filter(v => v.parsed.note)
            .map(v => `<div class="small text-muted mt-1"><i class="bi bi-person"></i> <strong>${escapeAttr(v.UserID)}:</strong> ${escapeAttr(v.parsed.note)}</div>`)
            .join('')
        : '';

      const statsRightHtml = canViewResults
        ? `<span class="small fw-bold">${count} phiếu (${pct}%)</span>`
        : `<span class="badge bg-light text-muted border">${isMyChoice ? 'Đã ghi nhận phiếu của bạn' : 'Kết quả được ẩn với đại biểu'}</span>`;

      const progressBarHtml = canViewResults ? `
        <div class="progress mt-2" style="height: 8px;">
          <div class="progress-bar ${isMyChoice ? 'bg-success' : ''}" style="width: ${pct}%"></div>
        </div>
      ` : '';

      return `
        <div class="poll-option-row ${isMyChoice ? 'selected-option' : ''}">
          <div class="d-flex justify-content-between align-items-center gap-2 flex-wrap">
            <div class="d-flex align-items-center flex-wrap">
              ${actionButtonHtml}
              <span class="${isMyChoice ? 'fw-bold text-success' : 'fw-medium'}">
                ${escapeAttr(opt)} ${isMyChoice ? '<i class="bi bi-check-circle-fill ms-1"></i> (Bạn đã chọn)' : ''}
              </span>
            </div>
            ${statsRightHtml}
          </div>
          ${otherInputHtml}
          ${myOtherNoteHtml}
          ${staffOtherNotesHtml}
          ${progressBarHtml}
        </div>
      `;
    }).join('');

    const adminBtn = canViewResults ? `
      <button onclick="togglePoll('${p.PollID}', '${p.Status === 'OPEN' ? 'CLOSED' : 'OPEN'}')"
              class="btn btn-sm ${p.Status === 'OPEN' ? 'btn-outline-danger' : 'btn-outline-success'}">
        ${p.Status === 'OPEN' ? 'Kết thúc biểu quyết' : 'Mở lại biểu quyết'}
      </button>
    ` : '';

    const summaryCounterHtml = canViewResults
      ? `<div class="text-muted small mb-3">Tổng số phiếu đã ghi nhận: <strong>${totalVotes}</strong></div>`
      : `<div class="text-muted small mb-3"><i class="bi bi-shield-lock me-1"></i> ${myVote ? 'Phiếu biểu quyết của bạn đã được ghi nhận. Kết quả tổng hợp chỉ hiển thị cho ban điều hành.' : 'Vui lòng chọn một phương án để gửi biểu quyết.'}</div>`;

    return `
      <div class="poll-box shadow-sm">
        <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
          <h6 class="fw-bold mb-0">${escapeAttr(p.Question)}</h6>
          <div class="d-flex align-items-center gap-1">
            <span class="badge ${p.Status === 'OPEN' ? 'bg-success' : 'bg-secondary'}">
              ${p.Status === 'OPEN' ? 'Đang mở' : 'Đã chốt'}
            </span>
            ${adminBtn}
          </div>
        </div>
        ${summaryCounterHtml}
        ${optionsHtml}
      </div>
    `;
  }).join('');
  updateSelectedVoteCounter();
}

async function savePoll() {
  const q = document.getElementById('pQuestion').value.trim();
  let opts = document.getElementById('pOptions').value
    .split(',')
    .map(s => normalizeVoteOptionLabel(s.trim()))
    .filter(Boolean);
  const allowOther = document.getElementById('pAllowOtherDetail')?.checked;
  if (allowOther && !opts.some(opt => isOtherOption(opt))) {
    opts.push('Ý kiến khác');
  }
  if (!q || opts.length < 2) return alert('Vui lòng nhập câu hỏi và ít nhất 2 phương án!');
  await callApi('createPoll', { meetingId: selectedMeetingId, question: q, options: opts, userRole: currentUser.Role });
  bootstrap.Modal.getInstance(document.getElementById('modalPoll')).hide();
  document.getElementById('pQuestion').value = '';
  refreshData();
}

async function submitSelectedPollsBatch() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  const meetingPolls = appData.polls.filter(p => p.MeetingID === selectedMeetingId && p.Status === 'OPEN');
  const pendingVotes = [];

  for (const p of meetingPolls) {
    const alreadyVoted = appData.votes.some(v => String(v.PollID) === String(p.PollID) && String(v.UserID) === String(currentUser.UserID));
    if (alreadyVoted) continue;

    const chosenOpt = draftPollSelections[String(p.PollID)];
    if (!chosenOpt) continue;

    let finalOption = chosenOpt;
    if (isOtherOption(chosenOpt)) {
      let options = [];
      try { options = JSON.parse(p.OptionsJSON || '[]'); } catch (e) { options = []; }
      const otherIdx = options.findIndex(o => isOtherOption(o));
      const inputEl = document.getElementById(`otherNote_${p.PollID}_${otherIdx >= 0 ? otherIdx : 2}`);
      const detailText = inputEl ? inputEl.value.trim() : '';
      if (!detailText) {
        return alert(`Vui lòng nhập nội dung chi tiết cho phương án "Ý kiến khác" của nội dung: "${p.Question}"`);
      }
      finalOption = `${chosenOpt} || ${detailText}`;
    }

    pendingVotes.push({
      pollId: p.PollID,
      userId: currentUser.UserID,
      selectedOption: finalOption,
      question: p.Question
    });
  }

  if (!pendingVotes.length) {
    return alert('Vui lòng chọn ít nhất một nội dung biểu quyết đang mở trước khi gửi!');
  }

  const summaryList = pendingVotes.map((item, idx) => `${idx + 1}. ${item.question} -> ${item.selectedOption}`).join('\n');
  if (!confirm(`Xác nhận gửi ${pendingVotes.length} biểu quyết đã chọn? (Không thể thay đổi sau khi gửi)\n\n${summaryList}`)) {
    return;
  }

  const res = await callApi('submitBatchVotes', {
    votes: pendingVotes.map(v => ({
      pollId: v.pollId,
      userId: v.userId,
      selectedOption: v.selectedOption
    }))
  });

  if (res && res.success) {
    pendingVotes.forEach(v => delete draftPollSelections[String(v.pollId)]);
    alert(`Đã gửi thành công ${res.savedCount ?? pendingVotes.length} phiếu biểu quyết!`);
    refreshData();
    return;
  }

  for (const v of pendingVotes) {
    await callApi('submitVote', {
      pollId: v.pollId,
      userId: v.userId,
      selectedOption: v.selectedOption
    });
    delete draftPollSelections[String(v.pollId)];
  }
  alert(`Đã gửi thành công ${pendingVotes.length} phiếu biểu quyết!`);
  refreshData();
}

async function castVote(pollId, option) {
  if (!confirm(`Xác nhận biểu quyết phương án: "${option}"? (Không thể thay đổi sau khi gửi)`)) return;
  const res = await callApi('submitVote', { pollId, userId: currentUser.UserID, selectedOption: option });
  if (!res.success) alert(res.message);
  refreshData();
}

async function castOtherVote(pollId, baseOption, inputId) {
  const inputEl = document.getElementById(inputId);
  const detailText = inputEl ? inputEl.value.trim() : '';
  if (!detailText) {
    return alert('Vui lòng nhập nội dung cho phương án Ý KIẾN KHÁC trước khi gửi!');
  }
  const combinedOption = `${baseOption} || ${detailText}`;
  if (!confirm(`Xác nhận biểu quyết "${baseOption}" với nội dung: "${detailText}"? (Không thể thay đổi sau khi gửi)`)) return;
  const res = await callApi('submitVote', { pollId, userId: currentUser.UserID, selectedOption: combinedOption });
  if (!res.success) alert(res.message);
  refreshData();
}

async function togglePoll(pollId, newStatus) {
  await callApi('togglePollStatus', { pollId, newStatus, userRole: currentUser.Role });
  refreshData();
}

async function closeAllMeetingPolls() {
  if (!selectedMeetingId) return alert('Vui lòng chọn một phiên họp!');
  const openPolls = appData.polls.filter(p => p.MeetingID === selectedMeetingId && p.Status === 'OPEN');
  if (!openPolls.length) {
    return alert('Hiện không có biểu quyết nào đang mở trong phiên họp này!');
  }
  if (!confirm(`Xác nhận kết thúc tất cả ${openPolls.length} biểu quyết đang mở của phiên họp này?`)) return;

  const res = await callApi('closeAllPolls', {
    meetingId: selectedMeetingId,
    userRole: currentUser.Role
  });

  if (res && res.success) {
    alert(`Đã kết thúc ${res.closedCount ?? openPolls.length} biểu quyết đang mở!`);
    refreshData();
    return;
  }

  for (const p of openPolls) {
    await callApi('togglePollStatus', {
      pollId: p.PollID,
      newStatus: 'CLOSED',
      userRole: currentUser.Role
    });
  }
  alert(`Đã kết thúc ${openPolls.length} biểu quyết đang mở!`);
  refreshData();
}

async function saveMeeting() {
  await callApi('createMeeting', {
    title: document.getElementById('mTitle').value,
    startTime: document.getElementById('mTime').value,
    location: document.getElementById('mLocation').value,
    hostId: currentUser.UserID,
    secretaryId: currentUser.Role === 'THU_KY' ? currentUser.UserID : '',
    secretaryUsername: currentUser.Role === 'THU_KY' ? (currentUser.Username || '') : '',
    username: currentUser.Username || '',
    userRole: currentUser.Role
  });
  bootstrap.Modal.getInstance(document.getElementById('modalMeeting')).hide();
  refreshData();
}
