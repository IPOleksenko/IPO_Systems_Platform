#!/usr/bin/env python3
"""
IPO Systems Platform — Artifact Build & Packaging Pipeline
Clones, builds, and packages binaries for IPO_BIOS, IPO_Boot_Firmware, IPO_OS, and IPO_OS_Software.
Compiles and stages release binaries in .release-artifacts/ for GitHub Releases,
and places browser emulator/compiler assets in public/emulator/ and public/boot-firmware-kit/.
"""

import argparse
import bz2
import concurrent.futures
import datetime
import gzip
import hashlib
import json
import lzma
import os
import shutil
import subprocess
import sys
import tempfile
import tarfile
import zipfile
from pathlib import Path

from project_repositories import REPOSITORIES, ensure_repo

BASE_DIR = Path(__file__).resolve().parent.parent
RELEASE_DIR = BASE_DIR / ".release-artifacts"
LEGACY_DOWNLOADS_DIR = BASE_DIR / "public" / "downloads"

STANDARD_BOOT_FIRMWARE_SIZES = [
    ("128KiB", "128k", "128 KiB"),
    ("256KiB", "256k", "256 KiB"),
    ("512KiB", "512k", "512 KiB"),
    ("1MiB", "1m", "1 MiB"),
    ("2MiB", "2m", "2 MiB"),
    ("4MiB", "4m", "4 MiB"),
    ("8MiB", "8m", "8 MiB"),
    ("16MiB", "16m", "16 MiB"),
]
RETIRED_BOOT_FIRMWARE_SIZES = ["64k", "32m", "64m", "128m"]
ARCHIVE_FORMATS = ["zip", "tar.gz", "tar.bz2", "tar.xz"]
BOOT_FIRMWARE_KIT_DIR = BASE_DIR / "public" / "boot-firmware-kit"
EXPECTED_BOOT_FIRMWARE_KIT_FILES = [
    "manifest.json",
    "romstage-reloc.elf",
    "init.bin",
    "reset.bin",
    "payload.bin",
]
EXPECTED_ARTIFACTS = [
    *[f"ipo-system-bundle.{extension}" for extension in ARCHIVE_FORMATS],
    "IPO_OS.bin",
    "disk.img",
    "disk-installed.img",
    "disk-clean.img",
    *[f"applications.{extension}" for extension in ARCHIVE_FORMATS],
    *[
        f"ipo-boot-firmware{'' if size == '4m' else f'-{size}'}.bin"
        for _, size, _ in STANDARD_BOOT_FIRMWARE_SIZES
    ],
    "bios.bin",
]


def sha256_file(filepath: Path) -> str:
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()


def write_tar_from_zip(source_path: Path, raw_tar_path: Path) -> None:
    """Extract members from a ZIP archive once into a staging uncompressed TAR file."""
    with zipfile.ZipFile(source_path) as source, tarfile.open(raw_tar_path, "w") as archive:
        for member in source.infolist():
            info = tarfile.TarInfo(member.filename)
            info.size = member.file_size
            info.mode = (member.external_attr >> 16) & 0xFFFF or 0o644
            info.mtime = datetime.datetime(*member.date_time, tzinfo=datetime.timezone.utc).timestamp()
            if member.is_dir():
                info.type = tarfile.DIRTYPE
                info.size = 0
                archive.addfile(info)
            else:
                with source.open(member) as content:
                    archive.addfile(info, content)


def compress_tar_variant(raw_tar_path: Path, destination_path: Path, compression: str) -> None:
    """Compress a staged TAR archive using native multi-core tools when available."""
    tool_cmds = {
        "gz": (["pigz", "-c"], ["gzip", "-c"]),
        "bz2": (["pbzip2", "-c"], ["bzip2", "-c"]),
        "xz": (["xz", "-T0", "-c"],),
    }
    for cmd_base in tool_cmds.get(compression, ()):
        exe = shutil.which(cmd_base[0])
        if exe:
            with destination_path.open("wb") as out_file:
                res = subprocess.run([exe, *cmd_base[1:], str(raw_tar_path)], stdout=out_file, check=False)
            if res.returncode == 0:
                return

    openers = {"gz": gzip.open, "bz2": bz2.open, "xz": lzma.open}
    with raw_tar_path.open("rb") as src_file, openers[compression](destination_path, "wb") as dst_file:
        shutil.copyfileobj(src_file, dst_file, length=1024 * 1024)


def add_tar_archive_variants(
    source_path: Path,
    artifact: dict,
    manifest_entries: list,
    archive_group: str | None = None,
    extra_metadata: dict | None = None,
) -> None:
    """Stage TAR compression in /tmp so 9P/networked mounts avoid random-write overhead."""
    variants = [
        ("tar.gz", "gz", "TAR.GZ"),
        ("tar.bz2", "bz2", "TAR.BZ2"),
        ("tar.xz", "xz", "TAR.XZ"),
    ]
    archive_group = archive_group or artifact["id"]
    artifact["archive_group"] = archive_group
    artifact["archive_format"] = "ZIP"
    if extra_metadata:
        artifact.update(extra_metadata)

    with tempfile.TemporaryDirectory(prefix="ipo-tar-stage-") as stage_dir:
        stage_path = Path(stage_dir)
        raw_tar = stage_path / f"{source_path.stem}.tar"
        write_tar_from_zip(source_path, raw_tar)

        def build_variant(extension: str, compression: str, label: str) -> tuple[str, str, str, Path]:
            staged_out = stage_path / f"{source_path.stem}.{extension}"
            compress_tar_variant(raw_tar, staged_out, compression)
            destination = RELEASE_DIR / f"{source_path.stem}.{extension}"
            shutil.copyfile(staged_out, destination)
            return extension, compression, label, destination

        with concurrent.futures.ThreadPoolExecutor(max_workers=len(variants)) as pool:
            futures = [pool.submit(build_variant, ext, comp, lbl) for ext, comp, lbl in variants]
            built = [f.result() for f in futures]

    for extension, _compression, label, destination in built:
        variant = artifact.copy()
        variant.update({
            "id": f"{artifact['id']}-{extension.replace('.', '-')}",
            "file": destination.name,
            "archive_group": archive_group,
            "archive_format": label,
            "size_bytes": destination.stat().st_size,
            "size_formatted": format_size(destination.stat().st_size),
            "sha256": sha256_file(destination),
        })
        if extra_metadata:
            variant.update(extra_metadata)
        variant.pop("featured", None)
        manifest_entries.append(variant)


