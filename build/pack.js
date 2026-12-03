const { packager } = require('@electron/packager')
const [platform, arch, out, icon] = process.argv.slice(2)
packager({ dir: '/tmp/build/app', out, platform, arch, electronVersion: '45.4.1', overwrite: true, asar: true, icon,
  appCopyright: 'Ascent Carbon', name: 'Logicore', executableName: 'Logicore',
  win32metadata: { CompanyName: 'Ascent Carbon', FileDescription: 'Logicore', ProductName: 'Logicore', InternalName: 'Logicore', OriginalFilename: 'Logicore.exe' },
  extendInfo: platform === 'darwin' ? '/tmp/build/extend.plist' : undefined, appBundleId: 'com.ascentcarbon.logicore' })
  .then((p) => console.log('done', p)).catch((e) => { console.error('fail', e); process.exit(1) })
