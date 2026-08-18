/* ====================================================================
   PhotoBatch Pro — Complete Application Logic
   Includes: Compact Upload & Settings, Integrated Scanned Pages Viewer,
   Fixed Precision Photo Editor, Instant Deletion & Renaming.
   ==================================================================== */

// ── State ─────────────────────────────────────────────────────────────
let uploadedFiles = [];
let extractedPhotos = [];
let reviewFiles = [];
let allScanPages = [];
let processingInterval = null;

// ── Editor State ──────────────────────────────────────────────────────
let currentEditFilename = null;
let editState = {
    tab: 'crop',
    rotate: 0,
    fineAngle: 0,
    flipH: false,
    flipV: false,
    brightness: 0,
    contrast: 0,
    filter: 'none',
    aspect: 'free',
    hasCustomCrop: false,
};

// ── Review State ──────────────────────────────────────────────────────
let currentReviewPage = null;
let targetReplacePhotoName = null;
let reviewBoxes = [];
let activeBoxId = null;
let currentZoomScale = 1.0;
let scanViewMode = 'fit';

const $ = (id) => document.getElementById(id);

// ── Initialization ────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    setupDragDrop();
    setupFileInput();
    setupEditorDragHandles();
    fetchSystemInfo();
    refreshUploads();
    refreshPhotos();
    refreshReviewList();
});

async function fetchSystemInfo() {
    try {
        const res = await fetch('/api/info');
        const data = await res.json();
        if (data.output_dir && $('outputPathText')) {
            $('outputPathText').textContent = data.output_dir;
        }
    } catch (err) {
        console.error('Failed to get system info:', err);
    }
}

// ========================================================================
// Main Tab View Switching (Photos vs Scans)
// ========================================================================

async function switchMainView(view) {
    const tabPhotos = $('tabExtractedPhotos');
    const tabScans = $('tabScannedPages');
    const viewPhotos = $('viewPhotosSection');
    const viewScans = $('viewScansSection');

    if (view === 'photos') {
        if (tabPhotos) tabPhotos.classList.add('active');
        if (tabScans) tabScans.classList.remove('active');
        if (viewPhotos) viewPhotos.style.display = 'block';
        if (viewScans) viewScans.style.display = 'none';
    } else {
        if (tabScans) tabScans.classList.add('active');
        if (tabPhotos) tabPhotos.classList.remove('active');
        if (viewScans) viewScans.style.display = 'block';
        if (viewPhotos) viewPhotos.style.display = 'none';
        await loadScannedPagesFilmstrip();
    }
}

async function loadScannedPagesFilmstrip(targetPageName) {
    try {
        const res = await fetch('/api/all-scan-pages');
        const data = await res.json();
        allScanPages = data.pages || [];
    } catch (err) {
        console.error(err);
    }

    if ($('scansCountTab')) $('scansCountTab').textContent = allScanPages.length;
    const strip = $('scanFilmstripList');
    if (!strip) return;
    strip.innerHTML = '';

    if (allScanPages.length === 0) {
        strip.innerHTML = '<span style="font-size:0.75rem; color:var(--text-tertiary); padding:4px 8px;">No scans uploaded yet. Upload scanned pages in step 1!</span>';
        if ($('reviewScanImg')) $('reviewScanImg').src = '';
        if ($('reviewBoxesContainer')) $('reviewBoxesContainer').innerHTML = '';
        if ($('embeddedScanTitle')) $('embeddedScanTitle').textContent = 'No Scanned Paper Selected';
        return;
    }

    let activePage = targetPageName;
    if (!activePage || !allScanPages.some(p => p.name === activePage || p.original_name === activePage)) {
        activePage = allScanPages[0].name;
    } else {
        const m = allScanPages.find(p => p.name === activePage || p.original_name === activePage);
        if (m) activePage = m.name;
    }

    allScanPages.forEach((p, idx) => {
        const btn = document.createElement('button');
        btn.className = 'scan-filmstrip-item' + (p.name === activePage ? ' active' : '') + (p.type === 'needs_review' ? ' warning' : '');
        btn.textContent = `Page ${idx + 1}: ${p.label}`;
        btn.onclick = () => {
            document.querySelectorAll('.scan-filmstrip-item').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            loadReviewPage(p.name);
        };
        strip.appendChild(btn);
    });

    loadReviewPage(activePage);
}

// ========================================================================
// Upload & Pipeline Handlers
// ========================================================================

function setupDragDrop() {
    const zone = $('uploadZone');
    if (!zone) return;
    ['dragenter', 'dragover'].forEach(evt => {
        zone.addEventListener(evt, (e) => {
            e.preventDefault();
            e.stopPropagation();
            zone.classList.add('dragover');
        });
    });

    ['dragleave', 'drop'].forEach(evt => {
        zone.addEventListener(evt, (e) => {
            e.preventDefault();
            e.stopPropagation();
            zone.classList.remove('dragover');
        });
    });

    zone.addEventListener('drop', (e) => {
        const files = e.dataTransfer.files;
        if (files.length > 0) uploadFiles(files);
    });
}

