// electron-builder afterPack hook.
//
// electron-builder always drops *.d.ts files from node_modules, and it adds
// that exclusion after the patterns in electron-builder.yml, so they cannot
// bring the files back. The bundled tsserver needs TypeScript's lib.*.d.ts
// (Math, Array, Promise, DOM...) next to tsserver.js at run time, or it knows
// no built-in types. Copy them into the unpacked TypeScript folder.
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS hook: electron-builder require()s it */
const fs = require('node:fs');
const path = require('node:path');

/** Where the packaged app keeps app.asar.unpacked for this platform. */
function resourcesDir({ appOutDir, electronPlatformName, productFilename }) {
  return electronPlatformName === 'darwin'
    ? path.join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOutDir, 'resources');
}

/** Copy every *.d.ts in srcLib to destLib; returns how many were copied. */
function copyTypeScriptLibs(srcLib, destLib) {
  if (!fs.existsSync(path.join(destLib, 'tsserver.js'))) {
    throw new Error(`unpacked TypeScript not found at ${destLib} (check asarUnpack in electron-builder.yml)`);
  }
  const files = fs.readdirSync(srcLib).filter((f) => f.endsWith('.d.ts'));
  if (!files.some((f) => f.startsWith('lib.'))) throw new Error(`no lib.*.d.ts in ${srcLib}`);
  for (const f of files) fs.copyFileSync(path.join(srcLib, f), path.join(destLib, f));
  return files.length;
}

async function afterPack(context) {
  const srcLib = path.dirname(require.resolve('typescript/lib/tsserver.js', { paths: [path.join(__dirname, '..')] }));
  const destLib = path.join(
    resourcesDir({
      appOutDir: context.appOutDir,
      electronPlatformName: context.electronPlatformName,
      productFilename: context.packager.appInfo.productFilename,
    }),
    'app.asar.unpacked',
    'node_modules',
    'typescript',
    'lib',
  );
  const n = copyTypeScriptLibs(srcLib, destLib);
  console.log(`  • after-pack: copied ${n} TypeScript lib .d.ts files for the bundled tsserver`);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.resourcesDir = resourcesDir;
module.exports.copyTypeScriptLibs = copyTypeScriptLibs;
