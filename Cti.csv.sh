#!/usr/bin/env bash
set -euo pipefail

exec python3 - "$@" <<'PY'
import argparse
import csv
import io
import json
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(
        description="Inspect CTI CSV data with optional debug diagnostics."
    )
    parser.add_argument("csv_file", nargs="?", default="CTI.csv")
    parser.add_argument(
        "--mode",
        choices=("validate", "rows", "summary", "all"),
        default="all",
        help="Select output: validation, JSON rows, summary, or all (default).",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Write parsing diagnostics to stderr.",
    )
    args = parser.parse_args()
    path = Path(args.csv_file)

    try:
        raw = path.read_bytes()
        text = raw.decode("utf-8-sig")
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        headers = next(reader, None)
        if headers is None:
            raise ValueError("CSV file is empty")
        if not headers or any(not header.strip() for header in headers):
            raise ValueError("CSV headers must be non-empty")
        if len(set(headers)) != len(headers):
            raise ValueError("CSV headers must be unique")

        rows = []
        for line_number, values in enumerate(reader, start=2):
            if len(values) != len(headers):
                raise ValueError(
                    f"line {line_number} has {len(values)} fields; "
                    f"expected {len(headers)}"
                )
            rows.append(dict(zip(headers, values)))
    except (OSError, UnicodeDecodeError, csv.Error, ValueError) as error:
        print(f"CSV inspection failed: {error}", file=sys.stderr)
        return 1

    if args.debug:
        print(
            f"debug: file={path} bytes={len(raw)} columns={len(headers)} "
            f"data_rows={len(rows)}",
            file=sys.stderr,
        )

    if args.mode in ("validate", "all"):
        print(f"Valid CSV: {path}")
        print(f"Columns: {len(headers)}")
        print(f"Data rows: {len(rows)}")

    if args.mode in ("rows", "all"):
        for row in rows:
            print(json.dumps(row, ensure_ascii=False))

    if args.mode in ("summary", "all"):
        print(
            json.dumps(
                {"file": str(path), "columns": headers, "data_rows": len(rows)},
                ensure_ascii=False,
                indent=2,
            )
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
PY