function setupFileInput() {
    const fi = $('fileInput');
    if (!fi) return;
    fi.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            uploadFiles(e.target.files);
            e.target.value = '';
        }
    });
}

async function uploadFiles(fileList) {
    const formData = new FormData();
    for (const f of fileList) {
        formData.append('files', f);
    }

    try {
        const res = await fetch('/api/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (res.ok) {
            showToast(`Uploaded ${data.count} scan(s)!`, 'success');
            addChatMessage('bot', `📁 Uploaded ${data.count} scan(s) successfully!`);
            await refreshUploads();
            if ($('tabScannedPages') && $('tabScannedPages').classList.contains('active')) {
                loadScannedPagesFilmstrip();
            }
        } else {
            showToast(data.error || 'Upload failed', 'error');
        }
    } catch (err) {
        showToast('Upload error: ' + err.message, 'error');
    }
}

async function refreshUploads() {
    try {
        const res = await fetch('/api/uploads');
        const data = await res.json();
        uploadedFiles = data.files || [];
        renderUploadList();
        updateStatusCounts();
        if ($('btnExtract')) $('btnExtract').disabled = uploadedFiles.length === 0;
    } catch (err) {
        console.error('Failed to refresh uploads:', err);
    }
}

function renderUploadList() {
    const list = $('uploadList');
    const inlineCounter = $('uploadCounterInline');
    if (!list) return;

    if (uploadedFiles.length === 0) {
        list.innerHTML = '';
        if (inlineCounter) inlineCounter.style.display = 'none';
        return;
    }

    if (inlineCounter) {
        inlineCounter.style.display = 'flex';
        $('uploadCountNum').textContent = uploadedFiles.length;
    }

    list.innerHTML = uploadedFiles.map(f => `
        <div class="upload-item">
            <div class="upload-item__name">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                ${escapeHtml(f.name)}
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
                <span class="upload-item__size">${f.size_kb} KB</span>
                <button class="upload-item__delete" onclick="deleteUpload('${escapeHtml(f.name)}')" title="Remove">×</button>
            </div>
        </div>
    `).join('');
}

async function deleteUpload(filename) {
    try {
        await fetch(`/api/upload/${encodeURIComponent(filename)}`, { method: 'DELETE' });
        await refreshUploads();
        if ($('tabScannedPages') && $('tabScannedPages').classList.contains('active')) {
            loadScannedPagesFilmstrip();
        }
    } catch (err) {
        showToast('Delete failed', 'error');
    }
}

async function clearUploads() {
    for (const f of uploadedFiles) {
        await fetch(`/api/upload/${encodeURIComponent(f.name)}`, { method: 'DELETE' });
    }
    await refreshUploads();
    if ($('tabScannedPages') && $('tabScannedPages').classList.contains('active')) {
        loadScannedPagesFilmstrip();
    }
}

function updateSettingDisplay(id, value) {
    if ($(id + 'Value')) $(id + 'Value').textContent = value;
}

// ========================================================================
// Extraction & Processing
// ========================================================================

