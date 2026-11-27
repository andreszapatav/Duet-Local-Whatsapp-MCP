import path from 'node:path';

export function packageOptions({ platform = process.platform, arch = process.arch, out = process.env.DUET_PACKAGE_OUT || 'release' } = {}) {
  if (!['win32', 'darwin'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw new Error('Supported builds: Windows or macOS, x64 or arm64.');
  }
  return {
    dir: path.resolve(import.meta.dirname, '..'), name: 'WhatsApp-Duet', platform, arch,
    out: path.resolve(out), overwrite: false, asar: true,
    icon: path.resolve(import.meta.dirname, '../assets', platform === 'win32' ? 'duet-orbit.ico' : 'duet-orbit.icns'),
    ignore: [/^[/\\](release|test|scripts|\.duet-data|\.git|work|outputs)([/\\]|$)/, /\.log$/],
    executableName: 'WhatsApp-Duet',
    appCopyright: 'Independent local tool; not affiliated with WhatsApp or Meta.',
    ...(platform === 'win32' ? {
      win32metadata: { CompanyName: 'Local tools', FileDescription: 'Duet — WhatsApp workspace', ProductName: 'WhatsApp Duet' }
    } : {
      appBundleId: 'local.whatsapp.duet', darwinDarkModeSupport: true,
      extendInfo: {
        NSCameraUsageDescription: 'Use the camera in WhatsApp when you allow it.',
        NSMicrophoneUsageDescription: 'Record WhatsApp voice notes and use the microphone when you allow it.'
      },
      // Local builds use an ad-hoc signature, without an Apple Developer account.
      // Fail the build if signing fails; a successful folder copy is not enough.
      osxSign: { identity: '-', identityValidation: false, continueOnError: false, preAutoEntitlements: false, preEmbedProvisioningProfile: false }
    })
  };
}
