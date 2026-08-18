#!/usr/bin/env python3
"""
Rename sequentially-numbered photos (1.jpg, 2.jpg, ...) using a plain text
list you provide - one identifier per line, in the same order as the numbers.
Works whether each line is a roll number, a name, a long ID number, Hindi or
English - it's treated as an opaque string and just used as-is. No OCR, no
LLM, no guessing: line 1 -> file 1, line 2 -> file 2, etc.

Usage:
    python3 rename_batch.py --photos OUTPUT_DIR --list names.txt

names.txt example (one identifier per line, blank lines are skipped):
    Ayush
    Shivanshu
    4758
    123456858451

Safety:
    - Refuses to run if the list length doesn't match the photo count
      (prevents silent off-by-one misassignment).
    - Never overwrites: if a target name already exists, that line is
      skipped and reported instead of clobbering data.
    - Writes rename_log.csv so every rename is auditable afterwards.
"""

import argparse
import csv
import re
import sys
from pathlib import Path


def sanitize(name: str) -> str:
    """Keep the identifier filesystem-safe without mangling Hindi/English text."""
    name = name.strip()
    # replace characters that are illegal or awkward in filenames
    name = re.sub(r'[\\/:*?"<>|]', "_", name)
    name = re.sub(r"\s+", "_", name)
    return name


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--photos", required=True, help="Folder containing 1.jpg, 2.jpg, ...")
    ap.add_argument("--list", required=True, help="Text file, one identifier per line")
    ap.add_argument("--start-number", type=int, default=1, help="Sequence number the list starts at")
    ap.add_argument("--ext", default=".jpg", help="Photo file extension (default: .jpg)")
    args = ap.parse_args()

    photos_dir = Path(args.photos)
    list_path = Path(args.list)

    identifiers = [
        line.strip() for line in list_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    expected_files = [photos_dir / f"{args.start_number + i}{args.ext}" for i in range(len(identifiers))]
    missing = [f.name for f in expected_files if not f.exists()]
    if missing:
        print(f"ERROR: {len(missing)} expected photo(s) not found, e.g. {missing[:5]}", file=sys.stderr)
        print("Refusing to rename anything until the list length matches the photo count.", file=sys.stderr)
        sys.exit(1)

    # also check there isn't a numbered file left over beyond the list (silent drop check)
    all_numbered = sorted(
        int(p.stem) for p in photos_dir.glob(f"*{args.ext}") if p.stem.isdigit()
    )
    covered = set(range(args.start_number, args.start_number + len(identifiers)))
    leftover = [n for n in all_numbered if n not in covered]
    if leftover:
        print(f"WARNING: {len(leftover)} numbered photo(s) exist beyond your list and won't be renamed: {leftover}", file=sys.stderr)
        proceed = input("Continue anyway? [y/N] ").strip().lower()
        if proceed != "y":
            sys.exit(1)

    log_path = photos_dir / "rename_log.csv"
    done, skipped = 0, 0
    with open(log_path, "w", newline="", encoding="utf-8") as lf:
        writer = csv.writer(lf)
        writer.writerow(["original_file", "identifier", "new_file", "status"])

        for i, ident in enumerate(identifiers):
            src = expected_files[i]
            safe_name = sanitize(ident)
            dst = photos_dir / f"{safe_name}{args.ext}"

            if dst.exists() and dst != src:
                writer.writerow([src.name, ident, dst.name, "SKIPPED_target_exists"])
                skipped += 1
                continue

            src.rename(dst)
            writer.writerow([src.name, ident, dst.name, "OK"])
            done += 1

    print(f"Renamed {done} photo(s), skipped {skipped} (see {log_path.name}).")


if __name__ == "__main__":
    main()