async function extractPhotos() {
    const btn = $('btnExtract');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Extracting...';

    const progressContainer = $('progressContainer');
    progressContainer.classList.add('active');
    $('progressFill').style.width = '0%';
    $('progressText').textContent = 'Analyzing scan pages...';

    setStatus('processing', 'Processing scans...');

    const settings = {
        target_kb: parseInt($('targetKb').value),
        forms_per_page: parseInt($('formsPerPage').value),
        top_frac: parseFloat($('topFrac').value),
    };

    try {
        let fakeProgress = 0;
        processingInterval = setInterval(() => {
            fakeProgress = Math.min(fakeProgress + 3, 90);
            $('progressFill').style.width = fakeProgress + '%';
        }, 150);

        const res = await fetch('/api/process', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings),
        });
        const data = await res.json();

        clearInterval(processingInterval);
        $('progressFill').style.width = '100%';

        if (res.ok) {
            $('progressText').textContent = data.message;
            showToast(data.message, 'success');
            addChatMessage('bot', `✅ ${data.message}`);
            setStatus('done', `${data.total_ok} photos ready`);

            refreshPhotos();
            refreshReviewList();
            switchMainView('photos');
        } else {
            $('progressText').textContent = data.error || 'Processing failed';
            showToast(data.error || 'Processing failed', 'error');
            setStatus('error', 'Processing failed');
        }
    } catch (err) {
        clearInterval(processingInterval);
        showToast('Processing error: ' + err.message, 'error');
        setStatus('error', 'Error');
    }

    setTimeout(() => {
        btn.disabled = uploadedFiles.length === 0;
        btn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
            Extract & Crop All Photos
        `;
        progressContainer.classList.remove('active');
    }, 1200);
}

// ========================================================================
// Extracted Photos Grid
// ========================================================================

async function refreshPhotos() {
    try {
        const res = await fetch('/api/photos');
        const data = await res.json();
        extractedPhotos = data.photos || [];
        if (data.output_path && $('outputPathText')) {
            $('outputPathText').textContent = data.output_path;
        }
        renderPhotoGrid();
        updateStatusCounts();
        updateRenameState();
    } catch (err) {
        console.error('Failed to refresh photos:', err);
    }
}

function renderPhotoGrid() {
    const grid = $('photoGrid');
    const empty = $('photoGridEmpty');
    const countEl = $('photoCount');

    if (countEl) countEl.textContent = extractedPhotos.length;

    if (extractedPhotos.length === 0) {
        grid.style.display = 'none';
        empty.style.display = 'block';
        return;
    }

    empty.style.display = 'none';
    grid.style.display = 'grid';

    grid.innerHTML = extractedPhotos.map(p => `
        <div class="photo-card" onclick="openPhotoEditor('${escapeHtml(p.name)}')">
            <img class="photo-card__img" src="/api/photo/${encodeURIComponent(p.name)}?t=${Date.now()}" alt="${escapeHtml(p.name)}" loading="lazy">
            <div class="photo-card__actions">
                <button class="btn-card-action" onclick="openPhotoEditor('${escapeHtml(p.name)}')" title="Photo Editor">✏️ Edit</button>
                <button class="btn-card-action btn-card-recrop" onclick="recropPhotoFromScan('${escapeHtml(p.name)}', '${escapeHtml(p.scan_name || '')}')" title="Recrop from full paper">✂️ Recrop</button>
                <button class="btn-card-delete" onclick="deletePhoto('${escapeHtml(p.name)}', event)" title="Delete Photo">🗑️</button>
            </div>
            <div class="photo-card__label">
                <span>${escapeHtml(p.name)}</span>
                <span class="photo-card__kb">${p.size_kb} KB</span>
            </div>
        </div>
    `).join('');
}

async function deletePhoto(filename, e) {
    if (e) {
        e.stopPropagation();
        e.preventDefault();
    }
    try {
        const res = await fetch(`/api/photo/${encodeURIComponent(filename)}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok && data.ok) {
            showToast(`Deleted ${filename}`, 'info');
            refreshPhotos();
        } else {
            showToast(data.error || 'Failed to delete photo', 'error');
        }
    } catch (err) {
        showToast('Delete failed: ' + err.message, 'error');
    }
}

async function deleteCurrentPhotoFromEditor() {
    if (!currentEditFilename) return;
    const name = currentEditFilename;
    closeEditorModal();
    await deletePhoto(name);
}

// ========================================================================
// WINDOWS PHOTOS STYLE PHOTO EDITOR (FIXED PRECISION CROP)
// ========================================================================

function openPhotoEditor(filename) {
    currentEditFilename = filename;
    $('editorFilename').textContent = filename;
    const img = $('editorImage');
    
    editState = {
        tab: 'crop',
        rotate: 0,
        fineAngle: 0,
        flipH: false,
        flipV: false,
        brightness: 0,
        contrast: 0,
        filter: 'none',
        aspect: 'free',
        hasCustomCrop: false
    };

    $('inputBrightness').value = 0;
    $('valBrightness').textContent = '0';
    $('inputContrast').value = 0;
    $('valContrast').textContent = '0';
    $('angleSlider').value = 0;
    $('angleReadout').textContent = '0°';

    img.src = `/api/photo/${encodeURIComponent(filename)}?t=${Date.now()}`;
    img.onload = () => {
        resetCropOverlay();
        applyLiveFilters();
    };

    setEditorTab('crop');
    $('editorModal').style.display = 'flex';
}

function closeEditorModal() {
    $('editorModal').style.display = 'none';
}

function setEditorTab(tab) {
    editState.tab = tab;
    ['Crop', 'Adjust', 'Filter'].forEach(t => {
        if ($('tab' + t)) $('tab' + t).classList.toggle('active', t.toLowerCase() === tab);
    });

    const sidebar = $('editorSidebar');
    const adjustControls = $('adjustControls');
    const filterControls = $('filterControls');

    if (tab === 'crop') {
        sidebar.style.display = 'none';
        $('cropOverlay').style.display = 'block';
    } else if (tab === 'adjust') {
        sidebar.style.display = 'flex';
        adjustControls.style.display = 'block';
        filterControls.style.display = 'none';
        $('cropOverlay').style.display = 'none';
    } else if (tab === 'filter') {
        sidebar.style.display = 'flex';
        adjustControls.style.display = 'none';
        filterControls.style.display = 'block';
        $('cropOverlay').style.display = 'none';
    }
}

