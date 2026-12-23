// Sunday's start script for the Astro language server (@astrojs/language-server, MIT).
// The server can load packages from the project (Prettier and its Astro plugin,
// the Svelte and Vue editor integrations) and so run the project's code. Sunday
// starts it with SUNDAY_PROJECT_CODE=1 only in a folder the user allowed; until
// then the server loads nothing from the project (its own isTrusted switch).
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS start script for a CommonJS server */
const path = require('node:path');
const base = path.join(__dirname, '..', 'node_modules', '@astrojs', 'language-server');
require(path.join(base, 'dist', 'importPackage.js')).setIsTrusted(process.env.SUNDAY_PROJECT_CODE === '1');
require(path.join(base, 'bin', 'nodeServer.js'));
