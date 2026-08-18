#!/usr/bin/env python3
"""
PhotoBatch Pro — Flask backend with Windows-style Photo Editing,
Full Page Scan Review / Recrop, and Direct Folder Integration.
"""

import csv
import io
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from datetime import datetime

from flask import Flask, request, jsonify, send_file, send_from_directory, make_response
import cv2
import numpy as np
from PIL import Image, ImageEnhance, ImageOps

FACE_CASCADE = cv2.CascadeClassifier(
    cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
)
SUPPORTED_EXT = {".jpg", ".jpeg", ".png", ".tif", ".tiff"}

app = Flask(__name__, static_folder="static", static_url_path="/static")

# Working directories
BASE_DIR = Path(__file__).parent.resolve()
UPLOAD_DIR = BASE_DIR / "uploads"
OUTPUT_DIR = BASE_DIR / "output"
REVIEW_DIR = OUTPUT_DIR / "_needs_review"

UPLOAD_DIR.mkdir(exist_ok=True)
OUTPUT_DIR.mkdir(exist_ok=True)
REVIEW_DIR.mkdir(exist_ok=True)

processing_state = {
    "status": "idle",
    "progress": 0,
    "total": 0,
    "message": "",
    "total_ok": 0,
    "total_warn": 0,
}


# ========================================================================
# Core Image Processing Functions
# ========================================================================

def detect_faces(gray_region, min_size):
    return FACE_CASCADE.detectMultiScale(
        gray_region, scaleFactor=1.05, minNeighbors=10, minSize=(min_size, min_size)
    )


def find_photo_boxes(img, forms_per_page, top_frac):
    h, w = img.shape[:2]
    min_size = max(60, int(w * 0.03))
    top_h = int(h * top_frac)
    gray_top = cv2.cvtColor(img[0:top_h, :], cv2.COLOR_BGR2GRAY)
    faces = list(detect_faces(gray_top, min_size))
    used_fallback = False
    if len(faces) < forms_per_page:
        used_fallback = True
        gray_full = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        faces = list(detect_faces(gray_full, min_size))
    faces.sort(key=lambda f: f[0])
    return faces, used_fallback


def crop_photo_box(img, face_box, w_mult=1.9, h_mult=2.6, vert_bias=0.35):
    x, y, w, h = face_box
    cx, cy = x + w / 2, y + h / 2
    new_w = w * w_mult
    new_h = h * h_mult
    x0 = int(max(0, cx - new_w / 2))
    y0 = int(max(0, cy - new_h * vert_bias))
    x1 = int(min(img.shape[1], cx + new_w / 2))
    y1 = int(min(img.shape[0], y0 + new_h))
    return img[y0:y1, x0:x1]


def compress_to_target(cv_img, target_kb, min_quality=20, min_dim=150):
    rgb = cv2.cvtColor(cv_img, cv2.COLOR_BGR2RGB)
    pil_img = Image.fromarray(rgb)
    target_bytes = target_kb * 1024
    orig_w, orig_h = pil_img.size
    scale = 1.0
    while True:
        w = max(min_dim, int(orig_w * scale))
        h = max(min_dim, int(orig_h * scale))
        resized = pil_img.resize((w, h), Image.LANCZOS) if scale != 1.0 else pil_img
        lo, hi = min_quality, 95
        best_buf = None
        best_q = None
        while lo <= hi:
            mid = (lo + hi) // 2
            buf = io.BytesIO()
            resized.save(buf, format="JPEG", quality=mid, optimize=True)
            size = buf.tell()
            if size <= target_bytes:
                best_buf = buf.getvalue()
                best_q = mid
                lo = mid + 1
            else:
                hi = mid - 1
        if best_buf is not None:
            return best_buf, len(best_buf) / 1024, best_q, (w, h)
        if w <= min_dim or h <= min_dim:
            buf = io.BytesIO()
            resized.save(buf, format="JPEG", quality=min_quality, optimize=True)
            return buf.getvalue(), buf.tell() / 1024, min_quality, (w, h)
        scale *= 0.85


