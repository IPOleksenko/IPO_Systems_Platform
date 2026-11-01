export interface NavItem {
  id: string;
  slug: string;
  titleKey: string;
  badge?: string;
}

export interface NavGroup {
  id: string;
  titleKey: string;
  items: NavItem[];
}

export interface ProjectNav {
  projectId: string;
  titleKey: string;
  groups: NavGroup[];
}

export const navigationData: ProjectNav[] = [
  {
    projectId: 'ipo_os',
    titleKey: 'sections.ipo_os.title',
    groups: [
      {
        id: 'part_a',
        titleKey: 'sections.ipo_os.part_a',
        items: [
          { id: 'overview', slug: 'ipo-os/overview', titleKey: 'pages.ipo_os.overview' },
          { id: 'architecture', slug: 'ipo-os/architecture', titleKey: 'pages.ipo_os.architecture' },
          { id: 'hardware-requirements', slug: 'ipo-os/hardware-requirements', titleKey: 'pages.ipo_os.hardware_requirements' }
        ]
      },
      {
        id: 'part_b',
        titleKey: 'sections.ipo_os.part_b',
        items: [
          { id: 'platform-selection', slug: 'ipo-os/hardware/platform-selection', titleKey: 'pages.ipo_os.platform_selection' },
          { id: 'components', slug: 'ipo-os/hardware/components', titleKey: 'pages.ipo_os.components' },
          { id: 'configurations', slug: 'ipo-os/hardware/configurations', titleKey: 'pages.ipo_os.configurations' },
          { id: 'assembly-guide', slug: 'ipo-os/hardware/assembly-guide', titleKey: 'pages.ipo_os.assembly_guide' },
          { id: 'bios-setup', slug: 'ipo-os/hardware/bios-setup', titleKey: 'pages.ipo_os.bios_setup' },
          { id: 'media-preparation', slug: 'ipo-os/hardware/media-preparation', titleKey: 'pages.ipo_os.media_preparation' },
          { id: 'first-boot-diagnostics', slug: 'ipo-os/hardware/first-boot-diagnostics', titleKey: 'pages.ipo_os.first_boot' },
          { id: 'virtual-machines', slug: 'ipo-os/hardware/virtual-machines', titleKey: 'pages.ipo_os.virtual_machines' },
          { id: 'checklists', slug: 'ipo-os/hardware/checklists', titleKey: 'pages.ipo_os.checklists' }
        ]
      },
      {
        id: 'part_c',
        titleKey: 'sections.ipo_os.part_c',
        items: [
          { id: 'boot-sequence', slug: 'ipo-os/kernel/boot-sequence', titleKey: 'pages.ipo_os.boot_sequence' },
          { id: 'bootloader-contract', slug: 'ipo-os/kernel/bootloader-contract', titleKey: 'pages.ipo_os.bootloader_contract' },
          { id: 'cpu-modes', slug: 'ipo-os/kernel/cpu-modes', titleKey: 'pages.ipo_os.cpu_modes' },
          { id: 'memory-management', slug: 'ipo-os/kernel/memory-management', titleKey: 'pages.ipo_os.memory_management' },
          { id: 'scheduler', slug: 'ipo-os/kernel/scheduler', titleKey: 'pages.ipo_os.scheduler' },
          { id: 'syscall-subsystem', slug: 'ipo-os/kernel/syscall-subsystem', titleKey: 'pages.ipo_os.syscalls_kernel' },
          { id: 'interrupts-traps', slug: 'ipo-os/kernel/interrupts-traps', titleKey: 'pages.ipo_os.interrupts' },
          { id: 'vfs-storage', slug: 'ipo-os/kernel/vfs-storage', titleKey: 'pages.ipo_os.vfs_storage' },
          { id: 'driver-model', slug: 'ipo-os/kernel/driver-model', titleKey: 'pages.ipo_os.driver_model' },
          { id: 'io-console', slug: 'ipo-os/kernel/io-console', titleKey: 'pages.ipo_os.io_console' },
          { id: 'ipc', slug: 'ipo-os/kernel/ipc', titleKey: 'pages.ipo_os.ipc' },
          { id: 'security-isolation', slug: 'ipo-os/kernel/security-isolation', titleKey: 'pages.ipo_os.security' },
          { id: 'debugging', slug: 'ipo-os/kernel/debugging', titleKey: 'pages.ipo_os.kernel_debugging' }
        ]
      },
      {
        id: 'part_e',
        titleKey: 'sections.ipo_os.part_e',
        items: [
          { id: 'ref-syscalls', slug: 'ipo-os/ref/syscalls', titleKey: 'pages.ipo_os.ref_syscalls' },
          { id: 'ref-memory-io-map', slug: 'ipo-os/ref/memory-io-map', titleKey: 'pages.ipo_os.ref_memory_io' },
          { id: 'ref-structures-headers', slug: 'ipo-os/ref/structures-headers', titleKey: 'pages.ipo_os.ref_structures' },
          { id: 'ref-error-codes', slug: 'ipo-os/ref/error-codes', titleKey: 'pages.ipo_os.ref_errors' },
          { id: 'ref-glossary', slug: 'ipo-os/ref/glossary', titleKey: 'pages.ipo_os.ref_glossary' }
        ]
      },
      {
        id: 'part_f',
        titleKey: 'sections.ipo_os.part_f',
        items: [
          { id: 'contrib-build', slug: 'ipo-os/contrib/build-kernel', titleKey: 'pages.ipo_os.contrib_build' },
          { id: 'contrib-style', slug: 'ipo-os/contrib/code-style', titleKey: 'pages.ipo_os.contrib_style' },
          { id: 'contrib-testing', slug: 'ipo-os/contrib/testing-prs', titleKey: 'pages.ipo_os.contrib_testing' }
        ]
      }
    ]
  },
  {
    projectId: 'ipo_os_software',
    titleKey: 'sections.ipo_os_software.title',
    groups: [
      {
        id: 'software_core',
        titleKey: 'sections.ipo_os_software.core',
        items: [
          { id: 'software-overview', slug: 'ipo-os-software/overview', titleKey: 'pages.ipo_os_software.overview' },
          { id: 'software-toolchain-setup', slug: 'ipo-os-software/toolchain-setup', titleKey: 'pages.ipo_os_software.toolchain_setup' },
          { id: 'software-hello-world', slug: 'ipo-os-software/hello-world', titleKey: 'pages.ipo_os_software.hello_world' },
          { id: 'software-binary-format', slug: 'ipo-os-software/binary-format', titleKey: 'pages.ipo_os_software.binary_format' },
          { id: 'software-abi-calling-conventions', slug: 'ipo-os-software/abi-calling-conventions', titleKey: 'pages.ipo_os_software.abi' }
        ]
      },
      {
        id: 'software_runtime_apis',
        titleKey: 'sections.ipo_os_software.runtime_apis',
        items: [
          { id: 'software-standard-library', slug: 'ipo-os-software/standard-library', titleKey: 'pages.ipo_os_software.stdlib' },
          { id: 'software-syscalls-usage', slug: 'ipo-os-software/syscalls-usage', titleKey: 'pages.ipo_os_software.syscalls_app' },
          { id: 'software-memory-io-files', slug: 'ipo-os-software/memory-io-files', titleKey: 'pages.ipo_os_software.memory_io' },
          { id: 'software-ui-output', slug: 'ipo-os-software/ui-output', titleKey: 'pages.ipo_os_software.ui_programming' },
          { id: 'software-app-debugging', slug: 'ipo-os-software/app-debugging', titleKey: 'pages.ipo_os_software.app_debugging' },
          { id: 'software-best-practices', slug: 'ipo-os-software/best-practices', titleKey: 'pages.ipo_os_software.best_practices' },
          { id: 'software-examples', slug: 'ipo-os-software/examples', titleKey: 'pages.ipo_os_software.examples' }
        ]
      },
      {
        id: 'software_build_deploy',
        titleKey: 'sections.ipo_os_software.build_deploy',
        items: [
          { id: 'software-build-system', slug: 'ipo-os-software/build-system', titleKey: 'pages.ipo_os_software.build_system' },
          { id: 'software-packaging-deployment', slug: 'ipo-os-software/packaging-deployment', titleKey: 'pages.ipo_os_software.packaging' }
        ]
      }
    ]
  },
  {
    projectId: 'ipo_boot_firmware',
    titleKey: 'sections.ipo_boot_firmware.title',
    groups: [
      {
        id: 'boot_firmware_core',
        titleKey: 'sections.ipo_boot_firmware.title',
        items: [
          { id: 'boot_firmware-overview', slug: 'ipo-boot-firmware/overview', titleKey: 'pages.ipo_boot_firmware.overview' },
          { id: 'boot_firmware-getting-started', slug: 'ipo-boot-firmware/getting-started', titleKey: 'pages.ipo_boot_firmware.getting_started' },
          { id: 'boot_firmware-architecture', slug: 'ipo-boot-firmware/architecture', titleKey: 'pages.ipo_boot_firmware.architecture' },
          { id: 'boot_firmware-flashing', slug: 'ipo-boot-firmware/hardware-flashing', titleKey: 'pages.ipo_boot_firmware.hardware_flashing' },
          { id: 'boot_firmware-reference', slug: 'ipo-boot-firmware/reference', titleKey: 'pages.ipo_boot_firmware.reference' },
          { id: 'boot_firmware-troubleshooting', slug: 'ipo-boot-firmware/troubleshooting', titleKey: 'pages.ipo_boot_firmware.troubleshooting' }
        ]
      }
    ]
  },
  {
    projectId: 'ipo_bios',
    titleKey: 'sections.ipo_bios.title',
    groups: [
      {
        id: 'bios_core',
        titleKey: 'sections.ipo_bios.title',
        items: [
          { id: 'bios-overview', slug: 'ipo-bios/overview', titleKey: 'pages.ipo_bios.overview' },
          { id: 'bios-getting-started', slug: 'ipo-bios/getting-started', titleKey: 'pages.ipo_bios.getting_started' },
          { id: 'bios-architecture', slug: 'ipo-bios/architecture', titleKey: 'pages.ipo_bios.architecture' },
          { id: 'bios-interrupts', slug: 'ipo-bios/interrupt-reference', titleKey: 'pages.ipo_bios.interrupt_reference' },
          { id: 'bios-reference', slug: 'ipo-bios/reference', titleKey: 'pages.ipo_bios.reference' },
          { id: 'bios-troubleshooting', slug: 'ipo-bios/troubleshooting', titleKey: 'pages.ipo_bios.troubleshooting' }
        ]
      }
    ]
  }
];

export function getAllSlugs(): string[] {
  const slugs: string[] = [];
  for (const p of navigationData) {
    for (const g of p.groups) {
      for (const item of g.items) {
        slugs.push(item.slug);
      }
    }
  }
  return slugs;
}

export function getPageTitleKey(currentSlug: string): string | undefined {
  for (const project of navigationData) {
    for (const group of project.groups) {
      const item = group.items.find((entry) => entry.slug === currentSlug);
      if (item) return item.titleKey;
    }
  }
  return undefined;
}

export function getAdjacentPages(currentSlug: string): { prev?: NavItem; next?: NavItem } {
  const allItems: NavItem[] = [];
  for (const p of navigationData) {
    for (const g of p.groups) {
      for (const item of g.items) {
        allItems.push(item);
      }
    }
  }
  const idx = allItems.findIndex((it) => it.slug === currentSlug);
  if (idx === -1) return {};
  return {
    prev: idx > 0 ? allItems[idx - 1] : undefined,
    next: idx < allItems.length - 1 ? allItems[idx + 1] : undefined
  };
}
