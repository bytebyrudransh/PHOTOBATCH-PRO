# PhotoBatch Pro (Windows)

## Quick Start (Windows)

Double-click **`start.bat`** or run in PowerShell:
```powershell
.\start.ps1
```
This automatically closes any old Python tasks, frees the port, and launches the web app at `http://127.0.0.1:5000`.

---

## CLI Usage (Optional)

### 1. Extract, crop, compress

```cmd
python batch_process.py --input SCANS_FOLDER --output OUTPUT_FOLDER
```

Requires: opencv-python, pillow (`pip install opencv-python pillow`)

- Detects each photo, crops it, compresses to ~25KB (change with `--target-kb`)
- Outputs numbered files: 1.jpg, 2.jpg, 3.jpg... in page order, left-to-right per page
- Writes `manifest.csv` — every crop's source page, pixel box, and final size, for audit
- Any page that doesn't yield the expected photo count (default 2, set with
  `--forms-per-page`) is NOT guessed at — the whole page gets saved to
  `_needs_review/` and logged as a warning instead. Nothing gets silently
  mis-cropped or dropped.

**Before running on all 40:** run on 2-3 pages first and check the crops. If
faces are being missed or false-positived, adjust `--top-frac` (default 0.15
— the fraction of page height searched first for photos; only your form
template needs this tuned once, then it's fixed for the whole batch).

## 2. Rename using your own list

```
python3 rename_batch.py --photos OUTPUT_FOLDER --list names.txt
```

`names.txt` = one identifier per line (name, roll number, whatever — doesn't
matter, treated as plain text), in the same order as 1.jpg, 2.jpg...

- Refuses to run if the list length doesn't match the photo count (stops
  silent off-by-one mistakes)
- Never overwrites an existing file
- Writes `rename_log.csv` so every rename is traceable back to the original number