def sanitize_filename(name: str) -> str:
    name = name.strip()
    name = re.sub(r'[\\/:*?"<>|]', "_", name)
    name = re.sub(r"\s+", "_", name)
    return name


def get_next_sequence_number():
    existing_nums = []
    for p in OUTPUT_DIR.glob("*.jpg"):
        if p.stem.isdigit():
            existing_nums.append(int(p.stem))
    if existing_nums:
        return max(existing_nums) + 1
    return len([p for p in OUTPUT_DIR.glob("*.jpg") if p.is_file()]) + 1


# ========================================================================
# API Routes
# ========================================================================

@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/<path:path>")
def static_proxy(path):
    if (Path("static") / path).exists():
        return send_from_directory("static", path)
    return send_from_directory("static", "index.html")


@app.route("/api/info", methods=["GET"])
def get_info():
    """Return local directories info for the user."""
    return jsonify({
        "base_dir": str(BASE_DIR),
        "upload_dir": str(UPLOAD_DIR),
        "output_dir": str(OUTPUT_DIR),
        "review_dir": str(REVIEW_DIR),
    })


@app.route("/api/open-output-folder", methods=["POST"])
def open_output_folder():
    """Open Windows File Explorer or system file manager at the output directory."""
    try:
        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        path_str = str(OUTPUT_DIR.resolve())
        
        if os.name == "nt" or sys.platform == "win32":
            try:
                os.startfile(path_str)
            except Exception:
                subprocess.Popen(f'explorer "{path_str}"', shell=True)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", path_str])
        else:
            try:
                subprocess.Popen(f'explorer.exe "{path_str}"', shell=True)
            except Exception:
                subprocess.Popen(["xdg-open", path_str])
                
        return jsonify({"ok": True, "path": path_str})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/upload", methods=["POST"])
def upload_files():
    if "files" not in request.files:
        return jsonify({"error": "No files provided"}), 400

    files = request.files.getlist("files")
    saved = []
    for f in files:
        if f.filename:
            safe_name = f.filename.replace(" ", "_")
            save_path = UPLOAD_DIR / safe_name
            f.save(str(save_path))
            saved.append(safe_name)

    return jsonify({"uploaded": saved, "count": len(saved)})


@app.route("/api/uploads", methods=["GET"])
def list_uploads():
    files = []
    if UPLOAD_DIR.exists():
        for p in sorted(UPLOAD_DIR.iterdir()):
            if p.suffix.lower() in SUPPORTED_EXT:
                files.append({
                    "name": p.name,
                    "size_kb": round(p.stat().st_size / 1024, 1),
                })
    return jsonify({"files": files})


@app.route("/api/upload/<filename>", methods=["GET"])
def serve_upload(filename):
    return send_from_directory(str(UPLOAD_DIR), filename)


@app.route("/api/upload/<filename>", methods=["DELETE"])
def delete_upload(filename):
    path = UPLOAD_DIR / filename
    if path.exists():
        path.unlink()
        return jsonify({"deleted": filename, "ok": True})
    return jsonify({"error": "File not found"}), 404


