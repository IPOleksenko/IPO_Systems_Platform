#!/usr/bin/env python3
"""
Publish compiled platform artifacts to a single rolling GitHub Release tag (`latest`).
Replaces existing assets in-place and removes obsolete assets so only one latest build is kept.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_RELEASE_DIR = BASE_DIR / ".release-artifacts"
DEFAULT_REPO = os.environ.get("GITHUB_REPOSITORY", "IPOleksenko/IPO_Systems_Platform")
DEFAULT_TAG = "latest"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def run(cmd: list[str], *, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=BASE_DIR,
        text=True,
        capture_output=capture,
        check=check,
    )


def get_release_assets(repo: str, tag: str) -> list[str] | None:
    res = run(
        ["gh", "release", "view", tag, "--repo", repo, "--json", "assets"],
        check=False,
        capture=True,
    )
    if res.returncode != 0:
        return None
    data = json.loads(res.stdout)
    return [asset["name"] for asset in data.get("assets", [])]


def build_release_notes(manifest_path: Path, commit_sha: str) -> str:
    lines = [
        "Latest compiled binaries and disk images for **IPO Systems Platform**.",
        "",
        f"Source commit: `{commit_sha}`",
    ]
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        build_date = manifest.get("build_date")
        if build_date:
            lines.append(f"Build date (UTC): `{build_date}`")
        artifacts = manifest.get("artifacts", [])
        if artifacts:
            lines.extend(
                [
                    "",
                    "SHA-256 checksums are computed automatically on each build and available via `SHA256SUMS.txt` or each asset's GitHub digest.",
                    "",
                    "| File | Size | SHA-256 |",
                    "| :--- | :--- | :--- |",
                ]
            )
            for item in artifacts:
                lines.append(f"| `{item['file']}` | {item['size_formatted']} | `{item['sha256']}` |")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Publish artifacts to a single rolling GitHub Release.")
    parser.add_argument("--repo", default=DEFAULT_REPO, help="Target GitHub repository (owner/name)")
    parser.add_argument("--tag", default=DEFAULT_TAG, help="Rolling release tag name")
    parser.add_argument("--dir", type=Path, default=DEFAULT_RELEASE_DIR, help="Directory with built release assets")
    args = parser.parse_args()

    release_dir = args.dir.resolve()
    if not release_dir.is_dir():
        print(f"Release artifacts directory not found: {release_dir}", file=sys.stderr)
        return 1

    manifest_path = release_dir / "manifest.json"
    if not manifest_path.is_file():
        print(f"Missing {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    asset_files = [release_dir / item["file"] for item in manifest.get("artifacts", [])]
    asset_files.append(manifest_path)

    sums_path = release_dir / "SHA256SUMS.txt"
    if not sums_path.is_file():
        sums_lines = [f"{sha256_file(p)}  {p.name}" for p in asset_files if p.name != manifest_path.name]
        sums_path.write_text("\n".join(sums_lines) + "\n", encoding="utf-8")
    asset_files.append(sums_path)

    missing = [str(p) for p in asset_files if not p.is_file() or p.stat().st_size == 0]
    if missing:
        print(f"Missing or empty release assets: {', '.join(missing)}", file=sys.stderr)
        return 1

    commit_sha = os.environ.get("GITHUB_SHA") or run(["git", "rev-parse", "HEAD"], capture=True).stdout.strip()
    print(f"[release] Moving rolling tag '{args.tag}' to {commit_sha[:12]} in {args.repo}")
    run(["git", "tag", "-f", args.tag, commit_sha])
    run(["git", "push", "--force", "origin", f"refs/tags/{args.tag}"])

    notes = build_release_notes(manifest_path, commit_sha)
    expected_names = {p.name for p in asset_files}

    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as notes_file:
        notes_file.write(notes)
        notes_path = Path(notes_file.name)

    try:
        existing_assets = get_release_assets(args.repo, args.tag)
        if existing_assets is None:
            print(f"[release] Creating release '{args.tag}'...")
            run(
                [
                    "gh",
                    "release",
                    "create",
                    args.tag,
                    *[str(p) for p in asset_files],
                    "--repo",
                    args.repo,
                    "--target",
                    commit_sha,
                    "--title",
                    "Latest Build",
                    "--notes-file",
                    str(notes_path),
                    "--latest",
                ]
            )
        else:
            print(f"[release] Updating release '{args.tag}' ({len(asset_files)} assets)...")
            run(
                [
                    "gh",
                    "release",
                    "edit",
                    args.tag,
                    "--repo",
                    args.repo,
                    "--target",
                    commit_sha,
                    "--title",
                    "Latest Build",
                    "--notes-file",
                    str(notes_path),
                    "--latest",
                ]
            )
            run(
                [
                    "gh",
                    "release",
                    "upload",
                    args.tag,
                    *[str(p) for p in asset_files],
                    "--repo",
                    args.repo,
                    "--clobber",
                ]
            )
            obsolete_assets = [name for name in existing_assets if name not in expected_names]
            for obsolete in obsolete_assets:
                print(f"[release] Removing obsolete asset: {obsolete}")
                run(["gh", "release", "delete-asset", args.tag, obsolete, "--repo", args.repo, "--yes"])
    finally:
        notes_path.unlink(missing_ok=True)

    print(f"✓ Published {len(asset_files)} assets to https://github.com/{args.repo}/releases/tag/{args.tag}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
