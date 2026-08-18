#!/usr/bin/env python3
"""
Batch photo extractor for scanned admission forms.
Detects each student photo, crops it, compresses to a target file size,
and saves sequentially numbered files (1.jpg, 2.jpg, ...) in page/left-right order.

Nothing is silently dropped: if a page doesn't yield the expected number of
photos, it's logged as a WARNING in manifest.csv with the raw page saved
separately for manual handling. Confidential data -> no silent failures.

Usage:
    python3 batch_process.py --input SCANS_DIR --output OUTPUT_DIR [options]

Options:
    --forms-per-page N        Expected photos per scanned page (default: 2)
    --target-kb N              Target output file size in KB (default: 25)
    --top-frac F                Fraction of page height to search for photos
                                 first, before falling back to full page
                                 (default: 0.3). Tune this once per form
                                 template and reuse.
    --start-number N           First sequence number to use (default: 1)
"""

import argparse
import csv
import os
import sys
from pathlib import Path

import cv2
from PIL import Image
import io

FACE_CASCADE = cv2.CascadeClassifier(
    cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
)

SUPPORTED_EXT = {".jpg", ".jpeg", ".png", ".tif", ".tiff"}


def detect_faces(gray_region, min_size):
    return FACE_CASCADE.detectMultiScale(
        gray_region, scaleFactor=1.05, minNeighbors=10, minSize=(min_size, min_size)
    )


def find_photo_boxes(img, forms_per_page, top_frac):
    """Return list of (x,y,w,h) face boxes in left-to-right reading order.
    Tries the top strip first (fast, avoids false positives from body text),
    falls back to whole page if it doesn't find enough."""
    h, w = img.shape[:2]
    min_size = max(60, int(w * 0.03))

    top_h = int(h * top_frac)
    gray_top = cv2.cvtColor(img[0:top_h, :], cv2.COLOR_BGR2GRAY)
    faces = list(detect_faces(gray_top, min_size))

    used_fallback = False
    if len(faces) < forms_per_page:
        # fall back to searching the whole page
        used_fallback = True
        gray_full = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        faces = list(detect_faces(gray_full, min_size))

    faces.sort(key=lambda f: f[0])  # left-to-right
    return faces, used_fallback


def crop_photo_box(img, face_box, w_mult=1.9, h_mult=2.6, vert_bias=0.35):
    """Expand a detected face box into a full ID-photo crop."""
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
    """Binary-search JPEG quality to hit target size; downscale if quality
    alone can't get there. Returns (bytes, actual_kb, quality_used, dim_used)."""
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

        # even min_quality exceeds target at this size -> shrink dimensions and retry
        if w <= min_dim or h <= min_dim:
            # give up shrinking further; return smallest achievable
            buf = io.BytesIO()
            resized.save(buf, format="JPEG", quality=min_quality, optimize=True)
            return buf.getvalue(), buf.tell() / 1024, min_quality, (w, h)
        scale *= 0.85


def process(input_dir, output_dir, forms_per_page, target_kb, top_frac, start_number):
    input_dir = Path(input_dir)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    review_dir = output_dir / "_needs_review"
    review_dir.mkdir(exist_ok=True)

    scan_files = sorted(
        [p for p in input_dir.iterdir() if p.suffix.lower() in SUPPORTED_EXT]
    )
    if not scan_files:
        print(f"No image files found in {input_dir}", file=sys.stderr)
        sys.exit(1)

    manifest_path = output_dir / "manifest.csv"
    seq = start_number
    total_ok, total_warn = 0, 0

    with open(manifest_path, "w", newline="", encoding="utf-8") as mf:
        writer = csv.writer(mf)
        writer.writerow([
            "output_file", "source_scan", "position_on_page",
            "status", "bbox_x", "bbox_y", "bbox_w", "bbox_h",
            "final_kb", "jpeg_quality", "used_fallback_detection"
        ])

        for scan_path in scan_files:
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
                # Don't guess. Save the whole page to a review folder and log it.
                review_name = f"REVIEW_{scan_path.stem}{scan_path.suffix}"
                cv2.imwrite(str(review_dir / review_name), img)
                writer.writerow([
                    review_name, scan_path.name, "",
                    f"WARNING_expected_{forms_per_page}_found_{len(faces)}",
                    "", "", "", "", "", "", used_fallback
                ])
                total_warn += 1
                continue

            for pos, face in enumerate(faces):
                crop = crop_photo_box(img, face)
                data, kb, q, dim = compress_to_target(crop, target_kb)
                out_name = f"{seq}.jpg"
                with open(output_dir / out_name, "wb") as f:
                    f.write(data)
                writer.writerow([
                    out_name, scan_path.name, pos + 1, "OK",
                    face[0], face[1], face[2], face[3],
                    round(kb, 1), q, used_fallback
                ])
                seq += 1
                total_ok += 1

    print(f"Done. {total_ok} photos extracted, {total_warn} pages need manual review.")
    print(f"Manifest: {manifest_path}")
    if total_warn:
        print(f"Review these pages in: {review_dir}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True, help="Folder of scanned pages")
    ap.add_argument("--output", required=True, help="Folder to write numbered photos + manifest")
    ap.add_argument("--forms-per-page", type=int, default=2)
    ap.add_argument("--target-kb", type=int, default=25)
    ap.add_argument("--top-frac", type=float, default=0.15)
    ap.add_argument("--start-number", type=int, default=1)
    args = ap.parse_args()

    process(
        args.input, args.output, args.forms_per_page,
        args.target_kb, args.top_frac, args.start_number
    )


if __name__ == "__main__":
    main()