@app.route("/api/process", methods=["POST"])
def process_scans():
    global processing_state

    data = request.get_json() or {}
    forms_per_page = int(data.get("forms_per_page", 2))
    target_kb = int(data.get("target_kb", 25))
    top_frac = float(data.get("top_frac", 0.15))
    start_number = int(data.get("start_number", 1))

    # Clear previous output
    for f in OUTPUT_DIR.iterdir():
        if f.is_file():
            f.unlink()
    for f in REVIEW_DIR.iterdir():
        if f.is_file():
            f.unlink()

    scan_files = sorted(
        [p for p in UPLOAD_DIR.iterdir() if p.suffix.lower() in SUPPORTED_EXT]
    )

    if not scan_files:
        processing_state["status"] = "error"
        processing_state["message"] = "No image files found in uploads"
        return jsonify({"error": "No images to process"}), 400

    processing_state = {
        "status": "processing",
        "progress": 0,
        "total": len(scan_files),
        "message": "Starting...",
        "total_ok": 0,
        "total_warn": 0,
    }

    manifest_path = OUTPUT_DIR / "manifest.csv"
    seq = start_number
    total_ok, total_warn = 0, 0

    with open(manifest_path, "w", newline="", encoding="utf-8") as mf:
        writer = csv.writer(mf)
        writer.writerow([
            "output_file", "source_scan", "position_on_page",
            "status", "bbox_x", "bbox_y", "bbox_w", "bbox_h",
            "final_kb", "jpeg_quality", "used_fallback_detection"
        ])

        for i, scan_path in enumerate(scan_files):
            processing_state["progress"] = i + 1
            processing_state["message"] = f"Processing {scan_path.name}..."

            img = cv2.imread(str(scan_path))
            if img is None:
                writer.writerow([
                    "", scan_path.name, "", "ERROR_UNREADABLE",
                    "", "", "", "", "", "", ""
                ])
                total_warn += 1
                continue

            faces, used_fallback = find_photo_boxes(img, forms_per_page, top_frac)

            if len(faces) != forms_per_page:
                review_name = f"REVIEW_{scan_path.stem}{scan_path.suffix}"
                cv2.imwrite(str(REVIEW_DIR / review_name), img)
                writer.writerow([
                    review_name, scan_path.name, "",
                    f"WARNING_expected_{forms_per_page}_found_{len(faces)}",
                    "", "", "", "", "", "", used_fallback
                ])
                total_warn += 1
                continue

            for pos, face in enumerate(faces):
                crop = crop_photo_box(img, face)
                file_data, kb, q, dim = compress_to_target(crop, target_kb)
                out_name = f"{seq}.jpg"
                with open(OUTPUT_DIR / out_name, "wb") as f:
                    f.write(file_data)
                writer.writerow([
                    out_name, scan_path.name, pos + 1, "OK",
                    int(face[0]), int(face[1]), int(face[2]), int(face[3]),
                    round(kb, 1), q, used_fallback
                ])
                seq += 1
                total_ok += 1

    processing_state["status"] = "done"
    processing_state["total_ok"] = total_ok
    processing_state["total_warn"] = total_warn
    processing_state["message"] = f"{total_ok} photos extracted, {total_warn} pages need review."

    return jsonify({
        "status": "done",
        "total_ok": total_ok,
        "total_warn": total_warn,
        "message": processing_state["message"],
    })


@app.route("/api/status", methods=["GET"])
def get_status():
    return jsonify(processing_state)