function rotatePhotoBy(deg) {
    editState.rotate = (editState.rotate + deg) % 360;
    applyLiveFilters();
}

function setFineAngle(deg) {
    editState.fineAngle = parseFloat(deg);
    $('angleReadout').textContent = `${deg}°`;
    applyLiveFilters();
}

function flipPhoto(direction) {
    if (direction === 'h') editState.flipH = !editState.flipH;
    if (direction === 'v') editState.flipV = !editState.flipV;
    applyLiveFilters();
}

function setAspect(preset) {
    editState.aspect = preset;
    document.querySelectorAll('.aspect-presets .btn-preset').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.toLowerCase().includes(preset));
    });

    const wrapper = $('editorImageWrapper');
    const img = $('editorImage');
    const w = img.clientWidth || wrapper.clientWidth;
    const h = img.clientHeight || wrapper.clientHeight;

    if (preset === '3:4') {
        editState.hasCustomCrop = true;
        const cropW = Math.min(w * 0.9, h * 0.9 * (3 / 4));
        const cropH = cropW * (4 / 3);
        const left = Math.round((w - cropW) / 2);
        const top = Math.round((h - cropH) / 2);
        setOverlayPx(left, top, Math.round(cropW), Math.round(cropH));
    } else if (preset === '1:1') {
        editState.hasCustomCrop = true;
        const size = Math.min(w * 0.9, h * 0.9);
        const left = Math.round((w - size) / 2);
        const top = Math.round((h - size) / 2);
        setOverlayPx(left, top, Math.round(size), Math.round(size));
    } else {
        resetCropOverlay();
    }
}

function setFilter(filterName) {
    editState.filter = filterName;
    document.querySelectorAll('.btn-filter-preset').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('onclick').includes(filterName));
    });
    applyLiveFilters();
}

function applyLiveFilters() {
    const b = $('inputBrightness').value;
    const c = $('inputContrast').value;
    $('valBrightness').textContent = b;
    $('valContrast').textContent = c;
    editState.brightness = parseFloat(b);
    editState.contrast = parseFloat(c);

    const totalAngle = editState.rotate + editState.fineAngle;
    const scaleX = editState.flipH ? -1 : 1;
    const scaleY = editState.flipV ? -1 : 1;

    let filterStr = `brightness(${100 + editState.brightness}%) contrast(${100 + editState.contrast}%)`;
    if (editState.filter === 'grayscale') filterStr += ' grayscale(100%)';
    if (editState.filter === 'warm') filterStr += ' sepia(35%) saturate(140%)';
    if (editState.filter === 'cool') filterStr += ' hue-rotate(180deg) saturate(90%)';
    if (editState.filter === 'auto_enhance') filterStr += ' contrast(115%) saturate(110%)';

    $('editorImage').style.transform = `rotate(${totalAngle}deg) scale(${scaleX}, ${scaleY})`;
    $('editorImage').style.filter = filterStr;
}

function resetEditor() {
    editState = {
        tab: editState.tab,
        rotate: 0,
        fineAngle: 0,
        flipH: false,
        flipV: false,
        brightness: 0,
        contrast: 0,
        filter: 'none',
        aspect: 'free',
        hasCustomCrop: false
    };
    $('inputBrightness').value = 0;
    $('inputContrast').value = 0;
    $('angleSlider').value = 0;
    $('angleReadout').textContent = '0°';
    resetCropOverlay();
    applyLiveFilters();
}

function resetCropOverlay() {
    const overlay = $('cropOverlay');
    const wrapper = $('editorImageWrapper');
    const img = $('editorImage');
    const w = img.clientWidth || wrapper.clientWidth;
    const h = img.clientHeight || wrapper.clientHeight;
    
    overlay.style.left = '0px';
    overlay.style.top = '0px';
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
    editState.hasCustomCrop = false;
}

function setOverlayPx(x, y, w, h) {
    const overlay = $('cropOverlay');
    overlay.style.left = x + 'px';
    overlay.style.top = y + 'px';
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
}

