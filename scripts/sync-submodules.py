#!/usr/bin/env python3
"""
Automatically fetch all submodules listed in .gitmodules, resolve their live
remote HEAD commit hashes, update submodule gitlinks, and optionally commit,
amend HEAD, and push without hardcoding any commit hashes.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    return env


def _run_git(args: list[str], cwd: Path, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        env=_git_env(),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )


def list_submodules(root: Path) -> list[tuple[str, str]]:
    """Return list of (name, rel_path) pairs discovered dynamically from .gitmodules."""
    gitmodules = root / ".gitmodules"
    if not gitmodules.is_file():
        raise RuntimeError(f".gitmodules not found at {gitmodules}")
    res = _run_git(["config", "--file", ".gitmodules", "--get-regexp", r"^submodule\..*\.path$"], root)
    items: list[tuple[str, str]] = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        key, rel_path = line.split(None, 1)
        m = re.match(r"^submodule\.(.+)\.path$", key)
        name = m.group(1) if m else rel_path
        items.append((name, rel_path.strip()))
    return items


def resolve_remote_default_branch(sub_dir: Path) -> str:
    """Detect origin's default branch via ls-remote --symref, falling back to origin/HEAD or main."""
    res = _run_git(["ls-remote", "--symref", "origin", "HEAD"], sub_dir, check=False)
    if res.returncode == 0:
        for line in res.stdout.splitlines():
            m = re.match(r"^ref:\s+refs/heads/(\S+)\s+HEAD$", line.strip())
            if m:
                return m.group(1)
    sym = _run_git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], sub_dir, check=False)
    if sym.returncode == 0 and sym.stdout.strip().startswith("origin/"):
        return sym.stdout.strip().split("/", 1)[1]
    return "main"


def sync_submodule(root: Path, rel_path: str, explicit_branch: str | None = None) -> dict[str, str]:
    sub_dir = root / rel_path
    if not (sub_dir / ".git").exists():
        _run_git(["submodule", "update", "--init", "--", rel_path], root)

    branch = explicit_branch or resolve_remote_default_branch(sub_dir)
    _run_git(["fetch", "origin", branch], sub_dir)

    target_full = _run_git(["rev-parse", f"origin/{branch}"], sub_dir).stdout.strip()
    cur_full = _run_git(["rev-parse", "HEAD"], sub_dir).stdout.strip()

    if cur_full != target_full:
        _run_git(["checkout", "--detach", "--force", target_full], sub_dir)

    actual_full = _run_git(["rev-parse", "HEAD"], sub_dir).stdout.strip()
    actual_short = _run_git(["rev-parse", "--short", "HEAD"], sub_dir).stdout.strip()
    subject = _run_git(["log", "-1", "--format=%s", "HEAD"], sub_dir).stdout.strip()

    return {
        "path": rel_path,
        "name": Path(rel_path).name,
        "branch": branch,
        "old_sha": cur_full,
        "sha": actual_full,
        "short": actual_short,
        "subject": subject,
    }


def format_sync_line(synced: list[dict[str, str]]) -> str:
    summary = ", ".join(f"{s['name']} ({s['short']})" for s in synced)
    return f"- Sync submodules: {summary}"


def build_amend_message(root: Path, synced: list[dict[str, str]]) -> str:
    prev = _run_git(["log", "-1", "--format=%B"], root).stdout
    lines = prev.splitlines()
    new_sync_line = format_sync_line(synced)
    replaced = False
    out_lines: list[str] = []
    for line in lines:
        if line.strip().startswith("- Sync submodules:"):
            out_lines.append(new_sync_line)
            replaced = True
        else:
            out_lines.append(line)
    if not replaced:
        if out_lines and out_lines[-1].strip():
            out_lines.append("")
        out_lines.append(new_sync_line)
    return "\n".join(out_lines).strip() + "\n"


def build_new_commit_message(synced: list[dict[str, str]]) -> str:
    summary = ", ".join(f"{s['name']}@{s['short']}" for s in synced)
    lines = [
        f"chore(submodules): sync {summary}",
        "",
        format_sync_line(synced),
    ]
    for s in synced:
        lines.append(f"  - {s['name']}: {s['subject']} ({s['short']})")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Automatically sync submodules and derive commit hashes from git.")
    parser.add_argument("--branch", default=None, help="Override remote branch name (default: auto-detect origin HEAD).")
    parser.add_argument("--stage-all", action="store_true", help="Also stage tracked/untracked root repo files before committing/amending.")
    parser.add_argument("--commit", action="store_true", help="Create a new commit with auto-generated submodule hashes.")
    parser.add_argument("--amend", action="store_true", help="Amend HEAD replacing '- Sync submodules:' with live hashes.")
    parser.add_argument("--push", action="store_true", help="Push current branch to origin after commit/amend.")
    parser.add_argument("--force-with-lease", action="store_true", help="Use --force-with-lease when pushing.")
    args = parser.parse_args()

    if args.commit and args.amend:
        print("Error: use either --commit or --amend, not both.", file=sys.stderr)
        return 2

    submodules = list_submodules(BASE_DIR)
    if not submodules:
        print("No submodules declared in .gitmodules.")
        return 0

    synced: list[dict[str, str]] = []
    for _name, rel_path in submodules:
        info = sync_submodule(BASE_DIR, rel_path, explicit_branch=args.branch)
        synced.append(info)
        state = "updated" if info["old_sha"] != info["sha"] else "up-to-date"
        print(f"[{state}] {info['path']} ({info['branch']}) -> {info['short']}  {info['subject']}")

    if args.stage_all:
        _run_git(["add", "-A"], BASE_DIR)
    else:
        for info in synced:
            _run_git(["add", "--", info["path"]], BASE_DIR)

    if args.amend or args.commit:
        msg = build_amend_message(BASE_DIR, synced) if args.amend else build_new_commit_message(synced)
        cmd = ["commit", "--amend", "-F", "-"] if args.amend else ["commit", "-F", "-"]
        res = subprocess.run(
            ["git", *cmd],
            cwd=str(BASE_DIR),
            env=_git_env(),
            input=msg,
            text=True,
            encoding="utf-8",
            capture_output=True,
        )
        sys.stdout.write(res.stdout)
        sys.stderr.write(res.stderr)
        if res.returncode != 0:
            return res.returncode

    if args.push:
        branch = _run_git(["rev-parse", "--abbrev-ref", "HEAD"], BASE_DIR).stdout.strip()
        push_cmd = ["push"]
        if args.force_with_lease:
            push_cmd.append("--force-with-lease")
        push_cmd.extend(["origin", branch])
        res = _run_git(push_cmd, BASE_DIR, check=False)
        sys.stdout.write(res.stdout)
        sys.stderr.write(res.stderr)
        if res.returncode != 0:
            return res.returncode

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
