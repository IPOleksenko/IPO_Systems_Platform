<div align="center">

# IPO Systems Platform

**Own x86 stack from reset vector to userspace: Boot Firmware, bios and operating system.**

### 🌐 [Open the documentation site](https://ipoleksenko.github.io/IPO_Systems_Platform/)

</div>

---

## 📖 About

This repository contains the documentation site for **IPO Systems Platform**,
a from-scratch software stack for x86 PCs:

- **IPO_Boot_Firmware**: chipset and memory initialization
- **IPO_BIOS**: bios services
- **IPO_OS**: kernel, IPO_FS file system, system calls and a runtime for custom programs

---

## 🛠️ Build and Development Commands

```bash
# Clone with all project submodules
git clone --recursive https://github.com/IPOleksenko/IPO_Systems_Platform.git
# Or initialize submodules in an existing checkout
git submodule update --init --recursive

# Install dependencies
npm install

# Start local development server with hot-reload
npm run dev

# Build static production bundle and generate Pagefind search index
npm run build

# Build only the Astro site after emulator assets have already been prepared
npm run build:site

# Prepare the v86 emulator runtime and IPO boot images
npm run build:artifacts
npm run build:emulator

# Preview production build locally
npm run preview
```

## 📥 Downloads

Compiled binaries, disk images, and archives (ZIP, TAR.GZ, TAR.BZ2, and TAR.XZ)
are published to the rolling `latest` GitHub Release in this repository,
keeping a single latest build and tag. The documentation site links directly to
those release assets and reads sizes and SHA-256 digests automatically from the
build manifest and the GitHub Releases API (`SHA256SUMS.txt` is also included).

Prebuilt `IPO_Boot_Firmware` binaries are available for 128 KiB, 256 KiB,
512 KiB, 1 MiB, 2 MiB, 4 MiB, 8 MiB, and 16 MiB flash sizes, and the
browser-based custom compiler supports 128 KiB–128 MiB using static kit assets
in `public/boot-firmware-kit/`.

---

## 📦 Deployment

The documentation site is automatically built and deployed to GitHub Pages
via GitHub Actions upon any push to `main` (`.github/workflows/deploy.yml`).

---

## 🧑‍💻 Authors

- [IPOleksenko](https://github.com/IPOleksenko) (owner): Developer and creator of the idea.

---

## 📜 License

This project is licensed under the [MIT License](./LICENSE).