def rebuild_romstage(repo_dir: Path, flash_size: str) -> Path:
    """Force re-linking Flash-XIP romstage at 4 GiB - flash_size."""
    bin_dir = repo_dir / "build" / ".bin"
    for artifact in (bin_dir / "romstage.elf", bin_dir / "romstage.bin"):
        artifact.unlink(missing_ok=True)
    subprocess.run(
        ["make", f"FLASH_SIZE={flash_size}", "build/.bin/romstage.bin"],
        cwd=repo_dir,
        check=True,
    )
    return bin_dir / "romstage.bin"


def build_boot_firmware_binaries(boot_firmware: dict, manifest_entries: list) -> None:
    repo_dir = boot_firmware["repo_dir"]
    with tempfile.TemporaryDirectory(prefix="ipo-boot-firmware-") as temp_dir:
        temp_path = Path(temp_dir)
        build_rom_script = boot_firmware["build_rom_script"]

        for flash_size, size_slug, size_label in STANDARD_BOOT_FIRMWARE_SIZES:
            binary_name = f"ipo-boot-firmware{'' if size_slug == '4m' else f'-{size_slug}'}.bin"
            binary_path = RELEASE_DIR / binary_name
            raw_path = temp_path / f"boot_firmware-{size_slug}.bin"
            romstage_bin = rebuild_romstage(repo_dir, flash_size)
            subprocess.run(
                [
                    sys.executable,
                    str(build_rom_script),
                    flash_size,
                    str(boot_firmware["init_bin"]),
                    str(boot_firmware["reset_bin"]),
                    str(raw_path),
                    "--romstage",
                    str(romstage_bin),
                ],
                check=True,
            )
            rom_bytes = raw_path.read_bytes()
            if rom_bytes[-65536:-8192] != b"\xFF" * 57344 or b"IPO_BIOS\x00\x00\x00\x00" in rom_bytes[:-8192]:
                raise RuntimeError(f"Standalone {binary_name} unexpectedly contains an embedded BIOS payload")
            rom_size_bytes = len(rom_bytes)
            shutil.copy2(raw_path, binary_path)

            artifact = {
                "id": f"ipo-boot-firmware-{size_slug}",
                "file": binary_name,
                "name": f"IPO_Boot_Firmware ({size_label})",
                "category": "boot_firmware",
                "description": f"IPO_Boot_Firmware image sized for a {size_label} flash chip.",
                "download_group": "ipo-boot-firmware",
                "rom_size": size_label,
                "rom_size_bytes": rom_size_bytes,
                "size_bytes": rom_size_bytes,
                "size_formatted": format_size(rom_size_bytes),
                "sha256": sha256_file(binary_path),
            }
            manifest_entries.append(artifact)

        # Restore default 4MiB romstage build
        rebuild_romstage(repo_dir, "4MiB")


def build_romstage_reloc_elf(repo_dir: Path) -> tuple[Path, int]:
    """Build a relocatable ELF32 (--emit-relocs) for client-side Boot Firmware linking."""
    romstage_base = 0x100000000 - (4 * 1024 * 1024)  # 0xFFC00000
    rebuild_romstage(repo_dir, "4MiB")
    bin_dir = repo_dir / "build" / ".bin"
    reloc_elf = bin_dir / "romstage-reloc.elf"
    subprocess.run(
        [
            "ld",
            "-m",
            "elf_i386",
            "--oformat",
            "elf32-i386",
            "-q",
            "-T",
            str(repo_dir / "src" / "romstage.ld"),
            "--defsym",
            f"ROMSTAGE_BASE={hex(romstage_base)}",
            "-nostdlib",
            "-o",
            str(reloc_elf),
            str(bin_dir / "romstage_entry.o"),
            str(bin_dir / "romstage.o"),
            str(bin_dir / "romstage_mrc.o"),
        ],
        cwd=repo_dir,
        check=True,
    )
    return reloc_elf, romstage_base


