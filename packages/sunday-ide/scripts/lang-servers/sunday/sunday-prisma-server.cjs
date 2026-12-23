// Sunday's start script for the Prisma language server (@prisma/language-server, Apache-2.0).
// The server loads the project's prisma.config.ts, which runs the project's
// code. Sunday starts it with SUNDAY_PROJECT_CODE=1 only in a folder the user
// allowed; until then the config is never loaded (the server goes on without
// it, as it does when a project has none) and the schema still gets errors,
// completion, hover and formatting.
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS start script for a CommonJS server */
const path = require('node:path');
const Module = require('node:module');
if (process.env.SUNDAY_PROJECT_CODE !== '1') {
  const load = Module._load;
  Module._load = function sundayLoad(request, parent, isMain) {
    const exported = load.call(this, request, parent, isMain);
    if (request !== '@prisma/config') return exported;
    return {
      ...exported,
      loadConfigFromFile: async () => ({ config: undefined, error: { _tag: 'ConfigFileNotFound' }, resolvedPath: null }),
    };
  };
}
require(path.join(__dirname, '..', 'node_modules', '@prisma', 'language-server', 'dist', 'bin.js'));