function setupEditorDragHandles() {
    const overlay = $('cropOverlay');
    let isDragging = false;
    let isResizing = false;
    let currentHandle = null;
    let startX, startY, startLeft, startTop, startW, startH;

    overlay.addEventListener('mousedown', (e) => {
        editState.hasCustomCrop = true;
        if (e.target.classList.contains('crop-handle')) {
            isResizing = true;
            currentHandle = e.target.dataset.handle;
        } else {
            isDragging = true;
        }
        startX = e.clientX;
        startY = e.clientY;
        const rect = overlay.getBoundingClientRect();
        const parentRect = $('editorImageWrapper').getBoundingClientRect();
        startLeft = rect.left - parentRect.left;
        startTop = rect.top - parentRect.top;
        startW = rect.width;
        startH = rect.height;
        e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
        if (!isDragging && !isResizing) return;
        const wrapper = $('editorImageWrapper');
        const maxW = wrapper.clientWidth;
        const maxH = wrapper.clientHeight;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (isDragging) {
            let newL = Math.max(0, Math.min(maxW - startW, startLeft + dx));
            let newT = Math.max(0, Math.min(maxH - startH, startTop + dy));
            overlay.style.left = newL + 'px';
            overlay.style.top = newT + 'px';
        } else if (isResizing) {
            let newL = startLeft;
            let newT = startTop;
            let newW = startW;
            let newH = startH;

            if (currentHandle.includes('e')) newW = Math.max(30, Math.min(maxW - startLeft, startW + dx));
            if (currentHandle.includes('s')) newH = Math.max(30, Math.min(maxH - startTop, startH + dy));
            if (currentHandle.includes('w')) {
                const proposedW = startW - dx;
                if (proposedW >= 30 && startLeft + dx >= 0) {
                    newL = startLeft + dx;
                    newW = proposedW;
                }
            }
            if (currentHandle.includes('n')) {
                const proposedH = startH - dy;
                if (proposedH >= 30 && startTop + dy >= 0) {
                    newT = startTop + dy;
                    newH = proposedH;
                }
            }

            overlay.style.left = newL + 'px';
            overlay.style.top = newT + 'px';
            overlay.style.width = newW + 'px';
            overlay.style.height = newH + 'px';
        }
    });

    document.addEventListener('mouseup', () => {
        isDragging = false;
        isResizing = false;
    });
}