@app.route("/api/photos", methods=["GET"])
def list_photos():
    photos = []
    manifest_path = OUTPUT_DIR / "manifest.csv"
    manifest_data = {}
    if manifest_path.exists():
        try:
            with open(manifest_path, "r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    if row.get("output_file"):
                        manifest_data[row["output_file"]] = row
        except Exception:
            pass

    def natural_sort_key(p):
        stem = p.stem
        if stem.isdigit():
            return (0, int(stem))
        return (1, stem.lower())

    for p in sorted(OUTPUT_DIR.iterdir(), key=natural_sort_key):
        if p.is_file() and p.suffix.lower() in SUPPORTED_EXT and not p.name.startswith("REVIEW_"):
            meta = manifest_data.get(p.name, {})
            photos.append({
                "name": p.name,
                "size_kb": round(p.stat().st_size / 1024, 1),
                "source_scan": meta.get("source_scan", ""),
                "status": meta.get("status", "OK"),
                "jpeg_quality": meta.get("jpeg_quality", ""),
                "final_kb": meta.get("final_kb", str(round(p.stat().st_size / 1024, 1))),
            })

    return jsonify({
        "photos": photos,
        "count": len(photos),
        "output_path": str(OUTPUT_DIR)
    })


@app.route("/api/photo/<filename>", methods=["GET"])
def serve_photo(filename):
    return send_from_directory(str(OUTPUT_DIR), filename)


@app.route("/api/photo/<filename>", methods=["DELETE"])
def delete_photo(filename):
    p = OUTPUT_DIR / filename
    if p.exists():
        p.unlink()
        
        # Clean up manifest.csv so deleted photos aren't referenced
        manifest_path = OUTPUT_DIR / "manifest.csv"
        if manifest_path.exists():
            try:
                with open(manifest_path, "r", encoding="utf-8") as mf:
                    rows = list(csv.reader(mf))
                new_rows = [r for r in rows if not (len(r) > 0 and r[0] == filename)]
                with open(manifest_path, "w", newline="", encoding="utf-8") as mf:
                    writer = csv.writer(mf)
                    writer.writerows(new_rows)
            except Exception:
                pass

        return jsonify({"deleted": filename, "ok": True})
    return jsonify({"error": "Photo not found"}), 404


# ========================================================================
# Windows-style Photo Editing API
# ========================================================================

@app.route("/api/photo/<filename>/edit", methods=["POST"])
def edit_photo(filename):
    photo_path = OUTPUT_DIR / filename
    if not photo_path.exists():
        return jsonify({"error": "Photo not found"}), 404

    data = request.get_json() or {}
    target_kb = int(data.get("target_kb", 25))
    
    img = Image.open(photo_path)

    # 1. Flip
    if data.get("flip_h"):
        img = img.transpose(Image.FLIP_LEFT_RIGHT)
    if data.get("flip_v"):
        img = img.transpose(Image.FLIP_TOP_BOTTOM)

    # 2. Rotate
    angle = float(data.get("rotate", 0))
    if angle != 0:
        img = img.rotate(-angle, expand=True, resample=Image.BICUBIC)

    # 3. Crop
    crop_data = data.get("crop")
    if crop_data:
        x = max(0, int(crop_data.get("x", 0)))
        y = max(0, int(crop_data.get("y", 0)))
        w = int(crop_data.get("width", img.width))
        h = int(crop_data.get("height", img.height))
        x2 = min(img.width, x + w)
        y2 = min(img.height, y + h)
        if x2 > x and y2 > y:
            img = img.crop((x, y, x2, y2))

    # 4. Brightness
    brightness = float(data.get("brightness", 0))
    if brightness != 0:
        enhancer = ImageEnhance.Brightness(img)
        factor = 1.0 + (brightness / 100.0)
        img = enhancer.enhance(max(0.1, factor))

    # 5. Contrast
    contrast = float(data.get("contrast", 0))
    if contrast != 0:
        enhancer = ImageEnhance.Contrast(img)
        factor = 1.0 + (contrast / 100.0)
        img = enhancer.enhance(max(0.1, factor))

    # 6. Filter
    filter_type = data.get("filter", "none")
    if filter_type == "grayscale":
        img = img.convert("L").convert("RGB")
    elif filter_type == "warm":
        rgb = np.array(img.convert("RGB"))
        rgb[:, :, 0] = np.clip(rgb[:, :, 0] * 1.1, 0, 255)
        rgb[:, :, 2] = np.clip(rgb[:, :, 2] * 0.9, 0, 255)
        img = Image.fromarray(rgb)
    elif filter_type == "cool":
        rgb = np.array(img.convert("RGB"))
        rgb[:, :, 2] = np.clip(rgb[:, :, 2] * 1.1, 0, 255)
        rgb[:, :, 0] = np.clip(rgb[:, :, 0] * 0.9, 0, 255)
        img = Image.fromarray(rgb)
    elif filter_type == "auto_enhance":
        img = ImageOps.autocontrast(img.convert("RGB"), cutoff=1)

    cv_img = cv2.cvtColor(np.array(img.convert("RGB")), cv2.COLOR_RGB2BGR)
    file_data, kb, q, dim = compress_to_target(cv_img, target_kb)

    with open(photo_path, "wb") as f:
        f.write(file_data)

    return jsonify({
        "ok": True,
        "filename": filename,
        "final_kb": round(kb, 1),
        "quality": q,
        "dimensions": dim,
        "message": f"Updated {filename} ({round(kb, 1)} KB)"
    })


# ========================================================================
# Full Page Scan Review & Multi-Recrop API
# ========================================================================

@app.route("/api/all-scan-pages", methods=["GET"])
def list_all_scan_pages():
    """Return all available scanned form pages (both from uploads and review)."""
    pages = []
    seen = set()

    # 1. Flagged review pages
    if REVIEW_DIR.exists():
        for p in sorted(REVIEW_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in SUPPORTED_EXT:
                orig = p.name.replace("REVIEW_", "")
                pages.append({
                    "name": p.name,
                    "original_name": orig,
                    "type": "review",
                    "label": f"⚠️ {orig} (Flagged for Review)"
                })
                seen.add(orig)

    # 2. Uploaded original scan sheets
    if UPLOAD_DIR.exists():
        for p in sorted(UPLOAD_DIR.iterdir()):
            if p.suffix.lower() in SUPPORTED_EXT and p.name not in seen:
                pages.append({
                    "name": p.name,
                    "original_name": p.name,
                    "type": "upload",
                    "label": f"📄 {p.name} (Full Scan Page)"
                })

    return jsonify({"pages": pages, "count": len(pages)})


@app.route("/api/manual-crop", methods=["POST"])
def manual_crop():
    """
    Crop one or multiple boxes from a full scan page.
    Can either replace an existing photo (e.g. 5.jpg) or create new photos.
    """
    data = request.get_json() or {}
    source_name = data.get("source_name", "")
    crops = data.get("crops", [])
    target_kb = int(data.get("target_kb", 25))

    # Locate source image
    src_path = None
    if (REVIEW_DIR / source_name).exists():
        src_path = REVIEW_DIR / source_name
    elif (UPLOAD_DIR / source_name).exists():
        src_path = UPLOAD_DIR / source_name
    elif (UPLOAD_DIR / source_name.replace("REVIEW_", "")).exists():
        src_path = UPLOAD_DIR / source_name.replace("REVIEW_", "")
    elif (REVIEW_DIR / f"REVIEW_{source_name}").exists():
        src_path = REVIEW_DIR / f"REVIEW_{source_name}"

    if not src_path or not src_path.exists():
        return jsonify({"error": f"Source image '{source_name}' not found"}), 404

    img = cv2.imread(str(src_path))
    if img is None:
        return jsonify({"error": "Failed to read source scan"}), 400

    saved_photos = []
    manifest_path = OUTPUT_DIR / "manifest.csv"
    manifest_rows = []

    for box in crops:
        x = int(box.get("x", 0))
        y = int(box.get("y", 0))
        w = int(box.get("w", 0))
        h = int(box.get("h", 0))

        if w <= 10 or h <= 10:
            continue

        img_h, img_w = img.shape[:2]
        x0 = max(0, min(img_w - 1, x))
        y0 = max(0, min(img_h - 1, y))
        x1 = max(x0 + 1, min(img_w, x + w))
        y1 = max(y0 + 1, min(img_h, y + h))

        cropped = img[y0:y1, x0:x1]
        file_data, kb, q, dim = compress_to_target(cropped, target_kb)

        target_name = box.get("target_name")
        if not target_name:
            next_num = get_next_sequence_number()
            target_name = f"{next_num}.jpg"
        elif not target_name.endswith(".jpg"):
            target_name = f"{target_name}.jpg"

        out_path = OUTPUT_DIR / target_name
        with open(out_path, "wb") as f:
            f.write(file_data)

        saved_photos.append({
            "name": target_name,
            "size_kb": round(kb, 1),
            "dimensions": dim
        })

        manifest_rows.append([
            target_name, src_path.name, "MANUAL_RECROP", "OK",
            x0, y0, w, h, round(kb, 1), q, False
        ])

    if manifest_rows:
        with open(manifest_path, "a", newline="", encoding="utf-8") as mf:
            writer = csv.writer(mf)
            for row in manifest_rows:
                writer.writerow(row)

    return jsonify({
        "ok": True,
        "saved": saved_photos,
        "message": f"Extracted & saved {len(saved_photos)} photo(s) successfully!"
    })


@app.route("/api/needs-review", methods=["GET"])
def list_needs_review():
    files = []
    manifest_path = OUTPUT_DIR / "manifest.csv"
    manifest_notes = {}
    if manifest_path.exists():
        try:
            with open(manifest_path, "r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    if row.get("output_file", "").startswith("REVIEW_"):
                        manifest_notes[row["output_file"]] = row.get("status", "")
        except Exception:
            pass

    if REVIEW_DIR.exists():
        for p in sorted(REVIEW_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in SUPPORTED_EXT:
                files.append({
                    "name": p.name,
                    "size_kb": round(p.stat().st_size / 1024, 1),
                    "reason": manifest_notes.get(p.name, "Flagged for manual review"),
                    "original_scan": p.name.replace("REVIEW_", "")
                })
    return jsonify({"files": files, "count": len(files)})


@app.route("/api/review/<filename>", methods=["GET"])
def serve_review(filename):
    return send_from_directory(str(REVIEW_DIR), filename)


@app.route("/api/review/<filename>", methods=["DELETE"])
def dismiss_review(filename):
    p = REVIEW_DIR / filename
    if p.exists():
        p.unlink()
        return jsonify({"dismissed": filename, "ok": True})
    return jsonify({"error": "Review file not found"}), 404


# ========================================================================
# Batch Renaming & ZIP Download API
# ========================================================================

@app.route("/api/rename-batch", methods=["POST"])
def rename_batch():
    data = request.get_json() or {}
    names_text = data.get("names", "")
    start_number = int(data.get("start_number", 1))
    ext = data.get("ext", ".jpg")

    identifiers = [
        line.strip() for line in names_text.splitlines() if line.strip()
    ]

    if not identifiers:
        return jsonify({"error": "No names provided"}), 400

    expected_files = [OUTPUT_DIR / f"{start_number + i}{ext}" for i in range(len(identifiers))]
    missing = [f.name for f in expected_files if not f.exists()]
    if missing:
        return jsonify({
            "error": f"{len(missing)} expected photo(s) not found: {missing[:5]}",
            "missing": missing[:10],
        }), 400

    log = []
    done, skipped = 0, 0

    for i, ident in enumerate(identifiers):
        src = expected_files[i]
        safe_name = sanitize_filename(ident)
        dst = OUTPUT_DIR / f"{safe_name}{ext}"

        if dst.exists() and dst != src:
            log.append({
                "original": src.name,
                "identifier": ident,
                "new_name": dst.name,
                "status": "SKIPPED_target_exists",
            })
            skipped += 1
            continue

        src.rename(dst)
        log.append({
            "original": src.name,
            "identifier": ident,
            "new_name": dst.name,
            "status": "OK",
        })
        done += 1

    log_path = OUTPUT_DIR / "rename_log.csv"
    with open(log_path, "w", newline="", encoding="utf-8") as lf:
        writer = csv.writer(lf)
        writer.writerow(["original_file", "identifier", "new_file", "status"])
        for entry in log:
            writer.writerow([entry["original"], entry["identifier"], entry["new_name"], entry["status"]])

    return jsonify({
        "done": done,
        "skipped": skipped,
        "log": log,
        "message": f"Renamed {done} photo(s), skipped {skipped}.",
    })


@app.route("/api/rename-preview", methods=["POST"])
def rename_preview():
    data = request.get_json() or {}
    names_text = data.get("names", "")
    start_number = int(data.get("start_number", 1))
    ext = data.get("ext", ".jpg")

    identifiers = [
        line.strip() for line in names_text.splitlines() if line.strip()
    ]

    preview = []
    for i, ident in enumerate(identifiers):
        num = start_number + i
        safe_name = sanitize_filename(ident)
        src_name = f"{num}{ext}"
        dst_name = f"{safe_name}{ext}"
        exists = (OUTPUT_DIR / src_name).exists()
        preview.append({
            "number": num,
            "original": src_name,
            "identifier": ident,
            "new_name": dst_name,
            "source_exists": exists,
        })

    return jsonify({"preview": preview, "count": len(preview)})


@app.route("/api/download-zip", methods=["GET"])
def download_zip():
    """Create a ZIP archive and send with clean .zip attachment headers."""
    zip_buffer = io.BytesIO()

    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(OUTPUT_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in SUPPORTED_EXT:
                zf.write(str(p), p.name)
        manifest = OUTPUT_DIR / "manifest.csv"
        if manifest.exists():
            zf.write(str(manifest), "manifest.csv")
        rename_log = OUTPUT_DIR / "rename_log.csv"
        if rename_log.exists():
            zf.write(str(rename_log), "rename_log.csv")

    zip_buffer.seek(0)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    zip_filename = f"PhotoBatch_Pro_All_Photos_{timestamp}.zip"

    response = make_response(send_file(
        zip_buffer,
        mimetype="application/zip",
        as_attachment=True,
        download_name=zip_filename
    ))
    response.headers["Content-Disposition"] = f'attachment; filename="{zip_filename}"'
    return response


# ========================================================================
# AI Chat Assistant
# ========================================================================

CHAT_RULES = {
    "help": "I can help you with:\n• Finding output photos (`./output` folder)\n• Deleting bad crops\n• Viewing the full paper scan to recrop any student\n• Adjusting Brightness, Contrast & Crop in Windows Photo Editor\n• Sequential renaming and ZIP export",
    "output": "**Where is the output going?**\n• All processed photos are stored directly on your computer in:\n`C:\\Users\\kashy\\Downloads\\new software ]\\output\\`\n• Click the **📂 Open Output Folder** button in the top bar to open it directly in Windows File Explorer!",
    "delete": "**Deleting Photos:**\n• Hover over any photo card in panel 3 and click the orange 🗑️ trash button.\n• Or open the photo in the Editor and click 🗑️ Delete at the top right!",
    "full page": "**Viewing the Full Paper / Recropping:**\n• Click **✂️ Recrop** on any photo to open its full original scan page.\n• Or click **⚠️ Needs Review** to inspect any flagged page from top to bottom.",
}

def get_chat_response(message):
    msg = message.lower().strip()
    if any(w in msg for w in ["where", "output", "folder", "save", "download", "zip", "location", "path"]):
        return CHAT_RULES["output"]
    if any(w in msg for w in ["delete", "remove", "trash", "deleat"]):
        return CHAT_RULES["delete"]
    if any(w in msg for w in ["full", "paper", "whole", "page", "scan", "review", "cut"]):
        return CHAT_RULES["full page"]
    if any(w in msg for w in ["help", "what can"]):
        return CHAT_RULES["help"]
    return "You can ask about:\n• **output folder location** (how to open the files)\n• **deleting photos**\n• **showing full scan papers & manual recropping**\n• **renaming photos**"


@app.route("/api/chat", methods=["POST"])
def chat():
    data = request.get_json() or {}
    message = data.get("message", "")
    if not message.strip():
        return jsonify({"error": "Empty message"}), 400

    response = get_chat_response(message)
    return jsonify({"response": response, "source": "assistant"})


if __name__ == "__main__":
    print("=" * 50)
    print(f"  PhotoBatch Pro — http://127.0.0.1:5000")
    print(f"  Output folder: {OUTPUT_DIR}")
    print("=" * 50)
    app.run(debug=True, host="127.0.0.1", port=5000)