def build_boot_firmware_kit(boot_firmware: dict) -> None:
    """Export pre-assembled Boot Firmware components & relocatable ELF32 for browser builds."""
    repo_dir = boot_firmware["repo_dir"]
    subprocess.run(
        ["make", "FLASH_SIZE=4MiB", "build/.bin/payload.bin"],
        cwd=repo_dir,
        check=True,
    )
    payload_bin = boot_firmware["payload_bin"]
    reloc_elf, romstage_base = build_romstage_reloc_elf(repo_dir)

    BOOT_FIRMWARE_KIT_DIR.mkdir(parents=True, exist_ok=True)
    files_to_copy = {
        "romstage-reloc.elf": reloc_elf,
        "init.bin": boot_firmware["init_bin"],
        "reset.bin": boot_firmware["reset_bin"],
        "payload.bin": payload_bin,
    }
    copied_meta = {}
    for name, src_path in files_to_copy.items():
        if not src_path.exists() or src_path.stat().st_size == 0:
            raise RuntimeError(f"Missing boot-firmware-kit component: {src_path}")
        dest_path = BOOT_FIRMWARE_KIT_DIR / name
        shutil.copy2(src_path, dest_path)
        copied_meta[name] = {
            "size": dest_path.stat().st_size,
            "sha256": sha256_file(dest_path),
        }

    kit_manifest = {
        "version": 2,
        "romstage_base": romstage_base,
        "romstage_base_hex": f"0x{romstage_base:08X}",
        "romstage_bin_size": boot_firmware["romstage_bin"].stat().st_size,
        "files": copied_meta,
        "limits": {
            "min_with_romstage": 131072,
            "min_standalone": 65536,
            "max_browser_bytes": 134217728,
            "align_bytes": 16,
            "standalone_payload_max": 57344,
        },
    }
    (BOOT_FIRMWARE_KIT_DIR / "manifest.json").write_text(
        json.dumps(kit_manifest, indent=2) + "\n", encoding="utf-8"
    )
    print(f"✓ Browser compiler kit ready in {BOOT_FIRMWARE_KIT_DIR.relative_to(BASE_DIR)}/")


def format_size(bytes_num: int) -> str:
    for unit in ["B", "KB", "MB", "GB"]:
        if bytes_num < 1024.0:
            return f"{bytes_num:.1f} {unit}" if unit != "B" else f"{bytes_num} B"
        bytes_num /= 1024.0
    return f"{bytes_num:.1f} TB"


def artifacts_exist() -> bool:
    manifest_path = RELEASE_DIR / "manifest.json"
    if not manifest_path.exists():
        return False
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest_files = {artifact["file"] for artifact in manifest.get("artifacts", [])}
        if any(artifact.get("id") == "ipo-software-source" for artifact in manifest.get("artifacts", [])):
            return False
    except (OSError, json.JSONDecodeError, KeyError, TypeError):
        return False
    expected_boot_firmware_files = {filename for filename in EXPECTED_ARTIFACTS if filename.startswith("ipo-boot-firmware")}
    manifest_boot_firmware_files = {filename for filename in manifest_files if filename.startswith("ipo-boot-firmware")}
    if manifest_boot_firmware_files != expected_boot_firmware_files:
        return False
    for filename in EXPECTED_ARTIFACTS:
        target = RELEASE_DIR / filename
        if filename not in manifest_files or not target.exists() or target.stat().st_size == 0:
            return False
        if filename.startswith("ipo-boot-firmware") and filename.endswith(".bin"):
            fw_bytes = target.read_bytes()
            if len(fw_bytes) < 65536 or fw_bytes[-65536:-8192] != b"\xFF" * 57344 or b"IPO_BIOS\x00\x00\x00\x00" in fw_bytes[:-8192]:
                return False
    boot_firmware_path = BASE_DIR / "public" / "emulator" / "ipo-boot-firmware-1m.bin"
    bios_path = BASE_DIR / "public" / "emulator" / "ipo-bios.bin"
    if not boot_firmware_path.exists() or boot_firmware_path.stat().st_size != 1024 * 1024:
        return False
    if not bios_path.exists() or bios_path.stat().st_size != 256 * 1024:
        return False
    boot_firmware = boot_firmware_path.read_bytes()
    bios = bios_path.read_bytes()
    if boot_firmware_path.read_bytes()[0xF0000:0xF0012] != b"IPO_Boot_Firmware\x00" and boot_firmware_path.read_bytes()[0xF0000:0xFE000] != b"\xFF" * 0xE000:
        return False
    if boot_firmware[0xFFFF0:0xFFFF5] != b"\xEA\x00\xE0\x00\xF0":
        return False
    if bios[0x30000:0x3000C] != b"IPO_BIOS\x00\x00\x00\x00":
        return False
    for kit_file in EXPECTED_BOOT_FIRMWARE_KIT_FILES:
        kit_path = BOOT_FIRMWARE_KIT_DIR / kit_file
        if not kit_path.exists() or kit_path.stat().st_size == 0:
            return False
    return True


def build_emulator_roms(bios: dict, boot_firmware: dict) -> None:
    emulator_dir = BASE_DIR / "public" / "emulator"
    emulator_dir.mkdir(parents=True, exist_ok=True)
    boot_firmware_path = emulator_dir / "ipo-boot-firmware-1m.bin"
    bios_path = emulator_dir / "ipo-bios.bin"
    repo_dir = boot_firmware["repo_dir"]
    romstage_bin = rebuild_romstage(repo_dir, "1MiB")
    subprocess.run(
        [
            sys.executable,
            str(boot_firmware["build_rom_script"]),
            "1MiB",
            str(boot_firmware["init_bin"]),
            str(boot_firmware["reset_bin"]),
            str(boot_firmware_path),
            "--romstage",
            str(romstage_bin),
            "--payload",
            str(boot_firmware["payload_bin"]),
        ],
        check=True,
    )
    shutil.copy2(bios["bin"], bios_path)
    bfw_bytes = boot_firmware_path.read_bytes()
    if len(bfw_bytes) != 1024 * 1024:
        raise RuntimeError("IPO_Boot_Firmware image must be exactly 1 MiB")
    if bfw_bytes[0xF0000:0xF0012] != b"IPO_Boot_Firmware\x00" or b"IPO_BIOS\x00\x00\x00\x00" in bfw_bytes[:-8192]:
        raise RuntimeError("IPO_Boot_Firmware image missing diagnostic payload or contains unexpected data")
    if bfw_bytes[0xFFFF0:0xFFFF5] != b"\xEA\x00\xE0\x00\xF0":
        raise RuntimeError("Standalone IPO_Boot_Firmware reset vector does not target F000:E000")
    if bios_path.stat().st_size != 256 * 1024:
        raise RuntimeError("Standalone IPO_BIOS ROM image must be exactly 256 KiB")
    print(f"✓ Separate emulator ROMs ready: {boot_firmware_path.name} and {bios_path.name}")