async function savePhotoEdits() {
    if (!currentEditFilename) return;

    const overlay = $('cropOverlay');
    const img = $('editorImage');

    let cropPayload = null;

    if (editState.hasCustomCrop && img.clientWidth > 0 && img.clientHeight > 0) {
        const overlayRect = overlay.getBoundingClientRect();
        const imgRect = img.getBoundingClientRect();

        const relX = Math.max(0, overlayRect.left - imgRect.left);
        const relY = Math.max(0, overlayRect.top - imgRect.top);
        const relW = Math.min(imgRect.width - relX, overlayRect.width);
        const relH = Math.min(imgRect.height - relY, overlayRect.height);

        const scaleX = img.naturalWidth / imgRect.width;
        const scaleY = img.naturalHeight / imgRect.height;

        const cropX = Math.max(0, Math.round(relX * scaleX));
        const cropY = Math.max(0, Math.round(relY * scaleY));
        const cropW = Math.min(img.naturalWidth - cropX, Math.round(relW * scaleX));
        const cropH = Math.min(img.naturalHeight - cropY, Math.round(relH * scaleY));

        if (cropW > 20 && cropH > 20 && (cropW < img.naturalWidth * 0.97 || cropH < img.naturalHeight * 0.97 || cropX > 5 || cropY > 5)) {
            cropPayload = {
                x: cropX,
                y: cropY,
                width: cropW,
                height: cropH
            };
        }
    }

    const payload = {
        target_kb: parseInt($('targetKb').value),
        rotate: editState.rotate + editState.fineAngle,
        flip_h: editState.flipH,
        flip_v: editState.flipV,
        brightness: editState.brightness,
        contrast: editState.contrast,
        filter: editState.filter,
        crop: cropPayload
    };

    try {
        const res = await fetch(`/api/photo/${encodeURIComponent(currentEditFilename)}/edit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();

        if (res.ok) {
            showToast(`Saved edits for ${currentEditFilename} (${data.final_kb} KB)!`, 'success');
            closeEditorModal();
            refreshPhotos();
        } else {
            showToast(data.error || 'Failed to save edits', 'error');
        }
    } catch (err) {
        showToast('Save error: ' + err.message, 'error');
    }
}

// ========================================================================
// FULL SCAN PAPER REVIEW & MULTI-RECROP TOOL
// ========================================================================

async function refreshReviewList() {
    try {
        const res = await fetch('/api/needs-review');
        const data = await res.json();
        reviewFiles = data.files || [];

        const badge = $('btnTopReview');
        const showReviewBtn = $('btnShowReview');
        const reviewBar = $('reviewBar');

        if (reviewFiles.length > 0) {
            $('topReviewCount').textContent = reviewFiles.length;
            $('reviewCount').textContent = reviewFiles.length;
            badge.style.display = 'inline-flex';
            if (showReviewBtn) showReviewBtn.style.display = 'inline-flex';
            reviewBar.classList.add('active');
            $('reviewBarText').textContent = `⚠️ ${reviewFiles.length} page(s) flagged for manual review/recrop.`;
        } else {
            badge.style.display = 'none';
            if (showReviewBtn) showReviewBtn.style.display = 'none';
            reviewBar.classList.remove('active');
        }
    } catch (err) {
        console.error('Failed to fetch review list:', err);
    }
}

async function openReviewModal(targetScanName, replacePhotoName) {
    targetReplacePhotoName = replacePhotoName || null;
    await switchMainView('scans');
    if (targetScanName) {
        await loadScannedPagesFilmstrip(targetScanName);
    }
}

function setScanViewMode(mode) {
    scanViewMode = mode;
    $('btnFitPaper').classList.toggle('active', mode === 'fit');
    $('btnZoom100').classList.toggle('active', mode === '100');

    const img = $('reviewScanImg');
    if (!img) return;
    if (mode === 'fit') {
        img.classList.remove('zoom-100');
        img.style.transform = 'scale(1.0)';
        currentZoomScale = 1.0;
    } else {
        img.classList.add('zoom-100');
        img.style.transform = 'scale(1.0)';
        currentZoomScale = 1.0;
    }
    setTimeout(repositionReviewBoxesToImage, 50);
}

function zoomScanBy(delta) {
    currentZoomScale = Math.max(0.4, Math.min(3.0, currentZoomScale + delta));
    const img = $('reviewScanImg');
    if (!img) return;
    img.classList.add('zoom-100');
    img.style.transform = `scale(${currentZoomScale})`;
    $('btnFitPaper').classList.remove('active');
    $('btnZoom100').classList.remove('active');
    setTimeout(repositionReviewBoxesToImage, 50);
}

function loadReviewPage(pageName) {
    currentReviewPage = pageName;
    const isReview = pageName.startsWith('REVIEW_');
    const srcUrl = isReview ? `/api/review/${encodeURIComponent(pageName)}` : `/api/upload/${encodeURIComponent(pageName)}`;

    const titleEl = $('embeddedScanTitle');
    if (titleEl) titleEl.textContent = `Scanned Paper: ${pageName.replace('REVIEW_', '')}`;
    const img = $('reviewScanImg');
    if (img) img.src = `${srcUrl}?t=${Date.now()}`;
}

function onReviewImageLoaded() {
    reviewBoxes = [];
    const container = $('reviewBoxesContainer');
    if (!container) return;
    container.innerHTML = '';

    const img = $('reviewScanImg');
    const expected = parseInt($('formsPerPage').value) || 2;
    const w = img.clientWidth;
    const h = img.clientHeight;

    const boxW = Math.max(70, Math.round(w * 0.22));
    const boxH = Math.max(95, Math.round(boxW * 1.35));

    if (targetReplacePhotoName) {
        createReviewCropBox(Math.round((w - boxW) / 2), Math.round(h * 0.08), boxW, boxH, `Crop for ${targetReplacePhotoName}`, targetReplacePhotoName);
    } else {
        for (let i = 0; i < expected; i++) {
            const spacing = w / (expected + 1);
            const posX = Math.round((i + 1) * spacing - boxW / 2);
            const posY = Math.round(h * 0.08);
            createReviewCropBox(posX, posY, boxW, boxH, `Photo Crop #${i + 1}`, null);
        }
    }
}

function repositionReviewBoxesToImage() {
    reviewBoxes.forEach(b => {
        const el = document.getElementById(b.id);
        if (el) {
            el.style.left = b.x + 'px';
            el.style.top = b.y + 'px';
            el.style.width = b.w + 'px';
            el.style.height = b.h + 'px';
        }
    });
}

function addReviewCropBox() {
    const img = $('reviewScanImg');
    const w = img.clientWidth;
    const boxW = Math.max(70, Math.round(w * 0.22));
    const boxH = Math.max(95, Math.round(boxW * 1.35));
    const idNum = reviewBoxes.length + 1;
    createReviewCropBox(40 + (idNum * 25), 40 + (idNum * 25), boxW, boxH, `Photo Crop #${idNum}`, null);
}

