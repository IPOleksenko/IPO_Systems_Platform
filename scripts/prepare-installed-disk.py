#!/usr/bin/env python3
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from project_repositories import REPOSITORIES, ensure_repo


BASE_DIR = Path(__file__).resolve().parent.parent
SECTOR_SIZE = 512
EXPECTED_FILESYSTEM_LBA = 4096
DEFAULT_DISK_SIZE_BYTES = 512 * 1024 * 1024


def inspect_os_partition(os_bytes: bytes) -> tuple[int, int]:
    """Return (filesystem_lba, target_disk_bytes) from Protective MBR (0xEE) or Linux MBR (0x83)."""
    for index in range(4):
        entry = 0x1BE + index * 16
        status = os_bytes[entry]
        part_type = os_bytes[entry + 4]
        start = int.from_bytes(os_bytes[entry + 8:entry + 12], "little")
        sectors = int.from_bytes(os_bytes[entry + 12:entry + 16], "little")
        if part_type == 0xEE and start == 1:
            capacity = DEFAULT_DISK_SIZE_BYTES if sectors == 0 else (start + sectors) * SECTOR_SIZE
            if capacity < (EXPECTED_FILESYSTEM_LBA + 1) * SECTOR_SIZE:
                raise RuntimeError(f"IPO_OS Protective MBR declares too small capacity ({capacity} bytes).")
            return EXPECTED_FILESYSTEM_LBA, capacity
        if status == 0x80 and part_type == 0x83:
            if start != EXPECTED_FILESYSTEM_LBA or sectors == 0:
                raise RuntimeError(f"IPO_OS has an unsupported application partition at LBA {start}.")
            return start, (start + sectors) * SECTOR_SIZE
    raise RuntimeError("IPO_OS does not contain the expected Protective MBR (0xEE) or active IPO_FS (0x83) partition.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build a bootable IPO_OS disk with applications installed.")
    parser.add_argument("--output", type=Path, default=BASE_DIR / "public" / "emulator")
    parser.add_argument("--os-image", type=Path, default=BASE_DIR / "public" / "downloads" / "IPO_OS.bin")
    parser.add_argument("--application-manifest", type=Path, default=BASE_DIR / ".cache" / "applications.json")
    args = parser.parse_args()

    output = args.output.resolve()
    os_image = args.os_image.resolve()
    application_manifest = args.application_manifest.resolve()
    app_repo = ensure_repo("IPO_OS_Software", REPOSITORIES["IPO_OS_Software"])
    if not application_manifest.is_file():
        raise RuntimeError("Application verification manifest is missing; prepare applications before building disk-installed.img.")

    original_os = os_image.read_bytes()
    if len(original_os) < SECTOR_SIZE or original_os[510:512] != b"\x55\xAA":
        raise RuntimeError(f"{os_image} is not a bootable IPO_OS image.")

    filesystem_lba, partition_capacity = inspect_os_partition(original_os)

    output.mkdir(parents=True, exist_ok=True)
    installed_disk = output / "disk-installed.img"
    disk_editor = app_repo / "tools" / "disk_editor.py"
    loader = app_repo / "tools" / "load_applications.py"

    with tempfile.TemporaryDirectory(prefix="ipo-installed-disk-") as temp_dir:
        staged_disk = Path(temp_dir) / "disk-installed.img"
        shutil.copyfile(os_image, staged_disk)
        with staged_disk.open("r+b") as image:
            image.truncate(partition_capacity)

        fmt_result = subprocess.run(
            [
                sys.executable,
                str(disk_editor),
                "-i",
                str(staged_disk),
                "-s",
                str(filesystem_lba),
                "format",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if fmt_result.stdout:
            print(fmt_result.stdout, end="")
        if fmt_result.stderr:
            print(fmt_result.stderr, end="", file=sys.stderr)
        if fmt_result.returncode != 0:
            raise RuntimeError(f"disk_editor format exited with status {fmt_result.returncode}.")

        result = subprocess.run(
            [
                sys.executable,
                str(loader),
                "--disk",
                str(staged_disk),
                "--project-root",
                str(app_repo),
                "--start-lba",
                str(filesystem_lba),
                "--no-firefox",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.stdout:
            print(result.stdout, end="")
        if result.stderr:
            print(result.stderr, end="", file=sys.stderr)
        if result.returncode != 0:
            raise RuntimeError(f"IPO_OS_Software application loader exited with status {result.returncode}.")
        if "Warning putting" in result.stdout or "invalid dest path" in result.stdout:
            raise RuntimeError("IPO_OS_Software reported one or more files that it could not install.")

        shutil.copyfile(staged_disk, installed_disk)

        boot_region_size = min(len(original_os), filesystem_lba * SECTOR_SIZE)
        with installed_disk.open("rb") as image:
            if image.read(boot_region_size) != original_os[:boot_region_size]:
                raise RuntimeError("Application installation changed the IPO_OS boot region before its filesystem partition.")
        if installed_disk.stat().st_size != partition_capacity:
            raise RuntimeError("disk-installed.img does not match the disk capacity declared by the IPO_OS MBR.")

        sys.path.insert(0, str(app_repo / "tools"))
        from disk_editor import DiskImage

        package = json.loads(application_manifest.read_text(encoding="utf-8"))
        if not package.get("files"):
            raise RuntimeError("Application verification manifest contains no files.")
        disk = DiskImage(str(staged_disk), start_lba=filesystem_lba)
        try:
            for asset in package.get("files", []):
                source_relative = Path(asset["source"])
                if source_relative.is_absolute() or ".." in source_relative.parts:
                    raise RuntimeError(f"Application manifest contains an invalid source path: {asset['source']}.")
                source = (app_repo / source_relative).resolve()
                if not source.is_relative_to(app_repo.resolve()):
                    raise RuntimeError(f"Application manifest source escapes the repository: {asset['source']}.")
                expected = source.read_bytes()
                if len(expected) != asset["size"] or hashlib.sha256(expected).hexdigest() != asset["sha256"]:
                    raise RuntimeError(f"Application source changed after manifest generation: {asset['source']}.")
                actual = disk.cat(asset["path"])
                if actual != expected:
                    raise RuntimeError(f"Installed disk content does not match {asset['path']}.")
        finally:
            disk.close()

    print(
        f"[applications] Verified bootable disk-installed.img: "
        f"{installed_disk.stat().st_size} bytes, {len(package['files'])} application/support files."
    )


if __name__ == "__main__":
    main()