def build_bios(repo_dir: Path, force_rebuild: bool = False) -> dict:
    fw_payload = repo_dir / "build" / ".bin" / "bios.bin"
    fw_bin = repo_dir / "build" / "bios.bin"

    if force_rebuild or not fw_payload.exists() or not fw_bin.exists():
        print("\n--- Building IPO_BIOS ---")
        subprocess.run(["make", "clean"], cwd=repo_dir, check=True)
        subprocess.run(["make"], cwd=repo_dir, check=True)
        fw_payload = repo_dir / "build" / ".bin" / "bios.bin"
        fw_bin = repo_dir / "build" / "bios.bin"

    if not fw_payload.exists() or not fw_bin.exists():
        raise RuntimeError("IPO_BIOS build did not produce bios.bin")

    print(f"✓ IPO_BIOS ready: {fw_bin.name} ({fw_bin.stat().st_size} bytes)")
    return {"bin": fw_bin, "payload": fw_payload, "rom": fw_bin}


def build_boot_firmware(repo_dir: Path, force_rebuild: bool = False) -> dict:
    boot_firmware_bin = repo_dir / "build" / "boot_firmware.bin"
    init_bin = repo_dir / "build" / ".bin" / "init.bin"
    reset_bin = repo_dir / "build" / ".bin" / "reset.bin"
    romstage_bin = repo_dir / "build" / ".bin" / "romstage.bin"
    payload_bin = repo_dir / "build" / ".bin" / "payload.bin"
    build_rom_script = repo_dir / "tools" / "build_rom.py"

    if force_rebuild or not boot_firmware_bin.exists() or not init_bin.exists() or not reset_bin.exists() or not romstage_bin.exists() or not payload_bin.exists():
        print("\n--- Building IPO_Boot_Firmware ---")
        subprocess.run(["make", "clean"], cwd=repo_dir, check=True)
        subprocess.run(
            ["make", "FLASH_SIZE=4MiB", "EMPTY_SLOT=1", "boot_firmware", "build/.bin/payload.bin"],
            cwd=repo_dir,
            check=True,
        )

    if not boot_firmware_bin.exists():
        raise RuntimeError("IPO_Boot_Firmware build did not produce boot_firmware.bin")

    print(f"✓ IPO_Boot_Firmware ready: {boot_firmware_bin.name} ({boot_firmware_bin.stat().st_size} bytes)")
    return {
        "repo_dir": repo_dir,
        "bin": boot_firmware_bin,
        "init_bin": init_bin,
        "reset_bin": reset_bin,
        "romstage_bin": romstage_bin,
        "payload_bin": payload_bin,
        "build_rom_script": build_rom_script,
    }


def build_os(repo_dir: Path, force_rebuild: bool = False) -> dict:
    os_bin = repo_dir / "build" / "IPO_OS.bin"

    if force_rebuild or not os_bin.exists():
        print("\n--- Building IPO_OS (Kernel & Boot Binary) ---")
        subprocess.run(["make", "clean"], cwd=repo_dir, check=True)
        cmd = ["make", f"-j{os.cpu_count() or 4}", "lib", "kernel", "boot", "image"]
        subprocess.run(cmd, cwd=repo_dir, check=True)

    if not os_bin.exists():
        raise RuntimeError("IPO_OS build did not produce IPO_OS.bin")

    print(f"✓ IPO_OS ready: {os_bin.name} ({os_bin.stat().st_size} bytes)")
    return {"os_img": os_bin}