function createReviewCropBox(x, y, w, h, label, target_name) {
    const id = 'rbox_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
    const boxObj = { id, x, y, w, h, label, target_name };
    reviewBoxes.push(boxObj);

    const div = document.createElement('div');
    div.className = 'green-crop-box';
    div.id = id;
    div.style.left = x + 'px';
    div.style.top = y + 'px';
    div.style.width = w + 'px';
    div.style.height = h + 'px';

    div.innerHTML = `
        <div class="green-crop-label">${label}</div>
        <button class="btn-remove-box" onclick="removeReviewCropBox('${id}', event)" title="Remove Box">×</button>
        <div class="green-crop-handle green-crop-handle--nw" data-handle="nw"></div>
        <div class="green-crop-handle green-crop-handle--ne" data-handle="ne"></div>
        <div class="green-crop-handle green-crop-handle--se" data-handle="se"></div>
        <div class="green-crop-handle green-crop-handle--sw" data-handle="sw"></div>
    `;

    div.addEventListener('mousedown', (e) => startDragReviewBox(id, e));
    div.addEventListener('click', () => {
        activeBoxId = id;
        document.querySelectorAll('.green-crop-box').forEach(b => b.classList.toggle('active-box', b.id === id));
        $('reviewBoxWidthSlider').value = boxObj.w;
        $('reviewBoxHeightSlider').value = boxObj.h;
    });

    $('reviewBoxesContainer').appendChild(div);
    activeBoxId = id;
}

function removeReviewCropBox(id, e) {
    if (e) e.stopPropagation();
    const idx = reviewBoxes.findIndex(b => b.id === id);
    if (idx !== -1) reviewBoxes.splice(idx, 1);
    const el = document.getElementById(id);
    if (el) el.remove();
}

function adjustActiveBoxSize(dimension, val) {
    if (!activeBoxId) return;
    const box = reviewBoxes.find(b => b.id === activeBoxId);
    const el = document.getElementById(activeBoxId);
    if (!box || !el) return;

    if (dimension === 'w') {
        box.w = parseInt(val);
        el.style.width = box.w + 'px';
    } else {
        box.h = parseInt(val);
        el.style.height = box.h + 'px';
    }
}

function startDragReviewBox(id, e) {
    if (e.target.classList.contains('btn-remove-box')) return;
    const boxObj = reviewBoxes.find(b => b.id === id);
    const el = document.getElementById(id);
    if (!boxObj || !el) return;

    let isResizing = e.target.classList.contains('green-crop-handle');
    let handle = isResizing ? e.target.dataset.handle : null;
    let startX = e.clientX;
    let startY = e.clientY;
    let startL = boxObj.x;
    let startT = boxObj.y;
    let startW = boxObj.w;
    let startH = boxObj.h;

    const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const img = $('reviewScanImg');

        if (!isResizing) {
            boxObj.x = Math.max(0, Math.min(img.clientWidth - startW, startL + dx));
            boxObj.y = Math.max(0, Math.min(img.clientHeight - startH, startT + dy));
            el.style.left = boxObj.x + 'px';
            el.style.top = boxObj.y + 'px';
        } else {
            if (handle.includes('e')) boxObj.w = Math.max(30, startW + dx);
            if (handle.includes('s')) boxObj.h = Math.max(30, startH + dy);
            if (handle.includes('w')) {
                boxObj.x = startL + dx;
                boxObj.w = Math.max(30, startW - dx);
            }
            if (handle.includes('n')) {
                boxObj.y = startT + dy;
                boxObj.h = Math.max(30, startH - dy);
            }
            el.style.left = boxObj.x + 'px';
            el.style.top = boxObj.y + 'px';
            el.style.width = boxObj.w + 'px';
            el.style.height = boxObj.h + 'px';
        }
    };

    const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    e.preventDefault();
}

async function saveReviewRecrops() {
    if (!currentReviewPage || reviewBoxes.length === 0) {
        showToast('Please add at least one crop box', 'error');
        return;
    }

    const img = $('reviewScanImg');
    const scaleX = img.naturalWidth / img.clientWidth;
    const scaleY = img.naturalHeight / img.clientHeight;

    const crops = reviewBoxes.map(b => ({
        x: Math.round(b.x * scaleX),
        y: Math.round(b.y * scaleY),
        w: Math.round(b.w * scaleX),
        h: Math.round(b.h * scaleY),
        target_name: b.target_name || null
    }));

    const isReview = currentReviewPage.startsWith('REVIEW_');

    try {
        const res = await fetch('/api/manual-crop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                source_name: currentReviewPage,
                target_kb: parseInt($('targetKb').value),
                crops: crops
            })
        });
        const data = await res.json();

        if (res.ok) {
            showToast(data.message, 'success');
            addChatMessage('bot', `✂️ ${data.message}`);

            if (isReview) {
                await fetch(`/api/review/${encodeURIComponent(currentReviewPage)}`, { method: 'DELETE' });
            }

            targetReplacePhotoName = null;
            await refreshPhotos();
            await refreshReviewList();
            switchMainView('photos');
        } else {
            showToast(data.error || 'Recrop failed', 'error');
        }
    } catch (err) {
        showToast('Error saving crops: ' + err.message, 'error');
    }
}

function recropPhotoFromScan(photoName, scanName) {
    openReviewModal(scanName, photoName);
}

// ========================================================================
// Renamer
// ========================================================================