def build_software(repo_dir: Path, os_bin: Path | None = None) -> dict:
    print("\n--- Building IPO_OS_Software (Applications, Libraries, Toolchain & Disks) ---")
    build_dir = repo_dir / "build"

    def verify_ipo_fs(image_path: Path) -> None:
        with image_path.open("rb") as image:
            image.seek(4096 * 512)
            if image.read(6) != b"IPO_FS":
                raise RuntimeError(f"{image_path.name} does not contain an IPO_FS filesystem at LBA 4096.")

    def disk_directory_entries(image_path: Path, directory: str) -> set[str]:
        result = subprocess.run(
            [
                sys.executable,
                str(repo_dir / "tools" / "disk_editor.py"),
                "-i",
                str(image_path),
                "-s",
                "4096",
                "ls",
                directory,
            ],
            cwd=repo_dir,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError(f"Could not validate {image_path.name}: {result.stderr.strip()}")
        return {entry.strip().rstrip("/") for entry in result.stdout.splitlines()} - {".", ".."}

    build_dir.mkdir(parents=True, exist_ok=True)
    disk_blank = build_dir / "disk.img"
    if disk_blank.exists():
        disk_blank.unlink()
    with disk_blank.open("wb") as disk:
        disk.truncate(512 * 1024 * 1024)

    if os.name == "nt":
        prebuilt_dir = RELEASE_DIR if (RELEASE_DIR / "disk-installed.img").is_file() else LEGACY_DOWNLOADS_DIR
        disk_installed = prebuilt_dir / "disk-installed.img"
        disk_clean = prebuilt_dir / "disk-clean.img"
        applications_zip = prebuilt_dir / "applications.zip"
        if all(path.is_file() for path in (disk_installed, disk_clean, applications_zip)):
            expected_disk_size = 512 * 1024 * 1024
            if disk_installed.stat().st_size != expected_disk_size or disk_clean.stat().st_size != expected_disk_size:
                raise RuntimeError("Pre-built IPO_OS_Software disks must both be exactly 512 MiB.")
            verify_ipo_fs(disk_installed)
            verify_ipo_fs(disk_clean)
            with zipfile.ZipFile(applications_zip) as archive:
                members = archive.namelist()
                if archive.testzip() is not None or not any(
                    name.startswith("applications/") for name in members
                ):
                    raise RuntimeError("Pre-built applications.zip is invalid or contains no application binaries.")
            print("[IPO_OS_Software] Reusing validated pre-built downloads; the disk tooling cannot write Windows paths.")
            return {
                "disk_blank": disk_blank,
                "disk_installed": disk_installed,
                "disk_clean": disk_clean,
                "applications_zip": applications_zip,
            }

    make_command = shutil.which("make")
    if make_command:
        sense_marker = repo_dir / "third_party" / "SENSE-The-Game" / "app" / "src" / "main" / "cpp" / "main.cpp"
        make_targets = (
            ["all"]
            if sense_marker.is_file()
            else ["lib", "drivers", "applications", "toolchain", "font-databases", "icons"]
        )
        subprocess.run([make_command, f"-j{os.cpu_count() or 4}", *make_targets], cwd=repo_dir, check=True)
    else:
        apps_build = build_dir / "applications"
        toolchain_build = build_dir / "toolchain"
        has_compiled_apps = apps_build.exists() and any(apps_build.rglob("*.bin"))
        has_compiled_toolchain = toolchain_build.exists() and any(toolchain_build.rglob("*.elf"))
        if not (has_compiled_apps and has_compiled_toolchain):
            raise RuntimeError("GNU Make is required to build IPO_OS_Software applications and toolchain.")
        print("[IPO_OS_Software] GNU Make is unavailable; using existing compiled application and toolchain outputs.")

    disk_installed = build_dir / "disk-installed.img"
    disk_clean = build_dir / "disk-clean.img"
    applications_zip = build_dir / "applications.zip"

    with tempfile.TemporaryDirectory(prefix="ipo-sw-disks-") as temp_dir:
        temp_path = Path(temp_dir)
        staged_installed = temp_path / "disk-installed.img"
        staged_clean = temp_path / "disk-clean.img"

        print("[IPO_OS_Software] Populating IPO_FS disk with applications (disk-installed.img)...")
        if os_bin and os_bin.is_file():
            shutil.copyfile(os_bin, staged_installed)
            with staged_installed.open("r+b") as disk:
                disk.truncate(512 * 1024 * 1024)
        else:
            with staged_installed.open("wb") as disk:
                disk.truncate(512 * 1024 * 1024)
        subprocess.run(
            [
                sys.executable,
                str(repo_dir / "tools" / "disk_editor.py"),
                "-i",
                str(staged_installed),
                "-s",
                "4096",
                "format",
            ],
            cwd=repo_dir,
            check=True,
        )
        subprocess.run(
            [
                sys.executable,
                str(repo_dir / "tools" / "load_applications.py"),
                "--disk",
                str(staged_installed),
                "--start-lba",
                "4096",
                "--no-firefox",
            ],
            cwd=repo_dir,
            check=True,
        )

        print("[IPO_OS_Software] Creating clean 512 MiB IPO_FS disk (disk-clean.img)...")
        with staged_clean.open("wb") as disk:
            disk.truncate(512 * 1024 * 1024)
        subprocess.run(
            [
                sys.executable,
                str(repo_dir / "tools" / "disk_editor.py"),
                "-i",
                str(staged_clean),
                "-s",
                "4096",
                "format",
            ],
            cwd=repo_dir,
            check=True,
        )

        if disk_installed.exists():
            disk_installed.unlink()
        if disk_clean.exists():
            disk_clean.unlink()
        shutil.copyfile(staged_installed, disk_installed)
        shutil.copyfile(staged_clean, disk_clean)

    if not disk_installed.exists() or disk_installed.stat().st_size == 0:
        raise RuntimeError("IPO_OS_Software build did not produce disk-installed.img")
    if not disk_clean.exists() or disk_clean.stat().st_size == 0:
        raise RuntimeError("IPO_OS_Software build did not produce disk-clean.img")
    verify_ipo_fs(disk_installed)
    verify_ipo_fs(disk_clean)
    if not disk_directory_entries(disk_installed, "/applications"):
        raise RuntimeError("disk-installed.img has no applications in its IPO_FS /applications directory.")
    for required_sys_dir in ("/drivers", "/system/icons", "/system/layouts", "/system/meta"):
        if not disk_directory_entries(disk_installed, required_sys_dir):
            raise RuntimeError(f"disk-installed.img has no files in its IPO_FS {required_sys_dir} directory.")

    if applications_zip.exists():
        applications_zip.unlink()
    print("[IPO_OS_Software] Packaging compiled applications and SDK artifacts...")
    with tempfile.TemporaryDirectory(prefix="ipo-apps-zip-") as zip_stage:
        staged_applications_zip = Path(zip_stage) / "applications.zip"
        with zipfile.ZipFile(staged_applications_zip, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            written_members = set()

            def add_file(file: Path, archive_name: str) -> None:
                if archive_name not in written_members:
                    archive.write(file, arcname=archive_name)
                    written_members.add(archive_name)

            apps_build = build_dir / "applications"
            if apps_build.exists():
                for file in sorted(apps_build.rglob("*")):
                    if file.is_file() and file.suffix in {".bin", ".wad"}:
                        name = file.stem if file.suffix == ".bin" else file.name
                        add_file(file, f"applications/{name}")

            kmods_build = build_dir / "kmods"
            if kmods_build.is_dir():
                for file in sorted(kmods_build.iterdir()):
                    if file.is_file() and ("." not in file.name or file.suffix == ".kmd"):
                        add_file(file, f"kmods/{file.name}")

            drivers_build = build_dir / "drivers"
            if drivers_build.is_dir():
                for file in sorted(drivers_build.iterdir()):
                    if file.is_file() and ("." not in file.name or file.suffix == ".kmd"):
                        add_file(file, f"drivers/{file.name}")

            doom_wad = repo_dir / "applications" / "doom" / "doom1.wad"
            if doom_wad.exists():
                add_file(doom_wad, "applications/doom1.wad")

            data_dir = repo_dir / "data"
            if data_dir.is_dir():
                for file in sorted(data_dir.rglob("*")):
                    if file.is_file():
                        add_file(file, f"data/{file.relative_to(data_dir).as_posix()}")

            for directory, suffixes, archive_root in [
                (build_dir / "toolchain", {".elf"}, "toolchain"),
                (build_dir / "lib", {".a", ".o", ".ld"}, "lib"),
            ]:
                if directory.exists():
                    for file in sorted(directory.rglob("*")):
                        if file.is_file() and file.suffix in suffixes:
                            add_file(file, f"{archive_root}/{file.name}")

            linker_script = repo_dir / "lib" / "linker.ld"
            if linker_script.exists():
                add_file(linker_script, "lib/linker.ld")

            autorun = repo_dir / "assets" / "autorun"
            if autorun.is_file():
                add_file(autorun, "autorun")

            app_meta_dir = repo_dir / "assets" / "app_meta"
            if app_meta_dir.is_dir():
                for file in sorted(app_meta_dir.glob("*.meta")):
                    if file.is_file():
                        add_file(file, f"system/meta/{file.name}")

            if apps_build.exists():
                for file in sorted(apps_build.rglob("*.bin")):
                    if file.is_file():
                        app_name = file.name[:-4] if file.name.endswith(".bin") else file.name
                        meta_src = repo_dir / "applications" / app_name / f"{app_name}.meta"
                        if meta_src.is_file():
                            add_file(meta_src, f"system/meta/{app_name}.meta")

            layouts_dir = repo_dir / "assets" / "layouts"
            if layouts_dir.is_dir():
                for file in sorted(layouts_dir.glob("*.lay")):
                    if file.is_file():
                        add_file(file, f"system/layouts/{file.name}")

            sense_ico = repo_dir / "third_party" / "SENSE-The-Game" / "app" / "src" / "main" / "assets" / "icon.ico"
            if sense_ico.is_file():
                add_file(sense_ico, "system/icons/sense.ico")

            icons_build = build_dir / "system" / "icons"
            if icons_build.is_dir():
                for file in sorted(icons_build.glob("*.ico")):
                    if file.is_file():
                        add_file(file, f"system/icons/{file.name}")

            fonts_build = build_dir / "fonts"
            fonts_dir = (
                fonts_build
                if fonts_build.exists() and any(fonts_build.glob("*.fnt"))
                else repo_dir / "assets" / "fonts"
            )
            if fonts_dir.exists():
                for file in sorted(fonts_dir.rglob("*.fnt")):
                    add_file(file, f"fonts/{file.name}")

            tcc_include = repo_dir / "applications" / "tcc" / "include"
            if tcc_include.is_dir():
                for file in sorted(tcc_include.rglob("*")):
                    if file.is_file():
                        add_file(file, f"include/{file.relative_to(tcc_include).as_posix()}")

            include_dir = repo_dir / "include"
            if include_dir.exists():
                for file in sorted(include_dir.rglob("*")):
                    if file.is_file():
                        add_file(file, f"include/{file.relative_to(include_dir).as_posix()}")

        shutil.copyfile(staged_applications_zip, applications_zip)

    if not applications_zip.exists() or applications_zip.stat().st_size == 0:
        raise RuntimeError("IPO_OS_Software build did not produce applications.zip")
    with zipfile.ZipFile(applications_zip) as archive:
        if archive.testzip() is not None or not any(
            name.startswith("applications/") for name in archive.namelist()
        ):
            raise RuntimeError("applications.zip is invalid or contains no compiled application binaries.")

    print(f"✓ IPO_OS_Software built: {disk_installed.name}, {disk_clean.name}, {applications_zip.name}")
    return {
        "disk_blank": disk_blank,
        "disk_installed": disk_installed,
        "disk_clean": disk_clean,
        "applications_zip": applications_zip,
    }


def package_artifacts(fw: dict, br: dict, os_art: dict, sw_art: dict) -> list:
    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    build_emulator_roms(fw, br)
    timestamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    manifest_entries = []

    print("\n--- Packaging Release Artifacts ---")

    # 1. Standalone IPO_OS.bin (Bootable Kernel Binary)
    raw_os_dest = RELEASE_DIR / "IPO_OS.bin"
    shutil.copy2(os_art["os_img"], raw_os_dest)
    obsolete_os_img = RELEASE_DIR / "IPO_OS.img"
    if obsolete_os_img.exists():
        obsolete_os_img.unlink()
    manifest_entries.append({
        "id": "ipo-os-raw",
        "file": "IPO_OS.bin",
        "name": "IPO_OS Kernel Bootable Binary",
        "category": "os",
        "description": "Raw bootable binary containing the IPO_OS MBR bootloader and kernel (linked at 0x100000).",
        "size_bytes": raw_os_dest.stat().st_size,
        "size_formatted": format_size(raw_os_dest.stat().st_size),
        "sha256": sha256_file(raw_os_dest),
    })

    disk_blank_dest = RELEASE_DIR / "disk.img"
    shutil.copy2(sw_art["disk_blank"], disk_blank_dest)
    manifest_entries.append({
        "id": "ipo-disk-blank",
        "file": disk_blank_dest.name,
        "name": "IPO_OS Blank Raw Disk",
        "category": "os",
        "description": "Unformatted 512 MiB raw disk image with no filesystem or pre-installed applications.",
        "size_bytes": disk_blank_dest.stat().st_size,
        "size_formatted": format_size(disk_blank_dest.stat().st_size),
        "sha256": sha256_file(disk_blank_dest),
    })

    disk_installed_dest = RELEASE_DIR / "disk-installed.img"
    if sw_art["disk_installed"].resolve() != disk_installed_dest.resolve():
        shutil.copy2(sw_art["disk_installed"], disk_installed_dest)
    manifest_entries.append({
        "id": "ipo-disk-installed",
        "file": disk_installed_dest.name,
        "name": "IPO_OS Pre-Installed Disk",
        "category": "software",
        "description": "IPO_FS disk image populated with the applications provided by IPO_OS_Software.",
        "size_bytes": disk_installed_dest.stat().st_size,
        "size_formatted": format_size(disk_installed_dest.stat().st_size),
        "sha256": sha256_file(disk_installed_dest),
    })

    disk_clean_dest = RELEASE_DIR / "disk-clean.img"
    if sw_art["disk_clean"].resolve() != disk_clean_dest.resolve():
        shutil.copy2(sw_art["disk_clean"], disk_clean_dest)
    manifest_entries.append({
        "id": "ipo-disk-clean",
        "file": disk_clean_dest.name,
        "name": "IPO_OS Clean Formatted Disk",
        "category": "os",
        "description": "512 MiB disk image formatted with IPO_FS, without pre-installed applications.",
        "size_bytes": disk_clean_dest.stat().st_size,
        "size_formatted": format_size(disk_clean_dest.stat().st_size),
        "sha256": sha256_file(disk_clean_dest),
    })

    applications_dest = RELEASE_DIR / "applications.zip"
    if sw_art["applications_zip"].resolve() != applications_dest.resolve():
        shutil.copy2(sw_art["applications_zip"], applications_dest)
    manifest_entries.append({
        "id": "ipo-applications",
        "file": applications_dest.name,
        "name": "IPO_OS Compiled Applications Package",
        "category": "software",
        "description": "ZIP archive of compiled application binaries, kernel/user drivers, toolchains, libraries, fonts, SDK headers, Slate icons, layouts, and .meta descriptors.",
        "size_bytes": applications_dest.stat().st_size,
        "size_formatted": format_size(applications_dest.stat().st_size),
        "sha256": sha256_file(applications_dest),
    })
    add_tar_archive_variants(applications_dest, manifest_entries[-1], manifest_entries)

    # IPO_BIOS ROM (single-file artifact)
    bios_dest = RELEASE_DIR / "bios.bin"
    shutil.copy2(fw["bin"], bios_dest)
    obsolete_fw_rom = RELEASE_DIR / "bios.rom"
    if obsolete_fw_rom.exists():
        obsolete_fw_rom.unlink()
    manifest_entries.append({
        "id": "ipo-bios",
        "file": "bios.bin",
        "name": "IPO_BIOS",
        "category": "bios",
        "description": "Compiled IPO_BIOS runtime services binary (bios.bin).",
        "size_bytes": bios_dest.stat().st_size,
        "size_formatted": format_size(bios_dest.stat().st_size),
        "sha256": sha256_file(bios_dest),
    })

    # IPO_Boot_Firmware binaries for standard flash chip sizes + browser custom compiler kit
    build_boot_firmware_binaries(br, manifest_entries)
    build_boot_firmware_kit(br)

    # Full System Turnkey Bundle (staged in /tmp to avoid slow 9P random writes)
    full_bundle_path = RELEASE_DIR / "ipo-system-bundle.zip"
    with tempfile.TemporaryDirectory(prefix="ipo-bundle-stage-") as bundle_stage:
        staged_bundle_path = Path(bundle_stage) / "ipo-system-bundle.zip"
        with zipfile.ZipFile(staged_bundle_path, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.write(br["bin"], "boot_firmware.bin")
            z.write(fw["bin"], "bios.bin")
            z.write(os_art["os_img"], "IPO_OS.bin")
            z.write(sw_art["disk_installed"], "disk-installed.img")
            z.write(sw_art["disk_clean"], "disk-clean.img")
            z.write(sw_art["applications_zip"], "applications.zip")
        shutil.copyfile(staged_bundle_path, full_bundle_path)
        manifest_entries.append({
            "id": "ipo-system-bundle",
            "file": "ipo-system-bundle.zip",
            "name": "Complete IPO Systems Bundle (All Projects & Disks)",
            "category": "bundle",
            "featured": True,
            "description": "Compiled binaries from IPO_Boot_Firmware, IPO_BIOS, and IPO_OS, plus IPO_OS_Software disks and applications.",
            "size_bytes": full_bundle_path.stat().st_size,
            "size_formatted": format_size(full_bundle_path.stat().st_size),
            "sha256": sha256_file(full_bundle_path),
        })
        add_tar_archive_variants(staged_bundle_path, manifest_entries[-1], manifest_entries)

    # Clean up obsolete archives
    for obsolete in [
        "ipo-os-bundle.zip",
        "ipo-os-software.zip",
        "ipo-bios.zip",
        "ipo-bios.tar.gz",
        "ipo-bios.tar.bz2",
        "ipo-bios.tar.xz",
        *[
            f"ipo-boot-firmware{'' if size == '4m' else f'-{size}'}.{extension}"
            for _, size, _ in STANDARD_BOOT_FIRMWARE_SIZES
            for extension in ARCHIVE_FORMATS
        ],
        *[
            f"ipo-boot-firmware-{size}.{extension}"
            for size in RETIRED_BOOT_FIRMWARE_SIZES
            for extension in [*ARCHIVE_FORMATS, "bin"]
        ],
    ]:
        obsolete_file = RELEASE_DIR / obsolete
        if obsolete_file.exists():
            obsolete_file.unlink()

    # Write manifest
    manifest = {
        "version": "latest",
        "release_tag": "latest",
        "build_date": timestamp,
        "generator": "IPO Systems Documentation Build Pipeline",
        "artifacts": manifest_entries,
    }

    manifest_path = RELEASE_DIR / "manifest.json"
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)

    sums_path = RELEASE_DIR / "SHA256SUMS.txt"
    sums_lines = [f"{a['sha256']}  {a['file']}" for a in manifest_entries]
    sums_path.write_text("\n".join(sums_lines) + "\n", encoding="utf-8")

    print(f"\n✓ Generated manifest with {len(manifest_entries)} artifacts at {manifest_path}")
    print(f"✓ Generated checksums at {sums_path}")
    for a in manifest_entries:
        print(f"  • {a['file']:<25} ({a['size_formatted']}) [SHA256: {a['sha256'][:8]}...]")

    return manifest_entries


def main():
    if not os.environ.get("TMPDIR"):
        default_tmp = Path(tempfile.gettempdir())
        var_tmp = Path("/var/tmp")
        if var_tmp.is_dir():
            try:
                if (
                    shutil.disk_usage(default_tmp).free < 4 * 1024 * 1024 * 1024
                    and shutil.disk_usage(var_tmp).free > shutil.disk_usage(default_tmp).free
                ):
                    tempfile.tempdir = str(var_tmp)
            except OSError:
                pass

    cargo_bin = Path.home() / ".cargo" / "bin"
    if cargo_bin.is_dir():
        path_parts = os.environ.get("PATH", "").split(os.pathsep)
        if str(cargo_bin) not in path_parts:
            os.environ["PATH"] = f"{cargo_bin}{os.pathsep}{os.environ.get('PATH', '')}"

    parser = argparse.ArgumentParser(description="Build and package IPO Systems artifacts")
    parser.add_argument("--force", action="store_true", help="Force rebuild even if artifacts already exist")
    parser.add_argument("--update", action="store_true", help="Sync and reset git submodules before building")
    parser.add_argument("--local-repos", type=Path, default=None, help="Directory containing local sibling repositories")
    args = parser.parse_args()

    if not args.force and artifacts_exist():
        print("[artifacts] Pre-compiled artifacts already exist in .release-artifacts/.")
        print("[artifacts] Reusing existing build. Use --force to recompile from source.")
        return 0

    print("==================================================")
    print("IPO Systems Platform — Artifact Pipeline")
    print("==================================================")

    if args.local_repos is not None:
        os.environ["IPO_LOCAL_REPOS"] = str(args.local_repos.resolve())

    force_sync = args.update
    fw_repo = ensure_repo("IPO_BIOS", REPOSITORIES["IPO_BIOS"], force_update=force_sync, local_root=args.local_repos)
    br_repo = ensure_repo("IPO_Boot_Firmware", REPOSITORIES["IPO_Boot_Firmware"], force_update=force_sync, local_root=args.local_repos)
    os_repo = ensure_repo("IPO_OS", REPOSITORIES["IPO_OS"], force_update=force_sync, local_root=args.local_repos)
    software_repo = ensure_repo("IPO_OS_Software", REPOSITORIES["IPO_OS_Software"], force_update=force_sync, local_root=args.local_repos)
    # Build each component independently
    fw_art = build_bios(fw_repo, force_rebuild=args.force)
    br_art = build_boot_firmware(br_repo, force_rebuild=args.force)
    os_art = build_os(os_repo, force_rebuild=args.force)
    software_art = build_software(software_repo, os_bin=os_art["os_img"])

    # Package and generate manifest & SHA256SUMS.txt in .release-artifacts/
    package_artifacts(fw_art, br_art, os_art, software_art)

    print("\n✓ All artifacts built and ready for distribution!\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