function updateRenameState() {
    const hasPhotos = extractedPhotos.length > 0;
    const textarea = $('renamerTextarea');
    if (!textarea) return;
    const lines = textarea.value.split('\n').filter(l => l.trim());
    if ($('btnRename')) $('btnRename').disabled = !hasPhotos || lines.length === 0;
}

let renameDebounce = null;
function updateRenamePreview() {
    clearTimeout(renameDebounce);
    renameDebounce = setTimeout(doRenamePreview, 250);

    const lines = $('renamerTextarea').value.split('\n').filter(l => l.trim());
    if ($('renamerCountText')) {
        $('renamerCountText').innerHTML = `<span class="renamer-count__num">${lines.length}</span> lines entered`;
    }
    updateRenameState();
}

async function doRenamePreview() {
    const names = $('renamerTextarea').value;
    const lines = names.split('\n').filter(l => l.trim());

    if (lines.length === 0) {
        $('renamePreview').innerHTML = '<div class="rename-preview-empty">Paste a list of names or roll numbers on the left to see the rename mapping.</div>';
        return;
    }

    try {
        const res = await fetch('/api/rename-preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ names }),
        });
        const data = await res.json();

        if (data.preview && data.preview.length > 0) {
            $('renamePreview').innerHTML = data.preview.map(p => `
                <div class="rename-preview-item">
                    <span class="rename-preview-item__from">${escapeHtml(p.original)}</span>
                    <span class="rename-preview-item__arrow">→</span>
                    <span class="rename-preview-item__to">${escapeHtml(p.new_name)}</span>
                    <span class="rename-preview-item__status ${p.source_exists ? 'rename-preview-item__status--ok' : 'rename-preview-item__status--missing'}">
                        ${p.source_exists ? '✓' : '✗ missing'}
                    </span>
                </div>
            `).join('');
        }
    } catch (err) {
        console.error('Rename preview failed:', err);
    }
}

async function renameBatch() {
    const names = $('renamerTextarea').value;
    const lines = names.split('\n').filter(l => l.trim());
    if (lines.length === 0) return;

    const btn = $('btnRename');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Renaming...';

    try {
        const res = await fetch('/api/rename-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ names }),
        });
        const data = await res.json();

        if (res.ok) {
            showToast(data.message, 'success');
            addChatMessage('bot', `🏷️ ${data.message}`);
            refreshPhotos();
        } else {
            showToast(data.error || 'Rename failed', 'error');
        }
    } catch (err) {
        showToast('Rename error: ' + err.message, 'error');
    }

    btn.disabled = false;
    btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        Rename Photos
    `;
}

// ========================================================================
// Chat Assistant & Utilities
// ========================================================================

async function sendChat(messageOverride) {
    const input = $('chatInput');
    const message = messageOverride || input.value.trim();
    if (!message) return;
    input.value = '';

    addChatMessage('user', message);

    try {
        const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message }),
        });
        const data = await res.json();
        if (res.ok) {
            addChatMessage('bot', data.response);
        } else {
            addChatMessage('bot', 'Sorry, could not process request.');
        }
    } catch (err) {
        addChatMessage('bot', 'Server connection error.');
    }
}

function addChatMessage(role, text) {
    const container = $('chatMessages');
    const div = document.createElement('div');
    div.className = `chat-msg chat-msg--${role}`;
    const label = role === 'user' ? '👤 You' : '🤖 Assistant';

    let formatted = escapeHtml(text)
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/`(.*?)`/g, '<code>$1</code>')
        .replace(/\n/g, '<br>')
        .replace(/• /g, '&bull; ');

    div.innerHTML = `
        <div class="chat-msg__label">${label}</div>
        <div class="chat-msg__bubble">${formatted}</div>
    `;
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

function setStatus(state, text) {
    const dot = $('statusDot');
    const statusText = $('statusText');
    if (!dot || !statusText) return;
    dot.className = 'status-dot';
    if (state === 'idle') dot.classList.add('status-dot--idle');
    if (state === 'error') dot.classList.add('status-dot--error');
    statusText.textContent = text;
}

function updateStatusCounts() {
    const scans = uploadedFiles.length;
    const photos = extractedPhotos.length;
    if ($('statusCounts')) {
        $('statusCounts').textContent = `${scans} Scan${scans !== 1 ? 's' : ''}, ${photos} Photo${photos !== 1 ? 's' : ''}`;
    }
    if ($('scansCountTab')) {
        $('scansCountTab').textContent = scans;
    }
}

function showToast(message, type = 'info') {
    const container = $('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    const icon = type === 'success' ? '✓' : type === 'error' ? '✗' : 'ℹ';
    toast.innerHTML = `<span>${icon}</span> ${escapeHtml(message)}`;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
